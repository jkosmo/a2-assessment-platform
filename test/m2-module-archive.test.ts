import request from "supertest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { criterionInAllLanguages } from "./support/criteria.js";

const adminHeaders = {
  "x-user-id": "admin-1",
  "x-user-email": "admin@company.com",
  "x-user-name": "Platform Admin",
};

describe("Module archive and restore (#258)", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function createBareModule(titleSuffix: string) {
    const res = await request(app)
      .post("/api/admin/content/modules")
      .set(adminHeaders)
      .send({
        title: {
          "en-GB": `Archive Test Module ${titleSuffix}`,
          nb: `Arkivtestmodul ${titleSuffix}`,
          nn: `Arkivtestmodul ${titleSuffix}`,
        },
        // The description is participant-visible in the module list, so #896 S4 gates it as
        // content. One of these modules gets published, so all three locales are needed.
        description: {
          "en-GB": "For archive flow testing.",
          nb: "For testing av arkivflyten.",
          nn: "For testing av arkivflyten.",
        },
      });
    expect(res.status).toBe(201);
    return res.body.module.id as string;
  }

  it("archives an unpublished module and hides it from the main list", async () => {
    const moduleId = await createBareModule(String(Date.now()));

    // Visible in main list before archiving
    const listBefore = await request(app).get("/api/admin/content/modules").set(adminHeaders);
    expect(listBefore.status).toBe(200);
    expect((listBefore.body.modules as Array<{ id: string }>).some((m) => m.id === moduleId)).toBe(true);

    // Archive
    const archiveRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/archive`)
      .set(adminHeaders);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.moduleId).toBe(moduleId);
    expect(archiveRes.body.archivedAt).toBeTruthy();

    // Hidden from main list
    const listAfter = await request(app).get("/api/admin/content/modules").set(adminHeaders);
    expect(listAfter.status).toBe(200);
    expect((listAfter.body.modules as Array<{ id: string }>).some((m) => m.id === moduleId)).toBe(false);

    // Visible in archive list
    const archiveList = await request(app).get("/api/admin/content/modules/archive").set(adminHeaders);
    expect(archiveList.status).toBe(200);
    expect((archiveList.body.modules as Array<{ id: string }>).some((m) => m.id === moduleId)).toBe(true);
  });

  it("restores an archived module back to the main list", async () => {
    const moduleId = await createBareModule(`restore-${Date.now()}`);

    await request(app).post(`/api/admin/content/modules/${moduleId}/archive`).set(adminHeaders).expect(200);

    // Restore
    const restoreRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/restore`)
      .set(adminHeaders);
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.moduleId).toBe(moduleId);

    // Back in main list
    const mainList = await request(app).get("/api/admin/content/modules").set(adminHeaders);
    expect((mainList.body.modules as Array<{ id: string }>).some((m) => m.id === moduleId)).toBe(true);

    // Gone from archive list
    const archiveList = await request(app).get("/api/admin/content/modules/archive").set(adminHeaders);
    expect((archiveList.body.modules as Array<{ id: string }>).some((m) => m.id === moduleId)).toBe(false);
  });

  // #705/I3: archiving a published module (not used in any course) now auto-unpublishes it
  // atomically instead of erroring "must unpublish first". The course-use lock (G2) is covered
  // separately in m2-content-lifecycle.test.ts.
  it("auto-unpublishes a published module when archiving it (not in any course)", async () => {
    const moduleId = await createBareModule(`published-${Date.now()}`);

    // Create minimal content and publish
    const rubricRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/rubric-versions`)
      .set(adminHeaders)
      .send({
        criteria: { task_comprehension: criterionInAllLanguages() },
        scalingRule: { practical_weight: 70, max_total: 4 },
        active: true,
      });
    expect(rubricRes.status).toBe(201);

    const promptRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/prompt-template-versions`)
      .set(adminHeaders)
      .send({
        systemPrompt: "You are an evaluator.",
        userPromptTemplate: "Evaluate the submission.",
        examples: [],
        active: true,
      });
    expect(promptRes.status).toBe(201);

    const mcqRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`)
      .set(adminHeaders)
      .send({
        title: "Archive Block MCQ",
        active: true,
        // Three locales: this set is published below and #896 S4 gates MCQ content too.
        questions: [
          {
            stem: { "en-GB": "Q?", nb: "Sp?", nn: "Sp?" },
            options: [
              { "en-GB": "A", nb: "A", nn: "A" },
              { "en-GB": "B", nb: "B", nn: "B" },
            ],
            correctAnswer: { "en-GB": "A", nb: "A", nn: "A" },
            rationale: { "en-GB": "A is correct.", nb: "A er riktig.", nn: "A er rett." },
          },
        ],
      });
    expect(mcqRes.status).toBe(201);

    const mvRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/module-versions`)
      .set(adminHeaders)
      .send({
        // Three locales: this version is published below, and #896 S4 blocks publishing a
        // version that is missing a language. The test is about archive/unpublish.
        taskText: {
          "en-GB": "Submit your response.",
          nb: "Lever svaret ditt.",
          nn: "Lever svaret ditt.",
        },
        rubricVersionId: rubricRes.body.rubricVersion.id,
        promptTemplateVersionId: promptRes.body.promptTemplateVersion.id,
        mcqSetVersionId: mcqRes.body.mcqSetVersion.id,
      });
    expect(mvRes.status).toBe(201);

    const pubRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/module-versions/${mvRes.body.moduleVersion.id}/publish`)
      .set(adminHeaders);
    expect(pubRes.status).toBe(200);

    // Archive now succeeds and auto-unpublishes (I3): the module ends up archived + unpublished.
    const archiveRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/archive`)
      .set(adminHeaders);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.archivedAt).toBeTruthy();

    const module = await prisma.module.findUnique({
      where: { id: moduleId },
      select: { activeVersionId: true, archivedAt: true },
    });
    expect(module?.activeVersionId).toBeNull();
    expect(module?.archivedAt).toBeTruthy();
  });

  it("blocks archiving an already-archived module", async () => {
    const moduleId = await createBareModule(`double-${Date.now()}`);
    await request(app).post(`/api/admin/content/modules/${moduleId}/archive`).set(adminHeaders).expect(200);

    const secondArchive = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/archive`)
      .set(adminHeaders);
    expect(secondArchive.status).toBe(400);
    expect(secondArchive.body.message).toMatch(/already archived/);
  });

  it("blocks restoring a non-archived module", async () => {
    const moduleId = await createBareModule(`restore-not-archived-${Date.now()}`);

    const restoreRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/restore`)
      .set(adminHeaders);
    expect(restoreRes.status).toBe(400);
    expect(restoreRes.body.message).toMatch(/not archived/);
  });

  it("filters archive list by search term", async () => {
    const unique = `srch-${Date.now()}`;
    const moduleId = await createBareModule(unique);
    await request(app).post(`/api/admin/content/modules/${moduleId}/archive`).set(adminHeaders).expect(200);

    const matchRes = await request(app)
      .get(`/api/admin/content/modules/archive?search=${unique}`)
      .set(adminHeaders);
    expect(matchRes.status).toBe(200);
    expect((matchRes.body.modules as Array<{ id: string }>).some((m) => m.id === moduleId)).toBe(true);

    const noMatchRes = await request(app)
      .get("/api/admin/content/modules/archive?search=nomatch-xyz-99999")
      .set(adminHeaders);
    expect(noMatchRes.status).toBe(200);
    expect((noMatchRes.body.modules as Array<{ id: string }>).some((m) => m.id === moduleId)).toBe(false);
  });

  it("records audit events for archive and restore", async () => {
    const moduleId = await createBareModule(`audit-${Date.now()}`);

    await request(app).post(`/api/admin/content/modules/${moduleId}/archive`).set(adminHeaders).expect(200);
    await request(app).post(`/api/admin/content/modules/${moduleId}/restore`).set(adminHeaders).expect(200);

    const archiveAudit = await prisma.auditEvent.findFirst({
      where: { entityType: "module", entityId: moduleId, action: "module_archived" },
    });
    expect(archiveAudit).toBeTruthy();

    const restoreAudit = await prisma.auditEvent.findFirst({
      where: { entityType: "module", entityId: moduleId, action: "module_restored" },
    });
    expect(restoreAudit).toBeTruthy();
  });
});
