import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import { courseRevision, withRevision } from "./support/courseRevision.js";

// #1140 etappe 3b (doc/design/PLAN_1140_E3.md, punkt 3 og 4): «Ta i bruk» og kursets ene «Publiser».
//   - «Ta i bruk»: et kurs går over til en nyere hovedversjon av en modul. Bare opp, og ikke høyere enn den nyeste publiserte, fra
//     alle tre veier inn (PUT /content, PUT /draft, PUT /items). Det er endret innhold: versjonsspørsmålet stilles. Mindre lar kravet
//     stå; hoved hever kravet bare for modulene som ble tatt i bruk. «Avbryt» (lista uten `shownMajor`) angrer.
//   - «Publiser»: utkastet og forfatterens nye versjoner går ut i én transaksjon, med én økning. Øyeblikksbildet er fra før noe er
//     skrevet. Settet kommer fra utkastets liste, og en modul kurset står på en eldre linje av, tas ikke med før den tas i bruk.
// Det deltakerne ser i et kurs, endres bare når noen publiserer kurset: utkastet endrer ingenting før det.
// Testene går gjennom rutene (supertest), som kursbyggeren. Seksjonsversjoner og kursbevis lages direkte (fiksturer).
// «Bare tittel eller beskrivelse endret gir mindre» står i test/m2-module-pass-per-course-934-5a3.test.ts (#1177 skive 3).

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const T = (text: string) => ({ "en-GB": text, nb: text, nn: text });
const L = (text: string) => JSON.stringify(T(text));
let adminCalls = 0;
function admin() {
  const n = Math.floor(adminCalls++ / 80);
  return { "x-user-id": `e3b-admin-${RUN}-${n}`, "x-user-email": `e3b.admin.${RUN}.${n}@x.test`, "x-user-name": "Admin", "x-user-roles": "ADMINISTRATOR", "x-locale": "nb" };
}
let seq = 0;
const tag = (name: string) => `1140e3b ${name} ${RUN}-${seq++}`;

beforeEach(async () => {
  for (const ip of ["::ffff:127.0.0.1", "127.0.0.1", "::1"]) preBodyApiLimiter.resetKey(ip);
});
afterAll(async () => {
  await prisma.$disconnect();
});

type Headers = Record<string, string>;
type Item = { type: "MODULE"; moduleId: string; shownMajor?: number } | { type: "SECTION"; sectionId: string };
const C = "/api/admin/content/courses";
const show = (body: unknown) => JSON.stringify(body).slice(0, 400);

async function learner() {
  const suffix = `${RUN}-${seq++}`;
  const headers = { "x-user-id": `e3b-p-${suffix}`, "x-user-email": `e3b.p.${suffix}@x.test`, "x-user-name": "Deltaker", "x-user-roles": "PARTICIPANT", "x-locale": "nb" };
  const user = await prisma.user.create({ data: { externalId: headers["x-user-id"], email: headers["x-user-email"], name: "Deltaker" }, select: { id: true } });
  return { headers, userId: user.id };
}

async function newVersion(moduleId: string) {
  const set = await request(app).post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`).set(admin()).send({
    title: T("Sett"),
    questions: [{ stem: T("Hva er riktig?"), options: [T("Riktig"), T("Galt")], correctAnswer: T("Riktig"), rationale: T("Fordi.") }],
  });
  expect(set.status, show(set.body)).toBe(201);
  const version = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions`).set(admin()).send({
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: set.body.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(version.status, show(version.body)).toBe(201);
  return version.body.moduleVersion.id as string;
}

async function publishedModule() {
  const created = await request(app).post("/api/admin/content/modules").set(admin()).send({ title: T(tag("modul")), certificationLevel: "basic" });
  expect(created.status, show(created.body)).toBe(201);
  const moduleId = created.body.module.id as string;
  const v1 = await newVersion(moduleId);
  const published = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${v1}/publish`).set(admin()).send({});
  expect(published.status, show(published.body)).toBe(200);
  return { moduleId, v1 };
}

/** Modulens neste hovedversjon fra modulsida. Den endrer ingen kurs (3a): kursene blir stående på den eldre linja. */
async function publishModuleMajor(moduleId: string) {
  const v = await newVersion(moduleId);
  const response = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${v}/publish-versioned`).set(admin()).send({ moduleVersion: "major" });
  expect(response.status, show(response.body)).toBe(200);
  return v;
}

