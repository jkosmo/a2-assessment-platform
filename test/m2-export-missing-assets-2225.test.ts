// 2.225.0: et bilde som mangler i bildelageret, stopper ikke eksporten.
//
// Funnet 23.12.2026 på stage: 8 av 16 kurs kunne ikke eksporteres (500 «Noe gikk galt på serveren»), fordi kursene var kopiert
// fra prod og bildene bare fantes i prod. Lesingen av ETT bilde kastet, og med den hele kurset. Det samme gjaldt alt som bygger
// på eksportpakka: seksjonseksporten, «Dupliser» for en seksjon, og importen av en kursfil tilbake i kurset (den lager en fersk
// pakke for å se om fila er endret).
//
// Gjennom rutene, mot filsystemlageret (ingen Azure). Det testene IKKE dekker: at Azure faktisk svarer 404 for en blob som
// mangler. Grenen for Azure har sin egen test (test/unit/asset-storage-missing-2225.test.ts), og selve svaret er målt på stage.

import { promises as fs } from "node:fs";
import path from "node:path";
import request from "supertest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { createSectionAsset } from "../src/modules/course/assetCommands.js";
import { saveSection } from "../src/modules/course/sectionCommands.js";
import { putAsset, deleteAsset, getAsset } from "../src/modules/course/assetStorage.js";

const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin" };

const SVG = (text: string) => `<svg xmlns="http://www.w3.org/2000/svg"><text>${text}</text></svg>`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
// Samme regel som assetStorage.ts: mappa testene skriver bildene i.
const localDir = process.env.COURSE_ASSETS_LOCAL_DIR ?? path.resolve(process.cwd(), ".course-assets-local");

type Asset = { sourceId: string; filename: string; localizedVariants?: Array<{ locale: string }> };
type SectionPayload = { bodyMarkdown: Record<string, string>; assets?: Asset[]; missingAssets?: Array<{ sourceId: string; filename: string; whole: boolean }> };

async function storeBody(sectionId: string, body: Record<string, string>) {
  const section = await prisma.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { title: true } });
  const latest = await prisma.courseSectionVersion.findFirstOrThrow({ where: { sectionId }, orderBy: { versionNo: "desc" }, select: { versionNo: true } });
  await saveSection(sectionId, { title: section.title, bodyMarkdown: JSON.stringify(body) }, { expectedVersionNo: latest.versionNo });
}

/**
 * Et kurs med én seksjon og tre bilder: `hel` (png), `utenOriginal` (svg med engelsk utgave) og `utenUtgave` (svg med engelsk
 * utgave). Ingenting mangler ennå; testen sletter filene selv.
 */
async function lagKurs() {
  const stempel = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const seksjon = await request(app).post("/api/admin/content/sections").set(admin).send({ title: { nb: `Bilder ${stempel}` }, bodyMarkdown: { nb: "midlertidig" } });
  expect(seksjon.status, JSON.stringify(seksjon.body)).toBe(201);
  const sectionId = seksjon.body.section.id as string;

  const hel = await createSectionAsset({ sectionId, filename: "hel.png", mimeType: "image/png", buffer: PNG });
  const utenOriginal = await createSectionAsset({ sectionId, filename: "uten-original.svg", mimeType: "image/svg+xml", buffer: Buffer.from(SVG("Hei"), "utf8") });
  const utenUtgave = await createSectionAsset({ sectionId, filename: "uten-utgave.svg", mimeType: "image/svg+xml", buffer: Buffer.from(SVG("Hallo"), "utf8") });
  const utgaver: Record<string, string> = {};
  for (const asset of [utenOriginal, utenUtgave]) {
    const sti = `sections/${sectionId}/variant-en-${asset.id}.svg`;
    await putAsset(sti, Buffer.from(SVG("Hi"), "utf8"), "image/svg+xml");
    await prisma.sectionAsset.update({ where: { id: asset.id }, data: { sourceLocale: "nb", localizedBlobPaths: { "en-GB": sti } } });
    utgaver[asset.id] = sti;
  }
  await storeBody(sectionId, { nb: `# Bilder\n\n![a](asset:${hel.id})\n\n![b](asset:${utenOriginal.id})\n\n![c](asset:${utenUtgave.id})` });

  const kurs = await request(app).post("/api/admin/content/courses").set(admin).send({ title: { "en-GB": `Course ${stempel}`, nb: `Kurs ${stempel}`, nn: `Kurs ${stempel}` } });
  expect(kurs.status, JSON.stringify(kurs.body)).toBe(201);
  const courseId = kurs.body.course.id as string;
  const elementer = await request(app).put(`/api/admin/content/courses/${courseId}/items`).set(admin).send({ items: [{ type: "SECTION", sectionId }] });
  expect(elementer.status).toBe(204);

  const originalSti = (await prisma.sectionAsset.findUniqueOrThrow({ where: { id: utenOriginal.id }, select: { blobPath: true } })).blobPath;
  return { courseId, sectionId, hel, utenOriginal, utenUtgave, originalSti, utgaveSti: utgaver[utenUtgave.id]! };
}

