// #1179 skive 1 (doc/design/PLAN_1179_FORKAST_UTKAST.md; produkteier 29.11.2026, doc/DECISIONS.md «Forkast utkast for moduler og
// seksjoner»): «Forkast utkast» for moduler, gjennom rutene (supertest).
//   - utkastene over den publiserte slettes, arbeidstittelen og -beskrivelsen blir den publiserte versjonens, lista sier publisert;
//   - neste lagring får et nytt nummer (et forkastet nummer brukes aldri på nytt);
//   - kriteriene bare utkastet brukte, beholdes, men neste lagring tar dem ikke tilbake (spørsmål 1);
//   - kontroll: et utkast under den aktive og en publisert versjon over den står; da kan ingenting forkastes;
//   - 409 for et gammelt nummer og en gammel tittel; avvist for en modul som aldri er publisert, og for en som ikke er din;
//   - en kursfil med det forkastede utkastet avvises ved import (spørsmål 4).
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { criterionInAllLanguages } from "./support/criteria.js";

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin" };
const L = (text: string) => ({ "en-GB": `${text} EN`, nb: text, nn: `${text} NN` });
const show = (r: request.Response) => JSON.stringify(r.body).slice(0, 400);
let seq = 0;

afterAll(async () => {
  await prisma.$disconnect();
});

const promptTemplate = { systemPrompt: L("Sys"), userPromptTemplate: L("Eval"), examples: [] };
const mcqSet = { title: L("MCQ"), questions: [{ stem: L("1+1?"), options: [L("2"), L("3")], correctAnswer: L("2"), rationale: L("Matte") }] };
const rubric = (criterion: string) => ({ criteria: { [criterion]: criterionInAllLanguages() }, scalingRule: { practical_weight: 70, max_total: 20 } });

