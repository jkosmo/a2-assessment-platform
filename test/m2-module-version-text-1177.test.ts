// #1177 skive 1 (doc/design/PLAN_1177_MODUL_TITTEL_I_UTKASTET.md; produkteier 28.11.2026, doc/DECISIONS.md «Modulens tittel i
// utkastet»): tittelen og beskrivelsen skrives i modulversjonen. Ingen endring i det som vises ennå. Gjennom rutene (supertest):
//   - migreringen fyller en versjon uten tittel fra modulen;
//   - lagringen (`/versions`) og den rå veien (`/module-versions`) skriver modulens tittel og beskrivelse slik de står etter lagringen;
//   - «Gjenopprett vN» tar vN sin tekst (spørsmål 4); arbeidstittelen endres ikke før skive 3;
//   - «Legg til spørsmål» tar den NYESTE versjonens tekst, også når den bygger på den aktive;
//   - kalibreringen tar den aktives tekst;
//   - importen tar fila sin tittel; `replaceExisting` uten beskrivelse i fila lar den nyeste stå;
//   - «Døp om» og en lagret beskrivelse speiles i den aktive og den nyeste versjonen, ikke i eldre, og ikke i en versjon uten tittel.
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { publishModuleVersionWithThresholds } from "../src/modules/adminContent/index.js";

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin" };
const L = (text: string) => ({ "en-GB": `${text} EN`, nb: text, nn: `${text} NN` });
const show = (r: request.Response) => JSON.stringify(r.body).slice(0, 400);
let seq = 0;

afterAll(async () => {
  await prisma.$disconnect();
});

const rubric = { criteria: { relevance: "0-4" }, scalingRule: { practical_weight: 70, max_total: 20 } };
const promptTemplate = { systemPrompt: L("Sys"), userPromptTemplate: L("Eval"), examples: [] };
const mcqSet = { title: L("MCQ"), questions: [{ stem: L("1+1?"), options: [L("2"), L("3")], correctAnswer: L("2"), rationale: L("Matte") }] };

async function createModule(name: string) {
  const title = L(`${name} ${RUN}-${seq++}`);
  const created = await request(app).post("/api/admin/content/modules").set(admin).send({ title, description: L("Beskrivelse A"), certificationLevel: "basic" });
  expect(created.status, show(created)).toBe(201);
  return created.body.module.id as string;
}

/** Lagringen fra modulsida: `/versions` med tittel og beskrivelse. */
async function save(moduleId: string, body: Record<string, unknown> = {}) {
  const res = await request(app).post(`/api/admin/content/modules/${moduleId}/versions`).set(admin).send({
    taskText: L("Oppgave"), assessorExpectedContent: L("Forventet"), rubric, promptTemplate, mcqSet, ...body,
  });
  expect(res.status, show(res)).toBe(201);
  return res.body.moduleVersion.id as string;
}

const versionText = (id: string) =>
  prisma.moduleVersion.findUniqueOrThrow({ where: { id }, select: { title: true, description: true } });
const moduleText = (id: string) => prisma.module.findUniqueOrThrow({ where: { id }, select: { title: true, description: true } });
const newestVersion = (moduleId: string) =>
  prisma.moduleVersion.findFirstOrThrow({ where: { moduleId }, orderBy: { versionNo: "desc" }, select: { id: true, title: true, description: true } });
const parse = (raw: string | null) => (raw === null ? null : JSON.parse(raw));

/** Setter en versjon live direkte (oppsett; publiseringsporten er ikke det som måles her). */
async function makeActive(moduleId: string, versionId: string) {
  await prisma.moduleVersion.update({ where: { id: versionId }, data: { publishedAt: new Date(), publishedBy: "admin-1", versionMajor: 1, versionMinor: 0 } });
  await prisma.module.update({ where: { id: moduleId }, data: { activeVersionId: versionId } });
}

