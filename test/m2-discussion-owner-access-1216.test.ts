import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";

// #1216: den som får e-posten om et spørsmål, kan åpne tråden og svare uten å være tildelt kurset, og blir ikke deltaker av det.
// Eieren her har BARE deltakerrollen: en fagansvarlig slapp inn også før, så testen ville ikke målt eierskapet.

const idPrefix = `disc-1216-${Date.now()}`;
const headers = (suffix: string, roles: string, locale = "nb") => ({
  "x-user-id": `${idPrefix}-${suffix}`,
  "x-user-email": `${idPrefix}-${suffix}@example.com`,
  "x-user-name": `User ${suffix}`,
  "x-user-roles": roles,
  "x-locale": locale,
});
const owner = headers("owner", "PARTICIPANT");
const otherOwner = headers("other-owner", "PARTICIPANT");
const learner = headers("learner", "PARTICIPANT");
const outsider = headers("outsider", "PARTICIPANT");
const admin = headers("admin", "ADMINISTRATOR");

const ids: Record<string, string> = {};
const courseIds: string[] = [];
let courseId = "";
let threadId = "";

async function makeUser(suffix: string) {
  const user = await prisma.user.create({
    data: { externalId: `${idPrefix}-${suffix}`, name: `User ${suffix}`, email: `${idPrefix}-${suffix}@example.com` },
    select: { id: true },
  });
  ids[suffix] = user.id;
}

async function makeCourse(ownerId: string) {
  const course = await prisma.course.create({
    data: {
      title: JSON.stringify({ "en-GB": "Fire safety", nb: "Brannvern", nn: "Brannvern nynorsk" }),
      publishedAt: new Date(),
      enrollmentPolicy: "RESTRICTED",
    },
    select: { id: true },
  });
  courseIds.push(course.id);
  await prisma.contentOwner.create({ data: { contentType: "COURSE", contentId: course.id, userId: ownerId } });
  return course.id;
}

const thread = () => `/api/courses/${courseId}/discussions/${threadId}`;

