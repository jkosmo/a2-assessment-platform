// #1179 skive 2 (doc/design/PLAN_1179_FORKAST_UTKAST.md; produkteier 29.11.2026): «Forkast utkast» for seksjoner, gjennom rutene.
//   - utkastene over den publiserte slettes, arbeidstittelen blir den publiserte versjonens, detaljen og lista sier publisert, og
//     deltakeren har sett det samme hele veien;
//   - neste lagring får et nytt nummer; figurene står (spørsmål 1);
//   - 409 for et gammelt nummer og en gammel tittel; avvist for en seksjon som aldri er publisert.
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin", "x-user-roles": "ADMINISTRATOR" };
const deltaker = { "x-user-id": `d-1179s-${RUN}`, "x-user-email": `d.1179s.${RUN}@x.test`, "x-user-name": "Deltaker", "x-user-roles": "PARTICIPANT", "x-locale": "nb" };
const tre = (text: string) => ({ "en-GB": `${text} EN`, nb: text, nn: `${text} NN` });
const show = (r: request.Response) => JSON.stringify(r.body).slice(0, 400);
let seq = 0;
const tag = (name: string) => `1179s ${name} ${RUN}-${seq++}`;

afterAll(async () => {
  await prisma.$disconnect();
});

type Detail = { id: string; title: string; versionNo: number; activeVersionId: string | null; hasUnpublishedChanges: boolean; discardable: { keepsVersionNo: number } | null };
async function detail(sectionId: string): Promise<Detail> {
  const res = await request(app).get(`/api/admin/content/sections/${sectionId}`).set(admin);
  expect(res.status, show(res)).toBe(200);
  return res.body.section as Detail;
}
async function publishedSection(title: string) {
  const res = await request(app).post("/api/admin/content/sections").set(admin).send({ title: tre(title), bodyMarkdown: tre("Publisert tekst.") });
  expect(res.status, show(res)).toBe(201);
  expect(res.body.section.activeVersionId).not.toBeNull();
  return res.body.section.id as string;
}
async function saveAsTab(sectionId: string, title: string, body: string) {
  const tab = await detail(sectionId);
  const res = await request(app).put(`/api/admin/content/sections/${sectionId}`).set(admin)
    .send({ title: tre(title), bodyMarkdown: tre(body), expectedVersionNo: tab.versionNo, expectedTitle: tab.title });
  expect(res.status, show(res)).toBe(200);
  return res.body.section as Detail;
}
const discard = (sectionId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/admin/content/sections/${sectionId}/discard-draft`).set(admin).send(body);
async function listRow(sectionId: string) {
  const res = await request(app).get("/api/admin/content/sections").set(admin);
  expect(res.status).toBe(200);
  return (res.body.sections as Array<{ id: string; lifecycle: string; discardable: { keepsVersionNo: number } | null }>).find((s) => s.id === sectionId)!;
}
async function courseWith(sectionId: string) {
  const course = await prisma.course.create({
    data: { title: JSON.stringify(tre(tag("kurs"))), publishedAt: new Date(), enrollmentPolicy: "OPEN", items: { create: [{ itemType: "SECTION", sectionId, sortOrder: 0 }] } },
    select: { id: true },
  });
  return course.id;
}
async function participantTitle(courseId: string, sectionId: string) {
  const reader = await request(app).get(`/api/courses/${courseId}/sections/${sectionId}`).set(deltaker);
  expect(reader.status, show(reader)).toBe(200);
  return reader.body.title as string;
}

describe("#1179 skive 2: «Forkast utkast» for seksjoner", () => {
  it("sletter utkastene, setter arbeidstittelen tilbake; detaljen og lista sier publisert; deltakeren ser det samme hele veien", async () => {
    const name = tag("forkast");
    const sectionId = await publishedSection(name);
    await prisma.user.upsert({ where: { externalId: deltaker["x-user-id"] }, update: {}, create: { externalId: deltaker["x-user-id"], email: deltaker["x-user-email"], name: "Deltaker" } });
    const courseId = await courseWith(sectionId);
    const before = await participantTitle(courseId, sectionId);
    await saveAsTab(sectionId, `${name} utkast`, "Utkast 1.");
    const tab = await saveAsTab(sectionId, `${name} utkast 2`, "Utkast 2.");
    expect(tab.discardable).toEqual({ keepsVersionNo: 1 });
    expect((await listRow(sectionId)).discardable).toEqual({ keepsVersionNo: 1 });
    expect(await participantTitle(courseId, sectionId)).toBe(before);

    const res = await discard(sectionId, { expectedVersionNo: tab.versionNo, expectedTitle: tab.title });
    expect(res.status, show(res)).toBe(200);
    expect(res.body.section.hasUnpublishedChanges).toBe(false);
    expect(res.body.section.discardable).toBeNull();
    expect(JSON.parse(res.body.section.title)).toEqual(tre(name));
    expect(await prisma.courseSectionVersion.count({ where: { sectionId } })).toBe(1);
    expect((await listRow(sectionId)).lifecycle).toBe("published");
    expect(await participantTitle(courseId, sectionId)).toBe(before);

    const next = await saveAsTab(sectionId, `${name} etterpå`, "Etterpå.");
    expect(next.versionNo).toBe(4);
  });

  it("figurene står etter forkastingen (spørsmål 1)", async () => {
    const sectionId = await publishedSection(tag("figur"));
    // Figurraden er per seksjon, delt av alle versjonene; den lages rett i databasen (ingen fil trengs for å måle at raden står).
    const asset = await prisma.sectionAsset.create({
      data: { sectionId, filename: `fig-${RUN}.png`, mimeType: "image/png", blobPath: `test/${RUN}.png`, sizeBytes: 4 },
      select: { id: true },
    });
    const tab = await saveAsTab(sectionId, tag("figur utkast"), `Med figur ![](asset:${asset.id}).`);
    expect((await discard(sectionId, { expectedVersionNo: tab.versionNo, expectedTitle: tab.title })).status).toBe(200);
    expect(await prisma.sectionAsset.count({ where: { id: asset.id } })).toBe(1);
  });

  it("409 for et gammelt nummer og en gammel tittel, og ingenting slettes", async () => {
    const sectionId = await publishedSection(tag("konflikt"));
    const tab = await saveAsTab(sectionId, tag("konflikt utkast"), "Utkast.");
    expect((await discard(sectionId, { expectedVersionNo: tab.versionNo - 1, expectedTitle: tab.title })).status).toBe(409);
    expect((await discard(sectionId, { expectedVersionNo: tab.versionNo, expectedTitle: JSON.stringify(tre("Annet")) })).status).toBe(409);
    expect(await prisma.courseSectionVersion.count({ where: { sectionId } })).toBe(2);
  });

  it("aldri publisert: avvist med section_not_published, og knappen vises ikke; uten utkast: 409", async () => {
    const created = await request(app).post("/api/admin/content/sections").set(admin).send({ title: tre(tag("utkast")), bodyMarkdown: tre("Bare utkast."), draft: true });
    expect(created.status, show(created)).toBe(201);
    const sectionId = created.body.section.id as string;
    const tab = await detail(sectionId);
    expect(tab.discardable).toBeNull();
    const res = await discard(sectionId, { expectedVersionNo: tab.versionNo, expectedTitle: tab.title });
    expect(res.status, show(res)).toBeGreaterThanOrEqual(400);
    expect(res.body.error ?? res.body.code).toBe("section_not_published");

    const published = await publishedSection(tag("uten utkast"));
    const clean = await detail(published);
    expect(clean.discardable).toBeNull();
    expect((await discard(published, { expectedVersionNo: clean.versionNo, expectedTitle: clean.title })).status).toBe(409);
  });
});
