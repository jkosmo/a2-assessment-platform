import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import { courseRevision, withRevision } from "./support/courseRevision.js";

// #1140 etappe 4a (doc/design/PLAN_1140_E4.md, punkt 3 og 5): eksporten gir kurset slik det står i UTKASTET (lista, «Ta i bruk» og
// feltene), og for hver modul versjonen kurset viser eller sender ut: den nyeste på kursets linje for den som forvalter modulen (også
// et upublisert utkast), ellers den publiserte på linja. Andres upubliserte utkast reiser ikke lenger, og en eldre linje gir den eldre
// linjas versjon. Importens sjekk av utdatert fil bruker den samme regelen, for den som importerer. Og en endret egen modul kurset står
// på en eldre hovedversjon av, avvises (`import_module_older_line`): den ville gått ut som en versjon kurset aldri får.
// #1140 etappe 4b (2.214.0): importen skriver til kursets utkast, og kloner det andre eier. Testene for det står nederst i fila.

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const T = (text: string) => ({ "en-GB": text, nb: text, nn: text });
const L = (text: string) => JSON.stringify(T(text));
type Headers = Record<string, string>;
let calls = 0;
// Nye id-er for hver 80. kall, så hastighetsgrensen per bruker ikke slår inn.
function admin(): Headers {
  const n = Math.floor(calls++ / 80);
  return { "x-user-id": `e4a-admin-${RUN}-${n}`, "x-user-email": `e4a.admin.${RUN}.${n}@x.test`, "x-user-name": "Admin", "x-user-roles": "ADMINISTRATOR", "x-locale": "nb" };
}
function author(name: string): Headers {
  return { "x-user-id": `e4a-${name}-${RUN}`, "x-user-email": `e4a.${name}.${RUN}@x.test`, "x-user-name": name, "x-user-roles": "SUBJECT_MATTER_OWNER", "x-locale": "nb" };
}
let seq = 0;
const tag = (name: string) => `1140e4a ${name} ${RUN}-${seq++}`;
const C = "/api/admin/content/courses";
const show = (body: unknown) => JSON.stringify(body).slice(0, 500);

beforeEach(async () => {
  for (const ip of ["::ffff:127.0.0.1", "127.0.0.1", "::1"]) preBodyApiLimiter.resetKey(ip);
});
afterAll(async () => {
  await prisma.$disconnect();
});

type Item = { type: "MODULE"; moduleId: string; shownMajor?: number } | { type: "SECTION"; sectionId: string };

/** En ny, upublisert modulversjon (flervalg). `stem` skiller versjonene i fila. */
async function newVersion(headers: Headers, moduleId: string, stem = "Hva er riktig?") {
  const set = await request(app).post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`).set(headers).send({
    title: T("Sett"),
    questions: [{ stem: T(stem), options: [T("Riktig"), T("Galt")], correctAnswer: T("Riktig"), rationale: T("Fordi.") }],
  });
  expect(set.status, show(set.body)).toBe(201);
  const version = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions`).set(headers).send({
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: set.body.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(version.status, show(version.body)).toBe(201);
  return version.body.moduleVersion.id as string;
}

/** En publisert modul (1.0), laget og eid av `headers`. */
async function publishedModule(headers: Headers) {
  const created = await request(app).post("/api/admin/content/modules").set(headers).send({ title: T(tag("modul")), certificationLevel: "basic" });
  expect(created.status, show(created.body)).toBe(201);
  const moduleId = created.body.module.id as string;
  const v1 = await newVersion(headers, moduleId);
  const published = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${v1}/publish`).set(headers).send({});
  expect(published.status, show(published.body)).toBe(200);
  return { moduleId, v1 };
}

/** Modulens neste hovedversjon fra modulsida. Kursene blir stående på den eldre linja (etappe 3a). */
async function publishModuleMajor(headers: Headers, moduleId: string) {
  const v = await newVersion(headers, moduleId, "Hovedversjon 2");
  const response = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${v}/publish-versioned`).set(headers).send({ moduleVersion: "major" });
  expect(response.status, show(response.body)).toBe(200);
  return v;
}

/** En publisert seksjon (v1), laget direkte. */
async function section() {
  const row = await prisma.courseSection.create({ data: { title: L(tag("seksjon")) }, select: { id: true } });
  const v1 = await prisma.courseSectionVersion.create({ data: { sectionId: row.id, versionNo: 1, bodyMarkdown: L("v1"), publishedAt: new Date() }, select: { id: true } });
  await prisma.courseSection.update({ where: { id: row.id }, data: { activeVersionId: v1.id } });
  return row.id;
}

