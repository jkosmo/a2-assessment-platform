// #1177 skive 1 (doc/design/PLAN_1177_MODUL_TITTEL_I_UTKASTET.md): tittelen og beskrivelsen hører til modulversjonen.
//
// 1. Bare repositoryet lager modulversjoner (`createModuleVersion`, der `title` og `description` er påkrevd i typen), og seedingen,
//    som skriver dem selv. En ny vei som lager en versjon uten tekst, er rød her.
// 2. Bare de navngitte skriverne skriver modulens tittel eller beskrivelse (arbeidstittelen).
// 3. #1177 skive 3: en versjons tittel endres bare i et UTKAST (`updateDraftModuleVersionTitle`, `publishedAt: null` i `where`), og
//    ryddejobben. En publisert versjon kan ha innleveringer og endres aldri. «Døp om» i ruta skriver utkastet (`asDraft: true`).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SRC = path.resolve(ROOT, "src");

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

const sources = files(SRC).map((full) => ({ file: path.relative(SRC, full).split(path.sep).join("/"), text: fs.readFileSync(full, "utf8").replace(/\r\n/g, "\n") }));

/** Argumentet til kallet som starter ved `start` (posisjonen til `(`), fram til parentesen som lukker det. */
function callArgument(text, start) {
  let depth = 0;
  for (let end = start; end < text.length; end += 1) {
    if (text[end] === "(") depth += 1;
    if (text[end] === ")") { depth -= 1; if (depth === 0) return text.slice(start + 1, end); }
  }
  return text.slice(start + 1);
}

/** `data`-delen av et Prisma-argument: objektet etter `data:`, eller `null` når den er en variabel (`data,` / `data }`). */
function dataPart(argument) {
  const literal = /\bdata:\s*\{/.exec(argument);
  if (literal) {
    let depth = 0;
    const from = literal.index + literal[0].length - 1;
    for (let end = from; end < argument.length; end += 1) {
      if (argument[end] === "{") depth += 1;
      if (argument[end] === "}") { depth -= 1; if (depth === 0) return argument.slice(from, end + 1); }
    }
  }
  if (/\bdata\s*[,}]/.test(argument) || /\bdata:\s*[A-Za-z_]/.test(argument)) return null;
  return "";
}

const MODULE_TEXT_WRITERS = new Set([
  // Ryddejobben skriver både `module.title` og `moduleVersion.title` (egen oppføring).
  "services/localizedTitleCleanup.ts",
]);
// I repositoryet sjekkes funksjonen (gjennomgangen av skive 1: hele fila unntatt slapp en ny skriver der gjennom).
const REPO = "modules/adminContent/adminContentRepository.ts";
const REPO_TEXT_WRITERS = new Set(["updateModuleTitle", "updateModuleDetails"]);

/** Navnet på metoden i repositoryet som `index` står i: den siste `    [async ]navn(` før posisjonen. */
function enclosingMethod(text, index) {
  const re = /\n {4}(?:async )?([A-Za-z0-9_]+)\(/g;
  let name = null;
  let match;
  while ((match = re.exec(text)) && match.index < index) name = match[1];
  return name;
}

describe("#1177: hvem lager modulversjoner, og hvem skriver modulens tekst", () => {
  it("bare repositoryet lager modulversjoner i src; KONTROLL: det gjør det, med påkrevd tittel", () => {
    const hits = [];
    for (const { file, text } of sources) {
      const re = /\.moduleVersion\.(create|createMany|upsert)\(/g;
      let match;
      while ((match = re.exec(text))) hits.push(`${file}: ${match[1]}`);
    }
    expect(hits).toEqual(["modules/adminContent/adminContentRepository.ts: create"]);
    const repo = sources.find((s) => s.file === "modules/adminContent/adminContentRepository.ts").text;
    const signature = repo.slice(repo.indexOf("createModuleVersion(data: {"), repo.indexOf("client.moduleVersion.create("));
    expect(signature, "tittelen og beskrivelsen er påkrevd i typen").toMatch(/\n\s*title: string;\n\s*description: string \| null;/);
  });

  it("seedingen skriver teksten i versjonen den lager", () => {
    const seed = fs.readFileSync(path.resolve(ROOT, "prisma/seedCore.ts"), "utf8");
    const at = seed.indexOf("prisma.moduleVersion.create(");
    expect(at).toBeGreaterThan(-1);
    const argument = callArgument(seed, at + "prisma.moduleVersion.create".length);
    expect(argument).toMatch(/\btitle:/);
    expect(argument).toMatch(/\bdescription:/);
  });

  it("ingen andre skriver modulens tittel eller beskrivelse; KONTROLL: skriverne finnes", () => {
    const unexpected = [];
    for (const { file, text } of sources) {
      if (MODULE_TEXT_WRITERS.has(file)) continue;
      const re = /\.module\.(update|updateMany|upsert)\(/g;
      let match;
      while ((match = re.exec(text))) {
        if (file === REPO && REPO_TEXT_WRITERS.has(enclosingMethod(text, match.index))) continue;
        const data = dataPart(callArgument(text, match.index + match[0].length - 1));
        if (data === null || /\b(title|description)\b/.test(data)) unexpected.push(`${file}: ${match[1]}`);
      }
    }
    expect(unexpected, "en ny skriver av modulens tekst; den må speile i versjonene (mirrorModuleTextToVersions)").toEqual([]);

    const repo = sources.find((s) => s.file === "modules/adminContent/adminContentRepository.ts").text;
    for (const name of ["updateModuleTitle(moduleId: string", "updateModuleDetails("]) {
      expect(repo.indexOf(name), `${name} finnes`).toBeGreaterThan(-1);
    }
    const cleanup = sources.find((s) => s.file === "services/localizedTitleCleanup.ts").text;
    expect(cleanup, "ryddejobben rydder versjonenes titler også").toMatch(/prisma\.moduleVersion\.update\(/);
  });

  it("#1177 skive 3: en versjons tittel endres bare i et utkast; KONTROLL: «Døp om» i ruta skriver utkastet", () => {
    const hits = [];
    for (const { file, text } of sources) {
      const re = /\.moduleVersion\.(update|updateMany|upsert)\(/g;
      let match;
      while ((match = re.exec(text))) {
        const argument = callArgument(text, match.index + match[0].length - 1);
        const data = dataPart(argument);
        if (data === null || /\b(title|description)\b/.test(data)) hits.push(`${file}#${file === REPO ? enclosingMethod(text, match.index) : "?"}`);
      }
    }
    expect(hits.sort()).toEqual([
      "modules/adminContent/adminContentRepository.ts#updateDraftModuleVersionTitle",
      // Fyllingen etter en utrulling: bare versjoner uten tittel (`title: null` i `where`).
      "modules/content/moduleVersionTextRefill.ts#?",
      "services/localizedTitleCleanup.ts#?",
    ]);
    const repo = sources.find((s) => s.file === REPO).text;
    const at = repo.indexOf("async updateDraftModuleVersionTitle(");
    const body = repo.slice(at, repo.indexOf("\n    },\n", at));
    expect(body, "bare et upublisert utkast").toMatch(/where: \{ id: moduleVersionId, publishedAt: null \}/);
    const route = sources.find((s) => s.file === "routes/adminContent.ts").text;
    const patch = route.slice(route.indexOf(`adminContentRouter.patch("/modules/:moduleId/title"`));
    expect(patch.slice(0, 1500), "«Døp om» skriver utkastet").toMatch(/asDraft: true/);
  });
});
