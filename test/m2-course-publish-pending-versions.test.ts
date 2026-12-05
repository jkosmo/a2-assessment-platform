// 2.101.0: «publiser alle nye versjoner» i et kurs, med ETT svar. #1140 etappe 3b: det er ikke lenger et eget steg. Forfatterens nye
// versjoner i kurset står i kursdetaljen (`newVersions`) og går ut med kursets «Publiser» (`POST …/draft/publish`, uten utkast med
// kursets teller), med kursets ene svar. Rutene `publish-pending` og `-versioned` svarer 409 client_outdated
// (test/m2-module-pass-per-course-934-5a3.test.ts, «de gamle kontraktene»).
//
// Det testen måler, og hvorfor:
//   - Nye versjoner på LEVENDE elementer er med. Kaskaden for kurspublisering (#734) så bare
//     elementer som aldri var publisert — det var hullet.
//   - Det forfatteren så, er det som publiseres (409 ellers).
//   - Alt eller ingenting: et element som mangler et språk, stopper alle.
//   - Andres elementer publiseres ikke herfra.

import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { courseRevision } from "./support/courseRevision.js";

const L = (s: string) => JSON.stringify({ "en-GB": s, nb: s, nn: s });
const bareBokmaal = (s: string) => JSON.stringify({ nb: s });
let seq = 0;

async function smoUser(stamp: string) {
  const externalId = `smo-pending-${stamp}`;
  const user = await prisma.user.create({
    data: { externalId, email: `${externalId}@company.com`, name: "Fagansvarlig" },
    select: { id: true },
  });
  const headers = { "x-user-id": externalId, "x-user-email": `${externalId}@company.com`, "x-user-name": "Fagansvarlig", "x-user-roles": "SUBJECT_MATTER_OWNER" };
  return { id: user.id, headers };
}

/** En levende seksjon (v1) med en nyere versjon (v2) lagt klar. */
async function sectionWithPendingVersion(stamp: string, v2Body: string) {
  const section = await prisma.courseSection.create({ data: { title: L(`Seksjon ${stamp}`) }, select: { id: true } });
  const v1 = await prisma.courseSectionVersion.create({ data: { sectionId: section.id, versionNo: 1, bodyMarkdown: L("v1"), publishedAt: new Date() }, select: { id: true } });
  await prisma.courseSection.update({ where: { id: section.id }, data: { activeVersionId: v1.id } });
  const v2 = await prisma.courseSectionVersion.create({ data: { sectionId: section.id, versionNo: 2, bodyMarkdown: v2Body }, select: { id: true } });
  return { sectionId: section.id, v1Id: v1.id, v2Id: v2.id };
}

/** En levende modul (v1) med en nyere versjon (v2) lagt klar, og eventuelt én deltaker som har bestått v1. */
async function moduleWithPendingVersion(stamp: string, opts: { passed?: boolean } = {}) {
  const module = await prisma.module.create({ data: { title: L(`Modul ${stamp}`) }, select: { id: true } });
  const v1 = await prisma.moduleVersion.create({
    data: { moduleId: module.id, versionNo: 1, assessmentMode: "MCQ_ONLY", publishedAt: new Date(), taskText: L("v1") },
    select: { id: true },
  });
  await prisma.module.update({ where: { id: module.id }, data: { activeVersionId: v1.id } });
  const v2 = await prisma.moduleVersion.create({
    data: { moduleId: module.id, versionNo: 2, assessmentMode: "MCQ_ONLY", taskText: L("v2 — justert") },
    select: { id: true },
  });
  let certificationId: string | null = null;
  if (opts.passed) {
    const user = await prisma.user.create({ data: { externalId: `part-${stamp}`, email: `part-${stamp}@company.com`, name: "Deltaker" }, select: { id: true } });
    const submission = await prisma.submission.create({
      data: { userId: user.id, moduleId: module.id, moduleVersionId: v1.id, submissionStatus: "COMPLETED", deliveryType: "text", responseJson: "{}", submittedAt: new Date() },
      select: { id: true },
    });
    const decision = await prisma.assessmentDecision.create({
      data: { submissionId: submission.id, moduleVersionId: v1.id, decisionType: "AUTOMATIC", passFailTotal: true, totalScore: 90, mcqScaledScore: 30, practicalScaledScore: 60, decisionReason: "Pass", redFlagsJson: "[]", finalisedAt: new Date() },
      select: { id: true },
    });
    const cert = await prisma.certificationStatus.create({
      data: { userId: user.id, moduleId: module.id, latestDecisionId: decision.id, status: "ACTIVE", passedAt: new Date() },
      select: { id: true },
    });
    // Som `recordModulePassFromDecision` gjør ved et bestått. Fra #1192 punkt 1 leses tallet «har bestått» herfra.
    await prisma.modulePass.create({ data: { userId: user.id, moduleId: module.id, submissionId: submission.id, decisionId: decision.id, moduleVersionId: v1.id, passedAt: new Date() } });
    certificationId = cert.id;
  }
  return { moduleId: module.id, v1Id: v1.id, v2Id: v2.id, certificationId };
}