/** En publisert seksjon (v1), laget direkte. */
async function section() {
  const row = await prisma.courseSection.create({ data: { title: L(tag("seksjon")) }, select: { id: true } });
  const v1 = await prisma.courseSectionVersion.create({ data: { sectionId: row.id, versionNo: 1, bodyMarkdown: L("v1"), publishedAt: new Date() }, select: { id: true } });
  await prisma.courseSection.update({ where: { id: row.id }, data: { activeVersionId: v1.id } });
  return { sectionId: row.id, v1: v1.id };
}

/**
 * En nyere versjon (v2) lagt klar, etter at kurset er publisert. (Lagt klar før, ville «Publiser kurs» spurt om å ta den med: kaskaden
 * har samme regel for nye versjoner fra 3b.)
 */
async function pendingSectionVersion(sectionId: string) {
  return (await prisma.courseSectionVersion.create({ data: { sectionId, versionNo: 2, bodyMarkdown: L("v2 — justert") }, select: { id: true } })).id;
}

async function newCourse(items: Item[], options: { publish?: boolean } = {}) {
  const created = await request(app).post(C).set(admin()).send({ title: T(tag("kurs")), certificationLevel: "basic", sortOrder: 2, enrollmentPolicy: "OPEN" });
  expect(created.status, show(created.body)).toBe(201);
  const courseId = created.body.course.id as string;
  const set = await request(app).put(`${C}/${courseId}/items`).set(admin()).send(await withRevision(courseId, { items, version: "minor" }));
  expect(set.status, show(set.body)).toBe(204);
  if (options.publish !== false) {
    const published = await request(app).post(`${C}/${courseId}/publish`).set(admin());
    expect(published.status, show(published.body)).toBe(200);
  }
  return courseId;
}

/** Et kursbevis for kursets nåværende hovedversjon: da stilles versjonsspørsmålet, og «hoved» gir hovedversjon og e-post. */
async function giveCertificate(courseId: string) {
  const holder = await learner();
  await prisma.courseCompletion.create({ data: { userId: holder.userId, courseId, versionMajor: 1, versionMinor: 0, moduleSnapshotJson: "[]" } });
}

const rowOf = (courseId: string, moduleId: string) =>
  prisma.courseModuleRequirement.findUniqueOrThrow({ where: { courseId_moduleId: { courseId, moduleId } }, select: { minModuleMajor: true, shownModuleMajor: true } });
const versionOf = async (courseId: string) => {
  const row = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } });
  return `${row.versionMajor}.${row.versionMinor}`;
};
const numberOf = async (moduleVersionId: string) => {
  const row = await prisma.moduleVersion.findUniqueOrThrow({ where: { id: moduleVersionId }, select: { versionMajor: true, versionMinor: true } });
  return row.versionMajor === null ? null : `${row.versionMajor}.${row.versionMinor}`;
};
const activeModule = async (moduleId: string) => (await prisma.module.findUniqueOrThrow({ where: { id: moduleId }, select: { activeVersionId: true } })).activeVersionId;
const activeSection = async (sectionId: string) => (await prisma.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersionId: true } })).activeVersionId;
const notices = (courseId: string) => prisma.courseVersionNotice.count({ where: { courseId } });

