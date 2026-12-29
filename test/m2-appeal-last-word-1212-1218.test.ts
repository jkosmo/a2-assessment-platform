import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { LEARNER_LOCK_NAMESPACE } from "../src/db/contentLock.js";
import { archiveCourseConfirmed } from "./support/courseArchive.js";
import { withRevision } from "./support/courseRevision.js";
import { criterionInAllLanguages } from "./support/criteria.js";

// #1212: anker en deltaker og leverer på nytt før anken er behandlet, er det gamle forsøket FORLATT. Før sto det som «under
// vurdering» for alltid, uten en sak i noen kø, og kurset kunne ikke slettes.
// #1218 (produkteier 27.12.2026): en avgjort anke lukker den åpne manuelle vurderingen av samme innlevering. Ankebehandleren har siste
// ord.
//
// Alt går gjennom rutene. Bare det en vurdering ville laget (innlevering, stryk og sak hos vurderer), skrives direkte.

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const L = (text: string) => ({ "en-GB": text, nb: text, nn: text });
let seq = 0;
type Headers = Record<string, string>;
const person = (name: string, role: string): Headers => {
  seq += 1;
  const id = `last-word-${name}-${RUN}-${seq}`;
  return {
    "x-user-id": id, "x-user-email": `${id}@x.test`, "x-user-name": name, "x-user-roles": role, "x-locale": "nb",
    "x-forwarded-for": `10.212.${Math.floor(seq / 250)}.${seq % 250}`,
  };
};
let ADMIN: Headers;
beforeEach(() => { ADMIN = person("admin", "ADMINISTRATOR"); });
afterAll(async () => { await prisma.$disconnect(); });

const C = "/api/admin/content";
const show = (r: request.Response) => `${r.status} ${JSON.stringify(r.body).slice(0, 500)}`;
async function ok(run: PromiseLike<request.Response>, label: string) {
  const r = await run;
  expect(r.status, `${label}: ${show(r)}`).toBeLessThan(300);
  return r.body;
}
const post = (path: string, headers: Headers, body: object = {}) => request(app).post(path).set(headers).send(body);

async function publishedModule() {
  const module = await ok(post(`${C}/modules`, ADMIN, { title: L(`Siste ord ${RUN}-${seq++}`), description: L("B"), certificationLevel: "basic" }), "modul");
  const moduleId = module.module.id as string;
  const base = `${C}/modules/${moduleId}`;
  const rubric = await ok(post(`${base}/rubric-versions`, ADMIN, { criteria: { relevance: criterionInAllLanguages() }, scalingRule: { practical_weight: 70, max_total: 20 } }), "kriterier");
  const prompt = await ok(post(`${base}/prompt-template-versions`, ADMIN, { systemPrompt: L("Sys"), userPromptTemplate: L("Eval"), examples: [] }), "ledetekst");
  const mcq = await ok(post(`${base}/mcq-set-versions`, ADMIN, { title: L("MCQ"), questions: [{ stem: L("1+1?"), options: [L("2"), L("3")], correctAnswer: L("2"), rationale: L("M") }] }), "flervalg");
  const version = await ok(post(`${base}/module-versions`, ADMIN, {
    taskText: L("Oppgave"), assessorExpectedContent: L("Fasit"),
    rubricVersionId: rubric.rubricVersion.id, promptTemplateVersionId: prompt.promptTemplateVersion.id, mcqSetVersionId: mcq.mcqSetVersion.id,
  }), "versjon");
  await ok(post(`${base}/module-versions/${version.moduleVersion.id}/publish`, ADMIN), "publiser");
  return { moduleId, versionId: version.moduleVersion.id as string };
}
type Module = Awaited<ReturnType<typeof publishedModule>>;

/** Et stryk fra den automatiske vurderingen. `withReview`: vurderingen sendte saken til en vurderer. */
async function failed(module: Module, { withReview = false } = {}) {
  const learner = person("deltaker", "PARTICIPANT");
  const userId = learner["x-user-id"];
  await prisma.user.create({ data: { id: userId, externalId: userId, email: learner["x-user-email"], name: "Deltaker" } });
  const submission = await prisma.submission.create({
    data: {
      userId, moduleId: module.moduleId, moduleVersionId: module.versionId, deliveryType: "text", responseJson: "{}",
      submissionStatus: withReview ? "UNDER_REVIEW" : "COMPLETED",
    },
  });
  const automatic = await prisma.assessmentDecision.create({
    data: {
      submissionId: submission.id, moduleVersionId: module.versionId, mcqScaledScore: 10, practicalScaledScore: 20, totalScore: 30,
      redFlagsJson: "[]", passFailTotal: false, decisionType: "AUTOMATIC", decisionReason: "Fikstur.", finalisedAt: new Date(Date.now() - 60_000),
    },
  });
  const review = withReview ? await prisma.manualReview.create({ data: { submissionId: submission.id, triggerReason: "manual" } }) : null;
  return { learner, userId, submissionId: submission.id, automaticId: automatic.id, reviewId: review?.id ?? "" };
}

