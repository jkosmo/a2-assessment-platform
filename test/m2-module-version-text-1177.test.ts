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
import { refillModuleVersionText } from "../src/modules/content/moduleVersionTextRefill.js";
import { criterionInAllLanguages } from "./support/criteria.js";

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin" };
const L = (text: string) => ({ "en-GB": `${text} EN`, nb: text, nn: `${text} NN` });
const show = (r: request.Response) => JSON.stringify(r.body).slice(0, 400);
let seq = 0;

afterAll(async () => {
  await prisma.$disconnect();
});

const rubric = { criteria: { relevance: criterionInAllLanguages() }, scalingRule: { practical_weight: 70, max_total: 20 } };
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

  it("«Gjenopprett v1» tar v1 sin tekst, og arbeidstittelen og -beskrivelsen blir v1 sine (skive 3, spørsmål 4)", async () => {
    const moduleId = await createModule("1177 gjenopprett");
    const v1 = await save(moduleId);
    const firstText = await versionText(v1);
    await save(moduleId, { title: L(`Omdøpt ${RUN}`), description: L("Beskrivelse C") });
    const working = await moduleText(moduleId);
    expect(working.title).not.toBe(firstText.title);

    const res = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${v1}/restore`).set(admin).send({});
    expect(res.status, show(res)).toBe(201);
    expect(await versionText(res.body.moduleVersion.id as string)).toEqual(firstText);
    expect(await moduleText(moduleId)).toEqual(firstText);
    // En lagring etterpå bygger på v1 sin tittel (gjennomgangen av skive 1).
    const after = await save(moduleId, {});
    expect((await versionText(after)).title).toBe(firstText.title);
  });

  it("«Legg til spørsmål» bygger på den aktive, men tar den nyeste versjonens tekst", async () => {
    const moduleId = await createModule("1177 sporsmal");
    const v1 = await save(moduleId);
    await makeActive(moduleId, v1);
    // Et nyere utkast med nytt navn; den aktive har sitt eget (lagringen rører ikke den publiserte, skive 3).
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
    // #1177 skive 3 (gjennomgangen): arbeidstittelen og -beskrivelsen følger fila, som ved gjenoppretting.
    expect(parse((await moduleText(target)).title)).toEqual(L(`Fra fila ${RUN}`));
    expect((await moduleText(target)).description).toBe(kept);
  });


});

const J = (text: string) => JSON.stringify(L(text));

const participantHeaders = async () => {
  const suffix = `${RUN}-${seq++}`;
  const headers = { "x-user-id": `d-1177-${suffix}`, "x-user-email": `d.1177.${suffix}@x.test`, "x-user-name": "Deltaker", "x-user-roles": "PARTICIPANT", "x-locale": "nb" };
  await prisma.user.create({ data: { externalId: headers["x-user-id"], email: headers["x-user-email"], name: headers["x-user-name"] } });
  return headers;
};
const publish = (moduleId: string, versionId: string) =>
  request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${versionId}/publish`).set(admin).send({});
const rename = (moduleId: string, nb: string, extra: Record<string, unknown> = {}) =>
  request(app).patch(`/api/admin/content/modules/${moduleId}/title`).set(admin).send({ title: L(nb), ...extra });
const versionCount = (moduleId: string) => prisma.moduleVersion.count({ where: { moduleId } });

describe("#1177 skive 3: lagringen og «Døp om» skriver utkastet", () => {
  it("lagringen: deltakeren ser det publiserte navnet til utkastet publiseres; den publiserte versjonen er urørt", async () => {
    const moduleId = await createModule("1177 s3 lagring");
    const v1 = await save(moduleId);
    expect((await publish(moduleId, v1)).status).toBe(200);
    const published = await versionText(v1);
    const participant = await participantHeaders();

    const v2 = await save(moduleId, { title: L(`Nytt i utkastet ${RUN}`), description: L("Ny beskrivelse") });
    expect(await versionText(v1)).toEqual(published);
    expect(parse((await versionText(v2)).title).nb).toBe(`Nytt i utkastet ${RUN}`);
    expect(parse((await moduleText(moduleId)).title).nb).toBe(`Nytt i utkastet ${RUN}`);
    const before = await request(app).get(`/api/modules/${moduleId}`).set(participant);
    expect(before.status, show(before)).toBe(200);
    expect(before.body.module.title).toBe(parse(published.title).nb);

    expect((await publish(moduleId, v2)).status).toBe(200);
    const after = await request(app).get(`/api/modules/${moduleId}`).set(participant);
    expect(after.body.module.title).toBe(`Nytt i utkastet ${RUN}`);
  });

  it("«Døp om» uten utkast lager et utkast (kopi av den nyeste); et nytt «Døp om» skriver i det; det publiserte er urørt", async () => {
    const moduleId = await createModule("1177 s3 dop om");
    const v1 = await save(moduleId);
    expect((await publish(moduleId, v1)).status).toBe(200);
    const published = await versionText(v1);
    const source = await prisma.moduleVersion.findUniqueOrThrow({ where: { id: v1 } });

    const first = await rename(moduleId, `Første omdøping ${RUN}`);
    expect(first.status, show(first)).toBe(200);
    expect(first.body.draft).toBe("created");
    const draft = await prisma.moduleVersion.findFirstOrThrow({ where: { moduleId }, orderBy: { versionNo: "desc" } });
    expect(draft.id).not.toBe(v1);
    expect(draft.publishedAt).toBeNull();
    expect(parse(draft.title).nb).toBe(`Første omdøping ${RUN}`);
    // Samme innhold som den nyeste: samme rubrikk, ledetekst og spørsmålssett, og beskrivelsen.
    expect([draft.rubricVersionId, draft.promptTemplateVersionId, draft.mcqSetVersionId, draft.taskText, draft.description])
      .toEqual([source.rubricVersionId, source.promptTemplateVersionId, source.mcqSetVersionId, source.taskText, source.description]);
    expect(await versionText(v1)).toEqual(published);

    const count = await versionCount(moduleId);
    const second = await rename(moduleId, `Andre omdøping ${RUN}`);
    expect(second.body.draft).toBe("updated");
    expect(await versionCount(moduleId)).toBe(count);
    expect(parse((await versionText(draft.id)).title).nb).toBe(`Andre omdøping ${RUN}`);
    expect(await versionText(v1)).toEqual(published);
  });

  it("«Døp om» på et utkast fra gammel kode (uten tittel) tar modulens beskrivelse med; uten versjoner bare arbeidstittelen", async () => {
    const moduleId = await createModule("1177 s3 gammelt utkast");
    const v1 = await save(moduleId);
    await prisma.moduleVersion.update({ where: { id: v1 }, data: { title: null, description: null } });
    const renamed = await rename(moduleId, `Omdøpt gammel ${RUN}`);
    expect(renamed.body.draft).toBe("updated");
    const text = await versionText(v1);
    expect(parse(text.title).nb).toBe(`Omdøpt gammel ${RUN}`);
    expect(text.description).toBe((await moduleText(moduleId)).description);

    const empty = await createModule("1177 s3 uten versjoner");
    const res = await rename(empty, `Bare navnet ${RUN}`);
    expect(res.status, show(res)).toBe(200);
    expect(res.body.draft).toBeNull();
    expect(await versionCount(empty)).toBe(0);
  });
});

describe("#1177 skive 3: konfliktsjekken", () => {
  it("lagringen: et gammelt versjonsnummer gir 409, og ingenting skrives; KONTROLL: riktig nummer lagrer, og uten nummer lagres som før", async () => {
    const moduleId = await createModule("1177 s3 konflikt lagring");
    await save(moduleId);
    const seen = (await newestVersion(moduleId));
    const seenNo = (await prisma.moduleVersion.findUniqueOrThrow({ where: { id: seen.id } })).versionNo;
    const storedTitle = (await moduleText(moduleId)).title;
    // Noen andre lagrer.
    await save(moduleId, { title: L(`Den andres navn ${RUN}`) });
    const count = await versionCount(moduleId);
    const titleBefore = (await moduleText(moduleId)).title;

    const stale = await request(app).post(`/api/admin/content/modules/${moduleId}/versions`).set(admin).send({
      taskText: L("Oppgave"), assessorExpectedContent: L("Forventet"), rubric, promptTemplate, mcqSet,
      title: L(`Mitt navn ${RUN}`), expectedVersionNo: seenNo, expectedTitle: storedTitle,
    });
    expect(stale.status, show(stale)).toBe(409);
    expect(stale.body.error ?? stale.body.code).toBe("module_changed");
    expect(await versionCount(moduleId)).toBe(count);
    expect((await moduleText(moduleId)).title).toBe(titleBefore);

    const fresh = await request(app).post(`/api/admin/content/modules/${moduleId}/versions`).set(admin).send({
      taskText: L("Oppgave"), assessorExpectedContent: L("Forventet"), rubric, promptTemplate, mcqSet,
      expectedVersionNo: seenNo + 1, expectedTitle: titleBefore,
    });
    expect(fresh.status, show(fresh)).toBe(201);
    await save(moduleId, {});
  });

  it("«Døp om»: en annen arbeidstittel enn den lista så gir 409; KONTROLL: riktig tittel og nummer lagrer", async () => {
    const moduleId = await createModule("1177 s3 konflikt dop om");
    await save(moduleId);
    const no = (await prisma.moduleVersion.findFirstOrThrow({ where: { moduleId }, orderBy: { versionNo: "desc" } })).versionNo;
    const seenTitle = (await moduleText(moduleId)).title;
    // Noen andre døper om (ny tittel i utkastet, samme nummer).
    expect((await rename(moduleId, `Den andre ${RUN}`)).status).toBe(200);
    const stale = await rename(moduleId, `Meg ${RUN}`, { expectedVersionNo: no, expectedTitle: seenTitle });
    expect(stale.status, show(stale)).toBe(409);
    expect(parse((await moduleText(moduleId)).title).nb).toBe(`Den andre ${RUN}`);
    const ok = await rename(moduleId, `Meg ${RUN}`, { expectedVersionNo: no, expectedTitle: (await moduleText(moduleId)).title });
    expect(ok.status, show(ok)).toBe(200);
  });
});

describe("#1177 skive 3 (spørsmål 2): bare tittelen eller beskrivelsen endret → alltid mindre", () => {
  const publishVersioned = (moduleId: string, versionId: string, kind: "major" | "minor") =>
    request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${versionId}/publish-versioned`).set(admin).send({ moduleVersion: kind }); // #1140 etappe 3a: bare valget for modulen
  const preview = (moduleId: string, versionId: string) =>
    request(app).get(`/api/admin/content/modules/${moduleId}/module-versions/${versionId}/publish-preview-versioned`).set(admin);

  it("et utkast fra «Døp om» publiseres som mindre også når hoved ble sendt; forhåndsvisningen sier textOnly", async () => {
    const moduleId = await createModule("1177 s3 mindre");
    const v1 = await save(moduleId);
    expect((await publish(moduleId, v1)).status).toBe(200);
    await rename(moduleId, `Bare nytt navn ${RUN}`);
    const draft = await newestVersion(moduleId);
    expect((await preview(moduleId, draft.id)).body.textOnly).toBe(true);
    const res = await publishVersioned(moduleId, draft.id, "major");
    expect(res.status, show(res)).toBe(200);
    const numbers = await prisma.moduleVersion.findUniqueOrThrow({ where: { id: draft.id }, select: { versionMajor: true, versionMinor: true } });
    expect(numbers).toEqual({ versionMajor: 1, versionMinor: 1 });
  });

  it("en lagring med samme innhold og ny tittel er også bare tekst (nye komponentrader, samme innhold)", async () => {
    const moduleId = await createModule("1177 s3 mindre lagring");
    const v1 = await save(moduleId);
    expect((await publish(moduleId, v1)).status).toBe(200);
    const v2 = await save(moduleId, { title: L(`Lagret nytt navn ${RUN}`) });
    expect((await preview(moduleId, v2)).body.textOnly).toBe(true);
  });

  it("KONTROLL: en endret oppgave er ikke bare tekst, og hoved gir 2.0", async () => {
    const moduleId = await createModule("1177 s3 hoved");
    const v1 = await save(moduleId);
    expect((await publish(moduleId, v1)).status).toBe(200);
    const v2 = await save(moduleId, { taskText: L("En helt ny oppgave") });
    expect((await preview(moduleId, v2)).body.textOnly).toBe(false);
    const res = await publishVersioned(moduleId, v2, "major");
    expect(res.status, show(res)).toBe(200);
    expect(await prisma.moduleVersion.findUniqueOrThrow({ where: { id: v2 }, select: { versionMajor: true, versionMinor: true } }))
      .toEqual({ versionMajor: 2, versionMinor: 0 });
  });
});

describe("#1177 skive 3: fyllingen på nytt", () => {
  it("fyller bare versjoner uten tittel; KONTROLL: en versjon med tittel røres ikke", async () => {
    const moduleId = await createModule("1177 s3 fylling");
    const legacy = await save(moduleId);
    const kept = await save(moduleId);
    await prisma.moduleVersion.update({ where: { id: legacy }, data: { title: null, description: null } });
    await prisma.moduleVersion.update({ where: { id: kept }, data: { title: J("Egen tittel") } });
    const sql = fs.readFileSync(path.resolve("prisma/migrations/20261129010000_module_version_text_refill/migration.sql"), "utf8");
    const update = sql.slice(sql.indexOf("UPDATE \"ModuleVersion\""));
    await prisma.$executeRawUnsafe(`${update.trim().replace(/;$/, "")} AND mv."moduleId" = '${moduleId}'`);
    expect(await versionText(legacy)).toEqual(await moduleText(moduleId));
    expect((await versionText(kept)).title).toBe(J("Egen tittel"));
  });
});

describe("#1177 skive 3: «bare tekst» ser det vurderingen leser (gjennomgangen av skive 3)", () => {
  const textOnly = async (moduleId: string, versionId: string) =>
    (await request(app).get(`/api/admin/content/modules/${moduleId}/module-versions/${versionId}/publish-preview-versioned`).set(admin)).body.textOnly;
  async function published(name: string) {
    const moduleId = await createModule(name);
    const v1 = await save(moduleId);
    expect((await publish(moduleId, v1)).status).toBe(200);
    return moduleId;
  }

  it("ny tittel OG endrede spørsmål, kriterier, eksempelsvar eller regler: ikke bare tekst", async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["spørsmål", { mcqSet: { title: L("MCQ"), questions: [{ stem: L("2+2?"), options: [L("4"), L("5")], correctAnswer: L("4"), rationale: L("Matte") }] } }],
      ["kriterier", { rubric: { criteria: { relevance: criterionInAllLanguages("0-5") }, scalingRule: { practical_weight: 70, max_total: 20 } } }],
      ["eksempelsvar", { modelAnswer: L("Et sterkt svar.") }],
      ["regler", { assessmentPolicy: { passRules: { totalMin: 15 } } }],
    ];
    for (const [name, change] of cases) {
      const moduleId = await published(`1177 s3 kontroll ${name}`);
      const v2 = await save(moduleId, { title: L(`Nytt navn ${name} ${RUN}`), ...change });
      expect(await textOnly(moduleId, v2), name).toBe(false);
    }
  });

  it("ingenting endret, heller ikke tittelen: ikke «bare tekst», så forfatteren kan fortsatt velge hoved", async () => {
    const moduleId = await published("1177 s3 uendret");
    const v2 = await save(moduleId, {});
    expect(await textOnly(moduleId, v2)).toBe(false);
  });
});

describe("#1177 skive 4 (spørsmål 5): `replaceText` — et språk som ikke ble oversatt, står tomt", () => {
  const twoLocales = (text: string) => ({ "en-GB": `${text} EN`, nb: text });

  it("med flagget: tittelen og beskrivelsen er hele kartet; nynorsk mangler i versjonen og arbeidstittelen, og porten sier fra", async () => {
    const moduleId = await createModule("1177 s4 erstatt");
    await save(moduleId);
    const v2 = await save(moduleId, { replaceText: true, title: twoLocales(`Uten nynorsk ${RUN}`), description: twoLocales("Beskrivelse uten nynorsk") });
    const text = await versionText(v2);
    expect(parse(text.title)).toEqual(twoLocales(`Uten nynorsk ${RUN}`));
    expect(parse(text.description)).toEqual(twoLocales("Beskrivelse uten nynorsk"));
    expect(parse((await moduleText(moduleId)).title)).toEqual(twoLocales(`Uten nynorsk ${RUN}`));
    const blocked = await publish(moduleId, v2);
    expect(blocked.status, show(blocked)).toBe(422);
    expect(JSON.stringify(blocked.body)).toContain("nn");
  });

  it("KONTROLL: uten flagget slås kartet sammen med det lagrede, som før (nynorsk står)", async () => {
    const moduleId = await createModule("1177 s4 slå sammen");
    await save(moduleId);
    const stored = parse((await moduleText(moduleId)).title);
    const v2 = await save(moduleId, { title: { nb: `Bare bokmål ${RUN}` }, description: { nb: "Bare bokmål" } });
    const text = await versionText(v2);
    expect(parse(text.title).nn).toBe(stored.nn);
    expect(parse(text.title).nb).toBe(`Bare bokmål ${RUN}`);
    expect(parse(text.description).nn).toBeTruthy();
  });

  it("med flagget og `description: null`: beskrivelsen tømmes i versjonen og på modulen (tomme språk avvises av skjemaet)", async () => {
    const moduleId = await createModule("1177 s4 tom");
    await save(moduleId);
    const v2 = await save(moduleId, { replaceText: true, description: null });
    expect((await versionText(v2)).description).toBeNull();
    expect((await moduleText(moduleId)).description).toBeNull();
  });
});

describe("#1177: workeren fyller versjoner uten tittel (refillModuleVersionText)", () => {
  it("fyller en versjon uten tittel fra modulen, og bare den; en ny runde finner ingenting", async () => {
    const moduleId = await createModule("1177 worker fylling");
    const legacy = await save(moduleId);
    const kept = await save(moduleId);
    await prisma.moduleVersion.update({ where: { id: legacy }, data: { title: null, description: null } });
    await prisma.moduleVersion.update({ where: { id: kept }, data: { title: J("Egen tittel") } });
    const first = await refillModuleVersionText();
    expect(first.filled).toBeGreaterThanOrEqual(1);
    expect(await versionText(legacy)).toEqual(await moduleText(moduleId));
    expect((await versionText(kept)).title).toBe(J("Egen tittel"));
    expect(await prisma.moduleVersion.count({ where: { title: null } })).toBe(0);
    expect(await refillModuleVersionText()).toEqual({ withoutTitle: 0, filled: 0 });
  });
});
