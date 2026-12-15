// #1153 (doc/design/PLAN_1153_KOPIER_HUSKER_OPPHAVET.md; produkteier 28.11.2026, doc/DECISIONS.md «Kopier husker opphavet»): en kopi
// husker elementet den er kopi av. Gjennom rutene (supertest):
//   - «Dupliser» av modul og seksjon (eksportpakken med `origin` → import `createNew`) kobler kopien; lista viser «Kopi av» og antallet;
//   - en ukjent id og en id av en annen type gir ingen kobling og ingen feil;
//   - `replaceExisting` setter aldri koblingen, også når `origin` er målet selv;
//   - en import med agent-token kobler ikke;
//   - «Dupliser kurs» kobler; detaljen viser kopiene; en arkivert kopi telles ikke; en arkivert original står som arkivert;
//   - slettes originalen, står kopien, uten kobling.
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin" };
const L = (text: string) => ({ "en-GB": `${text} EN`, nb: text, nn: `${text} NN` });
const show = (r: request.Response) => JSON.stringify(r.body).slice(0, 300);
let seq = 0;

afterAll(async () => {
  await prisma.$disconnect();
});

async function module(name: string): Promise<string> {
  const created = await request(app).post("/api/admin/content/modules").set(admin).send({ title: L(`${name} ${RUN}-${seq++}`), certificationLevel: "basic" });
  expect(created.status, show(created)).toBe(201);
  const moduleId = created.body.module.id as string;
  const rubric = await request(app).post(`/api/admin/content/modules/${moduleId}/rubric-versions`).set(admin).send({ criteria: { relevance: "0-4" }, scalingRule: { practical_weight: 70, max_total: 20 } });
  const prompt = await request(app).post(`/api/admin/content/modules/${moduleId}/prompt-template-versions`).set(admin).send({ systemPrompt: L("Sys"), userPromptTemplate: L("Eval"), examples: [] });
  const mcq = await request(app).post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`).set(admin).send({
    title: L("MCQ"),
    questions: [{ stem: L("1+1?"), options: [L("2"), L("3")], correctAnswer: L("2"), rationale: L("Matte") }],
  });
  const version = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions`).set(admin).send({
    taskText: L("Oppgave"), assessorExpectedContent: L("Forventet"),
    rubricVersionId: rubric.body.rubricVersion.id, promptTemplateVersionId: prompt.body.promptTemplateVersion.id, mcqSetVersionId: mcq.body.mcqSetVersion.id,
  });
  expect(version.status, show(version)).toBe(201);
  return moduleId;
}

async function moduleEnvelope(moduleId: string) {
  const exported = await request(app).get(`/api/admin/content/modules/${moduleId}/export-package`).set(admin);
  expect(exported.status, show(exported)).toBe(200);
  return exported.body.envelope ?? exported.body;
}

const importModule = (payload: unknown, extra: Record<string, unknown> = {}, headers: Record<string, string> = admin) =>
  request(app).post("/api/admin/content/modules/import").set(headers).send({ payload, mode: "createNew", autoPublish: false, ...extra });

const copiedFrom = (type: "module" | "courseSection" | "course", id: string) =>
  (prisma[type] as unknown as { findUniqueOrThrow: (a: unknown) => Promise<{ copiedFromId: string | null }> })
    .findUniqueOrThrow({ where: { id }, select: { copiedFromId: true } }).then((r) => r.copiedFromId);

async function libraryRow(moduleId: string) {
  const list = await request(app).get("/api/admin/content/modules/library").set(admin);
  expect(list.status).toBe(200);
  return (list.body.modules as Array<{ id: string; copiedFrom: { id: string; title: string; archived: boolean } | null; copyCount: number }>).find((m) => m.id === moduleId);
}