/** Et publisert kurs, laget og eid av `headers`. */
async function publishedCourse(headers: Headers, items: Item[]) {
  const created = await request(app).post(C).set(headers).send({ title: T(tag("kurs")), certificationLevel: "basic", sortOrder: 2, enrollmentPolicy: "OPEN" });
  expect(created.status, show(created.body)).toBe(201);
  const courseId = created.body.course.id as string;
  const set = await request(app).put(`${C}/${courseId}/items`).set(headers).send(await withRevision(courseId, { items, version: "minor" }));
  expect(set.status, show(set.body)).toBe(204);
  const published = await request(app).post(`${C}/${courseId}/publish`).set(headers);
  expect(published.status, show(published.body)).toBe(200);
  return courseId;
}

async function exportOf(headers: Headers, courseId: string) {
  const response = await request(app).get(`${C}/${courseId}/export-package`).set(headers);
  expect(response.status, show(response.body)).toBe(200);
  return response.body.envelope as any;
}
const importInto = (headers: Headers, courseId: string, envelope: unknown) =>
  request(app).post(`${C}/import`).set(headers).send({ payload: envelope, mode: "updateExisting", targetId: courseId });
const versionNoOf = async (id: string) => (await prisma.moduleVersion.findUniqueOrThrow({ where: { id }, select: { versionNo: true } })).versionNo;
const moduleOrigin = (envelope: any, moduleId: string) => envelope.course.course.items.find((item: any) => item.origin?.moduleId === moduleId)?.origin;
const versionCount = (moduleId: string) => prisma.moduleVersion.count({ where: { moduleId } });
const fileStem = (envelope: any, moduleId: string) =>
  envelope.course.course.items.find((item: any) => item.origin?.moduleId === moduleId).module.activeVersion.mcqSet.questions[0].stem.nb;

