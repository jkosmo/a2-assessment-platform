import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// #1140 etappe 1 (doc/design/PLAN_1140_E1.md): hvilken versjon av en modul en deltaker får, avgjøres ETT sted.
//   - #1140 etappe 3a (doc/design/PLAN_1140_E3.md, punkt 1): ÉN LESER, FÅ SKRIVERE, ALLE I moduleVersioning.ts.
//     `CourseModuleRequirement.shownModuleMajor` leses bare av `findShownModuleMajors`. Fra 2.211.0 (#1140 3d) skrives feltet
//     bare i tre funksjoner: `setShownModuleMajor` (rader som finnes), og i selve innsettingen i `syncModuleRequirements` og
//     `raiseModuleRequirementInCourse` (nye rader). Feltet er påkrevd fra 2.212.0 (#1140 3e).
//   - `findShownModuleMajors` kalles fra participantModuleVersion.ts (regelen) og, i moduleVersioning.ts, fra filteret for mindre
//     versjoner (`filterCoursesOnModuleLine`), arven ved «Dupliser kurs» (`syncModuleRequirements`) og (3b) kursbyggerens
//     oppslag av vist og nyeste hovedversjon (`findCourseModuleMajors`). `setShownModuleMajor` kalles fra
//     `raiseModuleRequirementInCourse` og (3b) «Ta i bruk» (`adoptModuleMajorsInCourse`). Nye kallere står her med vilje.
//   - Deltakerflyten henter modulens versjon bare gjennom to steder: moduleService.ts (lista og enkeltoppslaget, som sender
//     svaret gjennom `withShownVersions`) og submissionService.ts (`versionToSubmitOn`). En ny kaller av de rå oppslagene
//     ville gitt deltakeren modulens nyeste uansett hva kurset viser.

const SRC = fileURLToPath(new URL("../src", import.meta.url));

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
const filesWith = (pattern) => files.filter((f) => pattern.test(f.text)).map((f) => f.rel).sort();
const textOf = (rel) => files.find((f) => f.rel === rel).text;
const count = (text, pattern) => [...text.matchAll(pattern)].length;

/** Funksjonen `name` i teksten, fra `export async function name(` til neste `export`. */
function fnText(text, name) {
  const start = text.indexOf(`export async function ${name}(`);
  if (start < 0) return "";
  const next = text.indexOf("\nexport ", start + 1);
  return text.slice(start, next < 0 ? undefined : next);
}

/** Teksten uten kommentarer: en kommentar som nevner feltet, er ingen skriving. */
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

/**
 * Fila delt i biter, én per funksjon eller konstant på toppnivå (også de som ikke eksporteres), fra deklarasjonen til neste.
 * Svarer med [navn, kode uten kommentarer].
 */
function topLevelChunks(text) {
  const starts = [...text.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*=)/gm)];
  return starts.map((match, i) => [match[1] ?? match[2], withoutComments(text.slice(match.index, starts[i + 1]?.index))]);
}

