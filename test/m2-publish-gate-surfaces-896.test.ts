import request from "supertest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";

// #896 S4, surface coverage. A gate on one route is not a gate — it is a detour sign.
//
// Publishing a module version can happen through four doors:
//   1. POST /modules/:id/module-versions/:vid/publish  — the author's own action (covered in
//      m2-publish-translation-gate-896.test.ts)
//   2. POST /admin/courses/:id/publish with publishItems — the cascade, covered here
//   3. import with autoPublish — covered here
//   4. calibration threshold publish — deliberately exempt; it re-publishes an already-live
//      version with new thresholds and no new text. See the note on
//      publishModuleVersionWithThresholds.
//
// Door 2 matters most: without it, "add the module to a course and publish the course" is a
// one-click bypass, and the participant sees the same half-translated module either way.

const adminHeaders = {
  "x-user-id": "admin-s4-surfaces",
  "x-user-email": "admin-s4-surfaces@company.com",
  "x-user-name": "Surface Admin",
  "x-user-roles": "ADMINISTRATOR",
};

const rubric = {
  criteria: { clarity: { label: { "en-GB": "Clarity", nb: "Klarhet", nn: "Klarleik" }, maxScore: 5, weight: 1, candidateVisible: true } },
  scalingRule: { max_total: 5 },
};
const promptTemplate = { systemPrompt: "You assess.", userPromptTemplate: "Assess: {{answer}}" };
const threeLocales = (base: string) => ({ "en-GB": `${base} EN`, nb: `${base} NB`, nn: `${base} NN` });
// MCQ content is gated too — see the note in m2-publish-translation-gate-896.test.ts.
const mcqSet = {
  title: threeLocales("Set"),
  questions: [
    {
      stem: threeLocales("Q?"),
      options: [threeLocales("A"), threeLocales("B")],
      correctAnswer: threeLocales("A"),
      rationale: threeLocales("Because."),
    },
  ],
};

async function createModule(taskText: unknown) {
  const moduleRes = await request(app)
    .post("/api/admin/content/modules")
    .set(adminHeaders)
    .send({ title: threeLocales("Cascade gate"), certificationLevel: "foundation" });
  expect(moduleRes.status).toBe(201);
  const moduleId = moduleRes.body.module.id as string;

  const versionRes = await request(app)
    .post(`/api/admin/content/modules/${moduleId}/versions`)
    .set(adminHeaders)
    .send({
      taskText,
      assessorExpectedContent: threeLocales("Guidance"),
      rubric,
      promptTemplate,
      mcqSet,
    });
  expect(versionRes.status).toBe(201);
  return moduleId;
}

async function createCourseWith(moduleId: string) {
  const courseRes = await request(app)
    .post("/api/admin/content/courses")
    .set(adminHeaders)
    .send({ title: threeLocales("Course"), description: threeLocales("Course description") });
  expect(courseRes.status).toBe(201);
  const courseId = courseRes.body.course.id as string;

  const itemsRes = await request(app)
    .put(`/api/admin/content/courses/${courseId}/items`)
    .set(adminHeaders)
    .send({ items: [{ type: "MODULE", moduleId }] });
  expect(itemsRes.status).toBe(204);
  return courseId;
}