describe("#1140 etappe 4a: eksporten gir kurset slik utkastet gjør det", () => {
  it("med utkast: lista, rekkefølgen og navnet fra utkastet, og utkastets id og teller i `origin`", async () => {
    const owner = author("utkast");
    const s = await section();
    const m = await publishedModule(owner);
    const courseId = await publishedCourse(owner, [{ type: "SECTION", sectionId: s }, { type: "MODULE", moduleId: m.moduleId }]);

    const before = await exportOf(owner, courseId);
    expect(before.course.course.origin).toMatchObject({ courseId, contentRevision: await courseRevision(courseId), draft: null });

    // Utkastet: modulen først, seksjonen tatt ut, nytt navn.
    const saved = await request(app).put(`${C}/${courseId}/draft`).set(owner).send({
      loaded: { expectedRevision: await courseRevision(courseId) },
      title: T("Navnet i utkastet"),
      items: [{ type: "MODULE", moduleId: m.moduleId }],
    });
    expect(saved.status, show(saved.body)).toBe(200);
    const after = await exportOf(owner, courseId);
    expect(after.course.course.title.nb).toBe("Navnet i utkastet");
    expect(after.course.course.items.map((item: any) => item.origin)).toEqual([{ moduleId: m.moduleId, versionNo: await versionNoOf(m.v1) }]);
    expect(after.course.course.items.map((item: any) => item.sortOrder)).toEqual([0]);
    expect(after.course.course.origin).toMatchObject({ courseId, draft: { id: saved.body.draft.id, revision: saved.body.draft.revision } });
    // Kurset selv er urørt: en deltaker ser det samme.
    const live = await prisma.courseItem.count({ where: { courseId } });
    expect(live).toBe(2);
  });

  it("#1140 4b: fila eksportert fra utkastet oppdaterer utkastet (ikke kurset), og bryterne per element i utkastet overlever importen", async () => {
    const owner = author("laast");
    const s = await section();
    const m = await publishedModule(owner);
    const added = await publishedModule(owner);
    const courseId = await publishedCourse(owner, [{ type: "SECTION", sectionId: s }, { type: "MODULE", moduleId: m.moduleId }]);
    // Utkastet har en modul det publiserte kurset ikke har, og diskusjonen er slått av på den første (planlesingen, MÅ 3: bryteren
    // står i utkastet, ikke i fila, og skal ikke nullstilles av en import). Grunnlaget for importen er utkastets liste.
    const saved = await request(app).put(`${C}/${courseId}/draft`).set(owner).send({
      loaded: { expectedRevision: await courseRevision(courseId) },
      items: [{ type: "MODULE", moduleId: m.moduleId, discussionsEnabled: false }, { type: "MODULE", moduleId: added.moduleId }],
    });
    expect(saved.status, show(saved.body)).toBe(200);
    const file = await exportOf(owner, courseId);
    expect(file.course.course.items.map((item: any) => item.origin.moduleId)).toEqual([m.moduleId, added.moduleId]);
    // Fila bytter rekkefølgen og endrer navnet.
    file.course.course.items = [file.course.course.items[1], file.course.course.items[0]].map((item: any, sortOrder: number) => ({ ...item, sortOrder }));
    file.course.course.title = { nb: "Nytt navn fra fila", nn: "Nytt namn frå fila", "en-GB": "New name from the file" };
    const before = await versionCount(m.moduleId);
    const publishedBefore = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { title: true, contentRevision: true, versionMajor: true, versionMinor: true, items: { orderBy: { sortOrder: "asc" }, select: { moduleId: true, sectionId: true } } } });
    const response = await importInto(owner, courseId, file);
    expect(response.status, show(response.body)).toBe(201);
    expect(response.body.draft).toMatchObject({ id: saved.body.draft.id, revision: 2 });
    expect(await versionCount(m.moduleId)).toBe(before);
    // Kurset er urørt; utkastet har filas rekkefølge og navn, og bryteren fra før.
    expect(await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { title: true, contentRevision: true, versionMajor: true, versionMinor: true, items: { orderBy: { sortOrder: "asc" }, select: { moduleId: true, sectionId: true } } } })).toEqual(publishedBefore);
    const draft = JSON.parse((await prisma.courseDraft.findUniqueOrThrow({ where: { courseId }, select: { payloadText: true } })).payloadText);
    expect(draft.title.nb).toBe("Nytt navn fra fila");
    expect(draft.items).toEqual([{ type: "MODULE", moduleId: added.moduleId }, { type: "MODULE", moduleId: m.moduleId, discussionsEnabled: false }]);

    // Den samme fila en gang til: utkastet har en ny teller, så fila er ikke laget fra det som ligger.
    const again = await importInto(owner, courseId, file);
    expect(again.status, show(again.body)).toBe(409);
    expect(again.body.error).toBe("import_course_changed");
    // En fane som hadde utkastet åpent før importen, får vite det ved neste lagring (banneret fra etappe 2).
    const staleTab = await request(app).put(`${C}/${courseId}/draft`).set(owner).send({ loaded: { draftId: saved.body.draft.id, revision: 1 }, items: [{ type: "MODULE", moduleId: m.moduleId }] });
    expect(staleTab.status, show(staleTab.body)).toBe(409);
    expect(staleTab.body.error).toBe("course_draft_changed");
  });
});

describe("#1140 etappe 4a: versjonen per modul", () => {
  it("eget utkast reiser med fila; andres utkast gjør det ikke; en administrator forvalter alt", async () => {
    const owner = author("eier");
    const other = author("annen");
    const m = await publishedModule(owner);
    const courseId = await publishedCourse(owner, [{ type: "MODULE", moduleId: m.moduleId }]);
    const draftVersion = await newVersion(owner, m.moduleId, "Eierens utkast");

    expect(moduleOrigin(await exportOf(owner, courseId), m.moduleId)).toEqual({ moduleId: m.moduleId, versionNo: await versionNoOf(draftVersion) });
    const byOther = await exportOf(other, courseId);
    expect(moduleOrigin(byOther, m.moduleId)).toEqual({ moduleId: m.moduleId, versionNo: await versionNoOf(m.v1) });
    expect(fileStem(byOther, m.moduleId)).toBe("Hva er riktig?");
    expect(moduleOrigin(await exportOf(admin(), courseId), m.moduleId)).toEqual({ moduleId: m.moduleId, versionNo: await versionNoOf(draftVersion) });
  });

  it("kurset på en eldre hovedversjon: fila bærer den eldre linjas versjon; etter «Ta i bruk» i utkastet den nyeste", async () => {
    const owner = author("linje");
    const m = await publishedModule(owner);
    const courseId = await publishedCourse(owner, [{ type: "MODULE", moduleId: m.moduleId }]);
    const v2 = await publishModuleMajor(owner, m.moduleId);

    const older = await exportOf(owner, courseId);
    expect(moduleOrigin(older, m.moduleId)).toEqual({ moduleId: m.moduleId, versionNo: await versionNoOf(m.v1) });
    expect(fileStem(older, m.moduleId)).toBe("Hva er riktig?");

    const saved = await request(app).put(`${C}/${courseId}/draft`).set(owner).send({
      loaded: { expectedRevision: await courseRevision(courseId) },
      items: [{ type: "MODULE", moduleId: m.moduleId, shownMajor: 2 }],
    });
    expect(saved.status, show(saved.body)).toBe(200);
    const adopted = await exportOf(owner, courseId);
    expect(moduleOrigin(adopted, m.moduleId)).toEqual({ moduleId: m.moduleId, versionNo: await versionNoOf(v2) });
    expect(fileStem(adopted, m.moduleId)).toBe("Hovedversjon 2");
  });
});