async function appealFor(c: { submissionId: string; learner: Headers }) {
  const body = await ok(post(`/api/submissions/${c.submissionId}/appeals`, c.learner, { appealReason: "Jeg ber om en ny vurdering." }), "anke");
  return body.appeal.id as string;
}
const retake = (module: Module, learner: Headers) => post("/api/submissions", learner, {
  moduleId: module.moduleId, moduleVersionId: module.versionId, deliveryType: "text", responseJson: { response: "Et nytt svar med mer innhold." },
});
const resolveAppeal = (id: string, handler: Headers, passFailTotal: boolean) =>
  post(`/api/appeals/${id}/resolve`, handler, { passFailTotal, decisionReason: "Ankebehandlerens begrunnelse." });
const override = (id: string, reviewer: Headers, passFailTotal: boolean) =>
  post(`/api/reviews/${id}/override`, reviewer, { passFailTotal, decisionReason: "Vurdererens begrunnelse." });
const statusOf = async (id: string) => (await prisma.submission.findUniqueOrThrow({ where: { id } })).submissionStatus;
const decisionsOf = (submissionId: string) => prisma.assessmentDecision.findMany({ where: { submissionId }, orderBy: { finalisedAt: "desc" } });

/** Holder deltakerlåsen mens `during` kjører, så kallene under stiller seg i kø bak den, og slipper den etterpå. */
async function whileLearnerLocked(userId: string, during: () => Promise<void>) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LEARNER_LOCK_NAMESPACE}::int, hashtext(${userId}))`;
    await during();
  }, { timeout: 15_000 });
}
async function waitingForLearnerLock(userId: string, count: number) {
  await expect.poll(async () => {
    const [row] = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM pg_locks
      WHERE locktype = 'advisory' AND NOT granted AND classid = ${LEARNER_LOCK_NAMESPACE}::int::oid
        AND objid = (hashtext(${userId})::bigint & 4294967295)::oid`;
    return Number(row.n);
  }, { timeout: 2_500, interval: 25 }).toBe(count);
}

describe("#1212: et nytt forsøk mens anken ligger åpen", () => {
  it("det gamle forsøket er forlatt, og kurset kan slettes; med en åpen anke kan det ikke", async () => {
    const module = await publishedModule();
    const first = await failed(module);
    const waiting = await failed(module);
    const appealId = await appealFor(first);
    const openAppealId = await appealFor(waiting);
    expect(await statusOf(first.submissionId)).toBe("UNDER_REVIEW");

    const second = await ok(retake(module, first.learner), "nytt forsøk");
    expect(await statusOf(first.submissionId)).toBe("SUPERSEDED");
    expect((await prisma.appeal.findUniqueOrThrow({ where: { id: appealId } })).appealStatus).toBe("SUPERSEDED");
    // Kontroll: den andre deltakerens anke er urørt.
    expect(await statusOf(waiting.submissionId)).toBe("UNDER_REVIEW");

    const course = await ok(post(`${C}/courses`, ADMIN, { title: L(`Kurs ${RUN}`) }), "kurs");
    const courseId = course.course.id as string;
    const items = await request(app).put(`${C}/courses/${courseId}/items`).set(ADMIN).send(await withRevision(courseId, { items: [{ type: "MODULE", moduleId: module.moduleId }] }));
    expect(items.status, show(items)).toBe(204);
    const { response: archived } = await archiveCourseConfirmed(courseId, ADMIN);
    expect(archived.status, show(archived)).toBe(200);
    // Det nye forsøket er ikke levert ferdig, og holder kurset i sju dager (#1185). Det er en annen regel; den er forbi her.
    await prisma.submission.update({ where: { id: second.submission.id }, data: { submittedAt: new Date(Date.now() - 30 * 86_400_000) } });

    const remove = () => request(app).delete(`${C}/courses/${courseId}`).set(ADMIN);
    const blocked = await remove();
    expect(blocked.status, show(blocked)).toBe(400);
    expect(blocked.body).toMatchObject({ error: "course_has_pending_reviews", details: { count: 1 } });

    await ok(resolveAppeal(openAppealId, person("ankebehandler", "APPEAL_HANDLER"), false), "avgjør anken");
    const removed = await remove();
    expect(removed.status, show(removed)).toBeLessThan(300);
  });

  it("både anke og manuell vurdering er åpne: begge lukkes, og forsøket er forlatt", async () => {
    const module = await publishedModule();
    const c = await failed(module, { withReview: true });
    const appealId = await appealFor(c);
    await ok(retake(module, c.learner), "nytt forsøk");
    expect(await statusOf(c.submissionId)).toBe("SUPERSEDED");
    expect((await prisma.appeal.findUniqueOrThrow({ where: { id: appealId } })).appealStatus).toBe("SUPERSEDED");
    const review = await prisma.manualReview.findUniqueOrThrow({ where: { id: c.reviewId } });
    expect(review.reviewStatus).toBe("SUPERSEDED");
    // Det nye forsøket lukket den, ikke anken.
    expect(review.overrideReason).toMatch(/^superseded_by_submission:/);
  });

  it("KONTROLL: har en vurderer avgjort innleveringen mens anken lå åpen, står vedtaket etter et nytt forsøk", async () => {
    const module = await publishedModule();
    const c = await failed(module, { withReview: true });
    await appealFor(c);
    const reviewer = person("vurderer", "REVIEWER");
    await ok(post(`/api/reviews/${c.reviewId}/claim`, reviewer), "ta saken");
    await ok(override(c.reviewId, reviewer, true), "vurdererens avgjørelse");
    expect(await statusOf(c.submissionId)).toBe("COMPLETED");
    await ok(retake(module, c.learner), "nytt forsøk");
    expect(await statusOf(c.submissionId)).toBe("COMPLETED");
  });
});