describe("#1153 — kopier husker opphavet", () => {
  it("«Dupliser» av en modul: eksportpakken har `origin`, importen kobler kopien, og lista viser «Kopi av» og antallet", async () => {
    const original = await module("1153 original");
    const envelope = await moduleEnvelope(original);
    expect(envelope.origin).toEqual({ moduleId: original });
    const imported = await importModule(envelope);
    expect(imported.status, show(imported)).toBe(201);
    const copy = imported.body.moduleId as string;
    expect(await copiedFrom("module", copy)).toBe(original);

    expect((await libraryRow(copy))?.copiedFrom).toMatchObject({ id: original, archived: false });
    expect((await libraryRow(original))?.copyCount).toBe(1);
    const audit = await prisma.auditEvent.findFirst({ where: { entityId: copy, action: "module_created" } });
    expect(JSON.parse(audit!.metadataJson).copiedFromId).toBe(original);
  });

  it("en ukjent id og en id av en annen type gir ingen kobling og ingen feil", async () => {
    const original = await module("1153 ukjent");
    const envelope = await moduleEnvelope(original);
    const unknown = await importModule({ ...envelope, origin: { moduleId: `finnes-ikke-${RUN}` } });
    expect(unknown.status, show(unknown)).toBe(201);
    expect(await copiedFrom("module", unknown.body.moduleId)).toBeNull();

    const section = await prisma.courseSection.create({ data: { title: JSON.stringify(L(`1153 seksjon ${RUN}`)) }, select: { id: true } });
    const wrongType = await importModule({ ...envelope, origin: { moduleId: section.id } });
    expect(wrongType.status, show(wrongType)).toBe(201);
    expect(await copiedFrom("module", wrongType.body.moduleId)).toBeNull();
  });

  it("`replaceExisting` setter aldri koblingen, også når `origin` er målet selv; KONTROLL: målet har fortsatt sin egen", async () => {
    const original = await module("1153 erstatt original");
    const copy = (await importModule(await moduleEnvelope(original))).body.moduleId as string;
    expect(await copiedFrom("module", copy)).toBe(original);
    // Erstatt kopien fra sin egen fil (origin = kopien selv): koblingen til originalen står.
    const own = await moduleEnvelope(copy);
    expect(own.origin).toEqual({ moduleId: copy });
    const replaced = await importModule(own, { mode: "replaceExisting", targetId: copy });
    expect(replaced.status, show(replaced)).toBe(201);
    expect(await copiedFrom("module", copy)).toBe(original);
    // Erstatt originalen fra kopiens fil: originalen får ingen kobling.
    const intoOriginal = await importModule(own, { mode: "replaceExisting", targetId: original });
    expect(intoOriginal.status, show(intoOriginal)).toBe(201);
    expect(await copiedFrom("module", original)).toBeNull();
  });

  it("en import med agent-token kobler ikke (agenten lager nytt innhold)", async () => {
    const original = await module("1153 agent");
    const envelope = await moduleEnvelope(original);
    const issued = await request(app).post("/api/admin/content/agent-authoring/tokens").set(admin).send({ label: `1153-${RUN}` });
    expect(issued.status, show(issued)).toBe(201);
    const imported = await importModule(envelope, {}, { authorization: `Bearer ${issued.body.token}` });
    expect(imported.status, show(imported)).toBe(201);
    expect(await copiedFrom("module", imported.body.moduleId)).toBeNull();
  });

  it("«Dupliser» av en seksjon kobler kopien; detaljen viser kopien og opphavet", async () => {
    const created = await request(app).post("/api/admin/content/sections").set(admin).send({ title: L(`1153 seksjon original ${RUN}`), bodyMarkdown: L("Tekst.") });
    expect(created.status, show(created)).toBe(201);
    const original = created.body.section.id as string;
    const exported = await request(app).get(`/api/admin/content/sections/${original}/export-package`).set(admin);
    expect(exported.body.envelope.origin).toEqual({ sectionId: original });
    const imported = await request(app).post("/api/admin/content/sections/import").set(admin).send({ payload: exported.body.envelope, mode: "createNew" });
    expect(imported.status, show(imported)).toBe(201);
    const copy = (imported.body.sectionId ?? imported.body.section?.id) as string;
    expect(await copiedFrom("courseSection", copy)).toBe(original);

    const detail = await request(app).get(`/api/admin/content/sections/${copy}`).set(admin);
    expect(detail.body.section.copiedFrom).toMatchObject({ id: original, archived: false });
    const originalDetail = await request(app).get(`/api/admin/content/sections/${original}`).set(admin);
    expect(originalDetail.body.section.copies.map((c: { id: string }) => c.id)).toEqual([copy]);
  });

  // #1140 etappe 4b: «Erstatt fra fil» (`replaceExisting`) finnes ikke lenger for kurs, så kontrollen under er nå «Oppdater dette
  // kurset» fra kursets egen eksport: den lager ingen kopier av eget innhold, og kobler derfor ingenting. (Kloner av det ANDRE eier,
  // kobles til originalen: test/m2-course-update-import-1095.test.ts.)
  it("«Importer som nytt kurs» fra denne installasjonens eksport kobler kurset og elementene; «Oppdater dette kurset» kobler ikke, og «Erstatt fra fil» avvises", async () => {
    const section = await request(app).post("/api/admin/content/sections").set(admin).send({ title: L(`1153 kursseksjon ${RUN}`), bodyMarkdown: L("Tekst.") });
    expect(section.status, show(section)).toBe(201);
    const sectionId = section.body.section.id as string;
    const kurs = await request(app).post("/api/admin/content/courses").set(admin).send({ title: L(`1153 kurs for import ${RUN}`), certificationLevel: "basic" });
    expect(kurs.status, show(kurs)).toBe(201);
    const sourceId = kurs.body.course.id as string;
    const revision = (await prisma.course.findUniqueOrThrow({ where: { id: sourceId }, select: { contentRevision: true } })).contentRevision;
    const items = await request(app).put(`/api/admin/content/courses/${sourceId}/items`).set(admin).send({ items: [{ type: "SECTION", sectionId }], expectedRevision: revision });
    expect(items.status, show(items)).toBe(204);
    const exported = await request(app).get(`/api/admin/content/courses/${sourceId}/export-package`).set(admin);
    expect(exported.status, show(exported)).toBe(200);
    const envelope = exported.body.envelope ?? exported.body;

    const imported = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: envelope, mode: "createNew" });
    expect(imported.status, show(imported)).toBe(201);
    const newCourse = imported.body.courseId as string;
    expect(await copiedFrom("course", newCourse)).toBe(sourceId);
    const newItems = await prisma.courseItem.findMany({ where: { courseId: newCourse }, select: { sectionId: true } });
    expect(newItems).toHaveLength(1);
    expect(newItems[0]!.sectionId).not.toBe(sectionId);
    expect(await copiedFrom("courseSection", newItems[0]!.sectionId!)).toBe(sectionId);

    // «Erstatt fra fil» på kilden: avvist, og kilden har fortsatt sitt ene element.
    const replaced = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: envelope, mode: "replaceExisting", targetId: sourceId });
    expect(replaced.status, show(replaced)).toBe(400);
    expect(replaced.body.error).toBe("import_mode_unsupported");
    expect(await prisma.courseItem.findMany({ where: { courseId: sourceId }, select: { sectionId: true } })).toEqual([{ sectionId }]);

    // KONTROLL: «Oppdater dette kurset» på kilden, fra kursets egen eksport med en endret tekst. Seksjonen er forfatterens egen, så
    // den får en ny versjon og ingen kopi: verken kurset eller seksjonen får en kobling, og ingenting nytt peker på seksjonen
    // utover kopien fra «Importer som nytt kurs» over.
    const changed = JSON.parse(JSON.stringify(envelope));
    changed.course.course.items[0].section.bodyMarkdown = L("Endret tekst.");
    const updated = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: changed, mode: "updateExisting", targetId: sourceId });
    expect(updated.status, show(updated)).toBe(201);
    expect(updated.body.summary).toMatchObject({ updatedSections: 1, createdSections: 0, clonedIds: [] });
    const after = await prisma.courseItem.findMany({ where: { courseId: sourceId }, select: { sectionId: true } });
    expect(after).toEqual([{ sectionId }]);
    expect(await copiedFrom("courseSection", sectionId)).toBeNull();
    expect(await copiedFrom("course", sourceId)).toBeNull();
    expect(await prisma.courseSection.count({ where: { copiedFromId: sectionId } })).toBe(1);
  });

  it("«Dupliser kurs» kobler; en arkivert kopi telles ikke; en arkivert original står som arkivert; slettes originalen, står kopien uten kobling", async () => {
    const source = await prisma.course.create({ data: { title: JSON.stringify(L(`1153 kurs ${RUN}`)) }, select: { id: true } });
    const first = await request(app).post(`/api/admin/content/courses/${source.id}/duplicate`).set(admin);
    const second = await request(app).post(`/api/admin/content/courses/${source.id}/duplicate`).set(admin);
    expect([first.status, second.status], show(first)).toEqual([201, 201]);
    const [copyA, copyB] = [first.body.course.id as string, second.body.course.id as string];
    expect(await copiedFrom("course", copyA)).toBe(source.id);

    const listRow = async (id: string) => ((await request(app).get("/api/admin/content/courses").set(admin)).body.courses as Array<{ id: string; copiedFrom: unknown; copyCount: number }>).find((c) => c.id === id);
    expect((await listRow(source.id))?.copyCount).toBe(2);
    await prisma.course.update({ where: { id: copyB }, data: { archivedAt: new Date() } });
    expect((await listRow(source.id))?.copyCount).toBe(1);
    const detail = await request(app).get(`/api/admin/content/courses/${source.id}`).set(admin);
    expect(detail.body.course.copies.map((c: { id: string }) => c.id)).toEqual([copyA]);

    await prisma.course.update({ where: { id: source.id }, data: { archivedAt: new Date() } });
    expect((await listRow(copyA))?.copiedFrom).toMatchObject({ id: source.id, archived: true });

    await prisma.course.delete({ where: { id: source.id } });
    expect(await copiedFrom("course", copyA)).toBeNull();
    expect((await listRow(copyA))?.copiedFrom).toBeNull();
  });
});
