import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";

// #1211: planen (`assessmentBlueprint`) foreslår et antall flervalgsspørsmål. Modulens egen publisering så aldri planen, fordi
// modulbunten utelot den, mens publisering gjennom kurset leste den rett fra databasen. En ren fritekstmodul laget med KI kunne
// derfor publiseres fra modulsida, men stoppet kurset. Og en lagring uten planen fjernet den fra modulen.

const headers = {
  "x-user-id": "admin-blueprint-1211",
  "x-user-email": "admin-blueprint-1211@company.com",
  "x-user-name": "Blueprint Admin",
  "x-user-roles": "ADMINISTRATOR",
};
const tre = (base: string) => ({ "en-GB": `${base} EN`, nb: `${base} NB`, nn: `${base} NN` });
const rubric = {
  criteria: { clarity: { label: { "en-GB": "Clarity", nb: "Klarhet", nn: "Klarleik" }, maxScore: 5, weight: 1, candidateVisible: true } },
  scalingRule: { max_total: 5 },
};
const promptTemplate = { systemPrompt: "You assess.", userPromptTemplate: "Assess: {{answer}}" };
const question = (n: number) => ({ stem: tre(`Q${n}?`), options: [tre("A"), tre("B")], correctAnswer: tre("A"), rationale: tre("Because.") });
const PLAN = JSON.stringify({ learningObjectives: [], keyTopics: [], mcqProfile: { suggestedCount: 8 } });

type Mode = "FREETEXT_ONLY" | "FREETEXT_PLUS_MCQ";

function versionBody(assessmentMode: Mode, questions: number) {
  return {
    assessmentMode,
    taskText: tre("Task"),
    assessorExpectedContent: tre("Guidance"),
    rubric,
    promptTemplate,
    ...(questions > 0 ? { mcqSet: { title: tre("Set"), questions: Array.from({ length: questions }, (_, i) => question(i + 1)) } } : {}),
  };
}

async function createModule(assessmentMode: Mode, questions: number) {
  const created = await request(app).post("/api/admin/content/modules").set(headers).send({ title: tre("Plan"), certificationLevel: "foundation" });
  expect(created.status).toBe(201);
  const moduleId = created.body.module.id as string;
  const version = await request(app)
    .post(`/api/admin/content/modules/${moduleId}/versions`)
    .set(headers)
    .send({ ...versionBody(assessmentMode, questions), assessmentBlueprint: PLAN });
  expect(version.status, JSON.stringify(version.body)).toBe(201);
  return moduleId;
}

async function latestVersion(moduleId: string) {
  return prisma.moduleVersion.findFirstOrThrow({ where: { moduleId }, orderBy: { versionNo: "desc" }, select: { id: true, versionNo: true, assessmentBlueprint: true } });
}

