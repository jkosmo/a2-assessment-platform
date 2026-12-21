// #1140 etappe 5c (doc/design/PLAN_1140_E5.md): resten av veiene inn for «kurset står på en hovedversjon av hver seksjon».
//   - Kursfila bærer versjonen KURSET viser av en seksjon det står på en eldre hovedversjon av, og importen sammenligner med den.
//     En egen seksjon fila har endret på en eldre linje, avvises (`import_section_older_line`), som for moduler.
//   - En lagring av et utkast skriver ikke nye språk på en figur som en versjon deltakere kan se, bruker; også en eldre
//     hovedversjon et kurs står på.
//   - Aktivitetsrapporten viser seksjonens nyeste publiserte tittel, som for moduler (#1177), også for en lesing av en eldre
//     hovedversjon.
// Gjennom rutene der det finnes en rute. Hver regel har en kontroll.
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import { runContentWrite } from "../src/db/contentLock.js";
import { applyDraftFigureTranslations, figureStateKey } from "../src/modules/course/assetCommands.js";
import { withRevision } from "./support/courseRevision.js";

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const T = (text: string) => ({ "en-GB": text, nb: text, nn: text });
let adminCalls = 0;
function admin() {
  const n = Math.floor(adminCalls++ / 80);
  return { "x-user-id": `e5c-admin-${RUN}-${n}`, "x-user-email": `e5c.admin.${RUN}.${n}@x.test`, "x-user-name": "Admin", "x-user-roles": "ADMINISTRATOR", "x-locale": "nb" };
}
let seq = 0;
const tag = (name: string) => `1140e5c ${name} ${RUN}-${seq++}`;
const show = (body: unknown) => JSON.stringify(body).slice(0, 500);
const C = "/api/admin/content/courses";
const S = "/api/admin/content/sections";