describe("#1218: en avgjort anke lukker den manuelle vurderingen", () => {
  it("også en sak vurdereren har tatt: ute av køen, og lagring og «ta saken» gir 409 med grunnen", async () => {
    const module = await publishedModule();
    const c = await failed(module, { withReview: true });
    const other = await failed(module, { withReview: true });
    const reviewer = person("vurderer", "REVIEWER");
    const handler = person("ankebehandler", "APPEAL_HANDLER");
    await ok(post(`/api/reviews/${c.reviewId}/claim`, reviewer), "ta saken");
    const claimed = await prisma.manualReview.findUniqueOrThrow({ where: { id: c.reviewId } });
    const appealId = await appealFor(c);

    await ok(resolveAppeal(appealId, handler, true), "avgjør anken");

    const review = await prisma.manualReview.findUniqueOrThrow({ where: { id: c.reviewId } });
    const appeal = await prisma.appeal.findUniqueOrThrow({ where: { id: appealId } });
    expect(review).toMatchObject({ reviewStatus: "SUPERSEDED", overrideReason: `superseded_by_appeal:${appealId}`, overrideDecision: null, reviewerId: claimed.reviewerId });
    expect(review.reviewedAt).toEqual(appeal.resolvedAt);
    const queue = await ok(request(app).get("/api/reviews?status=OPEN,IN_REVIEW&limit=200").set(reviewer), "køen");
    const inQueue = (queue.reviews as Array<{ id: string }>).map((row) => row.id);
    expect(inQueue).not.toContain(c.reviewId);

    // Vurdereren har saken åpen og lagrer det motsatte.
    for (const attempt of [await override(c.reviewId, reviewer, false), await post(`/api/reviews/${c.reviewId}/claim`, reviewer)]) {
      expect(attempt.status, show(attempt)).toBe(409);
      expect(attempt.body.error).toBe("review_closed_by_appeal");
    }
    const decisions = await decisionsOf(c.submissionId);
    expect(decisions.map((d) => [d.decisionType, d.passFailTotal])).toEqual([["APPEAL_RESOLUTION", true], ["AUTOMATIC", false]]);
    expect(await statusOf(c.submissionId)).toBe("COMPLETED");

    const events = await prisma.auditEvent.findMany({ where: { entityId: c.reviewId, action: "manual_review_closed_by_appeal" } });
    expect(events).toHaveLength(1);
    expect(events[0].submissionId).toBe(c.submissionId);
    expect(JSON.parse(events[0].metadataJson)).toEqual({ submissionId: c.submissionId, appealId, previousStatus: "IN_REVIEW", reviewerId: claimed.reviewerId });

    // Kontroll: en annen innlevering på samme modul, uten anke, virker som før.
    expect(inQueue).toContain(other.reviewId);
    await ok(post(`/api/reviews/${other.reviewId}/claim`, reviewer), "ta den andre");
    await ok(override(other.reviewId, reviewer, true), "avgjør den andre");
    const again = await override(other.reviewId, reviewer, false);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("review_already_resolved");
  });

  it("anken holdes fast (fortsatt ikke bestått): saken lukkes likevel", async () => {
    const module = await publishedModule();
    const c = await failed(module, { withReview: true });
    const appealId = await appealFor(c);
    await ok(resolveAppeal(appealId, person("ankebehandler", "APPEAL_HANDLER"), false), "avgjør anken");
    expect((await prisma.manualReview.findUniqueOrThrow({ where: { id: c.reviewId } })).reviewStatus).toBe("SUPERSEDED");
  });

  it("samtidig, anken først: vurdereren får 409, og det er ett vedtak etter det automatiske", async () => {
    const module = await publishedModule();
    const c = await failed(module, { withReview: true });
    const appealId = await appealFor(c);
    const reviewer = person("vurderer", "REVIEWER");
    let resolving!: Promise<request.Response>;
    let overriding!: Promise<request.Response>;
    await whileLearnerLocked(c.userId, async () => {
      resolving = resolveAppeal(appealId, person("ankebehandler", "APPEAL_HANDLER"), true).then((r) => r);
      await waitingForLearnerLock(c.userId, 1);
      // Vurdererens kall har lest saken som åpen før anken er lagret.
      overriding = override(c.reviewId, reviewer, false).then((r) => r);
      await waitingForLearnerLock(c.userId, 2);
    });
    const [resolved, overridden] = await Promise.all([resolving, overriding]);
    expect(resolved.status, show(resolved)).toBe(200);
    expect(overridden.status, show(overridden)).toBe(409);
    expect(overridden.body.error).toBe("review_closed_by_appeal");
    expect((await decisionsOf(c.submissionId)).map((d) => d.decisionType)).toEqual(["APPEAL_RESOLUTION", "AUTOMATIC"]);
  });

  it("#1220 samtidig, en vurderer tar saken rett før anken avgjøres: revisjonssporet sier hvem som hadde den", async () => {
    const module = await publishedModule();
    const c = await failed(module, { withReview: true });
    const appealId = await appealFor(c);
    const reviewer = person("vurderer", "REVIEWER");
    let claiming!: Promise<request.Response>;
    let resolving!: Promise<request.Response>;
    await whileLearnerLocked(c.userId, async () => {
      claiming = post(`/api/reviews/${c.reviewId}/claim`, reviewer).then((r) => r);
      await waitingForLearnerLock(c.userId, 1);
      resolving = resolveAppeal(appealId, person("ankebehandler", "APPEAL_HANDLER"), true).then((r) => r);
      await waitingForLearnerLock(c.userId, 2);
    });
    const [claimed, resolved] = await Promise.all([claiming, resolving]);
    expect(claimed.status, show(claimed)).toBe(200);
    expect(resolved.status, show(resolved)).toBe(200);
    const review = await prisma.manualReview.findUniqueOrThrow({ where: { id: c.reviewId } });
    expect(review).toMatchObject({ reviewStatus: "SUPERSEDED", overrideReason: `superseded_by_appeal:${appealId}` });
    expect(review.reviewerId).toBeTruthy();
    const event = await prisma.auditEvent.findFirstOrThrow({ where: { entityId: c.reviewId, action: "manual_review_closed_by_appeal" } });
    expect(JSON.parse(event.metadataJson)).toMatchObject({ previousStatus: "IN_REVIEW", reviewerId: review.reviewerId });
  });

  it("samtidig, vurdereren først: anken gjelder, og bygger på vurdererens vedtak", async () => {
    const module = await publishedModule();
    const c = await failed(module, { withReview: true });
    const appealId = await appealFor(c);
    const reviewer = person("vurderer", "REVIEWER");
    let resolving!: Promise<request.Response>;
    let overriding!: Promise<request.Response>;
    await whileLearnerLocked(c.userId, async () => {
      overriding = override(c.reviewId, reviewer, false).then((r) => r);
      await waitingForLearnerLock(c.userId, 1);
      resolving = resolveAppeal(appealId, person("ankebehandler", "APPEAL_HANDLER"), true).then((r) => r);
      await waitingForLearnerLock(c.userId, 2);
    });
    const [resolved, overridden] = await Promise.all([resolving, overriding]);
    expect(overridden.status, show(overridden)).toBe(200);
    expect(resolved.status, show(resolved)).toBe(200);
    const [latest, previous] = await decisionsOf(c.submissionId);
    expect(latest).toMatchObject({ decisionType: "APPEAL_RESOLUTION", passFailTotal: true, parentDecisionId: previous.id });
    expect(previous.decisionType).toBe("MANUAL_OVERRIDE");
  });
});