async function publishModule(moduleId: string) {
  const { id } = await latestVersion(moduleId);
  return request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${id}/publish`).set(headers).send({});
}

async function createCourse(moduleId: string) {
  const course = await request(app).post("/api/admin/content/courses").set(headers).send({ title: tre("Course"), description: tre("Description") });
  expect(course.status).toBe(201);
  const courseId = course.body.course.id as string;
  const items = await request(app).put(`/api/admin/content/courses/${courseId}/items`).set(headers).send({ items: [{ type: "MODULE", moduleId }] });
  expect(items.status).toBe(204);
  return courseId;
}

const publishCourse = (courseId: string) =>
  request(app).post(`/api/admin/content/courses/${courseId}/publish`).set(headers).send({ publishItems: true });

async function courseBlockers(courseId: string, moduleId: string) {
  const preview = await request(app).get(`/api/admin/content/courses/${courseId}/publish-preview`).set(headers);
  expect(preview.status).toBe(200);
  const item = (preview.body.unpublishedItems as Array<{ id: string; blockers: Array<{ code: string; params?: Record<string, unknown> }> }>).find((i) => i.id === moduleId);
  return item?.blockers ?? [];
}

describe("#1211 — samme modul, samme svar fra modulsida og kurset", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("en ren fritekstmodul med plan kan publiseres gjennom kurset", async () => {
    const moduleId = await createModule("FREETEXT_ONLY", 0);
    const courseId = await createCourse(moduleId);
    expect(await courseBlockers(courseId, moduleId)).toEqual([]);
    const published = await publishCourse(courseId);
    expect(published.status, JSON.stringify(published.body)).toBe(200);
  });

  it("… og fra modulsida", async () => {
    const published = await publishModule(await createModule("FREETEXT_ONLY", 0));
    expect(published.status, JSON.stringify(published.body)).toBe(200);
  });

  it("færre spørsmål enn planen foreslo stopper ingen av dørene", async () => {
    const viaCourse = await createModule("FREETEXT_PLUS_MCQ", 2);
    expect((await publishCourse(await createCourse(viaCourse))).status).toBe(200);
    expect((await publishModule(await createModule("FREETEXT_PLUS_MCQ", 2))).status).toBe(200);
  });

  it("en modul med flervalg, uten spørsmål, stoppes begge steder med samme kode og tall", async () => {
    // Lagringen krever et spørsmålssett, så en slik versjon lages rett i databasen (gamle rader).
    const moduleId = await createModule("FREETEXT_PLUS_MCQ", 1);
    await prisma.moduleVersion.updateMany({ where: { moduleId }, data: { mcqSetVersionId: null } });

    const fromModule = await publishModule(moduleId);
    expect(fromModule.status).toBe(422);
    const issue = (fromModule.body.issues as Array<{ code: string; severity: string; params?: unknown }>).find((i) => i.severity === "blocking");
    expect(issue).toMatchObject({ code: "MCQ_COUNT_FAR_BELOW_BLUEPRINT", params: { suggested: 8 } });

    const courseId = await createCourse(moduleId);
    expect(await courseBlockers(courseId, moduleId)).toEqual([
      expect.objectContaining({ code: "MCQ_COUNT_FAR_BELOW_BLUEPRINT", params: { suggested: 8 } }),
    ]);
    expect((await publishCourse(courseId)).status).toBe(422);
  });
});

describe("#1211 — planen følger modulen", () => {
  it("planen er med i eksporten, og kopien får den («Dupliser»)", async () => {
    const moduleId = await createModule("FREETEXT_ONLY", 0);
    const exported = await request(app).get(`/api/admin/content/modules/${moduleId}/export-package`).set(headers);
    expect(exported.status).toBe(200);
    expect(exported.body.envelope.module.activeVersion.assessmentBlueprint).toBe(PLAN);
    const imported = await request(app).post("/api/admin/content/modules/import").set(headers).send({ payload: exported.body.envelope, mode: "createNew" });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    expect((await latestVersion(imported.body.moduleId)).assessmentBlueprint).toBe(PLAN);
  });

  it("«Oppdater dette kurset» med en fil fra før 2.230.0 (uten planen) lager ingen ny versjon av en uendret modul", async () => {
    const moduleId = await createModule("FREETEXT_ONLY", 0);
    const courseId = await createCourse(moduleId);
    const eksporter = async () => {
      const exported = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(headers);
      expect(exported.status).toBe(200);
      return exported.body.envelope;
    };
    const update = (payload: unknown) =>
      request(app).post("/api/admin/content/courses/import").set(headers).send({ payload, mode: "updateExisting", targetId: courseId });

    const gammel = await eksporter();
    expect(gammel.course.course.items[0].module.activeVersion.assessmentBlueprint).toBe(PLAN);
    gammel.course.course.items[0].module.activeVersion.assessmentBlueprint = null;
    const uendret = await update(gammel);
    expect(uendret.status, JSON.stringify(uendret.body)).toBeLessThan(300);
    expect(await latestVersion(moduleId)).toMatchObject({ versionNo: 1, assessmentBlueprint: PLAN });

    // Kontroll: en annen plan i fila er en endring. Oppdateringen over talte kurset opp, så fila må være ny.
    const ny = await eksporter();
    const annenPlan = JSON.stringify({ mcqProfile: { suggestedCount: 3 } });
    ny.course.course.items[0].module.activeVersion.assessmentBlueprint = annenPlan;
    const endret = await update(ny);
    expect(endret.status, JSON.stringify(endret.body)).toBeLessThan(300);
    expect(await latestVersion(moduleId)).toMatchObject({ versionNo: 2, assessmentBlueprint: annenPlan });

    // En endret modul i en fil uten planen: ny versjon, og modulen beholder planen sin.
    const endretTekst = await eksporter();
    const versjon = endretTekst.course.course.items[0].module.activeVersion;
    versjon.taskText = tre("Annen oppgave");
    versjon.assessmentBlueprint = null;
    const medTekst = await update(endretTekst);
    expect(medTekst.status, JSON.stringify(medTekst.body)).toBeLessThan(300);
    expect(await latestVersion(moduleId)).toMatchObject({ versionNo: 3, assessmentBlueprint: annenPlan });
  });

  it("modulbunten har planen, så modulsida kan sende den videre", async () => {
    const moduleId = await createModule("FREETEXT_ONLY", 0);
    const bundle = await request(app).get(`/api/admin/content/modules/${moduleId}/export`).set(headers);
    expect(bundle.status).toBe(200);
    expect(bundle.body.moduleExport.versions.moduleVersions[0].assessmentBlueprint).toBe(PLAN);
  });

  it("en lagring uten planen beholder den forrige; en ny plan erstatter den", async () => {
    const moduleId = await createModule("FREETEXT_ONLY", 0);
    const save = (extra: Record<string, unknown>) =>
      request(app).post(`/api/admin/content/modules/${moduleId}/versions`).set(headers).send({ ...versionBody("FREETEXT_ONLY", 0), ...extra });

    expect((await save({})).status).toBe(201);
    expect(await latestVersion(moduleId)).toMatchObject({ versionNo: 2, assessmentBlueprint: PLAN });

    const nyPlan = JSON.stringify({ mcqProfile: { suggestedCount: 5 } });
    expect((await save({ assessmentBlueprint: nyPlan })).status).toBe(201);
    expect(await latestVersion(moduleId)).toMatchObject({ versionNo: 3, assessmentBlueprint: nyPlan });
  });
});