/** Bitene som både skriver en kravrad og nevner `shownModuleMajor` i koden. */
function writersOfShownField(text) {
  const write = /courseModuleRequirement\s*\.\s*(create|createMany|update|updateMany|upsert)\(/;
  return topLevelChunks(text)
    .filter(([, code]) => write.test(code) && /\bshownModuleMajor\b/.test(code))
    .map(([name]) => name)
    .sort();
}

/** Funksjonene i fila som kaller `callee(`, utenom den selv. */
function callersIn(text, callee) {
  return [...text.matchAll(/export async function (\w+)\(/g)]
    .map((match) => match[1])
    .filter((name) => name !== callee && new RegExp(`\\b${callee}\\(`).test(fnText(text, name)))
    .sort();
}

describe("#1140: vakt for hvilken modulversjon en deltaker får", () => {
  it("bare moduleVersioning.ts leser og skriver feltet `shownModuleMajor`: én leser, tre skrivere", () => {
    // participantModuleVersion.ts bruker radene døra gir (regelen), men spør aldri databasen om feltet selv.
    expect(filesWith(/\bshownModuleMajor\b/)).toEqual(["modules/adminContent/moduleVersioning.ts", "modules/module/participantModuleVersion.ts"]);
    expect(textOf("modules/module/participantModuleVersion.ts")).not.toMatch(/courseModuleRequirement\s*\./);
    const text = textOf("modules/adminContent/moduleVersioning.ts");
    // KONTROLL: vakta finner leseren og de tre skriverne, og hver av dem setter feltet.
    // 2.212.0 (#1140 3e): feltet er påkrevd, så leseren filtrerer ikke lenger bort tomme felt; den velger feltet.
    expect(fnText(text, "findShownModuleMajors")).toMatch(/select: \{[^}]*shownModuleMajor: true[^}]*\}/);
    expect(fnText(text, "findShownModuleMajors")).not.toMatch(/\{ not: null \}|=== null/);
    expect(fnText(text, "setShownModuleMajor")).toMatch(/data: \{ shownModuleMajor: major \}/);
    expect(fnText(text, "raiseModuleRequirementInCourse")).toMatch(/createMany\(\{\s*data: \[\{[^\]]*shownModuleMajor: major[^\]]*\]/);
    expect(fnText(text, "syncModuleRequirements")).toMatch(/data\.push\(\{[^)]*shownModuleMajor:/);
    const writes = [...text.matchAll(/courseModuleRequirement\s*\.\s*(create|createMany|update|updateMany|upsert)\(([\s\S]*?)\);/g)];
    expect(writes.length, "kontroll: vakta ser skrivingene").toBeGreaterThanOrEqual(4);
    // 2.211.0 (#1140 3d): bare disse tre bitene av fila både skriver en kravrad og nevner feltet. En ny skriving av feltet et annet
    // sted i fila (også i en funksjon som ikke eksporteres) gir en fjerde.
    expect(writersOfShownField(text)).toEqual(["raiseModuleRequirementInCourse", "setShownModuleMajor", "syncModuleRequirements"]);
    // Bare leseren spør databasen etter feltet (`select`/`where` med feltet står bare der).
    const queries = [...text.matchAll(/courseModuleRequirement\s*\.\s*(findMany|findFirst|findUnique|count|groupBy)\(([\s\S]*?)\);/g)];
    expect(queries.filter((query) => /shownModuleMajor/.test(query[2]))).toHaveLength(1);
    expect(fnText(text, "findShownModuleMajors")).toContain(queries.find((query) => /shownModuleMajor/.test(query[2]))[0]);
  });

  it("kallerne av skriveren og leseren er de som står her", () => {
    const text = textOf("modules/adminContent/moduleVersioning.ts");
    expect(filesWith(/\bsetShownModuleMajor\(/)).toEqual(["modules/adminContent/moduleVersioning.ts"]);
    expect(callersIn(text, "setShownModuleMajor")).toEqual(["adoptModuleMajorsInCourse", "raiseModuleRequirementInCourse"]);
    expect(filesWith(/\bfindShownModuleMajors\(/)).toEqual(["modules/adminContent/moduleVersioning.ts", "modules/module/participantModuleVersion.ts"]);
    // 2.210.0 (#1140 3c): utvalget for e-posten til kurseierne (`filterCoursesBehindModuleMajor`) og merket i kurslista
    // (`countModulesBehindPerCourse`) leser den viste her, som kursbyggerens rader.
    expect(callersIn(text, "findShownModuleMajors")).toEqual([
      "countModulesBehindPerCourse",
      "filterCoursesBehindModuleMajor",
      "filterCoursesOnModuleLine",
      "findCourseModuleMajors",
      "syncModuleRequirements",
    ]);
  });

  it("KONTROLLCASE: `fnText` og `callersIn` finner noe å måle", () => {
    const text = "export async function a() { b(); }\nexport async function b() { return 1; }\nexport async function c() { return 2; }\n";
    expect(callersIn(text, "b")).toEqual(["a"]);
    expect(fnText(text, "c")).toContain("return 2");
  });

  it("KONTROLLCASE: `writersOfShownField` ser en skriving i en hjelper som ikke eksporteres, og ikke en kommentar", () => {
    const text = [
      "export async function a(locked) { await locked.courseModuleRequirement.updateMany({ data: { minModuleMajor: 1 } }); }",
      "/** `shownModuleMajor` nevnt i en kommentar, i biten til `a` */",
      "async function hjelper(locked) { await locked.courseModuleRequirement.updateMany({ data: { shownModuleMajor: 2 } }); }",
      "export async function b(locked) { await locked.courseModuleRequirement.deleteMany({}); }",
      "export async function c(locked) {",
      "  // shownModuleMajor",
      "  await locked.courseModuleRequirement.createMany({ data: [] });",
      "}",
    ].join("\n");
    expect(writersOfShownField(text)).toEqual(["hjelper"]);
  });

  it("modullista og enkeltoppslaget går gjennom `withShownVersions`", () => {
    // De rå oppslagene har én kaller hver, i moduleService.ts.
    expect(filesWith(/\bqueryModules\(/)).toEqual(["modules/module/moduleService.ts", "repositories/moduleRepository.ts"]);
    expect(filesWith(/\bqueryModuleById\(/)).toEqual(["modules/module/moduleService.ts", "repositories/moduleRepository.ts"]);
    const service = textOf("modules/module/moduleService.ts");
    expect(count(service, /\bqueryModules\(/g)).toBe(1);
    expect(count(service, /\bqueryModuleById\(/g)).toBe(1);
    // Og hvert av dem sendes videre gjennom funksjonen.
    expect(service).toMatch(/const published = await queryModules\([^)]*\);\s*const modules = reader \? await withShownVersions\(published, reader, options\.courseId\) : published;/);
    expect(service).toMatch(/const found = await queryModuleById\([^)]*\);[\s\S]{0,200}?const module = reader \? \(await withShownVersions\(\[found\], reader, options\.courseId\)\)\[0\]! : found;/);
  });

  it("deltakersiden henter modullista ETT sted, sammen med kurset den gjelder", () => {
    // En henting utenom `loadModulesForCourse` ville byttet lista uten å si hvilket kurs den gjelder, og innleveringen ville
    // sendt en versjon og et kurs som ikke hører sammen (QA-porten 2.154.0).
    const client = readFileSync(fileURLToPath(new URL("../public/participant.js", import.meta.url)), "utf8");
    expect(count(client, /apiFetch\(\s*modulesListUrl\(/g)).toBe(1);
    expect(count(client, /["'`]\/api\/modules\?includeCompleted=true/g), "adressen bygges bare i modulesListUrl").toBe(1);
    const loader = client.slice(client.indexOf("async function loadModulesForCourse("), client.indexOf("async function enterModuleCourseContext("));
    expect(loader).toMatch(/apiFetch\(modulesListUrl\(courseId\)/);
    // Lista og kurset settes sammen, etter at svaret er kommet, og bare for den siste hentingen.
    expect(loader).toMatch(/if \(request !== moduleListFetchSeq\) return \{ applied: false, body \};\s*loadedModules = [^;]+;\s*moduleContextCourseId = courseId \|\| null;/);
    // `moduleContextCourseId` og `loadedModules` (utenom forhåndsvisningen) settes ingen andre steder.
    expect(count(client, /\bmoduleContextCourseId\s*=[^=]/g)).toBe(2); // deklarasjonen og loadModulesForCourse
    expect(client).toMatch(/\.\.\.\(seenInCourseId \? \{ courseId: seenInCourseId \} : \{\}\)/);
  });

  it("innleveringen henter modulen ett sted, og det stedet spør regelen", () => {
    expect(filesWith(/\bgetModuleWithActiveVersion\(/)).toEqual(["modules/submission/submissionRepository.ts", "modules/submission/submissionService.ts"]);
    const service = textOf("modules/submission/submissionService.ts");
    expect(count(service, /\bgetModuleWithActiveVersion\(/g)).toBe(1);
    const fn = service.slice(service.indexOf("async function versionToSubmitOn("), service.indexOf("async function createSubmissionCommand("));
    expect(fn).toMatch(/getModuleWithActiveVersion\(/);
    expect(fn).toMatch(/findVersionToSubmitOn\(/);
    // Begge stedene som avgjør versjonen (forhåndssjekken og under låsene) bruker den.
    expect(count(service, /\bawait versionToSubmitOn\(/g)).toBe(2);
    // Kurset modulen ble åpnet fra, følger med fra ruta til regelen: i lista, i enkeltoppslagene og i innleveringen.
    expect(service).toMatch(/prepareShownMajorScope\(\s*\{[^}]*\},\s*input\.moduleId,\s*input\.courseId,?\s*\)/);
    expect(count(textOf("routes/modules.ts"), /courseId: openedCourseId\(request\.query\)/g)).toBe(3);
    expect(textOf("routes/submissions.ts")).toMatch(/courseId: z\.string\(\)/);
    // Innleveringen skrives på versjonen regelen ga, ikke på modulens aktive.
    expect(service).toMatch(/moduleVersionId: target\.versionId/);
    expect(service).not.toMatch(/moduleVersionId: module\.activeVersion\.id/);
  });
});
