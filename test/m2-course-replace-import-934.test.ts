// #934 skive 3 (produkteier 2026-11-02): import med `replaceExisting` byttet ut alt innholdet i et kurs, og krevde et
// versjonssvar (mindre eller hovedversjon) når noen hadde kursbevis.
//
// #1140 etappe 4b: `replaceExisting` finnes ikke lenger for kurs. De tre testene som sto her (uten svar avvises importen; «major»
// gir 2.0 og «minor» 1.1; uten kursbevis kreves ikke noe svar) er tatt ut, for det de målte, er borte. Kursets versjon avgjøres nå
// bare ved «Publiser» av utkastet (test/m2-course-draft-1140-e2.test.ts), og «Oppdater dette kurset» skriver til utkastet uten å
// røre versjonen (test/m2-course-update-import-1095.test.ts). Testen som står igjen, låser at den gamle veien er stengt også for et
// kurs med kursbevis, med og uten versjonssvar, og at ingenting skrives. Gjennom ruta.
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { readSection } from "./support/participantFlow.js";

const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin" };
const tre = (nb: string) => ({ nb, nn: nb, "en-GB": nb });

async function seksjon(tittel: string) {
  const r = await request(app).post("/api/admin/content/sections").set(admin).send({ title: tre(tittel), bodyMarkdown: tre(`Tekst ${tittel}.`) });
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(201);
  const id = r.body.section.id as string;
  expect((await request(app).post(`/api/admin/content/sections/${id}/publish`).set(admin)).status).toBe(200);
  return id;
}

/** Et publisert lesekurs med én seksjon, og en deltaker som har lest den og fått kursbevis. */
async function kursMedBevis(tag: string) {
  const stempel = `${tag}-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const s = await seksjon(`934 erstatt ${stempel}`);
  // #1164: et nytt kurs er begrenset som standard; fiksturen trenger et åpent kurs og sier det.
  const opprettet = await request(app).post("/api/admin/content/courses").set(admin).send({ title: tre(`934 erstatt ${stempel}`), enrollmentPolicy: "OPEN" });
  expect(opprettet.status).toBe(201);
  const courseId = opprettet.body.course.id as string;
  expect((await request(app).put(`/api/admin/content/courses/${courseId}/items`).set(admin).send({ items: [{ type: "SECTION", sectionId: s }] })).status).toBe(204);
  expect((await request(app).post(`/api/admin/content/courses/${courseId}/publish`).set(admin)).status).toBe(200);
  const deltaker = { "x-user-id": `v934-erstatt-${stempel}`, "x-user-email": `v934.erstatt.${stempel}@company.com`, "x-user-name": "Deltaker", "x-user-roles": "PARTICIPANT" };
  expect((await readSection(app, deltaker, courseId, s)).status).toBe(204);
  await request(app).get("/api/courses/completions").set(deltaker);
  expect(await prisma.courseCompletion.count({ where: { courseId } })).toBe(1);
  const ut = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
  expect(ut.status, JSON.stringify(ut.body).slice(0, 300)).toBe(200);
  const fil = JSON.parse(JSON.stringify(ut.body.envelope ?? ut.body));
  return { courseId, fil };
}

const tilstand = async (courseId: string) => ({
  kurs: await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true, contentRevision: true, publishedAt: true, title: true } }),
  elementer: await prisma.courseItem.findMany({ where: { courseId }, orderBy: { sortOrder: "asc" }, select: { id: true, sectionId: true, moduleId: true } }),
  utkast: await prisma.courseDraft.count({ where: { courseId } }),
});

describe("#934 skive 3 / #1140 etappe 4b — replaceExisting finnes ikke lenger for kurs", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("et kurs med kursbevis: avvist med 400 import_mode_unsupported, med og uten versjonssvar, og ingenting skrives", async () => {
    const { courseId, fil } = await kursMedBevis("stengt");
    const før = await tilstand(courseId);
    expect(før.kurs).toMatchObject({ versionMajor: 1, versionMinor: 0 });
    // Fila endrer navnet, så en import som likevel slapp gjennom, ville synes på kursraden.
    fil.course.course.title = tre("934 erstatt — skal ikke inn");
    for (const version of [undefined, "major", "minor"]) {
      const svar = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "replaceExisting", targetId: courseId, ...(version ? { version } : {}) });
      expect(svar.status, `${version ?? "uten svar"}: ${JSON.stringify(svar.body).slice(0, 300)}`).toBe(400);
      expect(svar.body.error, version ?? "uten svar").toBe("import_mode_unsupported");
    }
    expect(await tilstand(courseId)).toEqual(før);
    expect(await prisma.courseCompletion.count({ where: { courseId } })).toBe(1);
  });
});