beforeEach(async () => {
  for (const ip of ["::ffff:127.0.0.1", "127.0.0.1", "::1"]) preBodyApiLimiter.resetKey(ip);
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function learner() {
  const suffix = `${RUN}-${seq++}`;
  const headers = { "x-user-id": `e5c-p-${suffix}`, "x-user-email": `e5c.p.${suffix}@x.test`, "x-user-name": "Deltaker", "x-user-roles": "PARTICIPANT", "x-locale": "nb" };
  const user = await prisma.user.create({ data: { externalId: headers["x-user-id"], email: headers["x-user-email"], name: "Deltaker" }, select: { id: true } });
  return { headers, userId: user.id };
}

async function publishedModule() {
  const created = await request(app).post("/api/admin/content/modules").set(admin()).send({ title: T(tag("modul")), certificationLevel: "basic" });
  expect(created.status, show(created.body)).toBe(201);
  const moduleId = created.body.module.id as string;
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
  const published = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${version.body.moduleVersion.id}/publish`).set(admin()).send({});
  expect(published.status, show(published.body)).toBe(200);
  return moduleId;
}

async function newSection(title: string, body: string) {
  const res = await request(app).post(S).set(admin()).send({ title: T(title), bodyMarkdown: T(body) });
  expect(res.status, show(res.body)).toBe(201);
  return res.body.section.id as string;
}

async function saveDraftOf(sectionId: string, title: string, body: string) {
  const tab = (await request(app).get(`${S}/${sectionId}`).set(admin())).body.section as { versionNo: number; title: string };
  const saved = await request(app).put(`${S}/${sectionId}`).set(admin()).send({ title: T(title), bodyMarkdown: T(body), expectedVersionNo: tab.versionNo, expectedTitle: tab.title });
  expect(saved.status, show(saved.body)).toBe(200);
}

async function publishAs(sectionId: string, title: string, body: string, versionKind: "minor" | "major") {
  await saveDraftOf(sectionId, title, body);
  const res = await request(app).post(`${S}/${sectionId}/publish-versioned`).set(admin()).send({ versionKind });
  expect(res.status, show(res.body)).toBe(200);
}

async function newCourse(sectionIds: string[]) {
  const moduleId = await publishedModule();
  const created = await request(app).post(C).set(admin()).send({ title: T(tag("kurs")), certificationLevel: "basic", enrollmentPolicy: "OPEN" });
  expect(created.status, show(created.body)).toBe(201);
  const courseId = created.body.course.id as string;
  const items = [{ type: "MODULE", moduleId }, ...sectionIds.map((sectionId) => ({ type: "SECTION", sectionId }))];
  const set = await request(app).put(`${C}/${courseId}/items`).set(admin()).send(await withRevision(courseId, { items, version: "minor" }));
  expect(set.status, show(set.body)).toBe(204);
  const published = await request(app).post(`${C}/${courseId}/publish`).set(admin());
  expect(published.status, show(published.body)).toBe(200);
  return { courseId, moduleId };
}

type FileItem = { type: string; origin?: { sectionId?: string; versionNo?: number }; section?: { title: Record<string, string>; bodyMarkdown: Record<string, string>; publishedVersion?: unknown } };
type Envelope = { course: { course: { items: FileItem[] } } };

async function exportCourse(courseId: string) {
  const res = await request(app).get(`${C}/${courseId}/export-package`).set(admin());
  expect(res.status, show(res.body)).toBe(200);
  return JSON.parse(JSON.stringify(res.body.envelope)) as Envelope;
}
const sectionItem = (file: Envelope, sectionId: string) => file.course.course.items.find((item) => item.origin?.sectionId === sectionId)!;
const importInto = (courseId: string, file: Envelope) => request(app).post(`${C}/import`).set(admin()).send({ payload: file, mode: "updateExisting", targetId: courseId });

const versionNoOf = async (sectionId: string, major: number, minor: number) =>
  (await prisma.courseSectionVersion.findFirstOrThrow({ where: { sectionId, versionMajor: major, versionMinor: minor }, select: { versionNo: true } })).versionNo;

describe("#1140 etappe 5c: kursfila følger kursets hovedversjon av seksjonen", () => {
  it("et kurs på en eldre hovedversjon: fila bærer versjonen kurset viser (ikke den nyeste, og ikke utkastet); kontroll: et kurs på nyeste linje bærer den nyeste og utkastet", async () => {
    const sectionId = await newSection(tag("tittel 1.0"), "Tekst 1.0.");
    const older = await newCourse([sectionId]);
    await publishAs(sectionId, tag("tittel 1.1"), "Tekst 1.1.", "minor");
    await publishAs(sectionId, tag("tittel 2.0"), "Tekst 2.0.", "major");
    const newest = await newCourse([sectionId]);
    await saveDraftOf(sectionId, tag("utkast"), "Utkast over 2.0.");

    const olderFile = sectionItem(await exportCourse(older.courseId), sectionId);
    expect(olderFile.section?.bodyMarkdown.nb).toBe("Tekst 1.1.");
    expect(olderFile.section?.title.nb).toContain("tittel 1.1");
    expect(olderFile.origin?.versionNo).toBe(await versionNoOf(sectionId, 1, 1));
    expect(olderFile.section).not.toHaveProperty("publishedVersion");

    const newestFile = sectionItem(await exportCourse(newest.courseId), sectionId);
    expect(newestFile.section?.bodyMarkdown.nb).toBe("Utkast over 2.0.");
    expect(newestFile.section?.publishedVersion).toMatchObject({ bodyMarkdown: { nb: "Tekst 2.0." } });
  });

  it("fila fra et kurs på en eldre linje kan importeres tilbake uendret (ikke «utdatert»); en endret egen seksjon avvises med `import_section_older_line`", async () => {
    const sectionId = await newSection(tag("seksjon"), "Tekst 1.0.");
    const older = await newCourse([sectionId]);
    await publishAs(sectionId, tag("seksjon to"), "Tekst 2.0.", "major");

    // Uendret: seksjonen står som den er, og ingen ny versjon lages.
    const unchanged = await exportCourse(older.courseId);
    const before = await prisma.courseSectionVersion.count({ where: { sectionId } });
    const kept = await importInto(older.courseId, unchanged);
    expect(kept.status, show(kept.body)).toBe(201);
    expect(kept.body.summary.unchangedIds).toContain(sectionId);
    expect(await prisma.courseSectionVersion.count({ where: { sectionId } })).toBe(before);

    // Endret: en ny versjon ville lagt seg på seksjonens nyeste linje, som kurset ikke viser. Importen over la et utkast på
    // kurset; fila eksporteres på nytt fra det.
    const changed = await exportCourse(older.courseId);
    sectionItem(changed, sectionId).section!.bodyMarkdown = T("Endret i fila.");
    const refused = await importInto(older.courseId, changed);
    expect(refused.status, show(refused.body)).toBe(400);
    expect(refused.body.error).toBe("import_section_older_line");
    expect(refused.body.details ?? refused.body).toMatchObject({ type: "SECTION", id: sectionId });
    expect(await prisma.courseSectionVersion.count({ where: { sectionId } })).toBe(before);
  });

  it("kontroll: på seksjonens nyeste linje gir en endret seksjon i fila en ny upublisert versjon, som før", async () => {
    const sectionId = await newSection(tag("seksjon"), "Tekst 1.0.");
    const course = await newCourse([sectionId]);
    const file = await exportCourse(course.courseId);
    sectionItem(file, sectionId).section!.bodyMarkdown = T("Endret i fila.");
    const before = await prisma.courseSectionVersion.count({ where: { sectionId } });
    const done = await importInto(course.courseId, file);
    expect(done.status, show(done.body)).toBe(201);
    expect(done.body.summary.updatedSections).toBe(1);
    expect(await prisma.courseSectionVersion.count({ where: { sectionId } })).toBe(before + 1);
  });

  it("«Ta i bruk» i utkastet følger med gjennom en import: utkastet har fortsatt `shownMajor` på seksjonen", async () => {
    const sectionId = await newSection(tag("seksjon"), "Tekst 1.0.");
    const course = await newCourse([sectionId]);
    await publishAs(sectionId, tag("seksjon to"), "Tekst 2.0.", "major");
    // Kursbyggeren: «Ta i bruk» lagret i utkastet.
    const revision = (await prisma.course.findUniqueOrThrow({ where: { id: course.courseId }, select: { contentRevision: true } })).contentRevision;
    const draft = await request(app).put(`${C}/${course.courseId}/draft`).set(admin()).send({
      loaded: { expectedRevision: revision },
      items: [{ type: "MODULE", moduleId: course.moduleId }, { type: "SECTION", sectionId, shownMajor: 2 }],
    });
    expect(draft.status, show(draft.body)).toBe(200);
    // Fila fra utkastet bærer 2.0 (kurset står på 2 etter «Ta i bruk»), og importen beholder «Ta i bruk».
    const file = await exportCourse(course.courseId);
    expect(sectionItem(file, sectionId).section?.bodyMarkdown.nb).toBe("Tekst 2.0.");
    const done = await importInto(course.courseId, file);
    expect(done.status, show(done.body)).toBe(201);
    const after = await request(app).get(`${C}/${course.courseId}/draft`).set(admin());
    expect(after.status, show(after.body)).toBe(200);
    expect((after.body.draft.items as Array<{ sectionId: string | null; shownMajor?: number | null }>).find((item) => item.sectionId === sectionId)?.shownMajor).toBe(2);
  });
});

describe("#1140 etappe 5c: figurene til en versjon deltakere kan se, skrives ikke over av et utkast", () => {
  it("en figur bare en ELDRE hovedversjon bruker, får ikke nye språk; kontroll: en figur bare utkastet bruker, får dem", async () => {
    const sectionId = await newSection(tag("figurer"), "Uten figur.");
    const asset = (name: string) => prisma.sectionAsset.create({ data: { sectionId, filename: `${name}.svg`, mimeType: "image/svg+xml", blobPath: `sections/${sectionId}/${name}.svg`, sizeBytes: 10 }, select: { id: true, sourceLocale: true, localizedBlobPaths: true, layoutVariants: true } });
    const inOlder = await asset("eldre");
    const inDraft = await asset("utkast");
    // 1.1 bruker figuren; 2.0 (den levende) bruker den ikke. Et kurs kan stå på 1.
    await publishAs(sectionId, tag("figurer"), `Med figur. ![fig](asset:${inOlder.id})`, "minor");
    await publishAs(sectionId, tag("figurer"), "Uten figur igjen.", "major");
    // Utkastet legger den gamle figuren tilbake, og en ny.
    await saveDraftOf(sectionId, tag("figurer"), `Utkast. ![fig](asset:${inOlder.id}) ![ny](asset:${inDraft.id})`);

    const prepared = [inOlder, inDraft].map((row) => ({
      assetId: row.id,
      seen: figureStateKey(row),
      data: { sourceLocale: "nb" as const, localizedBlobPaths: { nn: `sections/${sectionId}/${row.id}-nn.svg`, "en-GB": `sections/${sectionId}/${row.id}-en.svg` } },
      newPaths: [],
    }));
    const result = await runContentWrite((tx) => applyDraftFigureTranslations(tx, sectionId, prepared));
    expect(result.applied).toEqual([inDraft.id]);
    expect(result.skipped.map((figure) => figure.assetId)).toEqual([inOlder.id]);
    expect((await prisma.sectionAsset.findUniqueOrThrow({ where: { id: inOlder.id }, select: { localizedBlobPaths: true } })).localizedBlobPaths).toBeNull();
    expect((await prisma.sectionAsset.findUniqueOrThrow({ where: { id: inDraft.id }, select: { localizedBlobPaths: true } })).localizedBlobPaths).toMatchObject({ nn: expect.any(String) });
  });
});

describe("#1140 etappe 5c: aktivitetsrapporten viser den nyeste publiserte tittelen, som for moduler (#1177)", () => {
  it("lest i et kurs på en eldre hovedversjon: rapporten viser seksjonens nyeste publiserte tittel", async () => {
    const p = await learner();
    const oldTitle = tag("gammel tittel");
    const newTitle = tag("ny tittel");
    const sectionId = await newSection(oldTitle, "Tekst 1.0.");
    const older = await newCourse([sectionId]);
    await publishAs(sectionId, newTitle, "Tekst 2.0.", "major");
    const newest = await newCourse([sectionId]);

    const readIn = async (courseId: string) => {
      const seen = await request(app).get(`/api/courses/${courseId}/sections/${sectionId}`).set(p.headers);
      expect(seen.status, show(seen.body)).toBe(200);
      const done = await request(app).post(`/api/courses/${courseId}/sections/${sectionId}/read`).set(p.headers).send({ sectionVersionId: seen.body.sectionVersionId });
      expect(done.status, show(done.body)).toBe(204);
    };
    await readIn(older.courseId);
    const titles = async () => {
      const res = await request(app).get(`/api/reports/activity/users/${p.userId}/recent`).set(admin());
      expect(res.status, show(res.body)).toBe(200);
      return (res.body.events as Array<{ type: string; itemTitle: string }>).filter((event) => event.type === "read").map((event) => event.itemTitle);
    };
    expect(await titles()).toEqual([newTitle]);
    // Lest i kurset på den nyeste linja også: samme tittel, to hendelser.
    await readIn(newest.courseId);
    expect(await titles()).toEqual([newTitle, newTitle]);
    void oldTitle;
  });
});