const eksporterKurs = (courseId: string) => request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
const seksjonI = (body: { envelope: { course: { course: { items: Array<{ type: string; section?: SectionPayload }> } } } }) =>
  body.envelope.course.course.items.find((item) => item.type === "SECTION")!.section!;

describe("2.225.0 — et bilde som mangler i lageret, stopper ikke eksporten", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("KONTROLL: når ingenting mangler, bærer fila alle tre bildene og sier ingenting om mangler", async () => {
    const k = await lagKurs();
    const svar = await eksporterKurs(k.courseId);
    expect(svar.status, JSON.stringify(svar.body).slice(0, 300)).toBe(200);
    const seksjon = seksjonI(svar.body);
    expect(seksjon.assets!.map((a) => a.filename).sort()).toEqual(["hel.png", "uten-original.svg", "uten-utgave.svg"]);
    expect(seksjon.assets!.find((a) => a.sourceId === k.utenUtgave.id)!.localizedVariants).toHaveLength(1);
    expect(seksjon).not.toHaveProperty("missingAssets");
  });

  it("kurseksporten: originalen mangler → bildet er utelatt; en oversatt utgave mangler → bildet er med uten utgaven; fila sier hva", async () => {
    const k = await lagKurs();
    await deleteAsset(k.originalSti);
    await deleteAsset(k.utgaveSti);

    const svar = await eksporterKurs(k.courseId);
    expect(svar.status, JSON.stringify(svar.body).slice(0, 300)).toBe(200);
    const seksjon = seksjonI(svar.body);
    // Det hele bildet og det med originalen i behold er med. Det uten original er ikke.
    expect(seksjon.assets!.map((a) => a.filename).sort()).toEqual(["hel.png", "uten-utgave.svg"]);
    expect(seksjon.assets!.find((a) => a.sourceId === k.utenUtgave.id)).not.toHaveProperty("localizedVariants");
    expect(seksjon.missingAssets).toEqual([
      { sourceId: k.utenOriginal.id, filename: "uten-original.svg", whole: true },
      { sourceId: k.utenUtgave.id, filename: "uten-utgave.svg", whole: false },
    ]);
    // Teksten viser fortsatt til alle tre, som ved kilden.
    expect(seksjon.bodyMarkdown.nb).toContain(`asset:${k.utenOriginal.id}`);
  });

  it("seksjonseksporten (og dermed «Dupliser»): samme regel", async () => {
    const k = await lagKurs();
    await deleteAsset(k.originalSti);

    const svar = await request(app).get(`/api/admin/content/sections/${k.sectionId}/export-package`).set(admin);
    expect(svar.status, JSON.stringify(svar.body).slice(0, 300)).toBe(200);
    const seksjon = svar.body.envelope.section as SectionPayload;
    expect(seksjon.assets!.map((a) => a.filename).sort()).toEqual(["hel.png", "uten-utgave.svg"]);
    expect(seksjon.missingAssets).toEqual([{ sourceId: k.utenOriginal.id, filename: "uten-original.svg", whole: true }]);

    // «Dupliser» sender den samme pakka til importen som en ny seksjon.
    const kopi = await request(app).post("/api/admin/content/sections/import").set(admin).send({ payload: svar.body.envelope, mode: "createNew" });
    expect(kopi.status, JSON.stringify(kopi.body).slice(0, 300)).toBe(201);
    expect(await prisma.sectionAsset.count({ where: { sectionId: kopi.body.sectionId } })).toBe(2);
  });

  it("fila kan importeres som nytt kurs: de to bildene den bærer, lages; teksten viser fortsatt til det som manglet", async () => {
    const k = await lagKurs();
    await deleteAsset(k.originalSti);
    const fil = (await eksporterKurs(k.courseId)).body.envelope;

    const importert = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "createNew" });
    expect(importert.status, JSON.stringify(importert.body).slice(0, 300)).toBe(201);
    const elementer = await request(app).get(`/api/admin/content/courses/${importert.body.courseId}/items`).set(admin);
    const nySeksjon = (elementer.body.items as Array<{ type: string; sectionId?: string }>).find((item) => item.type === "SECTION")!.sectionId!;
    const nyeBilder = await prisma.sectionAsset.findMany({ where: { sectionId: nySeksjon }, select: { id: true, filename: true, blobPath: true } });
    expect(nyeBilder.map((a) => a.filename).sort()).toEqual(["hel.png", "uten-utgave.svg"]);
    for (const bilde of nyeBilder) expect((await getAsset(bilde.blobPath)).byteLength).toBeGreaterThan(0);
    const tekst = (await prisma.courseSectionVersion.findFirstOrThrow({ where: { sectionId: nySeksjon }, orderBy: { versionNo: "desc" }, select: { bodyMarkdown: true } })).bodyMarkdown ?? "";
    // De to som fulgte med, har fått nye id-er. Det som manglet, står som ved kilden.
    expect(tekst).not.toContain(`asset:${k.hel.id}`);
    expect(tekst).toContain(`asset:${k.utenOriginal.id}`);
  });

  it("fila kan importeres TILBAKE i kurset: importen lager en fersk pakke for å sammenligne, og den kastet før", async () => {
    const k = await lagKurs();
    await deleteAsset(k.originalSti);
    const fil = (await eksporterKurs(k.courseId)).body.envelope;
    const versjonerFør = await prisma.courseSectionVersion.count({ where: { sectionId: k.sectionId } });

    const tilbake = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: k.courseId });
    expect(tilbake.status, JSON.stringify(tilbake.body).slice(0, 400)).toBe(201);
    // Fila er uendret: ingen ny versjon av seksjonen, og bilderadene står.
    expect(await prisma.courseSectionVersion.count({ where: { sectionId: k.sectionId } })).toBe(versjonerFør);
    expect(await prisma.sectionAsset.count({ where: { sectionId: k.sectionId } })).toBe(3);
  });

  it("KONTROLL: en ANNEN feil fra lageret enn «finnes ikke» stopper fortsatt eksporten", async () => {
    const k = await lagKurs();
    // En mappe der fila skulle ligget: lesingen feiler med EISDIR, ikke ENOENT.
    await deleteAsset(k.originalSti);
    await fs.mkdir(path.join(localDir, k.originalSti), { recursive: true });
    try {
      const svar = await eksporterKurs(k.courseId);
      expect(svar.status).toBe(500);
    } finally {
      await fs.rm(path.join(localDir, k.originalSti), { recursive: true, force: true });
    }
  });
});
