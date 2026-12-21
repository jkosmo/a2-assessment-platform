// Versjonen i a2-authoring-api-skillet følger plattformens package.json, som er den ENE kilden.
//
// Bakgrunn (2.220.0): flere utgaver av skillet var i omløp (GitHub, personlig installert, publisert til hele
// arbeidsområdet i ChatGPT), og ingen kunne se i ChatGPTs ferdighetsoversikt hvilken utgave som lå hvor. Tallet sto bare i
// scripts/skill-provenance.mjs, som en agent ikke alltid kan lese.
//
// Skriptet setter tallet tre steder:
//   1. SKILL.md, først i `description` (det ferdighetskatalogen viser):  «v2.220.0 – Builds draft courses …»
//   2. SKILL.md, i hovedteksten (det agenten leser):                     «This is **a2-authoring-api v2.220.0**.»
//   3. scripts/skill-provenance.mjs:                                     SKILL_VERSION = "2.220.0"
// Zip-fila pakkes av det som ligger i mappa, så den får det samme (scripts/package-authoring-skill.mjs kaller hit først).
//
// Bruk:
//   node scripts/sync-skill-version.mjs            skriver (det `npm run skill:sync`, `prebuild` og `skill:package` gjør)
//   node scripts/sync-skill-version.mjs --check    skriver ingenting; avslutter med feil når noe avviker
//   node scripts/sync-skill-version.mjs --build    som uten flagg, men stopper aldri et bygg: i CI skrives ingenting
//                                                   (testen `skill-version-sync` er porten der), og mangler mappa
//                                                   (et bygg uten skills/), hoppes det over.
//
// `prebuild` i package.json kaller `buildSync()` gjennom en import som tåler at også DETTE skriptet mangler (et bygg som
// bare har med src/). Da hoppes det stille over; bygget skal aldri stoppe på skillets stempel.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_DIR = path.join(ROOT, "skills", "a2-authoring-api");

const VERSION = "\\d+\\.\\d+\\.\\d+";

/** De tre stedene. `find` har én gruppe: tallet. `set` skriver det inn. Hver må treffe nøyaktig én gang. */
export const SKILL_VERSION_TARGETS = [
  {
    key: "description",
    file: "SKILL.md",
    find: new RegExp(`^description:[ \\t]*>\\r?\\n {2}v(${VERSION}) – `, "m"),
    set: (text, version) => text.replace(new RegExp(`^(description:[ \\t]*>\\r?\\n {2})v${VERSION} – `, "m"), `$1v${version} – `),
  },
  {
    key: "body",
    file: "SKILL.md",
    find: new RegExp(`^This is \\*\\*a2-authoring-api v(${VERSION})\\*\\*\\.`, "m"),
    set: (text, version) => text.replace(new RegExp(`^(This is \\*\\*a2-authoring-api v)${VERSION}(\\*\\*\\.)`, "m"), `$1${version}$2`),
  },
  {
    key: "provenance",
    file: "scripts/skill-provenance.mjs",
    find: new RegExp(`^export const SKILL_VERSION = "(${VERSION})";`, "m"),
    set: (text, version) => text.replace(new RegExp(`^(export const SKILL_VERSION = ")${VERSION}(";)`, "m"), `$1${version}$2`),
  },
];

/** Tallet slik det står i teksten for ett av stedene, eller null når merket mangler (da er fila endret for hånd). */
export function readSkillVersion(target, text) {
  return target.find.exec(text)?.[1] ?? null;
}

export async function readPackageVersion(root = ROOT) {
  return JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).version;
}

/**
 * Leser de tre stedene og sier hva som står der. Med `write` settes package.json-tallet inn der det avviker.
 * @returns {Promise<{ version: string, targets: { key: string, file: string, found: string | null, changed: boolean }[] }>}
 */
export async function syncSkillVersion({ write = false, skillDir = SKILL_DIR, root = ROOT } = {}) {
  const version = await readPackageVersion(root);
  const texts = new Map();
  const targets = [];
  for (const target of SKILL_VERSION_TARGETS) {
    const file = path.join(skillDir, target.file);
    if (!texts.has(file)) texts.set(file, { before: await readFile(file, "utf8"), after: null });
    const entry = texts.get(file);
    const current = entry.after ?? entry.before;
    const found = readSkillVersion(target, current);
    if (found === null) throw new Error(`Fant ikke versjonsmerket «${target.key}» i ${target.file}. Merket er fjernet eller endret for hånd.`);
    const changed = found !== version;
    if (changed && write) entry.after = target.set(current, version);
    targets.push({ key: target.key, file: target.file, found, changed });
  }
  if (write) {
    for (const [file, entry] of texts) {
      if (entry.after !== null && entry.after !== entry.before) await writeFile(file, entry.after);
    }
  }
  return { version, targets };
}

/**
 * Det bygget kaller (`prebuild`). Stopper aldri et bygg. I CI (og i utrullingen fra GitHub) skrives ingenting: der er
 * testen porten. Svarer hva som skjedde, for testen.
 * @returns {Promise<"ci" | "synced" | "unchanged" | "skipped">}
 */
export async function buildSync({ env = process.env, skillDir = SKILL_DIR, root = ROOT } = {}) {
  if (env.CI) return "ci";
  try {
    const { version, targets } = await syncSkillVersion({ write: true, skillDir, root });
    const changed = targets.filter((t) => t.changed);
    if (changed.length === 0) return "unchanged";
    console.log(`skill:sync satte v${version} i ${changed.map((t) => `${t.file} (${t.key})`).join(", ")}`);
    return "synced";
  } catch (error) {
    console.warn(`skill:sync hoppet over: ${error instanceof Error ? error.message : error}`);
    return "skipped";
  }
}

async function main() {
  const check = process.argv.includes("--check");
  if (process.argv.includes("--build")) {
    await buildSync();
    return;
  }
  const { version, targets } = await syncSkillVersion({ write: !check });
  const off = targets.filter((t) => t.changed);
  if (check && off.length > 0) {
    for (const t of off) console.error(`${t.file} (${t.key}) sier ${t.found}, package.json sier ${version}`);
    console.error("Kjør: npm run skill:sync");
    process.exitCode = 1;
    return;
  }
  console.log(off.length > 0 ? `Satte v${version} i ${off.map((t) => `${t.file} (${t.key})`).join(", ")}` : `Skillet står på v${version} alle tre steder.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
