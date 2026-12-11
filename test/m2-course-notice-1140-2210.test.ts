import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import {
  deliverModuleMajorNotice,
  MODULE_MAJOR_NOTICE_QUEUE_LOCK_KEY,
  MODULE_MAJOR_NOTICE_SPACING_MS,
  runModuleMajorNoticeSchedule,
  type ModuleMajorNoticeSend,
} from "../src/modules/course/moduleMajorNotice.js";
import { OUTBOX_EVENT_TYPES } from "../src/modules/outbox/outboxService.js";
import { courseRevision, withRevision } from "./support/courseRevision.js";

// 2.210.0: #1140 skive 3c (doc/design/PLAN_1140_E3.md, punkt 5) og regelendringen for «Publiser kurs» (produkteier 2026-12-07).
//   A. «Publiser kurs» (kaskaden) følger samme regel som kursets «Publiser» for andres innhold: en kollegas upubliserte modul stopper
//      en fagansvarlig (`item_not_owned` i forhåndsvisningen, `422 course_publish_blocked_by_items` om noen sender likevel); en
//      kollegas upubliserte seksjon publiseres ikke og stopper ikke (`staysHidden`). En administrator tar alt med, som før.
//   B. En ny hovedversjon av en modul gir én rad per kurs og eier (`ModuleMajorNotice`) i samme transaksjon, for kurs som står på en
//      lavere hovedversjon, ikke er arkivert, og har en eier utenom den som publiserte. Tallet på modulsida er det samme utvalget.
//      Jobben sender høyst én e-post per 20 min; behandleren sjekker raden på nytt rett før sendingen. Merket i kurslista teller
//      modulene kurset ligger bak på.
// Testene går gjennom rutene (supertest), som klienten. Arkivering og «tatt i bruk» settes direkte der det ikke er det som testes.

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const T = (text: string) => ({ "en-GB": text, nb: text, nn: text });
let adminCalls = 0;
function admin() {
  const n = Math.floor(adminCalls++ / 80);
  return { "x-user-id": `e2210-admin-${RUN}-${n}`, "x-user-email": `e2210.admin.${RUN}.${n}@x.test`, "x-user-name": "Admin", "x-user-roles": "ADMINISTRATOR", "x-locale": "nb" };
}
let seq = 0;
const tag = (name: string) => `2210 ${name} ${RUN}-${seq++}`;
function smo() {
  const suffix = `${RUN}-${seq++}`;
  return { "x-user-id": `e2210-smo-${suffix}`, "x-user-email": `e2210.smo.${suffix}@x.test`, "x-user-name": "Fagansvarlig", "x-user-roles": "SUBJECT_MATTER_OWNER", "x-locale": "nb" };
}

beforeEach(async () => {
  for (const ip of ["::ffff:127.0.0.1", "127.0.0.1", "::1"]) preBodyApiLimiter.resetKey(ip);
});
const noticeIds: string[] = [];
afterAll(async () => {
  // Hendelsene jobben la i utboksen, så ingen annen kjøring tar dem.
  for (const noticeId of noticeIds) {
    await prisma.outboxEvent.deleteMany({ where: { type: OUTBOX_EVENT_TYPES.moduleMajorNotice, payloadJson: { contains: noticeId } } });
  }
  await prisma.$disconnect();
});

type Headers = Record<string, string>;
type Item = { type: "MODULE"; moduleId: string } | { type: "SECTION"; sectionId: string };
const C = "/api/admin/content/courses";
const show = (body: unknown) => JSON.stringify(body).slice(0, 600);

/** Den interne id-en til personen bak hodene (finnes etter første kall; lages her for en som ikke har gjort noe). */
async function userIdOf(as: Headers) {
  const user = await prisma.user.upsert({
    where: { externalId: as["x-user-id"] },
    update: {},
    create: { externalId: as["x-user-id"], email: as["x-user-email"], name: as["x-user-name"] },
    select: { id: true },
  });
  return user.id;
}

