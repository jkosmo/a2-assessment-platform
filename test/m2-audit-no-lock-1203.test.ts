import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { runInTransaction, type DbTransactionClient } from "../src/db/transaction.js";
import { runContentWrite, type ContentWriteTx } from "../src/db/contentLock.js";
import { recordAuditEvent } from "../src/services/auditService.js";
import { auditRepository } from "../src/repositories/auditRepository.js";
import { auditActions, auditEntityTypes } from "../src/observability/auditEvents.js";
import { createMcqOnlyDecision } from "../src/modules/assessment/decisionService.js";
import { setCourseModules, writeCourseItemRows } from "../src/modules/course/courseCommands.js";
import { recordFixturePass } from "./support/modulePassFixture.js";

// #1203 (doc/design/PLAN_1203.md): revisjonssporet uten hash-kjede og uten felles lås.
//   1. To som logger, venter ikke på hverandre.
//   2. Et vedtak og en ny diskusjonstråd blir ferdige mens en innholdsendring som har logget, står åpen (kjent mangel 35).
//   3. Hendelsen skrives i kallerens transaksjon: rulles endringen tilbake, finnes den ikke.
//   4. Klokkeslettet settes av appen, og `chainSeq` avgjør rekkefølgen når klokkeslettet er likt.
//   5. Utrullingen: gammel kode kan skrive og lese mens ny kode kjører.
//   6. En tråd som opprettes mens kursets elementer skrives på nytt, mister ikke elementet sitt.
// Låsene holdes av testen selv, og forespørsler startes UTENFOR callbacken (ellers arver de transaksjonens kontekst).

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const TAG = `v1203-${RUN}`;
const L = (text: string) => ({ "en-GB": text, nb: text, nn: text });
let seq = 0;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterAll(async () => {
  await prisma.auditEvent.deleteMany({ where: { OR: [{ entityId: { startsWith: TAG } }, { submissionId: { startsWith: TAG } }] } });
  await prisma.$disconnect();
});

/** En hendelse testen kjenner igjen på `entityId`. */
const event = (name: string) => ({
  entityType: auditEntityTypes.course,
  entityId: `${TAG}-${name}`,
  action: auditActions.course.updated,
  metadata: { courseId: `${TAG}-${name}`, changedFields: ["title"] },
});
const countEvents = (name: string) => prisma.auditEvent.count({ where: { entityId: `${TAG}-${name}` } });

/** Har løftet ikke kommet ennå? (Det står og venter på noe.) */
async function stillWaiting(promise: Promise<unknown>, ms: number) {
  let settled = false;
  const tracked = promise.then(() => { settled = true; }, () => { settled = true; });
  await Promise.race([tracked, pause(ms)]);
  return !settled;
}

/**
 * Åpner en transaksjon, kjører `first` i den, og holder den åpen til testen slipper den. `held` løses når `first` er ferdig,
 * altså ETTER at transaksjonen har gjort det den skal ha gjort før den andre kommer.
 */