describe("#1140 etappe 4a: utdatert fil, regnet med den samme regelen", () => {
  it("eksport → import uten endringer: ingen nye versjoner, heller ikke når kurset står på en eldre hovedversjon", async () => {
    const owner = author("rundtur");
    const m = await publishedModule(owner);
    const n = await publishedModule(owner);
    const courseId = await publishedCourse(owner, [{ type: "MODULE", moduleId: m.moduleId }, { type: "MODULE", moduleId: n.moduleId }]);
    await publishModuleMajor(owner, n.moduleId);
    const draftOfM = await newVersion(owner, m.moduleId, "Utkast");
    const counts = [await versionCount(m.moduleId), await versionCount(n.moduleId)];

    const response = await importInto(owner, courseId, await exportOf(owner, courseId));
    expect(response.status, show(response.body)).toBe(201);
    expect(response.body.summary.unchangedIds.sort()).toEqual([m.moduleId, n.moduleId].sort());
    expect([await versionCount(m.moduleId), await versionCount(n.moduleId)]).toEqual(counts);
    expect(await versionNoOf(draftOfM)).toBeGreaterThan(0);
  });

  it("en egen modul kurset står på en eldre hovedversjon av, endret i fila: 400 import_module_older_line, ingenting skrevet", async () => {
    const owner = author("eldre");
    const m = await publishedModule(owner);
    const courseId = await publishedCourse(owner, [{ type: "MODULE", moduleId: m.moduleId }]);
    await publishModuleMajor(owner, m.moduleId);
    const file = await exportOf(owner, courseId);
    file.course.course.items[0].module.activeVersion.mcqSet.questions[0].stem = T("Endret i fila");
    const before = await versionCount(m.moduleId);
    const revision = await courseRevision(courseId);

    const response = await importInto(owner, courseId, file);
    expect(response.status, show(response.body)).toBe(400);
    expect(response.body.error).toBe("import_module_older_line");
    expect(await versionCount(m.moduleId)).toBe(before);
    expect(await courseRevision(courseId)).toBe(revision);

    // KONTROLL: samme endring på den nyeste linja går gjennom.
    const adopted = await request(app).put(`${C}/${courseId}/draft`).set(owner).send({
      loaded: { expectedRevision: revision },
      items: [{ type: "MODULE", moduleId: m.moduleId, shownMajor: 2 }],
    });
    expect(adopted.status, show(adopted.body)).toBe(200);
    const publish = await request(app).post(`${C}/${courseId}/draft/publish`).set(owner).send({ loaded: { draftId: adopted.body.draft.id, revision: adopted.body.draft.revision }, versionIds: [], version: "minor" });
    expect(publish.status, show(publish.body)).toBe(200);
    const fresh = await exportOf(owner, courseId);
    fresh.course.course.items[0].module.activeVersion.mcqSet.questions[0].stem = T("Endret i fila");
    const ok = await importInto(owner, courseId, fresh);
    expect(ok.status, show(ok.body)).toBe(201);
    expect(ok.body.summary.updatedModules).toBe(1);
  });

  it("en fil laget av en annen (administrator, med eierens utkast) er utdatert for den som importerer (origin_stale); egen fil går", async () => {
    const owner = author("modul-eier");
    const courseOwner = author("kurs-eier");
    const m = await publishedModule(owner);
    const courseId = await publishedCourse(courseOwner, [{ type: "MODULE", moduleId: m.moduleId }]);
    await newVersion(owner, m.moduleId, "Eierens utkast");

    const byAdmin = await exportOf(admin(), courseId);
    const stale = await importInto(courseOwner, courseId, byAdmin);
    expect(stale.status, show(stale.body)).toBe(400);
    expect(stale.body.error).toBe("origin_stale");

    // KONTROLL: kurseierens egen eksport bærer den publiserte versjonen, og er ikke utdatert.
    const own = await importInto(courseOwner, courseId, await exportOf(courseOwner, courseId));
    expect(own.status, show(own.body)).toBe(201);
    expect(own.body.summary.keptUnownedIds).toEqual([{ type: "MODULE", id: m.moduleId, reason: "unchanged" }]);
  });

  it("en ny versjon etter eksporten gjør fila utdatert (origin_stale)", async () => {
    const owner = author("ny-etter");
    const m = await publishedModule(owner);
    const courseId = await publishedCourse(owner, [{ type: "MODULE", moduleId: m.moduleId }]);
    const file = await exportOf(owner, courseId);
    await newVersion(owner, m.moduleId, "Kom etter eksporten");
    const response = await importInto(owner, courseId, file);
    expect(response.status, show(response.body)).toBe(400);
    expect(response.body.error).toBe("origin_stale");
  });
});