async function newVersion(as: Headers, moduleId: string) {
  const set = await request(app).post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`).set(as).send({
    title: T("Sett"),
    questions: [{ stem: T("Hva er riktig?"), options: [T("Riktig"), T("Galt")], correctAnswer: T("Riktig"), rationale: T("Fordi.") }],
  });
  expect(set.status, show(set.body)).toBe(201);
  const version = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions`).set(as).send({
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: set.body.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(version.status, show(version.body)).toBe(201);
  return version.body.moduleVersion.id as string;
}

/** En modul med én versjon, ikke publisert. */
async function unpublishedModule(as: Headers) {
  const created = await request(app).post("/api/admin/content/modules").set(as).send({ title: T(tag("modul")), certificationLevel: "basic" });
  expect(created.status, show(created.body)).toBe(201);
  const moduleId = created.body.module.id as string;
  return { moduleId, v1: await newVersion(as, moduleId) };
}

async function publishedModule(as: Headers) {
  const m = await unpublishedModule(as);
  const published = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${m.v1}/publish`).set(as).send({});
  expect(published.status, show(published.body)).toBe(200);
  return m;
}

/** En seksjon `as` eier, ikke publisert (`draft: true`). */
async function unpublishedSection(as: Headers) {
  const created = await request(app).post("/api/admin/content/sections").set(as).send({ title: T(tag("seksjon")), bodyMarkdown: T("Innhold."), draft: true });
  expect(created.status, show(created.body)).toBe(201);
  const sectionId = created.body.section.id as string;
  expect((await prisma.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersionId: true } })).activeVersionId, "seksjonen er ikke publisert").toBeNull();
  return sectionId;
}

/** Et kurs `as` lager (og da eier) med `items`. Publiseres når `publish` ikke er `false`. */
async function course(as: Headers, items: Item[], options: { publish?: boolean } = {}) {
  const created = await request(app).post(C).set(as).send({ title: T(tag("kurs")), certificationLevel: "basic", sortOrder: 2, enrollmentPolicy: "OPEN" });
  expect(created.status, show(created.body)).toBe(201);
  const courseId = created.body.course.id as string;
  const set = await request(app).put(`${C}/${courseId}/items`).set(as).send(await withRevision(courseId, { items, version: "minor" }));
  expect(set.status, show(set.body)).toBe(204);
  if (options.publish !== false) {
    const published = await request(app).post(`${C}/${courseId}/publish`).set(as);
    expect(published.status, show(published.body)).toBe(200);
  }
  return courseId;
}

const isPublished = async (courseId: string) => (await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { publishedAt: true } })).publishedAt !== null;
const activeModule = async (moduleId: string) => (await prisma.module.findUniqueOrThrow({ where: { id: moduleId }, select: { activeVersionId: true } })).activeVersionId;
const activeSection = async (sectionId: string) => (await prisma.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersionId: true } })).activeVersionId;
const shownOf = async (courseId: string, moduleId: string) =>
  (await prisma.courseModuleRequirement.findUniqueOrThrow({ where: { courseId_moduleId: { courseId, moduleId } }, select: { shownModuleMajor: true } })).shownModuleMajor;
const noticesFor = async (moduleId: string) =>
  (await prisma.moduleMajorNotice.findMany({ where: { moduleId }, select: { id: true, courseId: true, userId: true, versionMajor: true, status: true } }))
    .map((row) => ({ ...row }))
    .sort((a, b) => `${a.courseId}${a.userId}`.localeCompare(`${b.courseId}${b.userId}`));
const pairs = (rows: Array<{ courseId: string; userId: string }>) => rows.map((row) => `${row.courseId}>${row.userId}`).sort();

type PreviewItem = { type: string; id: string; publishable: boolean; blockers: Array<{ code: string }>; staysHidden?: true };

describe("2.210.0 A: «Publiser kurs» følger kursets «Publiser» for andres innhold", () => {
  it("en kollegas upubliserte modul stopper en fagansvarlig, før trykket og etter; en kollegas seksjon blir stående skjult. KONTROLL: en administrator tar alt med", async () => {
    const author = smo();
    const colleague = smo();
    const own = await unpublishedModule(author);
    const theirs = await unpublishedModule(colleague);
    const theirSection = await unpublishedSection(colleague);
    const ownSection = await unpublishedSection(author);
    const courseId = await course(author, [
      { type: "MODULE", moduleId: own.moduleId },
      { type: "MODULE", moduleId: theirs.moduleId },
      { type: "SECTION", sectionId: theirSection },
      { type: "SECTION", sectionId: ownSection },
    ], { publish: false });

    const preview = await request(app).get(`${C}/${courseId}/publish-preview`).set(author);
    expect(preview.status, show(preview.body)).toBe(200);
    const items = preview.body.unpublishedItems as PreviewItem[];
    const byId = (id: string) => items.find((item) => item.id === id)!;
    expect(byId(theirs.moduleId)).toMatchObject({ publishable: false });
    expect(byId(theirs.moduleId).blockers[0].code).toBe("item_not_owned");
    expect(byId(theirs.moduleId).staysHidden).toBeUndefined();
    expect(byId(theirSection)).toMatchObject({ publishable: true, blockers: [], staysHidden: true });
    // KONTROLL: det forfatteren eier, kan publiseres herfra og blir ikke stående skjult.
    expect(byId(own.moduleId)).toMatchObject({ publishable: true });
    expect(byId(own.moduleId).staysHidden).toBeUndefined();
    expect(byId(ownSection)).toMatchObject({ publishable: true });
    expect(byId(ownSection).staysHidden).toBeUndefined();
    expect(preview.body).toMatchObject({ allPublished: false, publishable: false });

    // Sendt likevel: samme form som dialogen kjenner fra 2.209.0, og ingenting er publisert.
    const refused = await request(app).post(`${C}/${courseId}/publish`).set(author).send({ publishItems: true });
    expect(refused.status, show(refused.body)).toBe(422);
    expect(refused.body.error).toBe("course_publish_blocked_by_items");
    const reported = (refused.body.details.unpublishedItems as PreviewItem[]).find((item) => item.id === theirs.moduleId)!;
    expect(reported.blockers.map((b) => b.code)).toContain("item_not_owned");
    expect(await activeModule(own.moduleId)).toBeNull();
    expect(await activeModule(theirs.moduleId)).toBeNull();
    expect(await activeSection(ownSection)).toBeNull();
    expect(await isPublished(courseId)).toBe(false);

    // KONTROLL: en administrator eier alt, ser ingen sperre og tar med alt, også kollegaens (produkteier 2026-12-07).
    const asAdmin = await request(app).get(`${C}/${courseId}/publish-preview`).set(admin());
    expect((asAdmin.body.unpublishedItems as PreviewItem[]).every((item) => item.publishable && !item.staysHidden), show(asAdmin.body)).toBe(true);
    const published = await request(app).post(`${C}/${courseId}/publish`).set(admin()).send({ publishItems: true });
    expect(published.status, show(published.body)).toBe(200);
    for (const moduleId of [own.moduleId, theirs.moduleId]) expect(await activeModule(moduleId)).not.toBeNull();
    for (const sectionId of [theirSection, ownSection]) expect(await activeSection(sectionId)).not.toBeNull();
    expect(await isPublished(courseId)).toBe(true);
  });

  it("bare en kollegas seksjon står upublisert: «Publiser» går rett gjennom, og seksjonen blir stående skjult. KONTROLL: en egen upublisert seksjon spør om kaskaden (409)", async () => {
    const author = smo();
    const colleague = smo();
    const live = await publishedModule(author);
    const theirSection = await unpublishedSection(colleague);
    const courseId = await course(author, [{ type: "MODULE", moduleId: live.moduleId }, { type: "SECTION", sectionId: theirSection }], { publish: false });

    const preview = await request(app).get(`${C}/${courseId}/publish-preview`).set(author);
    expect(preview.body).toMatchObject({ allPublished: true, publishable: true });
    expect(preview.body.unpublishedItems).toEqual([expect.objectContaining({ id: theirSection, staysHidden: true })]);
    const published = await request(app).post(`${C}/${courseId}/publish`).set(author).send({});
    expect(published.status, show(published.body)).toBe(200);
    expect(published.body.publishedItems).toEqual([]);
    expect(await isPublished(courseId)).toBe(true);
    expect(await activeSection(theirSection)).toBeNull();
    // Også med kaskaden: seksjonen publiseres ikke.
    const second = await course(author, [{ type: "MODULE", moduleId: live.moduleId }, { type: "SECTION", sectionId: theirSection }], { publish: false });
    const cascaded = await request(app).post(`${C}/${second}/publish`).set(author).send({ publishItems: true });
    expect(cascaded.status, show(cascaded.body)).toBe(200);
    expect(await activeSection(theirSection)).toBeNull();

    // KONTROLL: forfatterens egen upubliserte seksjon blir ikke stående skjult; uten bekreftelsen spør tjeneren.
    const ownSection = await unpublishedSection(author);
    const control = await course(author, [{ type: "MODULE", moduleId: live.moduleId }, { type: "SECTION", sectionId: ownSection }], { publish: false });
    const asked = await request(app).post(`${C}/${control}/publish`).set(author).send({});
    expect(asked.status, show(asked.body)).toBe(409);
    expect(asked.body.error).toBe("course_has_unpublished_items");
    expect(await isPublished(control)).toBe(false);
  });
});

describe("2.210.0 B: en ny hovedversjon gir beskjed til eierne av kursene som ligger bak", () => {
  it("modulsida: tallet i forhåndsvisningen er kursene som får rader; arkivert kurs, kurs bare forfatteren eier og en mindre versjon gir ingen. Merket i kurslista teller modulen", async () => {
    const author = smo();
    const owner = smo();
    const third = smo();
    const m = await publishedModule(author);
    const x = await course(owner, [{ type: "MODULE", moduleId: m.moduleId }]);
    const y = await course(author, [{ type: "MODULE", moduleId: m.moduleId }]);
    const z = await course(owner, [{ type: "MODULE", moduleId: m.moduleId }]);
    const w = await course(third, [{ type: "MODULE", moduleId: m.moduleId }], { publish: false });
    await prisma.course.update({ where: { id: z }, data: { archivedAt: new Date() } });
    // V: uten kravrad for modulen følger kurset nyeste, og trenger ingen beskjed. (Til 2.212.0, #1140 3e, var dette en rad med tomt
    // felt; feltet er nå påkrevd, og «ingen lås» er bare «ingen rad».)
    const v = await course(owner, [{ type: "MODULE", moduleId: m.moduleId }]);
    await prisma.courseModuleRequirement.delete({ where: { courseId_moduleId: { courseId: v, moduleId: m.moduleId } } });
    // U: eieren er deaktivert og kan ikke nås.
    const gone = smo();
    const u = await course(gone, [{ type: "MODULE", moduleId: m.moduleId }]);
    await prisma.user.update({ where: { id: await userIdOf(gone) }, data: { activeStatus: false } });
    const [ownerId, thirdId] = [await userIdOf(owner), await userIdOf(third)];

    // KONTROLL: en mindre versjon gir ingen rader.
    const minor = await newVersion(author, m.moduleId);
    const minorPublished = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${minor}/publish-versioned`).set(author).send({ moduleVersion: "minor" });
    expect(minorPublished.status, show(minorPublished.body)).toBe(200);
    expect(await noticesFor(m.moduleId)).toEqual([]);

    const v2 = await newVersion(author, m.moduleId);
    const preview = await request(app).get(`/api/admin/content/modules/${m.moduleId}/module-versions/${v2}/publish-preview-versioned`).set(author);
    expect(preview.status, show(preview.body)).toBe(200);
    expect(preview.body.coursesNotified).toBe(2);

    const published = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${v2}/publish-versioned`).set(author).send({ moduleVersion: "major" });
    expect(published.status, show(published.body)).toBe(200);
    const rows = await noticesFor(m.moduleId);
    // X → eieren, W → den tredje (aldri publisert, men eieren skal vite det). Y (bare forfatteren), Z (arkivert), V (uten lås) og
    // U (eieren kan ikke nås) får ingen.
    expect(pairs(rows)).toEqual([`${x}>${ownerId}`, `${w}>${thirdId}`].sort());
    expect(rows.every((row) => row.versionMajor === 2 && row.status === "waiting")).toBe(true);
    expect(new Set(rows.map((row) => row.courseId)).size, "tallet forfatteren så, er kursene som fikk rader").toBe(preview.body.coursesNotified);
    // Ingen kurs endret (vendingen): alle står fortsatt på 1.
    for (const courseId of [x, y, z, w, u]) expect(await shownOf(courseId, m.moduleId)).toBe(1);
    expect(await prisma.courseModuleRequirement.findUnique({ where: { courseId_moduleId: { courseId: v, moduleId: m.moduleId } } })).toBeNull();

    // Merket i kurslista: eieren ser 1 på X. KONTROLL: den tredje ser X uten merke (forvalter det ikke); Z er arkivert.
    const listed = async (as: Headers) => new Map(((await request(app).get(C).set(as)).body.courses as Array<{ id: string; newerModuleMajors: number }>).map((c) => [c.id, c.newerModuleMajors]));
    const ownerList = await listed(owner);
    expect(ownerList.get(x)).toBe(1);
    expect(ownerList.get(z) ?? 0).toBe(0);
    expect((await listed(third)).get(x) ?? 0).toBe(0);
    // Etter «Ta i bruk» (her satt direkte) er merket borte.
    await prisma.courseModuleRequirement.update({ where: { courseId_moduleId: { courseId: x, moduleId: m.moduleId } }, data: { shownModuleMajor: 2 } });
    expect((await listed(owner)).get(x)).toBe(0);

    // Publisert på nytt med samme hovedversjon (ny mindre): ingen nye rader, ingen dobbel.
    const v21 = await newVersion(author, m.moduleId);
    const again = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${v21}/publish-versioned`).set(author).send({ moduleVersion: "minor" });
    expect(again.status, show(again.body)).toBe(200);
    expect((await noticesFor(m.moduleId)).length).toBe(rows.length);
  });

  it("kursets «Publiser» med svaret hoved: kurset som tar den i bruk, og alle eierne der, er unntatt; de andre kursene får rader", async () => {
    const author = smo();
    const coOwner = smo();
    const other = smo();
    const m = await publishedModule(author);
    const p = await course(author, [{ type: "MODULE", moduleId: m.moduleId }]);
    const q = await course(other, [{ type: "MODULE", moduleId: m.moduleId }]);
    const [coOwnerId, otherId] = [await userIdOf(coOwner), await userIdOf(other)];
    await prisma.contentOwner.create({ data: { contentType: "COURSE", contentId: p, userId: coOwnerId } });
    // Kursbevis i P, så svaret hoved gir hovedversjon.
    const holder = await prisma.user.create({ data: { externalId: `e2210-holder-${RUN}-${seq++}`, email: `e2210.holder.${RUN}.${seq++}@x.test`, name: "Deltaker" }, select: { id: true } });
    await prisma.courseCompletion.create({ data: { userId: holder.id, courseId: p, versionMajor: 1, versionMinor: 0, moduleSnapshotJson: "[]" } });

    const v2 = await newVersion(author, m.moduleId);
    const response = await request(app).post(`${C}/${p}/draft/publish`).set(author)
      .send({ loaded: { expectedRevision: await courseRevision(p) }, versionIds: [v2], version: "major" });
    expect(response.status, show(response.body)).toBe(200);
    expect(await shownOf(p, m.moduleId)).toBe(2);
    expect(await shownOf(q, m.moduleId)).toBe(1);
    expect(pairs(await noticesFor(m.moduleId))).toEqual([`${q}>${otherId}`]);
  });

  it("jobben sender høyst én per 20 min, hopper over det som er utdatert, og behandleren sjekker på nytt rett før sendingen", async () => {
    const author = smo();
    const owner = smo();
    const m = await publishedModule(author);
    const courses: string[] = [];
    for (let i = 0; i < 4; i += 1) courses.push(await course(owner, [{ type: "MODULE", moduleId: m.moduleId }]));
    const v2 = await newVersion(author, m.moduleId);
    expect((await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${v2}/publish-versioned`).set(author).send({ moduleVersion: "major" })).status).toBe(200);
    const created = await noticesFor(m.moduleId);
    expect(created).toHaveLength(4);
    noticeIds.push(...created.map((row) => row.id));

    const t0 = new Date();
    const at = (ms: number) => new Date(t0.getTime() + ms);
    const first = await runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: courses });
    expect(first).toMatchObject({ queued: 1, skipped: 0, waitingForSpacing: true });
    const queuedFirst = (await noticesFor(m.moduleId)).filter((row) => row.status === "queued");
    expect(queuedFirst).toHaveLength(1);
    const events = await prisma.outboxEvent.findMany({ where: { type: OUTBOX_EVENT_TYPES.moduleMajorNotice, payloadJson: { contains: queuedFirst[0].id } } });
    expect(events).toHaveLength(1);

    // Fem minutter etter: avstanden er ikke gått. KONTROLL: rett etter at den er gått, går neste.
    expect(await runModuleMajorNoticeSchedule({ now: at(5 * 60_000), onlyCourseIds: courses })).toMatchObject({ queued: 0, waitingForSpacing: true });
    expect(await runModuleMajorNoticeSchedule({ now: at(MODULE_MAJOR_NOTICE_SPACING_MS - 1), onlyCourseIds: courses })).toMatchObject({ queued: 0 });
    expect(await runModuleMajorNoticeSchedule({ now: at(MODULE_MAJOR_NOTICE_SPACING_MS), onlyCourseIds: courses })).toMatchObject({ queued: 1 });

    // Det tredje kurset arkiveres, og mottakeren er ikke lenger eier av det fjerde: radene hoppes over uten å bruke plassen.
    const [archived, disowned] = (await noticesFor(m.moduleId)).filter((row) => row.status === "waiting");
    await prisma.course.update({ where: { id: archived.courseId }, data: { archivedAt: new Date() } });
    await prisma.contentOwner.deleteMany({ where: { contentType: "COURSE", contentId: disowned.courseId, userId: disowned.userId } });
    expect(await runModuleMajorNoticeSchedule({ now: at(2 * MODULE_MAJOR_NOTICE_SPACING_MS), onlyCourseIds: courses })).toMatchObject({ queued: 0, skipped: 2 });
    expect((await prisma.moduleMajorNotice.findUniqueOrThrow({ where: { id: archived.id } })).reason).toBe("course_archived");
    expect((await prisma.moduleMajorNotice.findUniqueOrThrow({ where: { id: disowned.id } })).reason).toBe("not_owner");

    // Behandleren: den første sendes, med det kurset står på og den nye.
    const [one, two] = (await noticesFor(m.moduleId)).filter((row) => row.status === "queued");
    const send = vi.fn<ModuleMajorNoticeSend>(async () => ({ delivered: true, channel: "log", subject: "", nextStepGuidance: "" }));
    await deliverModuleMajorNotice(one.id, { send });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ noticeId: one.id, courseId: one.courseId, recipientEmail: owner["x-user-email"] });
    expect(send.mock.calls[0][0].modules).toEqual([expect.objectContaining({ moduleId: m.moduleId, versionMajor: 2, shownMajor: 1 })]);
    expect((await prisma.moduleMajorNotice.findUniqueOrThrow({ where: { id: one.id } })).status).toBe("sent");
    // Sendt én gang: et nytt forsøk på samme hendelse sender ikke.
    await deliverModuleMajorNotice(one.id, { send });
    expect(send).toHaveBeenCalledTimes(1);

    // Den andre: kurset har tatt den i bruk mens raden lå i køen. Ingen e-post.
    await prisma.courseModuleRequirement.update({ where: { courseId_moduleId: { courseId: two.courseId, moduleId: m.moduleId } }, data: { shownModuleMajor: 2 } });
    await deliverModuleMajorNotice(two.id, { send });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await prisma.moduleMajorNotice.findUniqueOrThrow({ where: { id: two.id }, select: { status: true, reason: true } })).toEqual({ status: "skipped", reason: "adopted" });

    // Ryddingen: en rad i køen som har mistet hendelsen (en gammel worker under utrullingen) legges tilbake, og en rad som ble
    // avbrutt under sendingen, blir `uncertain` (aldri sendt på nytt). Radene står for en tenkt hovedversjon 9 og 8.
    const later = at(3 * MODULE_MAJOR_NOTICE_SPACING_MS);
    const lost = await prisma.moduleMajorNotice.create({
      data: { courseId: courses[0], moduleId: m.moduleId, versionMajor: 9, userId: one.userId, status: "queued", queuedAt: new Date(later.getTime() - 7 * 3_600_000) },
    });
    const stuck = await prisma.moduleMajorNotice.create({
      data: { courseId: courses[0], moduleId: m.moduleId, versionMajor: 8, userId: one.userId, status: "sending", queuedAt: new Date(later.getTime() - 2 * 3_600_000), updatedAt: new Date(later.getTime() - 3_600_000) },
    });
    noticeIds.push(lost.id, stuck.id);
    expect(await runModuleMajorNoticeSchedule({ now: later, onlyCourseIds: courses })).toMatchObject({ requeued: 1, uncertain: 1 });
    expect((await prisma.moduleMajorNotice.findUniqueOrThrow({ where: { id: stuck.id } })).status).toBe("uncertain");
    // Den mistede er lagt tilbake og så i køen igjen i samme runde, med ny hendelse (avstanden er gått).
    expect(await prisma.moduleMajorNotice.findUniqueOrThrow({ where: { id: lost.id }, select: { status: true, queuedAt: true } })).toEqual({ status: "queued", queuedAt: later });
    expect(await prisma.outboxEvent.count({ where: { type: OUTBOX_EVENT_TYPES.moduleMajorNotice, payloadJson: { contains: lost.id } } })).toBe(1);
  });
});

// QA-porten 2.210.0 (rettinger før prod):
//   1. Én e-post per kurs og eier, ikke per modul: behandleren slår de andre ventende radene for samme kurs og eier sammen med raden
//      den sender. Hver sjekkes for seg; de som blir med, får `skipped`/`bundled` og `bundledIntoId`.
//   2. To runder av jobben samtidig legger høyst én e-post i køen (låsen og avstanden sjekket på nytt under den).
//   3. ACS-struping også etter forsøkene: raden tilbake til `waiting`, ikke `failed`.
describe("2.210.0 QA: én e-post per kurs og eier, samtidige runder og struping", () => {
  const ok = () => vi.fn<ModuleMajorNoticeSend>(async () => ({ delivered: true, channel: "log", subject: "", nextStepGuidance: "" }));
  const rowsIn = async (courseIds: string[]) =>
    prisma.moduleMajorNotice.findMany({
      where: { courseId: { in: courseIds } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, courseId: true, moduleId: true, userId: true, versionMajor: true, status: true, reason: true, bundledIntoId: true, queuedAt: true },
    });
  const remember = async (courseIds: string[]) => noticeIds.push(...(await rowsIn(courseIds)).map((row) => row.id));
  async function publishMajor(as: Headers, moduleId: string) {
    const version = await newVersion(as, moduleId);
    const published = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${version}/publish-versioned`).set(as).send({ moduleVersion: "major" });
    expect(published.status, show(published.body)).toBe(200);
  }
  const queuedIn = async (courseIds: string[]) => (await rowsIn(courseIds)).filter((row) => row.status === "queued");

  it("QA-sonden: kurs P og Q deler to moduler, P publiseres med svaret hoved → eieren av Q får ÉN e-post som nevner begge. KONTROLL: rader for et annet kurs blir ikke med", async () => {
    const author = smo();
    const other = smo();
    const m1 = await publishedModule(author);
    const m2 = await publishedModule(author);
    const both: Item[] = [{ type: "MODULE", moduleId: m1.moduleId }, { type: "MODULE", moduleId: m2.moduleId }];
    const p = await course(author, both);
    const q = await course(other, both);
    // KONTROLL: et tredje kurs med samme eier og samme moduler får sin egen e-post.
    const r = await course(other, both);
    const otherId = await userIdOf(other);
    const holder = await prisma.user.create({ data: { externalId: `e2210-holder-${RUN}-${seq++}`, email: `e2210.holder.${RUN}.${seq++}@x.test`, name: "Deltaker" }, select: { id: true } });
    await prisma.courseCompletion.create({ data: { userId: holder.id, courseId: p, versionMajor: 1, versionMinor: 0, moduleSnapshotJson: "[]" } });

    const v2a = await newVersion(author, m1.moduleId);
    const v2b = await newVersion(author, m2.moduleId);
    const response = await request(app).post(`${C}/${p}/draft/publish`).set(author)
      .send({ loaded: { expectedRevision: await courseRevision(p) }, versionIds: [v2a, v2b], version: "major" });
    expect(response.status, show(response.body)).toBe(200);
    const created = await rowsIn([q, r]);
    await remember([q, r]);
    // To rader per kurs og eier, som QA-sonden fant.
    expect(created.map((row) => `${row.courseId}>${row.userId}>${row.moduleId}`).sort())
      .toEqual([`${q}>${otherId}>${m1.moduleId}`, `${q}>${otherId}>${m2.moduleId}`, `${r}>${otherId}>${m1.moduleId}`, `${r}>${otherId}>${m2.moduleId}`].sort());

    const t0 = new Date();
    expect(await runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: [q, r] })).toMatchObject({ queued: 1, waitingForSpacing: true });
    const [main] = await queuedIn([q, r]);
    const send = ok();
    await deliverModuleMajorNotice(main.id, { send });
    expect(send).toHaveBeenCalledTimes(1);
    const input = send.mock.calls[0][0];
    expect(input.courseId).toBe(main.courseId);
    expect(input.modules.map((module) => module.moduleId).sort()).toEqual([m1.moduleId, m2.moduleId].sort());
    expect(input.modules.every((module) => module.versionMajor === 2 && module.shownMajor === 1)).toBe(true);
    expect(new Set(input.modules.map((module) => module.title)).size, "hver modul med sin tittel").toBe(2);

    const after = await rowsIn([q, r]);
    const partner = after.find((row) => row.courseId === main.courseId && row.id !== main.id)!;
    expect(after.find((row) => row.id === main.id)!.status).toBe("sent");
    expect(partner).toMatchObject({ status: "skipped", reason: "bundled", bundledIntoId: main.id });
    // KONTROLL: det andre kurset er ikke med i e-posten; radene der venter fortsatt, og går som én e-post når avstanden er gått.
    const otherCourse = main.courseId === q ? r : q;
    expect(after.filter((row) => row.courseId === otherCourse).map((row) => row.status)).toEqual(["waiting", "waiting"]);
    expect(await runModuleMajorNoticeSchedule({ now: new Date(t0.getTime() + MODULE_MAJOR_NOTICE_SPACING_MS), onlyCourseIds: [q, r] })).toMatchObject({ queued: 1 });
    const [second] = await queuedIn([q, r]);
    expect(second.courseId).toBe(otherCourse);
    await deliverModuleMajorNotice(second.id, { send });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].modules).toHaveLength(2);
    expect((await rowsIn([q, r])).filter((row) => row.status === "waiting" || row.status === "queued")).toEqual([]);
  });

  it("sjekkene gjelder hver modul i bunten: en tatt i bruk og en med nyere hovedversjon er ikke med; den nyere er med én gang", async () => {
    const author = smo();
    const other = smo();
    const [a, b, c] = [await publishedModule(author), await publishedModule(author), await publishedModule(author)];
    const q = await course(other, [a, b, c].map((m) => ({ type: "MODULE" as const, moduleId: m.moduleId })));
    for (const m of [a, b, c]) await publishMajor(author, m.moduleId);
    // c får enda en hovedversjon: raden for 2 er utdatert, raden for 3 gjelder.
    await publishMajor(author, c.moduleId);
    await remember([q]);
    expect((await rowsIn([q])).map((row) => `${row.moduleId}:${row.versionMajor}`))
      .toEqual([`${a.moduleId}:2`, `${b.moduleId}:2`, `${c.moduleId}:2`, `${c.moduleId}:3`]);

    expect(await runModuleMajorNoticeSchedule({ onlyCourseIds: [q] })).toMatchObject({ queued: 1 });
    const [main] = await queuedIn([q]);
    expect(main.moduleId).toBe(a.moduleId);
    // b tas i bruk mens a ligger i køen.
    await prisma.courseModuleRequirement.update({ where: { courseId_moduleId: { courseId: q, moduleId: b.moduleId } }, data: { shownModuleMajor: 2 } });

    const send = ok();
    await deliverModuleMajorNotice(main.id, { send });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].modules.map((module) => `${module.moduleId}:${module.versionMajor}:${module.shownMajor}`))
      .toEqual([`${a.moduleId}:2:1`, `${c.moduleId}:3:1`]);
    const byKey = new Map((await rowsIn([q])).map((row) => [`${row.moduleId}:${row.versionMajor}`, row]));
    expect(byKey.get(`${b.moduleId}:2`)).toMatchObject({ status: "skipped", reason: "adopted", bundledIntoId: null });
    expect(byKey.get(`${c.moduleId}:2`)).toMatchObject({ status: "skipped", reason: "newer_version", bundledIntoId: null });
    expect(byKey.get(`${c.moduleId}:3`)).toMatchObject({ status: "skipped", reason: "bundled", bundledIntoId: main.id });
  });

  it("alle modulene i bunten er tatt i bruk: ingen e-post, og de andre radene hoppes over av jobben. KONTROLL: tatt i bruk bare for den som sendes, gir e-post om de andre ved neste runde", async () => {
    const author = smo();
    const other = smo();
    const [a, b] = [await publishedModule(author), await publishedModule(author)];
    const items = [a, b].map((m) => ({ type: "MODULE" as const, moduleId: m.moduleId }));
    const q = await course(other, items);
    const control = await course(other, items);
    for (const m of [a, b]) await publishMajor(author, m.moduleId);
    await remember([q, control]);

    const t0 = new Date();
    expect(await runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: [q] })).toMatchObject({ queued: 1 });
    const [main] = await queuedIn([q]);
    for (const m of [a, b]) {
      await prisma.courseModuleRequirement.update({ where: { courseId_moduleId: { courseId: q, moduleId: m.moduleId } }, data: { shownModuleMajor: 2 } });
    }
    const send = ok();
    await deliverModuleMajorNotice(main.id, { send });
    expect(send).not.toHaveBeenCalled();
    expect((await rowsIn([q])).map((row) => [row.status, row.reason])).toEqual([["skipped", "adopted"], ["waiting", null]]);
    expect(await runModuleMajorNoticeSchedule({ now: new Date(t0.getTime() + MODULE_MAJOR_NOTICE_SPACING_MS), onlyCourseIds: [q] })).toMatchObject({ queued: 0, skipped: 1 });

    // KONTROLL: bare modulen i raden som sendes, er tatt i bruk. Ingen e-post nå; den andre venter og går i neste runde.
    expect(await runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: [control] })).toMatchObject({ queued: 1 });
    const [controlMain] = await queuedIn([control]);
    await prisma.courseModuleRequirement.update({ where: { courseId_moduleId: { courseId: control, moduleId: controlMain.moduleId } }, data: { shownModuleMajor: 2 } });
    await deliverModuleMajorNotice(controlMain.id, { send });
    expect(send).not.toHaveBeenCalled();
    expect(await runModuleMajorNoticeSchedule({ now: new Date(t0.getTime() + MODULE_MAJOR_NOTICE_SPACING_MS), onlyCourseIds: [control] })).toMatchObject({ queued: 1, skipped: 0 });
    const [rest] = await queuedIn([control]);
    await deliverModuleMajorNotice(rest.id, { send });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].modules.map((module) => module.moduleId)).toEqual([rest.moduleId]);
  });

  it("e-posten går ikke: de sammenslåtte radene venter igjen. Struping etter forsøkene → `waiting` (ikke `failed`), og jobben tar den når avstanden er gått. KONTROLL: en sikker feil på siste forsøk er `failed`", async () => {
    const author = smo();
    const other = smo();
    const [a, b] = [await publishedModule(author), await publishedModule(author)];
    const items = [a, b].map((m) => ({ type: "MODULE" as const, moduleId: m.moduleId }));
    const q = await course(other, items);
    const control = await course(other, items);
    for (const m of [a, b]) await publishMajor(author, m.moduleId);
    await remember([q, control]);

    const t0 = new Date();
    expect(await runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: [q] })).toMatchObject({ queued: 1 });
    const [main] = await queuedIn([q]);
    const throttled = vi.fn<ModuleMajorNoticeSend>(async () => ({
      delivered: false, channel: "acs_email", subject: "", nextStepGuidance: "", failureReason: "429 TooManyRequests: Please try again after 60 seconds.", throttled: true,
    }));
    await deliverModuleMajorNotice(main.id, { send: throttled, lastAttempt: true });
    expect(throttled).toHaveBeenCalledTimes(1);
    expect(throttled.mock.calls[0][0].modules, "bunten var med i forsøket").toHaveLength(2);
    const rows = await rowsIn([q]);
    expect(rows.find((row) => row.id === main.id)).toMatchObject({ status: "waiting", reason: "throttled", queuedAt: t0 });
    expect(rows.find((row) => row.id !== main.id)).toMatchObject({ status: "waiting", reason: null, bundledIntoId: null });
    // Avstanden regnes fra forsøket: ikke igjen før den er gått, så sendes begge i én e-post.
    expect(await runModuleMajorNoticeSchedule({ now: new Date(t0.getTime() + 5 * 60_000), onlyCourseIds: [q] })).toMatchObject({ queued: 0, waitingForSpacing: true });
    expect(await runModuleMajorNoticeSchedule({ now: new Date(t0.getTime() + MODULE_MAJOR_NOTICE_SPACING_MS), onlyCourseIds: [q] })).toMatchObject({ queued: 1 });
    const [again] = await queuedIn([q]);
    const send = ok();
    await deliverModuleMajorNotice(again.id, { send });
    expect(send.mock.calls[0][0].modules).toHaveLength(2);
    expect((await rowsIn([q])).map((row) => row.status).sort()).toEqual(["sent", "skipped"]);

    // KONTROLL: en sikker feil (ikke struping) på siste forsøk er `failed`, som i 4b, og bunten slippes.
    expect(await runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: [control] })).toMatchObject({ queued: 1 });
    const [controlMain] = await queuedIn([control]);
    const rejected = vi.fn<ModuleMajorNoticeSend>(async () => ({ delivered: false, channel: "acs_email", subject: "", nextStepGuidance: "", failureReason: "400 InvalidRecipient" }));
    await expect(deliverModuleMajorNotice(controlMain.id, { send: rejected, lastAttempt: true })).rejects.toThrow(/not delivered/);
    const controlRows = await rowsIn([control]);
    expect(controlRows.find((row) => row.id === controlMain.id)).toMatchObject({ status: "failed", reason: "400 InvalidRecipient" });
    expect(controlRows.find((row) => row.id !== controlMain.id)).toMatchObject({ status: "waiting", reason: null, bundledIntoId: null });
  });

  it("to runder samtidig legger høyst én e-post i køen: en runde som så plassen ledig før den andre tok den, legger ingenting inn", async () => {
    const author = smo();
    const other = smo();
    const m = await publishedModule(author);
    const courses: string[] = [];
    for (let i = 0; i < 3; i += 1) courses.push(await course(other, [{ type: "MODULE", moduleId: m.moduleId }]));
    const parallel: string[] = [];
    for (let i = 0; i < 3; i += 1) parallel.push(await course(other, [{ type: "MODULE", moduleId: m.moduleId }]));
    await publishMajor(author, m.moduleId);
    await remember([...courses, ...parallel]);

    const t0 = new Date();
    expect(await runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: courses })).toMatchObject({ queued: 1 });
    // Runde B leste avstanden før runde A la sin i køen (her: første sjekk svarer som om ingenting var lagt i køen).
    // Spionen sender videre til den ekte etterpå (ingen mockRestore på en Prisma-modell: den fjerner funksjonen for neste kall).
    const delegate = prisma.moduleMajorNotice;
    const realAggregate = delegate.aggregate;
    vi.spyOn(delegate, "aggregate")
      .mockImplementation(((args: unknown) => realAggregate.call(delegate, args as never)) as never)
      .mockResolvedValueOnce({ _max: { queuedAt: null } } as never);
    expect(await runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: courses })).toMatchObject({ queued: 0, waitingForSpacing: true });
    expect(await queuedIn(courses)).toHaveLength(1);

    // To runder på en gang, som to workere: til sammen én.
    const [first, second] = await Promise.all([
      runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: parallel }),
      runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: parallel }),
    ]);
    expect(first.queued + second.queued).toBe(1);
    const [only] = await queuedIn(parallel);
    expect(await queuedIn(parallel)).toHaveLength(1);
    expect(await prisma.outboxEvent.count({ where: { type: OUTBOX_EVENT_TYPES.moduleMajorNotice, payloadJson: { contains: only.id } } })).toBe(1);
  });

  it("låsen: en runde som kommer mens en annen holder køplassen, venter og ser plassen brukt etterpå. KONTROLL: før den andre er ferdig, er ingenting lagt i køen", async () => {
    const author = smo();
    const other = smo();
    const m = await publishedModule(author);
    const blocked: string[] = [];
    for (let i = 0; i < 2; i += 1) blocked.push(await course(other, [{ type: "MODULE", moduleId: m.moduleId }]));
    await publishMajor(author, m.moduleId);
    await remember(blocked);
    const [first, last] = await rowsIn(blocked);

    const t0 = new Date();
    let roundB: Promise<Awaited<ReturnType<typeof runModuleMajorNoticeSchedule>>> | undefined;
    // Runde A holder låsen og bruker plassen (her: den nyeste raden), men er ikke ferdig. Runde B ser plassen ledig (A er ikke
    // ferdig), og prøver den eldste raden.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${MODULE_MAJOR_NOTICE_QUEUE_LOCK_KEY}::bigint)`;
      await tx.moduleMajorNotice.update({ where: { id: last.id }, data: { status: "queued", queuedAt: t0 } });
      roundB = runModuleMajorNoticeSchedule({ now: t0, onlyCourseIds: blocked });
      await new Promise((resolve) => setTimeout(resolve, 500));
      // KONTROLL: B venter på låsen; den eldste raden står urørt.
      expect((await prisma.moduleMajorNotice.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("waiting");
    });
    expect(await roundB).toMatchObject({ queued: 0, waitingForSpacing: true });
    expect((await prisma.moduleMajorNotice.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("waiting");
  });
});