/** Versjonen deltakeren får når hen åpner modulen fra kurset (som deltakersiden gjør). */
async function shownInCourse(headers: Headers, moduleId: string, courseId: string) {
  const response = await request(app).get(`/api/modules/${moduleId}`).query({ courseId }).set(headers);
  expect(response.status, show(response.body)).toBe(200);
  return response.body.module?.activeVersion?.id as string | undefined;
}

// ── Kursbyggerens kall ──

const saveDraft = (courseId: string, loaded: Record<string, unknown>, items: Item[]) =>
  request(app).put(`${C}/${courseId}/draft`).set(admin()).send({ loaded, items });
async function saveFirstDraft(courseId: string, items: Item[]) {
  const response = await saveDraft(courseId, { expectedRevision: await courseRevision(courseId) }, items);
  expect(response.status, show(response.body)).toBe(200);
  return response.body.draft as DraftView;
}
type DraftView = {
  id: string;
  revision: number;
  items: Array<{ moduleId: string | null; liveShownMajor?: number | null; shownMajor?: number | null; newestMajor?: number | null }>;
  newVersions: { items: Array<{ id: string; versionId: string }>; leftOut: Array<{ id: string; reason: string; shownMajor?: number; newestMajor?: number }> };
};
const loadedOf = (draft: DraftView) => ({ draftId: draft.id, revision: draft.revision });
const versionIdsOf = (view: { newVersions: DraftView["newVersions"] }) => view.newVersions.items.map((item) => item.versionId);
const publish = (courseId: string, body: Record<string, unknown>) => request(app).post(`${C}/${courseId}/draft/publish`).set(admin()).send(body);
async function publishWithoutDraft(courseId: string, body: Record<string, unknown>) {
  return publish(courseId, { loaded: { expectedRevision: await courseRevision(courseId) }, ...body });
}
async function newVersionsInCourse(courseId: string) {
  const response = await request(app).get(`${C}/${courseId}`).set(admin());
  expect(response.status, show(response.body)).toBe(200);
  return response.body.course.newVersions as DraftView["newVersions"];
}
const draftOf = async (courseId: string) => request(app).get(`${C}/${courseId}/draft`).set(admin());

/**
 * Et publisert kurs med modulene på linja 1, og modulene på 2.0 fra modulsida. Kurset står igjen på 1 («Ta i bruk» står på raden).
 */