describe("#896 S4 translation gate — every publish door", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("blocks the course cascade when a module in it is missing a locale", async () => {
    const moduleId = await createModule({ nb: "Norsk oppgave", "en-GB": "English task" });
    const courseId = await createCourseWith(moduleId);

    const preview = await request(app)
      .get(`/api/admin/content/courses/${courseId}/publish-preview`)
      .set(adminHeaders);
    expect(preview.status).toBe(200);
    // The preview is what the confirm dialog reads; it has to show the module as un-publishable,
    // otherwise the author confirms a cascade that then fails.
    const moduleItem = (preview.body.unpublishedItems as Array<Record<string, unknown>>)
      .find((item) => item.id === moduleId);
    expect(moduleItem?.publishable).toBe(false);
    const blockers = moduleItem?.blockers as Array<{ code: string; message: string }>;
    expect(blockers.some((b) => b.code === "translation_incomplete")).toBe(true);
    // The dialog prints `message` verbatim beside blockers written in Norwegian, so this one has
    // to read as a sentence — not as a leaked "taskText: missing nn".
    const message = blockers.find((b) => b.code === "translation_incomplete")!.message;
    expect(message).toContain("oppgavetekst");
    expect(message).toContain("nn");

    const publishRes = await request(app)
      .post(`/api/admin/content/courses/${courseId}/publish`)
      .set(adminHeaders)
      .send({ publishItems: true });
    expect(publishRes.status).toBe(422);

    // Nothing published: neither the module nor the course.
    const moduleAfter = await prisma.module.findUnique({ where: { id: moduleId }, select: { activeVersionId: true } });
    expect(moduleAfter?.activeVersionId).toBeNull();
    const courseAfter = await prisma.course.findUnique({ where: { id: courseId }, select: { publishedAt: true } });
    expect(courseAfter?.publishedAt).toBeNull();

    await request(app).delete(`/api/admin/content/courses/${courseId}`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/modules/${moduleId}`).set(adminHeaders);
  });

  it("lets the course cascade through when every module is fully translated", async () => {
    const moduleId = await createModule(threeLocales("Task"));
    const courseId = await createCourseWith(moduleId);

    const publishRes = await request(app)
      .post(`/api/admin/content/courses/${courseId}/publish`)
      .set(adminHeaders)
      .send({ publishItems: true });
    expect(publishRes.status).toBe(200);

    const moduleAfter = await prisma.module.findUnique({ where: { id: moduleId }, select: { activeVersionId: true } });
    expect(moduleAfter?.activeVersionId).not.toBeNull();

    await request(app).post(`/api/admin/content/courses/${courseId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/courses/${courseId}`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/modules/${moduleId}`).set(adminHeaders);
  });

  // Import auto-publish mirrors "the source was live, so the copy should be live". That is the
  // right default — but only for a package that would survive the gate. A package missing a
  // language must still IMPORT (throwing away someone's import over a translation gap is worse
  // than the gap), it just must not go live: it lands as a draft, which is the agreed import
  // model anyway.
  it("imports a package missing a locale as a draft instead of auto-publishing it", async () => {
    const moduleId = await createModule(threeLocales("Task"));
    const versions = await prisma.moduleVersion.findMany({
      where: { moduleId },
      orderBy: { versionNo: "desc" },
      take: 1,
      select: { id: true },
    });
    const publishRes = await request(app)
      .post(`/api/admin/content/modules/${moduleId}/module-versions/${versions[0]!.id}/publish`)
      .set(adminHeaders)
      .send({});
    expect(publishRes.status).toBe(200);

    const exportRes = await request(app)
      .get(`/api/admin/content/modules/${moduleId}/export-package`)
      .set(adminHeaders);
    expect(exportRes.status).toBe(200);
    const envelope = exportRes.body.envelope;
    expect(envelope.module.activeVersion.audit.publishedAt).toBeTruthy();

    // Knock one language out of the package, as a hand-built or single-language export would be.
    delete envelope.module.activeVersion.taskText.nn;

    const importRes = await request(app)
      .post("/api/admin/content/modules/import")
      .set(adminHeaders)
      .send({ payload: envelope, mode: "createNew" });
    expect(importRes.status, JSON.stringify(importRes.body)).toBe(201);
    // #995: svaret SIER at modulen ble holdt tilbake. Returtypen strupte flagget, så ruta kunne ikke
    // sende det videre — kalleren trodde pakken gikk live. Kursimport har hatt dette siden #957.
    expect(importRes.body.heldBackByTranslationGate).toBe(true);
    const importedId = importRes.body.moduleId as string;

    const imported = await prisma.module.findUnique({
      where: { id: importedId },
      select: { activeVersionId: true },
    });
    expect(imported?.activeVersionId).toBeNull();

    await request(app).delete(`/api/admin/content/modules/${importedId}`).set(adminHeaders);
    await request(app).post(`/api/admin/content/modules/${moduleId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/modules/${moduleId}`).set(adminHeaders);
  });

  // A published course whose module is not live is worse than an unpublished course: the
  // participant opens it and hits "module not available". publishCourse only checks that a module
  // ITEM exists, not that it is publishable — so the course has to wait for its modules.
  it("keeps an imported course as a draft when one of its modules is held back", async () => {
    const moduleId = await createModule(threeLocales("Task"));
    const courseId = await createCourseWith(moduleId);
    const versions = await prisma.moduleVersion.findMany({
      where: { moduleId },
      orderBy: { versionNo: "desc" },
      take: 1,
      select: { id: true },
    });
    await request(app)
      .post(`/api/admin/content/modules/${moduleId}/module-versions/${versions[0]!.id}/publish`)
      .set(adminHeaders)
      .send({})
      .expect(200);
    await request(app)
      .post(`/api/admin/content/courses/${courseId}/publish`)
      .set(adminHeaders)
      .send({})
      .expect(200);

    const exportRes = await request(app)
      .get(`/api/admin/content/courses/${courseId}/export-package`)
      .set(adminHeaders);
    expect(exportRes.status, JSON.stringify(exportRes.body)).toBe(200);
    // The course envelope nests one level deeper than the module one: envelope.course.course.
    const envelope = exportRes.body.envelope;
    const coursePayload = envelope.course.course;
    expect(coursePayload.audit.publishedAt).toBeTruthy();

    // Knock a language out of the module inside the course package.
    const courseItem = (coursePayload.items ?? coursePayload.modules)[0];
    delete courseItem.module.activeVersion.taskText.nn;

    const importRes = await request(app)
      .post("/api/admin/content/courses/import")
      .set(adminHeaders)
      .send({ payload: envelope, mode: "createNew" });
    expect(importRes.status, JSON.stringify(importRes.body)).toBe(201);

    const importedCourse = await prisma.course.findUnique({
      where: { id: importRes.body.courseId as string },
      select: { publishedAt: true, items: { select: { moduleId: true } } },
    });
    expect(importedCourse?.publishedAt).toBeNull();
    const importedModuleId = importedCourse?.items.find((item) => item.moduleId)?.moduleId;
    const importedModule = await prisma.module.findUnique({
      where: { id: importedModuleId! },
      select: { activeVersionId: true },
    });
    expect(importedModule?.activeVersionId).toBeNull();

    await request(app).delete(`/api/admin/content/courses/${importRes.body.courseId}`).set(adminHeaders);
    await request(app).post(`/api/admin/content/courses/${courseId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/courses/${courseId}`).set(adminHeaders);
    await request(app).post(`/api/admin/content/modules/${moduleId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/modules/${moduleId}`).set(adminHeaders);
  });

  // #1003 gjaldt en import som tok et LEVENDE kurs av lufta (`replaceExisting` + holdt tilbake av gaten): overgangen skulle ha
  // sitt eget spor (`course_unpublished` med grunn).
  // #1140 etappe 4b: `replaceExisting` finnes ikke lenger for kurs, så ingen import kan ta et levende kurs ned. Testen måler nå det:
  // en fil som mangler et språk, lagt inn med «Oppdater dette kurset», lar kurset stå publisert, modulen deltakerne tar er den
  // samme versjonen, og det er ikke noe `course_unpublished`-spor. Sikkerhetsnettet for et nytt kurs (sporet med grunn) dekkes av
  // test/unit/course-import-held-back-957.test.ts.
  it("#1003 / #1140 4b: an update-import with a missing locale never takes a live course down; replaceExisting is refused", async () => {
    const moduleId = await createModule(threeLocales("Task"));
    const courseId = await createCourseWith(moduleId);
    const versions = await prisma.moduleVersion.findMany({ where: { moduleId }, orderBy: { versionNo: "desc" }, take: 1, select: { id: true } });
    await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${versions[0]!.id}/publish`).set(adminHeaders).send({}).expect(200);
    await request(app).post(`/api/admin/content/courses/${courseId}/publish`).set(adminHeaders).send({}).expect(200);
    const live = async () => ({
      course: await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { publishedAt: true, versionMajor: true, versionMinor: true, contentRevision: true, items: { orderBy: { sortOrder: "asc" }, select: { moduleId: true, sectionId: true } } } }),
      activeVersionId: (await prisma.module.findUniqueOrThrow({ where: { id: moduleId }, select: { activeVersionId: true } })).activeVersionId,
    });
    const before = await live();
    expect(before.course.publishedAt).toBeTruthy();
    expect(before.activeVersionId).toBe(versions[0]!.id);

    const exportRes = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(adminHeaders);
    expect(exportRes.status).toBe(200);
    const envelope = exportRes.body.envelope;
    const courseItem = (envelope.course.course.items ?? envelope.course.course.modules)[0];
    delete courseItem.module.activeVersion.taskText.nn;

    // Den fjernede veien: avvist før noe skrives.
    const replaceRes = await request(app)
      .post("/api/admin/content/courses/import")
      .set(adminHeaders)
      .send({ payload: envelope, mode: "replaceExisting", targetId: courseId });
    expect(replaceRes.status, JSON.stringify(replaceRes.body)).toBe(400);
    expect(replaceRes.body.error).toBe("import_mode_unsupported");
    expect(await live()).toEqual(before);

    const importRes = await request(app)
      .post("/api/admin/content/courses/import")
      .set(adminHeaders)
      .send({ payload: envelope, mode: "updateExisting", targetId: courseId });
    expect(importRes.status, JSON.stringify(importRes.body)).toBe(201);
    expect(importRes.body.draft).toMatchObject({ revision: 1 });

    // Kurset deltakerne ser, er som før: publisert, samme liste, samme levende modulversjon. Den ufullstendige teksten er en ny,
    // upublisert versjon.
    expect(await live()).toEqual(before);
    const newest = await prisma.moduleVersion.findFirstOrThrow({ where: { moduleId }, orderBy: { versionNo: "desc" }, select: { id: true, publishedAt: true } });
    expect(newest.id).not.toBe(versions[0]!.id);
    expect(newest.publishedAt).toBeNull();
    expect(await prisma.auditEvent.count({ where: { entityType: "course", entityId: courseId, action: "course_unpublished" } })).toBe(0);

    await request(app).delete(`/api/admin/content/courses/${courseId}/draft`).set(adminHeaders);
    await request(app).post(`/api/admin/content/courses/${courseId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/courses/${courseId}`).set(adminHeaders);
    await request(app).post(`/api/admin/content/modules/${moduleId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/modules/${moduleId}`).set(adminHeaders);
  });

  // Hull QA-porten pekte på (2026-10-12): `replaceExisting` med en fil der kurset og modulen er UTKAST
  // lot et publisert målkurs stå publisert med en modul uten aktiv versjon — «modul ikke tilgjengelig».
  // #1140 etappe 4b: `replaceExisting` finnes ikke lenger for kurs, så hullet kan ikke oppstå: fila avvises (400), og kurset står
  // publisert med modulens levende versjon. Det som sto her om at målkurset ble tatt ned med sporet `import_unpublished_module`, er
  // tatt ut. Kontrollen med `createNew` står.
  it("en utkastfil: replaceExisting avvises og målkurset står som det er; createNew lager et upublisert kurs som ikke meldes som holdt tilbake", async () => {
    const moduleId = await createModule(threeLocales("Task"));
    const courseId = await createCourseWith(moduleId);
    const versions = await prisma.moduleVersion.findMany({ where: { moduleId }, orderBy: { versionNo: "desc" }, take: 1, select: { id: true } });
    await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${versions[0]!.id}/publish`).set(adminHeaders).send({}).expect(200);
    await request(app).post(`/api/admin/content/courses/${courseId}/publish`).set(adminHeaders).send({}).expect(200);

    const exportRes = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(adminHeaders);
    expect(exportRes.status).toBe(200);
    const envelope = exportRes.body.envelope;
    // En fil der kurset og modulen er utkast (som en fil fra skillet, eller et upublisert kurs).
    envelope.course.course.audit.publishedAt = null;
    for (const item of envelope.course.course.items ?? []) if (item.module) item.module.activeVersion.audit.publishedAt = null;

    const importRes = await request(app).post("/api/admin/content/courses/import").set(adminHeaders).send({ payload: envelope, mode: "replaceExisting", targetId: courseId });
    expect(importRes.status, JSON.stringify(importRes.body)).toBe(400);
    expect(importRes.body.error).toBe("import_mode_unsupported");

    const after = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { publishedAt: true, items: { select: { moduleId: true } } } });
    expect(after.publishedAt).not.toBeNull();
    expect(after.items.map((i) => i.moduleId)).toEqual([moduleId]);
    expect((await prisma.module.findUniqueOrThrow({ where: { id: moduleId }, select: { activeVersionId: true } })).activeVersionId).toBe(versions[0]!.id);
    expect(await prisma.auditEvent.count({ where: { entityType: "course", entityId: courseId, action: "course_unpublished" } })).toBe(0);

    // Kontroll: createNew av samme utkastfil lager et upublisert kurs uten å melde «holdt tilbake».
    const nytt = await request(app).post("/api/admin/content/courses/import").set(adminHeaders).send({ payload: envelope, mode: "createNew" });
    expect(nytt.status).toBe(201);
    expect(nytt.body.heldBackByTranslationGate).toBe(false);
    expect((await prisma.course.findUniqueOrThrow({ where: { id: nytt.body.courseId }, select: { publishedAt: true } })).publishedAt).toBeNull();

    await request(app).delete(`/api/admin/content/courses/${nytt.body.courseId}`).set(adminHeaders);
    await request(app).post(`/api/admin/content/courses/${courseId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/courses/${courseId}`).set(adminHeaders);
    await request(app).post(`/api/admin/content/modules/${moduleId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/modules/${moduleId}`).set(adminHeaders);
  });

  it("still auto-publishes an imported package that has every locale", async () => {
    const moduleId = await createModule(threeLocales("Task"));
    const versions = await prisma.moduleVersion.findMany({
      where: { moduleId },
      orderBy: { versionNo: "desc" },
      take: 1,
      select: { id: true },
    });
    await request(app)
      .post(`/api/admin/content/modules/${moduleId}/module-versions/${versions[0]!.id}/publish`)
      .set(adminHeaders)
      .send({})
      .expect(200);

    const exportRes = await request(app)
      .get(`/api/admin/content/modules/${moduleId}/export-package`)
      .set(adminHeaders);
    expect(exportRes.status).toBe(200);

    const importRes = await request(app)
      .post("/api/admin/content/modules/import")
      .set(adminHeaders)
      .send({ payload: exportRes.body.envelope, mode: "createNew" });
    expect(importRes.status).toBe(201);

    const imported = await prisma.module.findUnique({
      where: { id: importRes.body.moduleId as string },
      select: { activeVersionId: true },
    });
    expect(imported?.activeVersionId).not.toBeNull();

    await request(app).post(`/api/admin/content/modules/${importRes.body.moduleId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/modules/${importRes.body.moduleId}`).set(adminHeaders);
    await request(app).post(`/api/admin/content/modules/${moduleId}/unpublish`).set(adminHeaders);
    await request(app).delete(`/api/admin/content/modules/${moduleId}`).set(adminHeaders);
  });
});