describe("#1216: eieren åpner spørsmålet uten å være tildelt kurset", () => {
  beforeAll(async () => {
    for (const suffix of ["owner", "other-owner", "learner", "outsider"]) await makeUser(suffix);
    courseId = await makeCourse(ids.owner);
    await makeCourse(ids["other-owner"]);
    await prisma.courseEnrollment.create({ data: { userId: ids.learner, courseId, source: "INDIVIDUAL" } });
    const asked = await request(app).post(`/api/courses/${courseId}/discussions`).set(learner).send({ kind: "QUESTION", title: "Hvor er slukkeren?", bodyMarkdown: "Jeg finner den ikke." });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    threadId = asked.body.thread.id;
  });

  afterAll(async () => {
    await prisma.contentOwner.deleteMany({ where: { contentId: { in: courseIds } } });
    await prisma.discussionThread.deleteMany({ where: { courseId: { in: courseIds } } });
    await prisma.courseEnrollment.deleteMany({ where: { courseId: { in: courseIds } } });
    await prisma.course.deleteMany({ where: { id: { in: courseIds } } });
    await prisma.user.deleteMany({ where: { externalId: { startsWith: idPrefix } } });
    await prisma.$disconnect();
  });

  it("eieren leser tråden, med kursets navn på sitt språk, og svarer", async () => {
    const read = await request(app).get(thread()).set(owner);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.thread.title).toBe("Hvor er slukkeren?");
    expect(read.body.course).toEqual({ id: courseId, title: "Brannvern", discussionsEnabled: true });
    const english = await request(app).get(thread()).set(headers("owner", "PARTICIPANT", "en-GB"));
    expect(english.body.course.title).toBe("Fire safety");

    const reply = await request(app).post(`${thread()}/replies`).set(owner).send({ bodyMarkdown: "Ved utgangen." });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    const seen = await request(app).get(thread()).set(learner);
    expect(seen.body.thread.replies).toHaveLength(1);
  });

  it("eieren blir ikke deltaker av å svare: ikke i «Mine kurs», kurset selv, Status eller kursrapporten", async () => {
    const mine = await request(app).get("/api/courses").set(owner);
    expect(mine.status).toBe(200);
    expect(mine.body.courses.map((c: { id: string }) => c.id)).not.toContain(courseId);
    expect((await request(app).get(`/api/courses/${courseId}`).set(owner)).status).toBe(404);
    expect(await prisma.courseEnrollment.count({ where: { courseId, userId: ids.owner } })).toBe(0);

    const status = await request(app).get(`/api/cohort-status/course/${courseId}`).set(admin);
    expect(status.status).toBe(200);
    expect(status.body.total).toBe(1);

    const report = await request(app).get(`/api/reports/courses/details?selectedCourseId=${courseId}`).set(admin);
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    const text = JSON.stringify(report.body);
    expect(text).toContain("User learner");
    expect(text).not.toContain("User owner");
  });

  it("eieren modererer ikke: låse, feste og slette andres innlegg krever fagansvarlig", async () => {
    expect((await request(app).patch(thread()).set(owner).send({ lock: true })).status).toBe(403);
    expect((await request(app).patch(thread()).set(owner).send({ pinned: true })).status).toBe(403);
    expect((await request(app).delete(thread()).set(owner)).status).toBe(403);
  });

  it("administratoren åpner tråden og svarer uten å eie kurset", async () => {
    expect((await request(app).get(thread()).set(admin)).status).toBe(200);
    expect((await request(app).post(`${thread()}/replies`).set(admin).send({ bodyMarkdown: "Enig." })).status).toBe(201);
  });

  it("kontroll: en deltaker uten tildeling, og en eier av et ANNET kurs, får 404 på å lese, liste og svare", async () => {
    for (const person of [outsider, otherOwner]) {
      const read = await request(app).get(thread()).set(person);
      expect(read.status).toBe(404);
      expect(read.body.error).toBe("course_not_found");
      expect((await request(app).get(`/api/courses/${courseId}/discussions`).set(person)).status).toBe(404);
      expect((await request(app).post(`${thread()}/replies`).set(person).send({ bodyMarkdown: "Hei" })).status).toBe(404);
    }
  });

  it("en fagansvarlig med rollen bare i innloggingen følger tråden, og får e-post om et nytt svar", async () => {
    // Slik er det i prod. Et filter på lagrede roller ville tatt e-posten fra hen, uten at noen så det.
    const smo = headers("smo", "SUBJECT_MATTER_OWNER");
    expect((await request(app).put(`${thread()}/subscription`).set(smo)).status).toBe(200);
    expect(await prisma.roleAssignment.count({ where: { user: { externalId: smo["x-user-id"] }, appRole: "SUBJECT_MATTER_OWNER" } })).toBe(0);
    await prisma.discussionSubscription.deleteMany({ where: { threadId, user: { externalId: { not: smo["x-user-id"] } } } });
    const before = new Date();
    expect((await request(app).post(`${thread()}/replies`).set(owner).send({ bodyMarkdown: "Ett svar til." })).status).toBe(201);
    const events = await prisma.auditEvent.findMany({
      where: { entityId: threadId, timestamp: { gte: before }, action: { in: ["participant_notification_sent", "participant_notification_failed"] } },
    });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].metadataJson)).toMatchObject({ notificationType: "discussion_reply_created", recipientCount: 1 });
  });

  it("er diskusjonen slått av, kan eieren lese, og siden får vite at det ikke kan svares", async () => {
    await prisma.course.update({ where: { id: courseId }, data: { discussionsEnabled: false } });
    const read = await request(app).get(thread()).set(owner);
    expect(read.status).toBe(200);
    expect(read.body.course.discussionsEnabled).toBe(false);
    expect((await request(app).post(`${thread()}/replies`).set(owner).send({ bodyMarkdown: "Hei" })).status).toBe(403);
    await prisma.course.update({ where: { id: courseId }, data: { discussionsEnabled: true } });
  });

  it("et avpublisert kurs er stengt også for eieren", async () => {
    const { publishedAt } = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { publishedAt: true } });
    await prisma.course.update({ where: { id: courseId }, data: { publishedAt: null } });
    expect((await request(app).get(thread()).set(owner)).status).toBe(404);
    await prisma.course.update({ where: { id: courseId }, data: { publishedAt } });
    expect((await request(app).get(thread()).set(owner)).status).toBe(200);
  });
});