async function courseOnOlderLine(count: number, options: { certificate?: boolean } = {}) {
  const modules = [] as Array<{ moduleId: string; v1: string; v2: string }>;
  const created = [] as Array<{ moduleId: string; v1: string }>;
  for (let i = 0; i < count; i++) created.push(await publishedModule());
  const courseId = await newCourse(created.map((m) => ({ type: "MODULE" as const, moduleId: m.moduleId })));
  if (options.certificate !== false) await giveCertificate(courseId);
  for (const m of created) {
    const v2 = await publishModuleMajor(m.moduleId);
    expect(await numberOf(v2)).toBe("2.0");
    expect(await rowOf(courseId, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    modules.push({ ...m, v2 });
  }
  return { courseId, modules };
}
const moduleItems = (modules: Array<{ moduleId: string }>, shown: Record<string, number> = {}): Item[] =>
  modules.map((m) => ({ type: "MODULE", moduleId: m.moduleId, ...(shown[m.moduleId] !== undefined ? { shownMajor: shown[m.moduleId] } : {}) }));

describe("#1140 etappe 3b: «Ta i bruk»", () => {
  it("opp går, ned og for høyt avvises fra alle tre veier inn (400 course_item_major_invalid), og ingenting er skrevet", async () => {
    const { courseId, modules } = await courseOnOlderLine(2, { certificate: false });
    const [a, b] = modules;
    const putContent = async (items: Item[]) => request(app).put(`${C}/${courseId}/content`).set(admin()).send(await withRevision(courseId, { items, version: "minor" }));
    const putItems = async (items: Item[]) => request(app).put(`${C}/${courseId}/items`).set(admin()).send(await withRevision(courseId, { items, version: "minor" }));
    const putDraft = async (items: Item[]) => saveDraft(courseId, { expectedRevision: await courseRevision(courseId) }, items);
    const rejected = async (response: request.Response, reason: "lower" | "too_high") => {
      expect(response.status, show(response.body)).toBe(400);
      expect(response.body.error).toBe("course_item_major_invalid");
      expect(response.body.details.items).toEqual([expect.objectContaining({ moduleId: a.moduleId, reason })]);
    };

    // For høyt: 3 finnes ikke publisert.
    const tooHigh = moduleItems(modules, { [a.moduleId]: 3 });
    await rejected(await putContent(tooHigh), "too_high");
    await rejected(await putItems(tooHigh), "too_high");
    await rejected(await putDraft(tooHigh), "too_high");
    expect(await rowOf(courseId, a.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    expect((await draftOf(courseId)).status).toBe(404);
    expect(await versionOf(courseId)).toBe("1.0");

    // KONTROLL: opp til den nyeste går fra alle tre. Utkastet endrer ingenting deltakerne ser.
    const draft = await saveFirstDraft(courseId, moduleItems(modules, { [a.moduleId]: 2 }));
    expect(draft.items.find((item) => item.moduleId === a.moduleId)).toMatchObject({ liveShownMajor: 1, shownMajor: 2, newestMajor: 2 });
    expect(draft.items.find((item) => item.moduleId === b.moduleId)).toMatchObject({ liveShownMajor: 1, shownMajor: 1, newestMajor: 2 });
    expect(await rowOf(courseId, a.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    const discarded = await request(app).delete(`${C}/${courseId}/draft`).query({ draftId: draft.id, revision: draft.revision }).set(admin());
    expect(discarded.status, show(discarded.body)).toBe(204);

    const viaItems = await putItems(moduleItems(modules, { [a.moduleId]: 2 }));
    expect(viaItems.status, show(viaItems.body)).toBe(204);
    expect(await rowOf(courseId, a.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 2 });
    const viaContent = await putContent(moduleItems(modules, { [a.moduleId]: 2, [b.moduleId]: 2 }));
    expect(viaContent.status, show(viaContent.body)).toBe(200);
    expect(await rowOf(courseId, b.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 2 });

    // Ned: kurset står på 2, og eldre linjer er fryst.
    const lower = moduleItems(modules, { [a.moduleId]: 1 });
    await rejected(await putContent(lower), "lower");
    await rejected(await putItems(lower), "lower");
    await rejected(await putDraft(lower), "lower");
    expect(await rowOf(courseId, a.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 2 });
    expect((await draftOf(courseId)).status).toBe(404);
  });

  it("i et kurs med kursbevis stilles versjonsspørsmålet; svaret «mindre» lar kravet stå, og deltakeren får den nye teksten først ved publisering", async () => {
    const { courseId, modules } = await courseOnOlderLine(1);
    const [m] = modules;
    const u = await learner();
    expect(await shownInCourse(u.headers, m.moduleId, courseId)).toBe(m.v1);

    const draft = await saveFirstDraft(courseId, moduleItems(modules, { [m.moduleId]: 2 }));
    expect(versionIdsOf(draft)).toEqual([]);
    // Utkastet er lagret, men deltakeren får fortsatt v1.
    expect(await shownInCourse(u.headers, m.moduleId, courseId)).toBe(m.v1);

    // Uten svar: avvist, og ingenting er publisert. «Ta i bruk» alene er endret innhold.
    const unanswered = await publish(courseId, { loaded: loadedOf(draft), versionIds: [] });
    expect(unanswered.status, show(unanswered.body)).toBe(400);
    expect(unanswered.body.error).toBe("course_version_required");
    expect(await rowOf(courseId, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    expect((await draftOf(courseId)).status).toBe(200);

    const minor = await publish(courseId, { loaded: loadedOf(draft), versionIds: [], version: "minor" });
    expect(minor.status, show(minor.body)).toBe(200);
    expect(minor.body.version).toMatchObject({ kind: "minor", from: { major: 1, minor: 0 }, to: { major: 1, minor: 1 } });
    expect(await rowOf(courseId, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 2 });
    expect(await shownInCourse(u.headers, m.moduleId, courseId)).toBe(m.v2);
    expect(await notices(courseId)).toBe(0);
    expect((await draftOf(courseId)).status).toBe(404);
  });

  it("svaret «hoved» hever kravet bare for modulen som ble tatt i bruk, og gir e-postrader", async () => {
    const { courseId, modules } = await courseOnOlderLine(2);
    const [a, b] = modules;
    const draft = await saveFirstDraft(courseId, moduleItems(modules, { [a.moduleId]: 2 }));
    const major = await publish(courseId, { loaded: loadedOf(draft), versionIds: [], version: "major" });
    expect(major.status, show(major.body)).toBe(200);
    expect(major.body.version).toMatchObject({ kind: "major", to: { major: 2, minor: 0 } });
    expect(await rowOf(courseId, a.moduleId)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
    // KONTROLL: modulen som ikke ble tatt i bruk, står der den sto.
    expect(await rowOf(courseId, b.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    expect(await prisma.courseVersionNotice.count({ where: { courseId, versionMajor: 2 } })).toBe(1);
    // E-posten teller modulen som endret.
    const row = await prisma.courseVersion.findUniqueOrThrow({ where: { courseId_versionMajor: { courseId, versionMajor: 2 } }, select: { changedItemCount: true } });
    expect(row.changedItemCount).toBe(1);
  });

  it("«Avbryt» (lista lagret uten `shownMajor`) angrer: utkastet viser den publiserte, og publiseringen endrer ingenting", async () => {
    const { courseId, modules } = await courseOnOlderLine(1);
    const [m] = modules;
    const draft = await saveFirstDraft(courseId, moduleItems(modules, { [m.moduleId]: 2 }));
    expect(draft.items[0]).toMatchObject({ shownMajor: 2 });
    const undone = await saveDraft(courseId, loadedOf(draft), moduleItems(modules));
    expect(undone.status, show(undone.body)).toBe(200);
    const after = undone.body.draft as DraftView;
    expect(after.items[0]).toMatchObject({ liveShownMajor: 1, shownMajor: 1, newestMajor: 2 });

    // Ingenting er endret: ingen spørsmål og ingen versjon, selv med kursbevis.
    const published = await publish(courseId, { loaded: loadedOf(after), versionIds: [] });
    expect(published.status, show(published.body)).toBe(200);
    expect(published.body.version).toBeNull();
    expect(await rowOf(courseId, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    expect(await versionOf(courseId)).toBe("1.0");
  });

  it("et kurs som aldri er publisert, tar den i bruk uten versjonsspørsmål; KONTROLL: et publisert med kursbevis spør", async () => {
    const m = await publishedModule();
    const courseId = await newCourse([{ type: "MODULE", moduleId: m.moduleId }], { publish: false });
    await publishModuleMajor(m.moduleId);
    expect(await rowOf(courseId, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    const adopted = await request(app).put(`${C}/${courseId}/items`).set(admin())
      .send(await withRevision(courseId, { items: [{ type: "MODULE", moduleId: m.moduleId, shownMajor: 2 }] }));
    expect(adopted.status, show(adopted.body)).toBe(204);
    // Ingen kursbevis: kravet heves ikke (spørsmål 5 i planen).
    expect(await rowOf(courseId, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 2 });

    const { courseId: published, modules } = await courseOnOlderLine(1);
    const asked = await request(app).put(`${C}/${published}/items`).set(admin())
      .send(await withRevision(published, { items: moduleItems(modules, { [modules[0].moduleId]: 2 }) }));
    expect(asked.status, show(asked.body)).toBe(400);
    expect(asked.body.error).toBe("course_version_required");
    expect(await rowOf(published, modules[0].moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
  });
});

describe("#1140 etappe 3b: den ene «Publiser»", () => {
  it("utkast og nye versjoner gir ÉN økning, og øyeblikksbildet er fra før: seksjonen som fikk ny versjon, må leses på nytt", async () => {
    const s = await section();
    const m = await publishedModule();
    const courseId = await newCourse([{ type: "SECTION", sectionId: s.sectionId }, { type: "MODULE", moduleId: m.moduleId }]);
    await giveCertificate(courseId);
    await publishModuleMajor(m.moduleId);
    const v2 = await pendingSectionVersion(s.sectionId);

    const draft = await saveFirstDraft(courseId, [{ type: "SECTION", sectionId: s.sectionId }, { type: "MODULE", moduleId: m.moduleId, shownMajor: 2 }]);
    expect(versionIdsOf(draft)).toEqual([v2]);
    // Utkastet publiserer ingenting før «Publiser».
    expect(await activeSection(s.sectionId)).toBe(s.v1);

    const response = await publish(courseId, { loaded: loadedOf(draft), versionIds: [v2], version: "major" });
    expect(response.status, show(response.body)).toBe(200);
    expect(response.body.version).toMatchObject({ kind: "major", from: { major: 1, minor: 0 }, to: { major: 2, minor: 0 } });
    expect(await versionOf(courseId)).toBe("2.0");
    expect(response.body.publishedItems).toHaveLength(1);
    expect(await activeSection(s.sectionId)).toBe(v2);
    expect(await prisma.courseVersion.count({ where: { courseId } })).toBe(2);
    expect(await prisma.courseVersionNotice.count({ where: { courseId } })).toBe(1);

    // Øyeblikksbildet: slutten av 1 har seksjonens v1, starten av 2 har v2. Seksjonen og modulen er endret.
    const rows = await prisma.courseVersion.findMany({ where: { courseId }, orderBy: { versionMajor: "asc" }, select: { versionMajor: true, sectionVersionsJson: true, changedItemCount: true } });
    expect(rows.map((row) => [row.versionMajor, JSON.parse(row.sectionVersionsJson)[s.sectionId]])).toEqual([[1, s.v1], [2, v2]]);
    expect(rows[1].changedItemCount).toBe(2);
    expect(await rowOf(courseId, m.moduleId)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
  });

  it("uendret liste med nye versjoner (uten utkast) stiller versjonsspørsmålet; uten noe å publisere: 409 course_nothing_to_publish", async () => {
    const s = await section();
    const m = await publishedModule();
    const courseId = await newCourse([{ type: "SECTION", sectionId: s.sectionId }, { type: "MODULE", moduleId: m.moduleId }]);
    await giveCertificate(courseId);
    const v2 = await pendingSectionVersion(s.sectionId);
    expect(versionIdsOf({ newVersions: await newVersionsInCourse(courseId) })).toEqual([v2]);

    const unanswered = await publishWithoutDraft(courseId, { versionIds: [v2] });
    expect(unanswered.status, show(unanswered.body)).toBe(400);
    expect(unanswered.body.error).toBe("course_version_required");
    expect(await activeSection(s.sectionId)).toBe(s.v1);

    const minor = await publishWithoutDraft(courseId, { versionIds: [v2], version: "minor" });
    expect(minor.status, show(minor.body)).toBe(200);
    expect(await versionOf(courseId)).toBe("1.1");
    expect(await activeSection(s.sectionId)).toBe(v2);

    // Nå er det ingenting igjen.
    expect(await newVersionsInCourse(courseId)).toMatchObject({ items: [], leftOut: [] });
    const nothing = await publishWithoutDraft(courseId, { versionIds: [] });
    expect(nothing.status, show(nothing.body)).toBe(409);
    expect(nothing.body.error).toBe("course_nothing_to_publish");
    expect(await versionOf(courseId)).toBe("1.1");
  });

  it("en modul tatt ut i utkastet publiseres ikke, og settet fra den publiserte lista avvises (409); KONTROLL: beholdt, går den ut", async () => {
    const keep = await publishedModule();
    const removed = await publishedModule();
    const courseId = await newCourse([{ type: "MODULE", moduleId: keep.moduleId }, { type: "MODULE", moduleId: removed.moduleId }]);
    const pending = await newVersion(removed.moduleId);
    expect(versionIdsOf({ newVersions: await newVersionsInCourse(courseId) })).toEqual([pending]);

    const draft = await saveFirstDraft(courseId, [{ type: "MODULE", moduleId: keep.moduleId }]);
    expect(versionIdsOf(draft)).toEqual([]);
    const stale = await publish(courseId, { loaded: loadedOf(draft), versionIds: [pending] });
    expect(stale.status, show(stale.body)).toBe(409);
    expect(stale.body.error).toBe("pending_versions_changed");
    expect(await activeModule(removed.moduleId)).toBe(removed.v1);

    const published = await publish(courseId, { loaded: loadedOf(draft), versionIds: [], version: "minor" });
    expect(published.status, show(published.body)).toBe(200);
    expect(await activeModule(removed.moduleId)).toBe(removed.v1);
    expect((await prisma.moduleVersion.findUniqueOrThrow({ where: { id: pending }, select: { publishedAt: true } })).publishedAt).toBeNull();

    // KONTROLL: samme kurs, modulen beholdt i lista.
    const other = await publishedModule();
    const otherCourse = await newCourse([{ type: "MODULE", moduleId: other.moduleId }]);
    const otherPending = await newVersion(other.moduleId);
    const kept = await saveFirstDraft(otherCourse, [{ type: "MODULE", moduleId: other.moduleId }]);
    expect(versionIdsOf(kept)).toEqual([otherPending]);
    const out = await publish(otherCourse, { loaded: loadedOf(kept), versionIds: [otherPending] });
    expect(out.status, show(out.body)).toBe(200);
    expect(await activeModule(other.moduleId)).toBe(otherPending);
  });

  it("en modul kurset står på en eldre linje av, tas ikke med (MÅ 3); tas den i bruk i samme utkast, går den ut", async () => {
    const { courseId, modules } = await courseOnOlderLine(1);
    const [m] = modules;
    const v3 = await newVersion(m.moduleId);
    const shown = await newVersionsInCourse(courseId);
    expect(shown.items).toEqual([]);
    expect(shown.leftOut).toEqual([expect.objectContaining({ id: m.moduleId, reason: "older_line", shownMajor: 1, newestMajor: 2 })]);

    // Uten «Ta i bruk» er det ingenting å publisere, og settet med modulens versjon avvises.
    const withIt = await publishWithoutDraft(courseId, { versionIds: [v3], version: "minor" });
    expect(withIt.status, show(withIt.body)).toBe(409);
    expect(withIt.body.error).toBe("pending_versions_changed");
    const nothing = await publishWithoutDraft(courseId, { versionIds: [], version: "minor" });
    expect(nothing.status, show(nothing.body)).toBe(409);
    expect(nothing.body.error).toBe("course_nothing_to_publish");
    expect(await activeModule(m.moduleId)).toBe(m.v2);

    // KONTROLL: tatt i bruk i utkastet, er den med.
    const draft = await saveFirstDraft(courseId, moduleItems(modules, { [m.moduleId]: 2 }));
    expect(versionIdsOf(draft)).toEqual([v3]);
    expect(draft.newVersions.leftOut).toEqual([]);
    const published = await publish(courseId, { loaded: loadedOf(draft), versionIds: [v3], version: "minor" });
    expect(published.status, show(published.body)).toBe(200);
    expect(await activeModule(m.moduleId)).toBe(v3);
    expect(await numberOf(v3)).toBe("2.1");
    expect(await rowOf(courseId, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 2 });
  });
});
