import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import { courseRevision, withRevision } from "./support/courseRevision.js";

// 2.209.0, oppfølging av #1140 etappe 3b (doc/design/PLAN_1140_E3.md, punkt 4), og produkteiers avgjørelse 2026-12-07: «er ikke de
// underliggende elementene ferdig så bør ikke et kurs kunne publiseres, det må eventuelt være et valg om at underliggende element
// publiseres samtidig».
//   - En ny modul forfatteren eier og som aldri er publisert, publiseres (1.0) med kursets «Publiser» når den står i settet dialogen
//     viste (`versionIds`). Utkastet merker den (`publishesWithCourse`).
//   - Andres upubliserte modul stopper som før (`400 course_draft_item_unusable`). En administrator eier alt, og tar den med.
//   - En ny modul som ikke er ferdig, stopper hele publiseringen (`422 course_pending_blocked`, med det som mangler). Utkastet merker
//     den (`notReady`).
//   - Kursdetaljen og utkastet sier hvor mange ANDRE kurs de nye versjonene når som mindre versjon (`newVersions.otherCourses`), og
//     tallet er kursene som faktisk får en versjon.
// Testene går gjennom rutene (supertest), som kursbyggeren.

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const T = (text: string) => ({ "en-GB": text, nb: text, nn: text });
const L = (text: string) => JSON.stringify(T(text));
let adminCalls = 0;
function admin() {
  const n = Math.floor(adminCalls++ / 80);
  return { "x-user-id": `e2209-admin-${RUN}-${n}`, "x-user-email": `e2209.admin.${RUN}.${n}@x.test`, "x-user-name": "Admin", "x-user-roles": "ADMINISTRATOR", "x-locale": "nb" };
}
let seq = 0;
const tag = (name: string) => `2209 ${name} ${RUN}-${seq++}`;
function smo() {
  const suffix = `${RUN}-${seq++}`;
  return { "x-user-id": `e2209-smo-${suffix}`, "x-user-email": `e2209.smo.${suffix}@x.test`, "x-user-name": "Fagansvarlig", "x-user-roles": "SUBJECT_MATTER_OWNER", "x-locale": "nb" };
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
const show = (body: unknown) => JSON.stringify(body).slice(0, 500);

/** En modul med én versjon, ikke publisert. `title` kan mangle språk: da er den ikke ferdig til å publiseres. */
async function unpublishedModule(as: Headers, title: Record<string, string> = T(tag("ny modul"))) {
  const created = await request(app).post("/api/admin/content/modules").set(as).send({ title, certificationLevel: "basic" });
  expect(created.status, show(created.body)).toBe(201);
  const moduleId = created.body.module.id as string;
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
  return { moduleId, v1: version.body.moduleVersion.id as string };
}

async function publishedModule(as: Headers) {
  const m = await unpublishedModule(as);
  const published = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${m.v1}/publish`).set(as).send({});
  expect(published.status, show(published.body)).toBe(200);
  return m;
}

/** Et publisert kurs med `items`, laget og publisert av `as` (som da eier det). */
async function publishedCourse(as: Headers, items: Item[]) {
  const created = await request(app).post(C).set(as).send({ title: T(tag("kurs")), certificationLevel: "basic", sortOrder: 2, enrollmentPolicy: "OPEN" });
  expect(created.status, show(created.body)).toBe(201);
  const courseId = created.body.course.id as string;
  const set = await request(app).put(`${C}/${courseId}/items`).set(as).send(await withRevision(courseId, { items, version: "minor" }));
  expect(set.status, show(set.body)).toBe(204);
  const published = await request(app).post(`${C}/${courseId}/publish`).set(as);
  expect(published.status, show(published.body)).toBe(200);
  return courseId;
}

/** En publisert seksjon (v1), laget direkte. */
async function section() {
  const row = await prisma.courseSection.create({ data: { title: L(tag("seksjon")) }, select: { id: true } });
  const v1 = await prisma.courseSectionVersion.create({ data: { sectionId: row.id, versionNo: 1, bodyMarkdown: L("v1"), publishedAt: new Date() }, select: { id: true } });
  await prisma.courseSection.update({ where: { id: row.id }, data: { activeVersionId: v1.id } });
  return row.id;
}

type DraftItem = { moduleId: string | null; sectionId: string | null; unpublished: boolean; publishesWithCourse: boolean; notReady: boolean };
type NewVersions = {
  items: Array<{ type: string; id: string; versionId: string; isNew: boolean; publishable: boolean; blockers: Array<{ code: string }> }>;
  leftOut: Array<{ id: string; reason: string }>;
  publishable: boolean;
  otherCourses: number;
};
type DraftView = { id: string; revision: number; items: DraftItem[]; newVersions: NewVersions | null };

async function saveFirstDraft(as: Headers, courseId: string, items: Item[]) {
  const response = await request(app).put(`${C}/${courseId}/draft`).set(as).send({ loaded: { expectedRevision: await courseRevision(courseId) }, items });
  expect(response.status, show(response.body)).toBe(200);
  return response.body.draft as DraftView;
}
async function draftOf(as: Headers, courseId: string) {
  const response = await request(app).get(`${C}/${courseId}/draft`).set(as);
  expect(response.status, show(response.body)).toBe(200);
  return response.body.draft as DraftView;
}
const loadedOf = (draft: DraftView) => ({ draftId: draft.id, revision: draft.revision });
const versionIdsOf = (newVersions: NewVersions | null) => (newVersions?.items ?? []).map((item) => item.versionId);
const publish = (as: Headers, courseId: string, body: Record<string, unknown>) => request(app).post(`${C}/${courseId}/draft/publish`).set(as).send(body);
const itemOf = (draft: DraftView, moduleId: string) => draft.items.find((item) => item.moduleId === moduleId)!;

const versionOf = async (courseId: string) => {
  const row = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } });
  return `${row.versionMajor}.${row.versionMinor}`;
};
const numberOf = async (moduleVersionId: string) => {
  const row = await prisma.moduleVersion.findUniqueOrThrow({ where: { id: moduleVersionId }, select: { versionMajor: true, versionMinor: true } });
  return row.versionMajor === null ? null : `${row.versionMajor}.${row.versionMinor}`;
};
const activeModule = async (moduleId: string) => (await prisma.module.findUniqueOrThrow({ where: { id: moduleId }, select: { activeVersionId: true } })).activeVersionId;
const liveItems = async (courseId: string) =>
  (await prisma.courseItem.findMany({ where: { courseId }, orderBy: { sortOrder: "asc" }, select: { moduleId: true, sectionId: true } })).map((row) => row.moduleId ?? row.sectionId);
const draftExists = async (courseId: string) => (await prisma.courseDraft.count({ where: { courseId } })) > 0;

describe("2.209.0: en ny modul går ut med kursets «Publiser» (planen, punkt 4)", () => {
  it("forfatterens egen nye modul: utkastet sier at den går ut, og «Publiser» publiserer den som 1.0 med kurset. KONTROLL: uten settet (gammel fane) stopper den som før", async () => {
    const author = smo();
    const old = await publishedModule(author);
    const courseId = await publishedCourse(author, [{ type: "MODULE", moduleId: old.moduleId }]);
    const fresh = await unpublishedModule(author);
    const saved = await saveFirstDraft(author, courseId, [{ type: "MODULE", moduleId: old.moduleId }, { type: "MODULE", moduleId: fresh.moduleId }]);

    expect(itemOf(saved, fresh.moduleId)).toMatchObject({ unpublished: true, publishesWithCourse: true, notReady: false });
    expect(itemOf(saved, old.moduleId)).toMatchObject({ unpublished: false, publishesWithCourse: false, notReady: false });
    expect(saved.newVersions?.items).toEqual([expect.objectContaining({ type: "MODULE", id: fresh.moduleId, versionId: fresh.v1, isNew: true, publishable: true })]);

    // KONTROLL: en fane uten `versionIds` har ikke bekreftet noe sett. Da stopper modulen, som før 2.209.0, og ingenting er publisert.
    const before = await versionOf(courseId);
    const refused = await publish(author, courseId, { loaded: loadedOf(saved) });
    expect(refused.status, show(refused.body)).toBe(400);
    expect(refused.body.error).toBe("course_draft_item_unusable");
    expect(refused.body.details.items).toEqual([expect.objectContaining({ type: "MODULE", id: fresh.moduleId, reason: "unpublished" })]);
    expect(await activeModule(fresh.moduleId)).toBeNull();
    expect(await liveItems(courseId)).toEqual([old.moduleId]);
    expect(await versionOf(courseId)).toBe(before);

    const published = await publish(author, courseId, { loaded: loadedOf(saved), versionIds: versionIdsOf(saved.newVersions) });
    expect(published.status, show(published.body)).toBe(200);
    expect(published.body.publishedItems).toEqual([{ type: "MODULE", id: fresh.moduleId }]);
    expect(await activeModule(fresh.moduleId)).toBe(fresh.v1);
    expect(await numberOf(fresh.v1)).toBe("1.0");
    expect(await liveItems(courseId)).toEqual([old.moduleId, fresh.moduleId]);
    // Kurset står på modulens linje (kravraden kom med lista).
    expect(await prisma.courseModuleRequirement.findUniqueOrThrow({ where: { courseId_moduleId: { courseId, moduleId: fresh.moduleId } }, select: { minModuleMajor: true, shownModuleMajor: true } }))
      .toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    // Ingen har kursbevis: en mindre versjon, uten spørsmål.
    expect(await versionOf(courseId)).toBe("1.1");
    expect(await draftExists(courseId)).toBe(false);
  });

  it("andres nye modul stopper som før, med navnet. KONTROLL: en administrator eier alt, og tar den med", async () => {
    const author = smo();
    const other = smo();
    const old = await publishedModule(author);
    const courseId = await publishedCourse(author, [{ type: "MODULE", moduleId: old.moduleId }]);
    const theirs = await unpublishedModule(other);
    const saved = await saveFirstDraft(author, courseId, [{ type: "MODULE", moduleId: old.moduleId }, { type: "MODULE", moduleId: theirs.moduleId }]);

    expect(itemOf(saved, theirs.moduleId)).toMatchObject({ unpublished: true, publishesWithCourse: false, notReady: false });
    expect(saved.newVersions?.items).toEqual([]);
    expect(saved.newVersions?.leftOut).toEqual([expect.objectContaining({ id: theirs.moduleId, reason: "not_owned" })]);

    const refused = await publish(author, courseId, { loaded: loadedOf(saved), versionIds: [] });
    expect(refused.status, show(refused.body)).toBe(400);
    expect(refused.body.error).toBe("course_draft_item_unusable");
    expect(refused.body.details.items).toEqual([expect.objectContaining({ type: "MODULE", id: theirs.moduleId, reason: "unpublished" })]);
    expect(await activeModule(theirs.moduleId)).toBeNull();
    expect(await liveItems(courseId)).toEqual([old.moduleId]);
    expect(await draftExists(courseId)).toBe(true);

    // KONTROLL: en administrator ser den i settet, og «Publiser» tar den med (produkteier 2026-12-07: ingen endring for administratorer).
    const asAdmin = await draftOf(admin(), courseId);
    expect(itemOf(asAdmin, theirs.moduleId)).toMatchObject({ publishesWithCourse: true, notReady: false });
    const published = await publish(admin(), courseId, { loaded: loadedOf(asAdmin), versionIds: versionIdsOf(asAdmin.newVersions) });
    expect(published.status, show(published.body)).toBe(200);
    expect(await activeModule(theirs.moduleId)).toBe(theirs.v1);
    expect(await numberOf(theirs.v1)).toBe("1.0");
    expect(await liveItems(courseId)).toEqual([old.moduleId, theirs.moduleId]);
  });

  it("en ny modul som ikke er ferdig: utkastet merker den, og «Publiser» stopper med det som mangler (422). Ingenting er publisert", async () => {
    const author = smo();
    const old = await publishedModule(author);
    const courseId = await publishedCourse(author, [{ type: "MODULE", moduleId: old.moduleId }]);
    // Bare bokmål: porten for modulen (samme som modulsida og kaskaden) sier at oversettelsen mangler.
    const unfinished = await unpublishedModule(author, { nb: tag("bare bokmål") });
    const saved = await saveFirstDraft(author, courseId, [{ type: "MODULE", moduleId: old.moduleId }, { type: "MODULE", moduleId: unfinished.moduleId }]);

    expect(itemOf(saved, unfinished.moduleId)).toMatchObject({ unpublished: true, publishesWithCourse: true, notReady: true });
    expect(saved.newVersions?.publishable).toBe(false);
    const listed = saved.newVersions!.items.find((item) => item.id === unfinished.moduleId)!;
    expect(listed.publishable).toBe(false);
    expect(listed.blockers.map((blocker) => blocker.code)).toContain("translation_incomplete");

    const before = await versionOf(courseId);
    const blocked = await publish(author, courseId, { loaded: loadedOf(saved), versionIds: versionIdsOf(saved.newVersions) });
    expect(blocked.status, show(blocked.body)).toBe(422);
    expect(blocked.body.error).toBe("course_pending_blocked");
    const reported = (blocked.body.details.items as NewVersions["items"]).find((item) => item.id === unfinished.moduleId)!;
    expect(reported).toMatchObject({ publishable: false });
    expect(reported.blockers.map((blocker) => blocker.code)).toContain("translation_incomplete");
    expect(await activeModule(unfinished.moduleId)).toBeNull();
    expect(await liveItems(courseId)).toEqual([old.moduleId]);
    expect(await versionOf(courseId)).toBe(before);
    expect(await draftExists(courseId)).toBe(true);
  });
});

describe("2.209.0: dialogen sier hvor mange andre kurs de nye versjonene når (QA-porten 2026-12-05, funn 3)", () => {
  it("en seksjon i kurs B og en modul i kurs C: `otherCourses` er 2, og etter «Publiser» (mindre) har B og C fått en versjon. KONTROLL: et kurs uten delt innhold gir 0", async () => {
    const a = admin();
    const shared = await section();
    const m = await publishedModule(a);
    const own = await publishedModule(a);
    const courseA = await publishedCourse(a, [{ type: "MODULE", moduleId: m.moduleId }, { type: "SECTION", sectionId: shared }]);
    const courseB = await publishedCourse(a, [{ type: "MODULE", moduleId: own.moduleId }, { type: "SECTION", sectionId: shared }]);
    const courseC = await publishedCourse(a, [{ type: "MODULE", moduleId: m.moduleId }]);
    const untouched = await publishedCourse(a, [{ type: "MODULE", moduleId: own.moduleId }]);

    // De nye versjonene, lagt klar etter at kursene er publisert.
    await prisma.courseSectionVersion.create({ data: { sectionId: shared, versionNo: 2, bodyMarkdown: L("v2 — justert") } });
    const set = await request(app).post(`/api/admin/content/modules/${m.moduleId}/mcq-set-versions`).set(a).send({
      title: T("Sett 2"),
      questions: [{ stem: T("Hva er riktig nå?"), options: [T("Riktig"), T("Galt")], correctAnswer: T("Riktig"), rationale: T("Fordi.") }],
    });
    expect(set.status, show(set.body)).toBe(201);
    const v2 = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions`).set(a).send({
      assessmentMode: "MCQ_ONLY",
      mcqSetVersionId: set.body.mcqSetVersion.id,
      assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
    });
    expect(v2.status, show(v2.body)).toBe(201);

    const detail = await request(app).get(`${C}/${courseA}`).set(a);
    expect(detail.status, show(detail.body)).toBe(200);
    const newVersions = detail.body.course.newVersions as NewVersions;
    expect(newVersions.items).toHaveLength(2);
    expect(newVersions.otherCourses).toBe(2);

    // KONTROLL: et kurs uten nye versjoner i delt innhold.
    const quiet = await request(app).get(`${C}/${untouched}`).set(a);
    expect(quiet.body.course.newVersions).toMatchObject({ items: [], otherCourses: 0 });

    const [fromB, fromC, fromUntouched] = [await versionOf(courseB), await versionOf(courseC), await versionOf(untouched)];
    const published = await publish(a, courseA, { loaded: { expectedRevision: await courseRevision(courseA) }, versionIds: versionIdsOf(newVersions) });
    expect(published.status, show(published.body)).toBe(200);
    expect([fromB, fromC]).toEqual(["1.0", "1.0"]);
    // Tallet dialogen viste, er kursene som fikk en versjon.
    expect([await versionOf(courseB), await versionOf(courseC), await versionOf(untouched)]).toEqual(["1.1", "1.1", fromUntouched]);
  });
});
