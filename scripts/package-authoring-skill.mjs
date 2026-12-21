// AA-4/#652 follow-up: package the repo-canonical a2-authoring-api skill as a
// distributable zip. The zip contains the skill FOLDER (a2-authoring-api/SKILL.md
// at its root), which is the layout both ChatGPT (workspace/institution skill
// deploy, per-user install) and claude.ai (capabilities upload) expect.
//
// Usage: npm run skill:package
// 2.220.0: setter først versjonen fra package.json inn i skillet (scripts/sync-skill-version.mjs), og nekter å pakke
// en mappe der SKILL.md eller skill-provenance.mjs sier noe annet enn filnavnet.
// Output: dist/skills/a2-authoring-api-v<package.json version>.zip
//
// jszip (devDependency) is used instead of PowerShell Compress-Archive because
// PS 5.1 writes backslash entry names, which breaks unzip in other systems.

import { readFile, readdir, mkdir, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import JSZip from "jszip";
import { SKILL_VERSION_TARGETS, readSkillVersion, syncSkillVersion } from "./sync-skill-version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_DIR = path.join(ROOT, "skills", "a2-authoring-api");
const OUT_DIR = path.join(ROOT, "dist", "skills");

async function addDirectory(zip, absoluteDir, zipPrefix) {
  const entries = await readdir(absoluteDir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const absolute = path.join(absoluteDir, entry.name);
    const zipPath = `${zipPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await addDirectory(zip, absolute, zipPath);
    } else {
      // Normalize to LF so the artifact is identical regardless of the
      // packaging machine's git eol settings (see the #653 CRLF incident).
      const raw = await readFile(absolute);
      // 2.202.0: også .txt (lisensfila til ikonene). Den kom med CRLF fra en Windows-utsjekk, og ChatGPTs opplasting av
      // ferdigheter avviste pakken. 2.135.0, med LF, gikk gjennom.
      const isText = /\.(md|mjs|mts|json|txt)$/.test(entry.name);
      zip.file(zipPath, isText ? raw.toString("utf8").replaceAll("\r\n", "\n") : raw);
    }
  }
}

/** Pakker skillmappa slik den ligger. Eksportert så testen kan lese det som faktisk havner i zip-fila. */
export async function buildSkillZip(skillDir = SKILL_DIR) {
  const zip = new JSZip();
  await addDirectory(zip, skillDir, "a2-authoring-api");
  return zip;
}

/** Versjonene zip-fila bærer, lest fra de pakkede filene: beskrivelsen, hovedteksten og SKILL_VERSION. */
export async function readZipSkillVersions(zip) {
  const versions = {};
  for (const target of SKILL_VERSION_TARGETS) {
    const text = await zip.file(`a2-authoring-api/${target.file}`).async("string");
    versions[target.key] = readSkillVersion(target, text);
  }
  return versions;
}

async function main() {
  await stat(path.join(SKILL_DIR, "SKILL.md")); // fail fast if layout changed
  const { version } = await syncSkillVersion({ write: true });

  const zip = await buildSkillZip();
  const packed = await readZipSkillVersions(zip);
  const wrong = Object.entries(packed).filter(([, found]) => found !== version);
  if (wrong.length > 0) {
    throw new Error(`Zip-fila ville båret feil versjon (${wrong.map(([key, found]) => `${key}: ${found}`).join(", ")}), package.json sier ${version}.`);
  }

  await mkdir(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, `a2-authoring-api-v${version}.zip`);
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await writeFile(outFile, buffer);

  const fileCount = Object.keys(zip.files).filter((name) => !zip.files[name].dir).length;
  console.log(`Wrote ${outFile} (${fileCount} files, ${buffer.length} bytes)`);
  console.log("Deploy: ChatGPT admin (institusjons-skill) / claude.ai capabilities — same zip.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