async function createModule(name: string) {
  const created = await request(app).post("/api/admin/content/modules").set(admin).send({ title: L(`${name} ${RUN}-${seq++}`), description: L("Beskrivelse"), certificationLevel: "basic" });
  expect(created.status, show(created)).toBe(201);
  return created.body.module.id as string;
}
async function save(moduleId: string, body: Record<string, unknown> = {}) {
  const res = await request(app).post(`/api/admin/content/modules/${moduleId}/versions`).set(admin).send({
    taskText: L("Oppgave"), assessorExpectedContent: L("Forventet"), rubric: rubric("relevance"), promptTemplate, mcqSet, ...body,
  });
  expect(res.status, show(res)).toBe(201);
  return res.body.moduleVersion as { id: string; versionNo: number };
}
const publish = (moduleId: string, versionId: string) =>
  request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${versionId}/publish`).set(admin).send({});
async function libraryRow(moduleId: string) {
  const list = await request(app).get("/api/admin/content/modules/library").set(admin);
  expect(list.status).toBe(200);
  return (list.body.modules as Array<{ id: string; lifecycle: string; latestVersionNo: number; storedTitle: string; discardable: { keepsVersionNo: number } | null }>)
    .find((m) => m.id === moduleId)!;
}
async function bundle(moduleId: string) {
  const res = await request(app).get(`/api/admin/content/modules/${moduleId}/export`).set(admin);
  expect(res.status, show(res)).toBe(200);
  return res.body.moduleExport;
}
const discard = (moduleId: string, body: Record<string, unknown>, headers: Record<string, string> = admin) =>
  request(app).post(`/api/admin/content/modules/${moduleId}/discard-draft`).set(headers).send(body);
const moduleRow = (id: string) => prisma.module.findUniqueOrThrow({ where: { id }, select: { title: true, description: true, discardedUpToVersionNo: true } });

/** En publisert v1 og to utkast (v2, v3) med nytt navn og nye kriterier. */
async function publishedWithDraft(name: string) {
  const moduleId = await createModule(name);
  const v1 = await save(moduleId);
  expect((await publish(moduleId, v1.id)).status).toBe(200);
  const published = await prisma.moduleVersion.findUniqueOrThrow({ where: { id: v1.id }, select: { title: true, description: true, rubricVersionId: true } });
  await save(moduleId, { title: L(`Utkastnavn ${RUN}`), description: L("Utkastbeskrivelse"), rubric: rubric("utkastkriterium") });
  const v3 = await save(moduleId, { title: L(`Utkastnavn 2 ${RUN}`) });
  return { moduleId, v1, v3, published };
}

describe("#1179 skive 1: «Forkast utkast» for moduler", () => {
  it("sletter utkastene, setter arbeidstittelen og -beskrivelsen tilbake, og lista sier publisert; neste lagring får et nytt nummer", async () => {
    const { moduleId, v1, v3, published } = await publishedWithDraft("1179 forkast");
    const before = await libraryRow(moduleId);
    // Lista har bare den nyeste versjonen: den sier hvilken som står igjen; bundelen har alle numrene.
    expect(before.discardable).toEqual({ keepsVersionNo: 1 });
    expect((await bundle(moduleId)).module.discardable).toEqual({ versionNos: [2, 3], keepsVersionNo: 1 });

    const res = await discard(moduleId, { expectedVersionNo: before.latestVersionNo, expectedTitle: before.storedTitle });
    expect(res.status, show(res)).toBe(200);
    expect(res.body).toMatchObject({ discardedVersionNos: [2, 3], keptVersionNo: 1 });

    const versions = await prisma.moduleVersion.findMany({ where: { moduleId }, select: { id: true } });
    expect(versions.map((v) => v.id)).toEqual([v1.id]);
    expect(await moduleRow(moduleId)).toEqual({ title: published.title, description: published.description, discardedUpToVersionNo: 3 });
    const after = await libraryRow(moduleId);
    expect(after.lifecycle).toBe("published");
    expect(after.discardable).toBeNull();

    const next = await save(moduleId, {});
    expect(next.versionNo).toBe(4);
    expect(v3.versionNo).toBe(3);
  });

  it("kriteriene bare utkastet brukte, beholdes, men «ensure» gir den publiserte versjonens (spørsmål 1); KONTROLL: før forkastingen utkastets", async () => {
    const { moduleId, published } = await publishedWithDraft("1179 kriterier");
    const ensure = () => request(app).post(`/api/admin/content/modules/${moduleId}/rubric-versions/ensure`).set(admin).send({
      taskText: "Oppgave", assessorExpectedContent: "Forventet", certificationLevel: "basic", locale: "nb",
    });
    const draftRubric = (await ensure()).body.rubricVersion?.id as string;
    expect(draftRubric).not.toBe(published.rubricVersionId);
    const row = await libraryRow(moduleId);
    expect((await discard(moduleId, { expectedVersionNo: row.latestVersionNo, expectedTitle: row.storedTitle })).status).toBe(200);
    const reused = await ensure();
    expect(reused.status, show(reused)).toBeLessThan(300);
    expect(reused.body.rubricVersion?.id).toBe(published.rubricVersionId);
    // Radene står (spørsmål 1).
    expect(await prisma.rubricVersion.count({ where: { id: draftRubric } })).toBe(1);
  });

  it("KONTROLL: et utkast UNDER den aktive står; en publisert versjon over den aktive gjør at ingenting kan forkastes", async () => {
    const moduleId = await createModule("1179 under");
    const below = await save(moduleId);
    const v2 = await save(moduleId);
    expect((await publish(moduleId, v2.id)).status).toBe(200);
    const v3 = await save(moduleId);
    const row = await libraryRow(moduleId);
    expect(row.discardable).toEqual({ keepsVersionNo: 2 });
    expect((await bundle(moduleId)).module.discardable).toEqual({ versionNos: [3], keepsVersionNo: 2 });
    expect((await discard(moduleId, { expectedVersionNo: row.latestVersionNo, expectedTitle: row.storedTitle })).status).toBe(200);
    const left = await prisma.moduleVersion.findMany({ where: { moduleId }, select: { id: true }, orderBy: { versionNo: "asc" } });
    expect(left.map((v) => v.id)).toEqual([below.id, v2.id]);
    expect(v3.versionNo).toBe(3);

    // En publisert, ikke aktiv versjon over den aktive (en annen vei publiserte v4, og v2 ble satt tilbake som aktiv).
    const v4 = await save(moduleId);
    await prisma.moduleVersion.update({ where: { id: v4.id }, data: { publishedAt: new Date(), versionMajor: 1, versionMinor: 1 } });
    const row2 = await libraryRow(moduleId);
    expect(row2.discardable).toBeNull();
    const refused = await discard(moduleId, { expectedVersionNo: row2.latestVersionNo, expectedTitle: row2.storedTitle });
    expect(refused.status, show(refused)).toBe(409);
    expect(await prisma.moduleVersion.count({ where: { id: v4.id } })).toBe(1);
  });

  it("en gammel rad med innlevering, men uten publisering: 409, ikke 500, og ingenting slettes (planlesingen)", async () => {
    const { moduleId, v3 } = await publishedWithDraft("1179 innlevering");
    const user = await prisma.user.create({ data: { externalId: `d-1179-${RUN}`, email: `d.1179.${RUN}@x.test`, name: "Deltaker" }, select: { id: true } });
    await prisma.submission.create({ data: { userId: user.id, moduleId, moduleVersionId: v3.id, deliveryType: "text", submissionStatus: "COMPLETED", submittedAt: new Date() } });
    const row = await libraryRow(moduleId);
    const res = await discard(moduleId, { expectedVersionNo: row.latestVersionNo, expectedTitle: row.storedTitle });
    expect(res.status, show(res)).toBe(409);
    expect(await prisma.moduleVersion.count({ where: { moduleId } })).toBe(3);
  });

  it("409 for et gammelt nummer og en gammel tittel, og ingenting slettes; nummeret er påkrevd", async () => {
    const { moduleId } = await publishedWithDraft("1179 konflikt");
    const row = await libraryRow(moduleId);
    const stale = await discard(moduleId, { expectedVersionNo: row.latestVersionNo - 1, expectedTitle: row.storedTitle });
    expect(stale.status, show(stale)).toBe(409);
    const staleTitle = await discard(moduleId, { expectedVersionNo: row.latestVersionNo, expectedTitle: JSON.stringify(L("Noe annet")) });
    expect(staleTitle.status, show(staleTitle)).toBe(409);
    const missing = await discard(moduleId, {});
    expect(missing.status, show(missing)).toBe(400);
    expect(await prisma.moduleVersion.count({ where: { moduleId } })).toBe(3);
  });

  it("aldri publisert: avvist med module_not_published, og knappen vises ikke; en som ikke er din: 403", async () => {
    const moduleId = await createModule("1179 aldri publisert");
    await save(moduleId);
    const row = await libraryRow(moduleId);
    expect(row.discardable).toBeNull();
    const res = await discard(moduleId, { expectedVersionNo: row.latestVersionNo, expectedTitle: row.storedTitle });
    expect(res.status, show(res)).toBeGreaterThanOrEqual(400);
    expect(res.body.error ?? res.body.code).toBe("module_not_published");

    const { moduleId: other } = await publishedWithDraft("1179 andres");
    const stranger = { "x-user-id": `fremmed-${RUN}`, "x-user-email": `fremmed.${RUN}@x.test`, "x-user-name": "Fremmed", "x-user-roles": "SUBJECT_MATTER_OWNER" };
    const otherRow = await libraryRow(other);
    const forbidden = await discard(other, { expectedVersionNo: otherRow.latestVersionNo, expectedTitle: otherRow.storedTitle }, stranger);
    expect(forbidden.status, show(forbidden)).toBe(403);
    expect(await prisma.moduleVersion.count({ where: { moduleId: other } })).toBe(3);
  });
});

describe("#1179 skive 1 (spørsmål 4): en kursfil med det forkastede utkastet avvises", () => {
  it("«Oppdater kurs» med en fil eksportert mens utkastet fantes: origin_discarded, og ingenting skrives", async () => {
    const { moduleId } = await publishedWithDraft("1179 kursfil");
    const course = await request(app).post("/api/admin/content/courses").set(admin).send({ title: L(`1179 kurs ${RUN}`), certificationLevel: "basic", enrollmentPolicy: "OPEN" });
    expect(course.status, show(course)).toBe(201);
    const courseId = course.body.course.id as string;
    const items = await request(app).put(`/api/admin/content/courses/${courseId}/items`).set(admin).send({ items: [{ type: "MODULE", moduleId }] });
    expect(items.status, show(items)).toBe(204);
    const exported = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
    expect(exported.status, show(exported)).toBe(200);
    const file = exported.body.envelope ?? exported.body;

    const row = await libraryRow(moduleId);
    expect((await discard(moduleId, { expectedVersionNo: row.latestVersionNo, expectedTitle: row.storedTitle })).status).toBe(200);
    const count = await prisma.moduleVersion.count({ where: { moduleId } });

    const imported = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: file, mode: "updateExisting", targetId: courseId });
    expect(imported.status, show(imported)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(imported.body)).toContain("origin_discarded");
    expect(await prisma.moduleVersion.count({ where: { moduleId } })).toBe(count);
  });
});