function holdAfter<TX>(open: (callback: (tx: TX) => Promise<void>) => Promise<void>, first: (tx: TX) => Promise<unknown>) {
  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => { markHeld = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const done = open(async (tx) => {
    await first(tx);
    markHeld();
    await released;
  });
  // En feil i `first` skal ikke bli hengende som ubehandlet løfte; testen ser den når den venter på `done`.
  done.catch(() => markHeld());
  return { held, release, done };
}
const holdPlain = (first: (tx: DbTransactionClient) => Promise<unknown>) =>
  holdAfter<DbTransactionClient>((cb) => runInTransaction(cb, { timeout: 20_000 }), first);
const holdContent = (first: (tx: ContentWriteTx) => Promise<unknown>) =>
  holdAfter<ContentWriteTx>((cb) => runContentWrite(cb, { timeout: 20_000 }), first);

async function learner() {
  const suffix = `${RUN}-${seq++}`;
  const headers = {
    "x-user-id": `v1203-p-${suffix}`,
    "x-user-email": `v1203.p.${suffix}@x.test`,
    "x-user-name": "Deltaker",
    "x-user-department": "Learning",
    "x-user-roles": "PARTICIPANT",
    "x-locale": "nb",
  };
  const user = await prisma.user.create({
    data: { externalId: headers["x-user-id"], email: headers["x-user-email"], name: headers["x-user-name"], department: headers["x-user-department"] },
    select: { id: true },
  });
  return { headers, userId: user.id };
}

async function createModule(title: string) {
  const source = await prisma.moduleVersion.findFirstOrThrow({
    where: { module: { activeVersionId: { not: null } } },
    select: { rubricVersionId: true, promptTemplateVersionId: true, mcqSetVersionId: true },
    orderBy: { createdAt: "asc" },
  });
  const module = await prisma.module.create({ data: { title: JSON.stringify(L(title)) }, select: { id: true } });
  const version = await prisma.moduleVersion.create({
    data: {
      moduleId: module.id,
      versionNo: 1,
      taskText: JSON.stringify(L(`${title} oppgave`)),
      assessorExpectedContent: JSON.stringify(L(`${title} fasit`)),
      rubricVersionId: source.rubricVersionId,
      promptTemplateVersionId: source.promptTemplateVersionId,
      mcqSetVersionId: source.mcqSetVersionId,
      publishedAt: new Date(),
    },
    select: { id: true, rubricVersionId: true, promptTemplateVersionId: true },
  });
  await prisma.module.update({ where: { id: module.id }, data: { activeVersionId: version.id } });
  return { moduleId: module.id, versionId: version.id, version };
}

async function createSection(title: string) {
  const section = await prisma.courseSection.create({ data: { title: JSON.stringify(L(title)) }, select: { id: true } });
  const version = await prisma.courseSectionVersion.create({
    data: { sectionId: section.id, versionNo: 1, bodyMarkdown: JSON.stringify(L("Tekst.")), publishedAt: new Date() },
    select: { id: true },
  });
  await prisma.courseSection.update({ where: { id: section.id }, data: { activeVersionId: version.id } });
  return { sectionId: section.id };
}

/** Kurs med en modul og en seksjon. `published: false` gir et kurs som aldri har vært ute. */
async function createCourse(name: string, published = true) {
  const module = await createModule(`1203 ${name} modul ${RUN}-${seq++}`);
  const section = await createSection(`1203 ${name} seksjon ${RUN}-${seq++}`);
  const course = await prisma.course.create({
    data: {
      title: JSON.stringify(L(`1203 ${name} ${RUN}-${seq++}`)),
      certificationLevel: "basic",
      publishedAt: published ? new Date() : null,
      slug: `v1203-${RUN}-${seq++}`,
      items: {
        create: [
          { itemType: "MODULE", moduleId: module.moduleId, sortOrder: 0 },
          { itemType: "SECTION", sectionId: section.sectionId, sortOrder: 1 },
        ],
      },
    },
    select: { id: true, items: { select: { id: true, itemType: true } } },
  });
  const moduleItemId = course.items.find((item) => item.itemType === "MODULE")!.id;
  return { courseId: course.id, module, section, moduleItemId };
}

/** Deltakeren har levert og bestått: det et nytt vedtak bygger videre på. */
async function submissionWithDecision() {
  const u = await learner();
  const module = await createModule(`1203 vedtak ${RUN}-${seq++}`);
  const submission = await prisma.submission.create({
    data: { userId: u.userId, moduleId: module.moduleId, moduleVersionId: module.versionId, deliveryType: "text", responseJson: "{}", submissionStatus: "COMPLETED" },
    select: { id: true },
  });
  const decision = await prisma.assessmentDecision.create({
    data: {
      submissionId: submission.id,
      moduleVersionId: module.versionId,
      rubricVersionId: module.version.rubricVersionId,
      promptTemplateVersionId: module.version.promptTemplateVersionId,
      mcqScaledScore: 80,
      practicalScaledScore: 10,
      totalScore: 90,
      redFlagsJson: "[]",
      passFailTotal: true,
      decisionType: "AUTOMATIC",
      decisionReason: "Bestått.",
      finalisedById: u.userId,
    },
    select: { id: true },
  });
  await prisma.certificationStatus.create({
    data: { userId: u.userId, moduleId: module.moduleId, latestDecisionId: decision.id, status: "ACTIVE", passedAt: new Date() },
  });
  await recordFixturePass({ userId: u.userId, moduleId: module.moduleId, moduleVersionId: module.versionId, submissionId: submission.id, decisionId: decision.id });
  const lockedAt = new Date();
  const job = await prisma.assessmentJob.create({
    data: { submissionId: submission.id, status: "RUNNING", lockedBy: "test-worker", lockedAt, maxAttempts: 3 },
    select: { id: true },
  });
  return { ...u, module, submissionId: submission.id, jobId: job.id, fence: { lockedBy: "test-worker", lockedAt } };
}

describe("#1203: to som logger, venter ikke på hverandre", () => {
  it("den andre transaksjonen blir ferdig mens den første står åpen, og det samme gjør en logging uten transaksjon", async () => {
    const first = holdPlain((tx) => recordAuditEvent(event("forste"), tx));
    await first.held;
    try {
      const second = runInTransaction((tx) => recordAuditEvent(event("andre"), tx));
      expect(await stillWaiting(second, 3_000), "den andre transaksjonen venter på den første").toBe(false);
      await second;
      const alone = recordAuditEvent(event("alene"));
      expect(await stillWaiting(alone, 3_000), "logging uten transaksjon venter på den første").toBe(false);
      await alone;

      // Den andre og den uten transaksjon står i sporet. Den første er ikke lagret ennå.
      expect(await countEvents("andre")).toBe(1);
      expect(await countEvents("alene")).toBe(1);
      expect(await countEvents("forste")).toBe(0);
    } finally {
      first.release();
      await first.done;
    }
    expect(await countEvents("forste")).toBe(1);
  }, 30_000);

  it("kjent mangel 35: et ekte vedtak og en ekte ny tråd blir ferdige mens en innholdsendring som har logget, står åpen", async () => {
    const s = await submissionWithDecision();
    const course = await createCourse("mangel 35");
    const poster = await learner();

    const content = holdContent((tx) => recordAuditEvent(event("innhold"), tx));
    await content.held;
    try {
      const decision = createMcqOnlyDecision({
        jobId: s.jobId,
        fence: s.fence,
        submissionId: s.submissionId,
        userId: s.userId,
        moduleVersionId: s.module.versionId,
        mcqScaledScore: 90,
        mcqPercentScore: 90,
        assessmentPolicy: null,
      });
      expect(await stillWaiting(decision, 3_000), "vedtaket venter bak innholdsendringen").toBe(false);
      await decision;
      expect(await prisma.assessmentDecision.count({ where: { submissionId: s.submissionId } })).toBe(2);
      // Vedtaket står i sporet før innholdsendringen er lagret.
      expect(await prisma.auditEvent.count({ where: { submissionId: s.submissionId, action: auditActions.assessment.decisionCreated } })).toBe(1);

      const thread = request(app)
        .post(`/api/courses/${course.courseId}/discussions`)
        .set(poster.headers)
        .send({ kind: "DISCUSSION", title: "Mens noen publiserer", bodyMarkdown: "Hei." })
        .then((r) => r);
      expect(await stillWaiting(thread, 3_000), "tråden venter bak innholdsendringen").toBe(false);
      expect((await thread).status).toBe(201);
    } finally {
      content.release();
      await content.done;
    }
    expect(await countEvents("innhold")).toBe(1);
  }, 40_000);
});

describe("#1203: hendelsen følger endringen", () => {
  it("en transaksjon som logger og så rulles tilbake, etterlater ingen hendelse", async () => {
    await expect(
      runInTransaction(async (tx) => {
        await recordAuditEvent(event("angret"), tx);
        throw new Error("endringen ble ikke lagret");
      }),
    ).rejects.toThrow("endringen ble ikke lagret");
    expect(await countEvents("angret")).toBe(0);

    // KONTROLL: uten feilen står den der.
    await runInTransaction((tx) => recordAuditEvent(event("lagret"), tx));
    expect(await countEvents("lagret")).toBe(1);
  });

  it("to hendelser i samme transaksjon får hvert sitt klokkeslett (da de ble skrevet, ikke da transaksjonen startet) og stigende chainSeq", async () => {
    const startedAt = Date.now();
    await runInTransaction(async (tx) => {
      await pause(60);
      await recordAuditEvent(event("tid-1"), tx);
      await pause(60);
      await recordAuditEvent(event("tid-2"), tx);
    });
    const one = await prisma.auditEvent.findFirstOrThrow({ where: { entityId: `${TAG}-tid-1` }, select: { timestamp: true, chainSeq: true } });
    const two = await prisma.auditEvent.findFirstOrThrow({ where: { entityId: `${TAG}-tid-2` }, select: { timestamp: true, chainSeq: true } });
    // Kolonnens standardverdi i databasen er tidspunktet transaksjonen startet; da ville begge vært like, og før den første pausen.
    // (Mutasjon 22.12: testen er grønn også uten at `recordAuditEvent` setter feltet, fordi Prisma da setter det ved hver
    // skriving. Den fester altså virkningen. At feltet settes uttrykkelig, festes av `unit/audit-submission-derivation`.)
    expect(two.timestamp.getTime()).toBeGreaterThan(one.timestamp.getTime());
    expect(one.timestamp.getTime()).toBeGreaterThanOrEqual(startedAt + 50);
    expect(two.chainSeq > one.chainSeq).toBe(true);
  });

  it("lesingen av sporet sorterer på chainSeq når klokkeslettet er likt", async () => {
    const submissionId = `${TAG}-sortering`;
    const at = new Date("2026-12-22T10:00:00.000Z");
    // Negative nummer kolliderer aldri med sekvensen. «sist» skrives FØRST, med det høyeste nummeret: uten sorteringen på
    // chainSeq ville databasen gitt radene i den rekkefølgen de ble skrevet.
    const base = -(BigInt(Date.now()) * 1000n + BigInt(Math.round(Math.random() * 999)));
    const row = (name: string, chainSeq: bigint) =>
      prisma.auditEvent.create({ data: { entityType: "test", entityId: `${TAG}-${name}`, action: "test_order", timestamp: at, metadataJson: "{}", submissionId, chainSeq } });
    await row("sist", base);
    await row("midt", base - 1n);
    await row("forst", base - 2n);

    const events = await auditRepository.findSubmissionAuditEvents(submissionId);
    expect(events.map((e) => e.entityId)).toEqual([`${TAG}-forst`, `${TAG}-midt`, `${TAG}-sist`]);
  });
});

describe("#1203: utrullingen, mens gammel og ny kode kjører samtidig", () => {
  // ⚠️ Gjelder til kolonnene fjernes i neste utrulling (skive 2 i planen). Da skrives disse testene om.
  it("payloadHash er fortsatt påkrevd og har tom streng som standard; prevHash finnes", async () => {
    const columns = await prisma.$queryRaw<Array<{ column_name: string; is_nullable: string; column_default: string | null }>>`
      SELECT column_name, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'AuditEvent' AND column_name IN ('payloadHash', 'prevHash')
      ORDER BY column_name`;
    expect(columns.map((c) => c.column_name)).toEqual(["payloadHash", "prevHash"]);
    const payloadHash = columns[0]!;
    expect(payloadHash.is_nullable).toBe("NO");
    expect(payloadHash.column_default).toMatch(/^''(::text)?$/);
  });

  it("en rad skrevet av ny kode har tom streng, aldri NULL: gammel kode leser den som et påkrevd felt", async () => {
    await recordAuditEvent(event("ny-kode"));
    const rows = await prisma.$queryRaw<Array<{ payloadHash: string | null; prevHash: string | null }>>`
      SELECT "payloadHash", "prevHash" FROM "AuditEvent" WHERE "entityId" = ${`${TAG}-ny-kode`}`;
    expect(rows).toEqual([{ payloadHash: "", prevHash: null }]);
    const nulls = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM "AuditEvent" WHERE "payloadHash" IS NULL`;
    expect(Number(nulls[0]!.n)).toBe(0);
  });

  it("gammel kode kan fortsatt skrive: lås, les siste rad, sett inn med begge kolonnene", async () => {
    const id = `${TAG}-gammel-kode`;
    await runInTransaction(async (tx) => {
      // Slik 2.223.0 gjør det (`appendToAuditChain`): låsen, siste rads hash, og en rad med `prevHash` og `payloadHash`.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(8040804::bigint)`;
      const head = await tx.$queryRaw<Array<{ payloadHash: string }>>`SELECT "payloadHash" FROM "AuditEvent" ORDER BY "chainSeq" DESC LIMIT 1`;
      expect(typeof head[0]?.payloadHash).toBe("string");
      await tx.$executeRaw`
        INSERT INTO "AuditEvent" ("id", "entityType", "entityId", "action", "actorId", "timestamp", "metadataJson", "submissionId", "prevHash", "payloadHash")
        VALUES (${id}, 'test', ${id}, 'test_old_code', NULL, now(), '{}', NULL, ${head[0]!.payloadHash}, 'abc123')`;
    });
    // Ny kode leser raden som alle andre, uten å kjenne de to kolonnene.
    const read = await prisma.auditEvent.findUniqueOrThrow({ where: { id } });
    expect(read.action).toBe("test_old_code");
    expect(Object.keys(read)).not.toContain("payloadHash");
    expect(Object.keys(read)).not.toContain("prevHash");
  });
});

