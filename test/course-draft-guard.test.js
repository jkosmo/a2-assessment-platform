import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// #1140 etappe 2 (doc/design/PLAN_1140_E2.md): utkastet til et kurs bor ETT sted.
//   - Tabellen `CourseDraft` leses og skrives bare i modules/course/courseDraft.ts. En leser et annet sted (en deltakerrute,
//     en rapport) ville vist noe som ikke er publisert. (#1140 etappe 4a: eksporten SKAL se utkastet, og leser det gjennom
//     courseDraft.ts; den er for forfattere, som alle kan lese et utkast.)
//   - Den fila importeres bare av kursbyggerens ruter, av låsesjekken i `claimCourseRevision`, og (#1150 skive 2a-1) av
//     regelen «brukes andre steder» i contentLifecycle.ts (elementlista i utkastene) og forhåndsvisningen av kursarkiveringen
//     (om kurset har et utkast). Innholdet i utkastet tolkes ETT sted, `readCourseDraftPayload` i courseDraft.ts.
//     #1150 skive 2a-2: og av arkiveringen av kurset (courseArchive.ts), som forkaster kursets eget utkast med
//     `discardCourseDraftOnArchive`. Bare den gjør det; alle andre forkaster gjennom `discardCourseDraft`, som sjekker hvilket
//     utkast fana lastet.
//   - Utkastet leses fra databasen ved hvert kall og mellomlagres ikke: app og worker må være enige. (Bryteren fra skive
//     2a og 2b er fjernet; utkast er alltid på.)
//   - Låsen har ETT unntak (`publishingDraft: true`), og det gis ETT sted: i kursets ene «Publiser» (#1140 etappe 3b,
//     `publishCourseEdition` i courseEditionPublish.ts), mellom `claimCourseEditionForPublish` (sjekker utkastet fana lastet) og
//     `deletePublishedCourseDraft`, som sletter utkastet i samme transaksjon.
// At skrivingen holder innholdslåsen, passer test/content-lock-write-guard.test.js på (`courseDraft` står i lista der).
//
// Relasjonen fra kurset heter `courseDraft` (ikke `draft`), så ordet kan søkes etter: `include: { courseDraft: true }` på et
// kurs leser tabellen like sikkert som `prisma.courseDraft`, og ville sluppet forbi en vakt som bare så etter det siste
// (QA-porten, skive 2a).

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const DRAFT_FILE = "modules/course/courseDraft.ts";
// Sortert: kontrollcasen under sammenligner med de faktiske importørene i sortert rekkefølge.
const DRAFT_IMPORTERS = [
  // #1140 etappe 4a: eksporten gir kurset slik utkastet gjør det (`findCourseDraft`, `readCourseDraftPayload`,
  // `courseEditionFields`). Før etappe 4 skulle eksporten ikke se utkastet; avgjørelsen er snudd (doc/design/PLAN_1140_E4.md).
  "modules/adminContent/adminContentQueries.ts",
  // #1140 etappe 4a: kursimporten sier `course_has_draft` før den regner ut planen (`assertCourseHasNoDraftBeforeImport`).
  "modules/adminContent/contentImportService.ts",
  // #1150: `findCourseDraftItemLists` for regelen «brukes andre steder».
  "modules/course/contentLifecycle.ts",
  // #1150 skive 2a-2: `discardCourseDraftOnArchive`, arkiveringen av kurset forkaster kursets eget utkast.
  "modules/course/courseArchive.ts",
  // #1150: `findCourseIdsWithDraft` for `hasDraft` i forhåndsvisningen av kursarkiveringen.
  "modules/course/courseArchivePreview.ts",
  // #1140 etappe 3b: kursets ene «Publiser» tar utkastet (`claimCourseEditionForPublish`) og sletter det etterpå.
  "modules/course/courseEditionPublish.ts",
  "modules/course/courseVersioning.ts",
  "routes/adminCourses.ts",
];
// #1140 etappe 4a: en import av fila, statisk (`from "…/courseDraft.js"`) eller dynamisk (`await import("…/courseDraft.js")`). Før
// så vakta bare den første, og eksporten (som henter fila dynamisk) ville sluppet forbi lista.
const IMPORTS_DRAFT_FILE = /(from\s+|import\(\s*)["'][^"']*\/courseDraft\.js["']/;
const PUBLISH_ROUTE_FILE = "routes/adminCourses.ts";
const EDITION_FILE = "modules/course/courseEditionPublish.ts";
const ARCHIVE_FILE = "modules/course/courseArchive.ts";
// Hvor ordet `publishingDraft` står, og hvor mange ganger (kommentarer ikke medregnet):
const PUBLISHING_DRAFT_USES = {
  // valget i signaturen til `claimCourseRevision`, og sjekken av det
  "modules/course/courseVersioning.ts": 2,
  // valget i signaturen til `writeCourseEditionFields`, og videresendingen (`{ publishingDraft: options.publishingDraft }`)
  "modules/course/courseCommands.ts": 3,
  // det ENE stedet det settes: `publishingDraft: true` i kursets ene «Publiser» (#1140 etappe 3b; før det i ruta)
  [EDITION_FILE]: 1,
};
// Vakta leser `src/`. Et vedlikeholdsskript i `scripts/` som leser tabellen, ser den ikke; det finnes ingen i dag.
// I filene utenfor courseDraft.ts: kall en variabel `draft`, ikke `courseDraft` — ordet er det vakta søker etter.

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

const files = walk(SRC).map((file) => ({ rel: relative(SRC, file).replace(/\\/g, "/"), text: readFileSync(file, "utf8") }));
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Reglene for én fil, så de kan prøves på kontrollcasene. */
function violationsIn(file, rawText) {
  const text = withoutComments(rawText);
  const out = [];
  if (file !== DRAFT_FILE) {
    // Ordet `courseDraft` hvor som helst (klienten, et alias, relasjonen fra kurset), utenom stien i en import. Og rå SQL
    // mot tabellen. Navnet «CourseDraft» alene er lov (en feilmelding sier det om det som ikke ble funnet).
    const withoutImportPaths = text.replace(/["'][^"'\n]*\/courseDraft\.js["']/g, '""');
    if (/\bcourseDraft\b/.test(withoutImportPaths) || /\b(FROM|INTO|UPDATE|JOIN|TABLE)\s+"CourseDraft"/i.test(text)) out.push(`${file} leser eller skriver CourseDraft. Alt om tabellen bor i ${DRAFT_FILE}`);
    if (IMPORTS_DRAFT_FILE.test(text) && !DRAFT_IMPORTERS.includes(file)) out.push(`${file} importerer ${DRAFT_FILE}. Bare filene i DRAFT_IMPORTERS gjør det, med begrunnelse`);
    // #1150: innholdet i utkastet tolkes ETT sted (`readCourseDraftPayload`). En fil som leser `payloadText` selv, er en
    // tolking nummer to: rutene og regelen «brukes andre steder» kunne da lest samme utkast ulikt.
    if (/\bpayloadText\b/.test(text)) out.push(`${file} leser payloadText. Innholdet i utkastet tolkes bare av readCourseDraftPayload i ${DRAFT_FILE}`);
  }
  // Bare på toppnivå: en `let`, `Map` eller `Set` inne i en funksjon lever ikke mellom to kall (en funksjon som svarer med
  // et `Set` over kurs med utkast, er lov).
  if (file === DRAFT_FILE && /^(let|var)\s|^(export\s+)?const\s+\w+[^=\n]*=\s*new\s+(Map|Set|WeakMap)\b|\bsetTimeout\b|\bcache\b/m.test(text)) {
    out.push(`${file} mellomlagrer utkastet. Da kan app og worker bli uenige`);
  }
  // Ordet `publishingDraft` får stå et fast antall ganger i tre filer, og ingen andre steder. Tellingen fanger også
  // `{ publishingDraft: flagg }` og `{ publishingDraft }`, som en regel på `publishingDraft: true` ville sluppet gjennom
  // (QA-porten, skive 2b). Et nytt sted må legges inn her med vilje.
  const uses = [...text.matchAll(/\bpublishingDraft\b/g)].length;
  const allowed = PUBLISHING_DRAFT_USES[file] ?? 0;
  if (uses !== allowed) {
    out.push(`${file} nevner unntaket fra låsen (publishingDraft) ${uses} ganger, ventet ${allowed}. Bare publiseringen av utkastet setter det`);
  }
  if (/\b(claimCourseEditionForPublish|deletePublishedCourseDraft)\(/.test(text) && file !== DRAFT_FILE && file !== EDITION_FILE) {
    out.push(`${file} publiserer et kursutkast. Bare kursets ene «Publiser» (${EDITION_FILE}) gjør det`);
  }
  // #1150 skive 2a-2: forkasting uten å sjekke hvilket utkast fana lastet, er bare for arkiveringen av kurset (dialogen har vist
  // at utkastet forkastes). Alle andre forkaster gjennom `discardCourseDraft`, som sjekker det.
  if (/\bdiscardCourseDraftOnArchive\(/.test(text) && file !== DRAFT_FILE && file !== ARCHIVE_FILE) {
    out.push(`${file} forkaster et kursutkast uten å sjekke hvilket fana lastet. Bare arkiveringen av kurset (${ARCHIVE_FILE}) gjør det`);
  }
  return out;
}

describe("#1140 etappe 2: vakt for utkastet til et kurs", () => {
  it("tabellen og unntaket fra låsen brukes bare der de skal", () => {
    expect(files.flatMap((f) => violationsIn(f.rel, f.text))).toEqual([]);
  });

  it("låsen sitter i `claimCourseRevision`, før telleren tas", () => {
    const text = files.find((f) => f.rel === "modules/course/courseVersioning.ts").text;
    const fn = text.slice(text.indexOf("export async function claimCourseRevision("));
    const lock = fn.indexOf("await assertNoCourseDraftBlocksWrite(client, courseId)");
    const claim = fn.search(/\bcourse\s*\.\s*(update|updateMany)\(/);
    expect(lock, "låsesjekken finnes i claimCourseRevision").toBeGreaterThan(-1);
    expect(claim, "kontroll: vakta ser at telleren skrives").toBeGreaterThan(-1);
    expect(lock).toBeLessThan(claim);
    expect(fn.slice(0, lock)).toMatch(/if \(!options\?\.publishingDraft\)\s*$/);
  });

  it("KONTROLLCASE: vakta ser de ekte brukerne, og ingen oppføring i listene er utdatert", () => {
    const importers = files.filter((f) => IMPORTS_DRAFT_FILE.test(f.text)).map((f) => f.rel).sort();
    expect(importers).toEqual(DRAFT_IMPORTERS);
    expect(files.find((f) => f.rel === DRAFT_FILE).text).toMatch(/\.courseDraft\.findUnique\(/);
  });

  it("unntaket fra låsen gis ETT sted: i `publishCourseEdition`, mellom sjekken av utkastet og slettingen av det", () => {
    const text = withoutComments(files.find((f) => f.rel === EDITION_FILE).text);
    expect([...text.matchAll(/\bpublishingDraft\s*:\s*true\b/g)]).toHaveLength(1);
    const fn = text.slice(text.indexOf("export async function publishCourseEdition("));
    const claim = fn.indexOf("await claimCourseEditionForPublish(tx, courseId, input.loaded)");
    const write = fn.search(/await writeCourseEditionFields\([^;]*publishingDraft: true/);
    const remove = fn.indexOf("await deletePublishedCourseDraft(tx, draft, actorId)");
    expect(claim, "utkastet sjekkes").toBeGreaterThan(-1);
    expect(write, "unntaket står i skrivingen av utkastet").toBeGreaterThan(claim);
    expect(remove, "utkastet slettes etter at det er skrevet").toBeGreaterThan(write);
    // Og alt skjer i én transaksjon med innholdslåsen.
    expect(fn).toMatch(/^export async function publishCourseEdition\([\s\S]*?\{[\s\S]*?return runContentWrite\(async \(tx\) => \{/);
    // Ruta kaller den én gang, og nevner ikke unntaket selv.
    const route = files.find((f) => f.rel === PUBLISH_ROUTE_FILE).text;
    expect([...route.matchAll(/\bpublishCourseEdition\(/g)]).toHaveLength(1);
    expect(withoutComments(route)).not.toMatch(/\bpublishingDraft\b/);
  });

  it("KONTROLLCASE: hver regel fanger feilen sin, og slipper det som er lov", () => {
    const caught = (text, file = "modules/probe.ts") => violationsIn(file, text);
    expect(caught("const draft = await prisma.courseDraft.findUnique({ where: { courseId } });")).toHaveLength(1);
    expect(caught("const d = tx.courseDraft; await d.deleteMany();")).toHaveLength(1);
    expect(caught('await tx.$executeRaw`DELETE FROM "CourseDraft"`;')).toHaveLength(1);
    expect(caught('import { findCourseDraft } from "../course/courseDraft.js";')).toHaveLength(1);
    // #1140 etappe 4a: også en dynamisk import.
    expect(caught('const { findCourseDraft } = await import("../course/courseDraft.js");')).toHaveLength(1);
    expect(caught("await claimCourseRevision(tx, courseId, expected, { publishingDraft: true });")).toHaveLength(1);
    // Relasjonen fra kurset: lesing og skriving uten å nevne klientens `courseDraft`-delegat.
    expect(caught("const rows = await prisma.course.findMany({ include: { courseDraft: true } });")).toHaveLength(1);
    expect(caught("await tx.course.update({ where: { id }, data: { courseDraft: { delete: true } } });")).toHaveLength(1);
    expect(caught("const has = course.courseDraft != null;")).toHaveLength(1);
    expect(caught("await deletePublishedCourseDraft(tx, draft, actorId);")).toHaveLength(1);
    expect(caught("const draft = await claimCourseEditionForPublish(tx, courseId, loaded);")).toHaveLength(1);
    expect(caught("const draft = await claimCourseEditionForPublish(tx, courseId, loaded);", EDITION_FILE).filter((v) => /publiserer/.test(v))).toEqual([]);
    // #1150 skive 2a-2: forkastingen ved arkivering, utenfor arkiveringen.
    expect(caught("await discardCourseDraftOnArchive(tx, courseId, actorId);", "routes/adminCourses.ts").filter((v) => /forkaster/.test(v))).toHaveLength(1);
    expect(caught("await discardCourseDraftOnArchive(tx, courseId, actorId);", ARCHIVE_FILE)).toEqual([]);
    // #1150: en tolking nummer to av den lagrede teksten, også gjennom en rad fra en lovlig funksjon.
    expect(caught("const items = JSON.parse(draft.payloadText).items;")).toHaveLength(1);
    // (I ruta teller også regelen for `publishingDraft`, som sier fra når ordet mangler; bare regelen for teksten måles her.)
    const aboutText = (out) => out.filter((v) => /payloadText/.test(v));
    expect(aboutText(caught("const items = JSON.parse(draft.payloadText).items;", PUBLISH_ROUTE_FILE))).toHaveLength(1);
    expect(aboutText(caught("const payload = readCourseDraftPayload(draft);", PUBLISH_ROUTE_FILE))).toEqual([]);
    // Unntaket fra låsen satt med en variabel, eller en gang til i fila som har lov til å sette det én gang. Og i ruta, som ikke har det lenger.
    expect(caught("await claimCourseRevision(tx, courseId, expected, { publishingDraft: flagg });")).toHaveLength(1);
    expect(caught("const publishingDraft = true; await updateCourse(id, input, actor, { publishingDraft }, tx);")).toHaveLength(1);
    expect(caught("a({ publishingDraft: true }); b({ publishingDraft: true });", EDITION_FILE)).toHaveLength(1);
    expect(caught("a({ publishingDraft: true });", EDITION_FILE)).toEqual([]);
    expect(caught("a({ publishingDraft: true });", PUBLISH_ROUTE_FILE)).toHaveLength(1);
    // Lov i fila som eier tabellen: et `Set` inne i en funksjon.
    expect(caught("export async function findCourseIdsWithDraft(client, ids) {\n  return new Set((await client.courseDraft.findMany()).map((r) => r.courseId));\n}", DRAFT_FILE)).toEqual([]);
    expect(caught("let cachedSwitch = null;", DRAFT_FILE)).toHaveLength(1);
    expect(caught("const seen = new Map();", DRAFT_FILE)).toHaveLength(1);
    // Lov: rutene importerer fila og bruker funksjonene; ord som likner; en kommentar som nevner tabellen.
    expect(caught('import { findCourseDraft } from "../modules/course/courseDraft.js";\nawait findCourseDraft(prisma, id);', "routes/adminCourses.ts")).toEqual([]);
    expect(caught("const view = await courseDraftView(courseId, draft);")).toEqual([]);
    expect(caught('throw new NotFoundError("CourseDraft", "course_draft_not_found", "This course has no draft.");')).toEqual([]);
    expect(caught("// leser ikke prisma.courseDraft.findUnique her")).toEqual([]);
    expect(caught("export async function findCourseDraft(client, courseId) { return client.courseDraft.findUnique({ where: { courseId } }); }", DRAFT_FILE)).toEqual([]);
  });
});