async function publishedCourse(stamp: string, items: Array<{ type: "SECTION"; id: string } | { type: "MODULE"; id: string }>) {
  const course = await prisma.course.create({ data: { title: L(`Kurs ${stamp}`), publishedAt: new Date() }, select: { id: true } });
  await prisma.courseItem.createMany({
    data: items.map((item, index) => ({
      courseId: course.id,
      itemType: item.type,
      sortOrder: index,
      ...(item.type === "SECTION" ? { sectionId: item.id } : { moduleId: item.id }),
    })),
  });
  return course.id;
}

async function own(userId: string, contentType: "COURSE" | "SECTION" | "MODULE", contentId: string) {
  await prisma.contentOwner.create({ data: { contentType, contentId, userId } });
}

async function activeSectionVersion(sectionId: string) {
  return (await prisma.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersionId: true } })).activeVersionId;
}
async function activeModuleVersion(moduleId: string) {
  return (await prisma.module.findUniqueOrThrow({ where: { id: moduleId }, select: { activeVersionId: true } })).activeVersionId;
}

describe("#1140 etappe 3b (fra 2.101.0) — de nye versjonene i et kurs går ut med kursets «Publiser»", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function scenario() {
    const stamp = `pending-${Date.now()}-${seq++}`;
    const smo = await smoUser(stamp);
    const section = await sectionWithPendingVersion(`${stamp}-s`, L("v2 — justert seksjon"));
    const tested = await moduleWithPendingVersion(`${stamp}-a`, { passed: true });
    const untested = await moduleWithPendingVersion(`${stamp}-b`);
    const foreign = await moduleWithPendingVersion(`${stamp}-c`);
    const courseId = await publishedCourse(stamp, [
      { type: "SECTION", id: section.sectionId },
      { type: "MODULE", id: tested.moduleId },
      { type: "MODULE", id: untested.moduleId },
      { type: "MODULE", id: foreign.moduleId },
    ]);
    await own(smo.id, "COURSE", courseId);
    await own(smo.id, "SECTION", section.sectionId);
    await own(smo.id, "MODULE", tested.moduleId);
    await own(smo.id, "MODULE", untested.moduleId);
    // `foreign` eies av ingen andre enn administrator — en annens modul i kurset.
    return { smo, section, tested, untested, foreign, courseId };
  }

  const newVersionsIn = async (courseId: string, headers: Record<string, string>) => {
    const res = await request(app).get(`/api/admin/content/courses/${courseId}`).set(headers);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    return res.body.course.newVersions;
  };
  const publishEdition = async (courseId: string, headers: Record<string, string>, body: Record<string, unknown>) =>
    request(app).post(`/api/admin/content/courses/${courseId}/draft/publish`).set(headers)
      .send({ loaded: { expectedRevision: await courseRevision(courseId) }, ...body });

  it("kursdetaljen viser nye versjoner på levende elementer, og andres elementer for seg", async () => {
    const { smo, section, tested, untested, foreign, courseId } = await scenario();
    const shown = await newVersionsIn(courseId, smo.headers);
    expect(shown.items.map((i: { id: string; versionId: string; isNew: boolean }) => [i.id, i.versionId, i.isNew])).toEqual([
      [section.sectionId, section.v2Id, false],
      [tested.moduleId, tested.v2Id, false],
      [untested.moduleId, untested.v2Id, false],
    ]);
    expect(shown.leftOut.map((i: { id: string; reason: string }) => [i.id, i.reason])).toEqual([[foreign.moduleId, "not_owned"]]);
    expect(shown.publishable).toBe(true);

    // Kaskadens forhåndsvisning lister dem også nå, merket som nye versjoner (de går ut med kurset).
    const preview = await request(app).get(`/api/admin/content/courses/${courseId}/publish-preview`).set(smo.headers);
    expect(preview.status).toBe(200);
    expect(preview.body.unpublishedItems.map((i: { id: string; newVersion?: boolean }) => [i.id, i.newVersion])).toEqual([
      [section.sectionId, true],
      [tested.moduleId, true],
      [untested.moduleId, true],
    ]);
  });

  it("et annet sett enn det forfatteren så, gir 409 og publiserer ingenting", async () => {
    const { smo, section, tested, courseId } = await scenario();
    const res = await publishEdition(courseId, smo.headers, { versionIds: [section.v2Id, tested.v2Id] });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe("pending_versions_changed");
    expect(await activeSectionVersion(section.sectionId)).toBe(section.v1Id);
  });

  it("alt eget publiseres, beståtten står, og andres modul er urørt", async () => {
    const { smo, section, tested, untested, foreign, courseId } = await scenario();
    const res = await publishEdition(courseId, smo.headers, { versionIds: [section.v2Id, tested.v2Id, untested.v2Id] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.publishedItems).toHaveLength(3);
    expect(await activeSectionVersion(section.sectionId)).toBe(section.v2Id);
    // Versjonen selv er merket publisert — ellers melder eksporten den levende seksjonen som utkast
    // (funnet av stage-testen 2.101.0).
    const v2 = await prisma.courseSectionVersion.findUniqueOrThrow({ where: { id: section.v2Id }, select: { publishedAt: true, publishedBy: true } });
    expect(v2.publishedAt).not.toBeNull();
    expect(v2.publishedBy).toBe(smo.id);
    expect(await activeModuleVersion(tested.moduleId)).toBe(tested.v2Id);
    expect(await activeModuleVersion(untested.moduleId)).toBe(untested.v2Id);
    expect(await activeModuleVersion(foreign.moduleId)).toBe(foreign.v1Id);
    const cert = await prisma.certificationStatus.findUniqueOrThrow({ where: { id: tested.certificationId! }, select: { status: true } });
    expect(cert.status).toBe("ACTIVE");

    // Ingenting igjen å publisere for denne forfatteren.
    expect((await newVersionsIn(courseId, smo.headers)).items).toEqual([]);
  });

  it("alt eller ingenting: en seksjon som mangler et språk, stopper alle", async () => {
    const stamp = `pending-blocked-${Date.now()}-${seq++}`;
    const smo = await smoUser(stamp);
    const section = await sectionWithPendingVersion(`${stamp}-s`, bareBokmaal("v2 bare på bokmål"));
    const module = await moduleWithPendingVersion(`${stamp}-a`);
    const courseId = await publishedCourse(stamp, [{ type: "SECTION", id: section.sectionId }, { type: "MODULE", id: module.moduleId }]);
    await own(smo.id, "COURSE", courseId);
    await own(smo.id, "SECTION", section.sectionId);
    await own(smo.id, "MODULE", module.moduleId);

    const shown = await newVersionsIn(courseId, smo.headers);
    expect(shown.publishable).toBe(false);
    const blocked = shown.items.find((i: { id: string }) => i.id === section.sectionId);
    expect(blocked.publishable).toBe(false);
    expect(blocked.blockers[0]).toMatchObject({ code: "translation_incomplete" });

    const res = await publishEdition(courseId, smo.headers, { versionIds: [section.v2Id, module.v2Id] });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error).toBe("course_pending_blocked");
    expect(await activeSectionVersion(section.sectionId)).toBe(section.v1Id);
    expect(await activeModuleVersion(module.moduleId)).toBe(module.v1Id);
  });

  it("bare kursets eier: en annen fagansvarlig ser ingen nye versjoner, og får 403 på publiseringen", async () => {
    const { section, tested, untested, courseId } = await scenario();
    const stranger = await smoUser(`stranger-${Date.now()}-${seq++}`);
    expect(await newVersionsIn(courseId, stranger.headers)).toBeNull();
    const res = await publishEdition(courseId, stranger.headers, { versionIds: [section.v2Id, tested.v2Id, untested.v2Id] });
    expect(res.status).toBe(403);
    expect(await activeSectionVersion(section.sectionId)).toBe(section.v1Id);
  });
});