describe("#1203: en tråd som opprettes mens kursets elementer skrives på nytt", () => {
  const items = (course: Awaited<ReturnType<typeof createCourse>>) => [
    { type: "MODULE" as const, moduleId: course.module.moduleId },
    { type: "SECTION" as const, sectionId: course.section.sectionId },
  ];
  const threadData = (courseId: string, courseItemId: string, authorId: string, title: string) => ({
    data: { courseId, courseItemId, authorId, kind: "DISCUSSION" as const, title, bodyMarkdown: "Hei." },
    select: { id: true },
  });
  const moduleItemOf = (courseId: string) => prisma.courseItem.findFirstOrThrow({ where: { courseId, itemType: "MODULE" }, select: { id: true } });

  it("writeCourseItemRows: tråden som var på vei inn, blir lest og får elementet sitt tilbake", async () => {
    const course = await createCourse("tråd underveis");
    const author = await learner();
    let threadId = "";
    // En tråd på vei inn: skrevet, ikke lagret. Slik står `createThread` mellom sin `create` og sin commit.
    const incoming = holdPlain(async (tx) => {
      threadId = (await tx.discussionThread.create(threadData(course.courseId, course.moduleItemId, author.userId, "Underveis"))).id;
    });
    await incoming.held;
    let rewrite: Promise<unknown> | undefined;
    try {
      rewrite = runContentWrite((tx) => writeCourseItemRows(tx, course.courseId, items(course)), { timeout: 20_000 });
      // Skrivingen venter på tråden.
      expect(await stillWaiting(rewrite, 600)).toBe(true);
    } finally {
      incoming.release();
      await incoming.done;
    }
    await rewrite;

    const fresh = await moduleItemOf(course.courseId);
    expect(fresh.id, "elementene er skrevet på nytt").not.toBe(course.moduleItemId);
    const thread = await prisma.discussionThread.findUniqueOrThrow({ where: { id: threadId }, select: { courseItemId: true } });
    expect(thread.courseItemId, "tråden står på modulens nye element, ikke på kursets tavle").toBe(fresh.id);
  }, 30_000);

  it("setCourseModules (legacy-veien): det samme", async () => {
    const course = await createCourse("tråd legacy", false);
    const author = await learner();
    let threadId = "";
    const incoming = holdPlain(async (tx) => {
      threadId = (await tx.discussionThread.create(threadData(course.courseId, course.moduleItemId, author.userId, "Underveis, legacy"))).id;
    });
    await incoming.held;
    let rewrite: Promise<unknown> | undefined;
    try {
      rewrite = setCourseModules(course.courseId, [{ moduleId: course.module.moduleId, sortOrder: 0 }]);
      expect(await stillWaiting(rewrite, 600)).toBe(true);
    } finally {
      incoming.release();
      await incoming.done;
    }
    await rewrite;

    const fresh = await moduleItemOf(course.courseId);
    expect(fresh.id).not.toBe(course.moduleItemId);
    const thread = await prisma.discussionThread.findUniqueOrThrow({ where: { id: threadId }, select: { courseItemId: true } });
    expect(thread.courseItemId).toBe(fresh.id);
  }, 30_000);

  it("en tråd som kommer ETTER at elementene er skrevet på nytt, får 404 course_item_not_found og lagres ikke; et nytt forsøk går", async () => {
    const course = await createCourse("tråd for sent");
    const poster = await learner();
    const post = (courseItemId: string) =>
      request(app)
        .post(`/api/courses/${course.courseId}/discussions`)
        .set(poster.headers)
        .send({ kind: "DISCUSSION", title: "For sent", bodyMarkdown: "Hei.", courseItemId })
        .then((r) => r);

    const rewrite = holdContent((tx) => writeCourseItemRows(tx, course.courseId, items(course)));
    await rewrite.held;
    let pending: ReturnType<typeof post> | undefined;
    try {
      // Siden har det gamle elementet. Sjekken før skrivingen slipper den gjennom (endringen er ikke lagret ennå).
      pending = post(course.moduleItemId);
      expect(await stillWaiting(pending, 600)).toBe(true);
    } finally {
      rewrite.release();
      await rewrite.done;
    }
    const response = await pending!;
    expect(response.status, JSON.stringify(response.body).slice(0, 300)).toBe(404);
    expect(response.body.error).toBe("course_item_not_found");
    expect(await prisma.discussionThread.count({ where: { courseId: course.courseId } })).toBe(0);

    // Siden laster på nytt og får det nye elementet.
    const fresh = await moduleItemOf(course.courseId);
    const retry = await post(fresh.id);
    expect(retry.status, JSON.stringify(retry.body).slice(0, 300)).toBe(201);
    expect(retry.body.thread.courseItemId).toBe(fresh.id);
  }, 30_000);
});