// #1140 etappe 4b (doc/design/PLAN_1140_E4.md, punkt 1; produkteier 2026-12-12, avgjørelse 1, 3 og 4): «Oppdater dette kurset» skriver
// til kursets utkast, og et element andre eier, som fila har endret, klones inn i utkastet. Resten av 4b måles i
// test/m2-course-update-import-1095.test.ts (felt og liste i utkastet, ny modul på plass, uttak, avvisningene) og over (bryterne per
// element). Her: hva som skjer med klonen ETTER importen, hvem som eier den, og et kurs som ikke er publisert.
describe("#1140 etappe 4b: klonen etter importen", () => {
  const setStem = (envelope: any, moduleId: string, stem: string) => {
    envelope.course.course.items.find((item: any) => item.origin?.moduleId === moduleId).module.activeVersion.mcqSet.questions[0].stem = T(stem);
  };
  const courseItems = async (courseId: string) =>
    (await prisma.courseItem.findMany({ where: { courseId }, orderBy: { sortOrder: "asc" }, select: { moduleId: true, sectionId: true } })).map((row) => row.moduleId ?? row.sectionId);
  const draftView = async (headers: Headers, courseId: string) => {
    const response = await request(app).get(`${C}/${courseId}/draft`).set(headers);
    expect(response.status, show(response.body)).toBe(200);
    return response.body.draft as { id: string; revision: number; source: string; newVersions: { items: Array<{ id: string; versionId: string; isNew: boolean }> } | null };
  };
  const userIdOf = async (headers: Headers) => {
    // Brukeren opprettes ved første kall.
    await request(app).get(C).set(headers);
    return (await prisma.user.findUniqueOrThrow({ where: { externalId: headers["x-user-id"] }, select: { id: true } })).id;
  };
  /** Kurset til `owner` med hens egen modul og en modul `other` eier; fila endrer den fremmede modulen, og importeres. */
  async function importedWithClone(name: string) {
    const owner = author(`${name}-kurs`);
    const other = author(`${name}-eier`);
    const own = await publishedModule(owner);
    const foreign = await publishedModule(other);
    const courseId = await publishedCourse(owner, [{ type: "MODULE", moduleId: own.moduleId }, { type: "MODULE", moduleId: foreign.moduleId }]);
    const file = await exportOf(owner, courseId);
    setStem(file, foreign.moduleId, "Endret av kurseieren");
    const response = await importInto(owner, courseId, file);
    expect(response.status, show(response.body)).toBe(201);
    expect(response.body.summary.clonedIds).toEqual([{ type: "MODULE", originalId: foreign.moduleId, cloneId: expect.any(String) }]);
    return { owner, other, own, foreign, courseId, cloneId: response.body.summary.clonedIds[0].cloneId as string, draft: response.body.draft as { id: string; revision: number } };
  }

  it("«Publiser»: klonen går ut som 1.0 og tar originalens plass i kurset; originalen er urørt og ikke arkivert", async () => {
    const { owner, own, foreign, courseId, cloneId } = await importedWithClone("publiser");
    // Før «Publiser»: kurset deltakerne ser, er som før.
    expect(await courseItems(courseId)).toEqual([own.moduleId, foreign.moduleId]);
    const draft = await draftView(owner, courseId);
    expect(draft.source).toBe("import");
    // Klonen står i settet som går ut med kurset, som eget nytt innhold (2.209.0).
    expect(draft.newVersions?.items.filter((item) => item.isNew).map((item) => item.id)).toEqual([cloneId]);

    const published = await request(app).post(`${C}/${courseId}/draft/publish`).set(owner).send({
      loaded: { draftId: draft.id, revision: draft.revision },
      versionIds: (draft.newVersions?.items ?? []).map((item) => item.versionId),
    });
    expect(published.status, show(published.body)).toBe(200);
    expect(await courseItems(courseId)).toEqual([own.moduleId, cloneId]);
    const clone = await prisma.module.findUniqueOrThrow({ where: { id: cloneId }, select: { copiedFromId: true, activeVersion: { select: { versionNo: true, versionMajor: true, versionMinor: true } } } });
    expect(clone).toEqual({ copiedFromId: foreign.moduleId, activeVersion: { versionNo: 1, versionMajor: 1, versionMinor: 0 } });
    // Originalen: samme ene versjon, fortsatt publisert, ikke arkivert.
    const original = await prisma.module.findUniqueOrThrow({ where: { id: foreign.moduleId }, select: { archivedAt: true, activeVersionId: true, versions: { select: { id: true } } } });
    expect(original).toEqual({ archivedAt: null, activeVersionId: foreign.v1, versions: [{ id: foreign.v1 }] });
    expect(await prisma.courseDraft.count({ where: { courseId } })).toBe(0);
  });

  it("«Forkast utkast»: kurset er som før importen; klonen ligger igjen som en upublisert modul utenfor kurset", async () => {
    const { owner, own, foreign, courseId, cloneId, draft } = await importedWithClone("forkast");
    const discarded = await request(app).delete(`${C}/${courseId}/draft`).query({ draftId: draft.id, revision: draft.revision }).set(owner);
    expect(discarded.status, show(discarded.body)).toBe(204);
    expect(await courseItems(courseId)).toEqual([own.moduleId, foreign.moduleId]);
    expect(await prisma.module.findUniqueOrThrow({ where: { id: cloneId }, select: { activeVersionId: true, archivedAt: true } })).toEqual({ activeVersionId: null, archivedAt: null });
    expect(await prisma.courseItem.count({ where: { moduleId: cloneId } })).toBe(0);
  });

  it("klonen eies av kursets eiere (avgjørelse 4): en medeiers runde to gir en ny versjon på klonen, ikke en klon av klonen", async () => {
    const owner = author("medeier-kurs");
    const coOwner = author("medeier-to");
    const other = author("medeier-eier");
    const own = await publishedModule(owner);
    const foreign = await publishedModule(other);
    const courseId = await publishedCourse(owner, [{ type: "MODULE", moduleId: own.moduleId }, { type: "MODULE", moduleId: foreign.moduleId }]);
    const coOwnerId = await userIdOf(coOwner);
    await prisma.contentOwner.create({ data: { contentType: "COURSE", contentId: courseId, userId: coOwnerId } });

    const file = await exportOf(owner, courseId);
    setStem(file, foreign.moduleId, "Runde én");
    const first = await importInto(owner, courseId, file);
    expect(first.status, show(first.body)).toBe(201);
    const cloneId = first.body.summary.clonedIds[0].cloneId as string;
    const owners = (await prisma.contentOwner.findMany({ where: { contentType: "MODULE", contentId: cloneId }, select: { userId: true } })).map((row) => row.userId).sort();
    expect(owners).toEqual([coOwnerId, await userIdOf(owner)].sort());
    // Originalens eier har ikke fått klonen, og kurseierne har ikke fått originalen.
    expect(await prisma.contentOwner.count({ where: { contentType: "MODULE", contentId: foreign.moduleId } })).toBe(1);

    // Medeieren eksporterer (fra utkastet, der klonen står) og endrer klonen.
    const second = await exportOf(coOwner, courseId);
    expect(second.course.course.items.map((item: any) => item.origin.moduleId)).toEqual([own.moduleId, cloneId]);
    expect(fileStem(second, cloneId)).toBe("Runde én");
    setStem(second, cloneId, "Runde to");
    const again = await importInto(coOwner, courseId, second);
    expect(again.status, show(again.body)).toBe(201);
    expect(again.body.summary).toMatchObject({ clonedIds: [], updatedModules: 1 });
    expect(await versionCount(cloneId)).toBe(2);
    expect(await prisma.module.count({ where: { copiedFromId: cloneId } })).toBe(0);
    expect(await prisma.module.count({ where: { copiedFromId: foreign.moduleId } })).toBe(1);
  });

  it("bare TITTELEN på en annens modul endret i fila: det er en endring, og modulen klones med den nye tittelen (QA-porten, runde 2)", async () => {
    const owner = author("tittel-kurs");
    const other = author("tittel-eier");
    const own = await publishedModule(owner);
    const foreign = await publishedModule(other);
    const courseId = await publishedCourse(owner, [{ type: "MODULE", moduleId: own.moduleId }, { type: "MODULE", moduleId: foreign.moduleId }]);
    // KONTROLL: fila uendret → ingen klon, modulen meldt som uendret.
    const unchanged = await importInto(owner, courseId, await exportOf(owner, courseId));
    expect(unchanged.status, show(unchanged.body)).toBe(201);
    expect(unchanged.body.summary).toMatchObject({ clonedIds: [], keptUnownedIds: [{ type: "MODULE", id: foreign.moduleId, reason: "unchanged" }] });

    const file = await exportOf(owner, courseId);
    const title = T(tag("ny tittel på en annens modul"));
    file.course.course.items.find((item: any) => item.origin?.moduleId === foreign.moduleId).module.module.title = title;
    const response = await importInto(owner, courseId, file);
    expect(response.status, show(response.body)).toBe(201);
    expect(response.body.summary.keptUnownedIds).toEqual([]);
    expect(response.body.summary.clonedIds).toEqual([{ type: "MODULE", originalId: foreign.moduleId, cloneId: expect.any(String) }]);
    const clone = await prisma.module.findUniqueOrThrow({ where: { id: response.body.summary.clonedIds[0].cloneId }, select: { title: true } });
    expect(JSON.parse(clone.title)).toEqual(title);
    // Originalen har tittelen sin og sin ene versjon.
    expect(await versionCount(foreign.moduleId)).toBe(1);
  });

  it("et kurs som IKKE er publisert: skrives rett i kurset som før, med samme kloneregel og uten arkivering", async () => {
    const owner = author("upublisert-kurs");
    const other = author("upublisert-eier");
    const own = await publishedModule(owner);
    const foreign = await publishedModule(other);
    const created = await request(app).post(C).set(owner).send({ title: T(tag("upublisert kurs")), certificationLevel: "basic", enrollmentPolicy: "OPEN" });
    expect(created.status, show(created.body)).toBe(201);
    const courseId = created.body.course.id as string;
    const set = await request(app).put(`${C}/${courseId}/items`).set(owner).send(await withRevision(courseId, { items: [{ type: "MODULE", moduleId: own.moduleId }, { type: "MODULE", moduleId: foreign.moduleId, discussionsEnabled: false }] }));
    expect(set.status, show(set.body)).toBe(204);

    const file = await exportOf(owner, courseId);
    setStem(file, foreign.moduleId, "Endret i et upublisert kurs");
    file.course.course.title = T("Nytt navn, rett i kurset");
    const response = await importInto(owner, courseId, file);
    expect(response.status, show(response.body)).toBe(201);
    expect(response.body.draft).toBeUndefined();
    const cloneId = response.body.summary.clonedIds[0].cloneId as string;
    expect(await prisma.courseDraft.count({ where: { courseId } })).toBe(0);
    // Klonen står i kursets liste der originalen sto, og arver diskusjonsbryteren fra den.
    const rows = await prisma.courseItem.findMany({ where: { courseId }, orderBy: { sortOrder: "asc" }, select: { moduleId: true, discussionsEnabled: true } });
    expect(rows).toEqual([{ moduleId: own.moduleId, discussionsEnabled: true }, { moduleId: cloneId, discussionsEnabled: false }]);
    expect(JSON.parse((await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { title: true } })).title).nb).toBe("Nytt navn, rett i kurset");
    expect((await prisma.module.findUniqueOrThrow({ where: { id: foreign.moduleId }, select: { archivedAt: true } })).archivedAt).toBeNull();

    // En fil fra før denne importen er ikke laget fra kurset slik det står nå.
    const stale = await importInto(owner, courseId, file);
    expect(stale.status, show(stale.body)).toBe(409);
    expect(stale.body.error).toBe("import_course_changed");
  });
});