describe("#1177 skive 1: teksten skrives i modulversjonen", () => {
  it("migreringen fyller en versjon uten tittel fra modulen; KONTROLL: en versjon med tittel røres ikke av lagringen", async () => {
    const moduleId = await createModule("1177 migrering");
    const v1 = await save(moduleId);
    // Som en rad gammel kode laget: ingen tekst.
    await prisma.moduleVersion.update({ where: { id: v1 }, data: { title: null, description: null } });
    const sql = fs.readFileSync(path.resolve("prisma/migrations/20261128220000_module_version_text/migration.sql"), "utf8");
    const update = sql.slice(sql.indexOf("UPDATE \"ModuleVersion\""));
    await prisma.$executeRawUnsafe(`${update.trim().replace(/;$/, "")} AND mv."id" = '${v1}'`);
    const module = await moduleText(moduleId);
    expect(await versionText(v1)).toEqual({ title: module.title, description: module.description });
  });

  it("lagringen skriver tittelen og beskrivelsen slik de står etter lagringen, også en endring av ett språk", async () => {
    const moduleId = await createModule("1177 lagring");
    const v1 = await save(moduleId);
    const afterFirst = await moduleText(moduleId);
    expect(await versionText(v1)).toEqual(afterFirst);
    expect(parse(afterFirst.description)).toEqual(L("Beskrivelse A"));

    // Bare bokmålstittelen endres: de andre språkene står (sammenslåingen), og versjonen får det sammenslåtte.
    const v2 = await save(moduleId, { title: { nb: `Nytt navn ${RUN}` }, description: { nb: "Beskrivelse B" } });
    const afterSecond = await moduleText(moduleId);
    expect(parse(afterSecond.title).nb).toBe(`Nytt navn ${RUN}`);
    expect(parse(afterSecond.title)["en-GB"]).toMatch(/ EN$/);
    expect(await versionText(v2)).toEqual(afterSecond);
  });

  it("den rå veien (`/module-versions`) uten tekst tar modulens", async () => {
    const moduleId = await createModule("1177 raa");
    const v1 = await save(moduleId);
    const source = await prisma.moduleVersion.findUniqueOrThrow({ where: { id: v1 } });
    const raw = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions`).set(admin).send({
      taskText: L("Oppgave 2"), assessorExpectedContent: L("Forventet"),
      rubricVersionId: source.rubricVersionId, promptTemplateVersionId: source.promptTemplateVersionId, mcqSetVersionId: source.mcqSetVersionId,
    });
    expect(raw.status, show(raw)).toBe(201);
    expect(await versionText(raw.body.moduleVersion.id as string)).toEqual(await moduleText(moduleId));
  });

  it("«Gjenopprett v1» tar v1 sin tekst; arbeidstittelen står (skive 3 setter den)", async () => {
    const moduleId = await createModule("1177 gjenopprett");
    const v1 = await save(moduleId);
    const firstText = await versionText(v1);
    await save(moduleId, { title: L(`Omdøpt ${RUN}`), description: L("Beskrivelse C") });
    const working = await moduleText(moduleId);
    expect(working.title).not.toBe(firstText.title);

    const res = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${v1}/restore`).set(admin).send({});
    expect(res.status, show(res)).toBe(201);
    expect(await versionText(res.body.moduleVersion.id as string)).toEqual(firstText);
    expect(await moduleText(moduleId)).toEqual(working);
  });

  it("«Legg til spørsmål» bygger på den aktive, men tar den nyeste versjonens tekst", async () => {
    const moduleId = await createModule("1177 sporsmal");
    const v1 = await save(moduleId);
    await makeActive(moduleId, v1);
    // Et nyere utkast med nytt navn. Speilingen (til skive 3) skriver navnet i den aktive også; sett den aktive tilbake for å skille dem.
    const draft = await save(moduleId, { title: L(`Utkastnavn ${RUN}`) });
    await prisma.moduleVersion.update({ where: { id: v1 }, data: { title: JSON.stringify(L("Aktivt navn")) } });
    // Utkastets tekst skiller seg fra modulens (gjennomgangen: ellers ville en kode som leste modulen, passert).
    await prisma.moduleVersion.update({ where: { id: draft }, data: { title: JSON.stringify(L("Bare i utkastet")), description: JSON.stringify(L("Utkastets beskrivelse")) } });
    const draftText = await versionText(draft);
    expect(draftText.title).not.toBe((await moduleText(moduleId)).title);

    const res = await request(app).post(`/api/admin/content/modules/${moduleId}/mcq-questions`).set(admin).send({
      questions: [{ stem: L("2+2?"), options: [L("4"), L("5")], correctAnswer: L("4"), rationale: L("Matte") }],
    });
    expect(res.status, show(res)).toBe(201);
    const created = await newestVersion(moduleId);
    expect(created.id).not.toBe(draft);
    expect({ title: created.title, description: created.description }).toEqual(draftText);
  });

  it("kalibreringen kloner den aktive med den aktives tekst; KONTROLL: et nyere utkast med annet navn påvirker ikke", async () => {
    const moduleId = await createModule("1177 kalibrering");
    const v1 = await save(moduleId);
    await makeActive(moduleId, v1);
    await save(moduleId, { title: L(`Utkast ${RUN}`) });
    await prisma.moduleVersion.update({ where: { id: v1 }, data: { title: JSON.stringify(L("Aktivt navn")), description: null } });

    const actor = await prisma.user.findFirstOrThrow({ where: { email: "admin@company.com" }, select: { id: true } });
    const published = await publishModuleVersionWithThresholds({ moduleId, totalMin: 10, actorId: actor.id });
    const clone = await versionText(published.id);
    expect(clone).toEqual({ title: JSON.stringify(L("Aktivt navn")), description: null });
  });

  it("importen tar fila sin tittel; `replaceExisting` uten beskrivelse i fila lar den nyeste stå", async () => {
    const source = await createModule("1177 import kilde");
    await save(source);
    const exported = await request(app).get(`/api/admin/content/modules/${source}/export-package`).set(admin);
    expect(exported.status, show(exported)).toBe(200);
    const envelope = exported.body.envelope ?? exported.body;

    const created = await request(app).post("/api/admin/content/modules/import").set(admin).send({ payload: envelope, mode: "createNew", autoPublish: false });
    expect(created.status, show(created)).toBe(201);
    const copyId = created.body.moduleId as string;
    expect(await versionText((await newestVersion(copyId)).id)).toEqual(await moduleText(copyId));

    // Fila får et nytt navn og ingen beskrivelse; målet er kopien.
    const target = await createModule("1177 import maal");
    await save(target, { description: L("Målets beskrivelse") });
    // Den nyeste versjonens beskrivelse skiller seg fra modulens.
    await prisma.moduleVersion.update({ where: { id: (await newestVersion(target)).id }, data: { description: JSON.stringify(L("Bare i versjonen")) } });
    const kept = (await newestVersion(target)).description;
    expect(kept).not.toBe((await moduleText(target)).description);
    const renamed = structuredClone(envelope);
    // Konvolutten: { exportFormat, scope: "module", module: { module: { title, … }, activeVersion } }.
    const payload = renamed.module;
    payload.module.title = L(`Fra fila ${RUN}`);
    delete payload.module.description;
    const replaced = await request(app).post("/api/admin/content/modules/import").set(admin)
      .send({ payload: renamed, mode: "replaceExisting", targetId: target, autoPublish: false });
    expect(replaced.status, show(replaced)).toBe(201);
    const after = await newestVersion(target);
    expect(parse(after.title)).toEqual(L(`Fra fila ${RUN}`));
    expect(after.description).toBe(kept);
    // Arbeidstittelen endres ikke av importen (som før).
    expect(parse((await moduleText(target)).title).nb).not.toBe(`Fra fila ${RUN}`);
  });

  it("«Døp om» speiles i den aktive og den nyeste; ikke i eldre, og ikke i en versjon uten tittel. Lagringen speiler bare i den aktive", async () => {
    const moduleId = await createModule("1177 speiling");
    const old = await save(moduleId);
    const active = await save(moduleId);
    await makeActive(moduleId, active);
    const legacy = await save(moduleId);
    const newest = await save(moduleId);
    const before = await versionText(old);
    await prisma.moduleVersion.update({ where: { id: legacy }, data: { title: null, description: null } });

    const renamed = await request(app).patch(`/api/admin/content/modules/${moduleId}/title`).set(admin).send({ title: L(`Døpt om ${RUN}`) });
    expect(renamed.status, show(renamed)).toBe(200);
    const title = (await moduleText(moduleId)).title;
    expect((await versionText(active)).title).toBe(title);
    expect((await versionText(newest)).title).toBe(title);
    expect(await versionText(old)).toEqual(before);
    expect(await versionText(legacy)).toEqual({ title: null, description: null });

    // Lagringen lager en ny versjon med teksten og speiler bare i den aktive: den forrige nyeste beholder sin.
    const newestBefore = await versionText(newest);
    const v5 = await save(moduleId, { title: L(`Lagret navn ${RUN}`), description: L("Speilet beskrivelse") });
    const working = await moduleText(moduleId);
    expect(await versionText(active)).toEqual(working);
    expect(await versionText(v5)).toEqual(working);
    expect(await versionText(newest)).toEqual(newestBefore);
    expect(await versionText(old)).toEqual(before);
  });

  it("«Døp om» gir ikke en versjon uten tittel (den nyeste, fra gammel kode) en tittel; den leses fortsatt fra modulen", async () => {
    const moduleId = await createModule("1177 speiling gammel");
    const active = await save(moduleId);
    await makeActive(moduleId, active);
    const legacy = await save(moduleId);
    await prisma.moduleVersion.update({ where: { id: legacy }, data: { title: null, description: null } });

    const renamed = await request(app).patch(`/api/admin/content/modules/${moduleId}/title`).set(admin).send({ title: L(`Døpt om gammel ${RUN}`) });
    expect(renamed.status, show(renamed)).toBe(200);
    expect(await versionText(legacy)).toEqual({ title: null, description: null });
    // KONTROLL: den aktive (med tittel) fikk navnet.
    expect((await versionText(active)).title).toBe((await moduleText(moduleId)).title);
  });
});
