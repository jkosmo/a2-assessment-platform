import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import { SENDS_TO_A_PERSON } from "../src/modules/outbox/outboxService.js";
import { withRevision } from "./support/courseRevision.js";

// 2.210.0: #1140 skive 3c (doc/design/PLAN_1140_E3.md, punkt 5) og regelendringen for «Publiser kurs» (produkteier 2026-12-07).
//   A. «Publiser kurs» (kaskaden) følger samme regel som kursets «Publiser» for andres innhold: en kollegas upubliserte modul stopper
//      en fagansvarlig (`item_not_owned` i forhåndsvisningen, `422 course_publish_blocked_by_items` om noen sender likevel); en
//      kollegas upubliserte seksjon publiseres ikke og stopper ikke (`staysHidden`). En administrator tar alt med, som før.
//   B. En ny hovedversjon av en modul gir merket i kurslista (antall moduler kurset ligger bak på) og på modulraden i kursbyggeren.
//      #1204: den gir ingen e-post til kurseierne og ingen rad, og forhåndsvisningen på modulsida lover ingen.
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
afterAll(async () => {
  await prisma.$disconnect();
});

type Headers = Record<string, string>;
type Item = { type: "MODULE"; moduleId: string } | { type: "SECTION"; sectionId: string };
const C = "/api/admin/content/courses";
const show = (body: unknown) => JSON.stringify(body).slice(0, 600);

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

describe("2.210.0 B: en ny hovedversjon gir merket hos kursene som ligger bak; #1204: ingen e-post til eierne", () => {
  it("modulsida: merket i kurslista og på modulraden, ingen rad i ModuleMajorNotice, ingen e-post i utboksen, og ikke noe tall på hvem som får beskjed", async () => {
    const author = smo();
    const owner = smo();
    const third = smo();
    const m = await publishedModule(author);
    // X og W har en annen eier enn den som publiserer: til 2.226.0 fikk de hver sin rad og e-post.
    const x = await course(owner, [{ type: "MODULE", moduleId: m.moduleId }]);
    const y = await course(author, [{ type: "MODULE", moduleId: m.moduleId }]);
    const z = await course(owner, [{ type: "MODULE", moduleId: m.moduleId }]);
    const w = await course(third, [{ type: "MODULE", moduleId: m.moduleId }], { publish: false });
    await prisma.course.update({ where: { id: z }, data: { archivedAt: new Date() } });

    const v2 = await newVersion(author, m.moduleId);
    const preview = await request(app).get(`/api/admin/content/modules/${m.moduleId}/module-versions/${v2}/publish-preview-versioned`).set(author);
    expect(preview.status, show(preview.body)).toBe(200);
    // KONTROLL: tallene dialogen fortsatt bruker, er der.
    expect(preview.body).toMatchObject({ coursesWithModule: 4, coursesOnLine: 4 });
    expect(preview.body).not.toHaveProperty("coursesNotified");

    const published = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${v2}/publish-versioned`).set(author).send({ moduleVersion: "major" });
    expect(published.status, show(published.body)).toBe(200);
    expect(published.body.moduleVersion).toMatchObject({ versionMajor: 2, versionMinor: 0 });
    // Ingen kurs endret (vendingen): alle står fortsatt på 1.
    for (const courseId of [x, y, z, w]) expect(await shownOf(courseId, m.moduleId)).toBe(1);

    expect(await prisma.moduleMajorNotice.count({ where: { moduleId: m.moduleId } })).toBe(0);
    const events = await prisma.outboxEvent.findMany({
      where: { type: { in: [...SENDS_TO_A_PERSON] }, OR: [m.moduleId, x, y, z, w].map((id) => ({ payloadJson: { contains: id } })) },
      select: { type: true },
    });
    expect(events).toEqual([]);

    // Merket i kurslista: eieren ser 1 på X, og den tredje på W. KONTROLL: den tredje ser X uten merke (forvalter det ikke); Z er arkivert.
    const listed = async (as: Headers) => new Map(((await request(app).get(C).set(as)).body.courses as Array<{ id: string; newerModuleMajors: number }>).map((c) => [c.id, c.newerModuleMajors]));
    const ownerList = await listed(owner);
    expect(ownerList.get(x)).toBe(1);
    expect(ownerList.get(z) ?? 0).toBe(0);
    const thirdList = await listed(third);
    expect(thirdList.get(w)).toBe(1);
    expect(thirdList.get(x) ?? 0).toBe(0);
    // Modulraden i kursbyggeren: kurset står på 1, og 2 finnes.
    const rowIn = async (courseId: string, as: Headers) => {
      const response = await request(app).get(`${C}/${courseId}/items`).set(as);
      expect(response.status, show(response.body)).toBe(200);
      return (response.body.items as Array<{ moduleId: string | null; shownMajor?: number | null; newestMajor?: number | null }>).find((item) => item.moduleId === m.moduleId);
    };
    expect(await rowIn(x, owner)).toMatchObject({ shownMajor: 1, newestMajor: 2 });
    // Etter «Ta i bruk» (her satt direkte) er merket borte.
    await prisma.courseModuleRequirement.update({ where: { courseId_moduleId: { courseId: x, moduleId: m.moduleId } }, data: { shownModuleMajor: 2 } });
    expect((await listed(owner)).get(x)).toBe(0);
    expect(await rowIn(x, owner)).toMatchObject({ shownMajor: 2, newestMajor: 2 });
  });
});
