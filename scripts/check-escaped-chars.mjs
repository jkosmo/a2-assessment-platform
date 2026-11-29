#!/usr/bin/env node
// Fanger en skråstrek foran backtick eller foran ${ i linjer som er endret eller lagt til siden HEAD (eller i et gitt område).
//
// Hvorfor (29.11.2026): redigeringsskriptene bygger tekst inne i mal-strenger, der backtick og ${ MÅ rømmes. Skrives en fil i stedet
// rett, uten skript, blir rømmingen stående som bokstavelige skråstreker: tre ganger på én dag (en kommentar i en .ts-fil, en
// stage-test med 34, en kommentarblokk). TypeScript ser det ikke når det står i en kommentar eller en Markdown-fil, og testene var grønne.
//
// Regelen, per endret linje:
//   - Markdown, SQL, JSON, YAML: enhver skråstrek+backtick eller skråstrek+${ er feil (der rømmes ingenting).
//   - Kode (.ts .js .mjs .cjs): i en kommentarlinje er det feil; i en kodelinje bare når linja ikke har én eneste urømt backtick (en
//     rømt backtick hører hjemme INNE i en mal-streng, og da står mal-strengens egen backtick vanligvis på linja eller er åpnet over).
//     Kodelinjer inne i en flerlinjes mal-streng kan gi falsk alarm; skriv da escaped-ok i en kommentar på linja.
//
// Bruk: node scripts/check-escaped-chars.mjs            endringene siden HEAD (også nye, usporede filer)
//       node scripts/check-escaped-chars.mjs A..B       linjene lagt til i et commit-område
import { execSync } from "node:child_process";
import fs from "node:fs";

const BACKSLASH = String.fromCharCode(92);
const BAD = [BACKSLASH + "`", BACKSLASH + "${"];
const TEXT = /\.(md|sql|json|ya?ml)$/i;
const CODE = /\.(ts|js|mjs|cjs)$/i;
const range = process.argv[2];

function addedLines() {
  const out = [];
  const diff = execSync(range ? `git diff --unified=0 ${range}` : "git diff --unified=0 HEAD", { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  let file = null;
  let lineNo = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++ ")) { file = line.slice(4).replace(/^b\//, ""); continue; }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) { lineNo = Number(hunk[1]); continue; }
    if (file && line.startsWith("+") && !line.startsWith("+++")) { out.push({ file, lineNo, text: line.slice(1) }); lineNo += 1; }
  }
  if (!range) {
    const untracked = execSync("git ls-files --others --exclude-standard", { encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
    for (const file of untracked) {
      if (!TEXT.test(file) && !CODE.test(file)) continue;
      fs.readFileSync(file, "utf8").split(/\r?\n/).forEach((text, i) => out.push({ file, lineNo: i + 1, text }));
    }
  }
  return out;
}

function unescapedBacktick(text) {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "`" && text[i - 1] !== BACKSLASH) return true;
  }
  return false;
}

function suspicious({ file, text }) {
  if (!BAD.some((bad) => text.includes(bad))) return false;
  if (text.includes("escaped-ok")) return false;
  // Denne fila beskriver mønsteret selv.
  if (file.endsWith("scripts/check-escaped-chars.mjs")) return false;
  if (TEXT.test(file)) return true;
  if (!CODE.test(file)) return false;
  const trimmed = text.trim();
  if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return true;
  return !unescapedBacktick(text);
}

const hits = addedLines().filter(suspicious);
if (hits.length > 0) {
  console.error("Skråstrek foran backtick eller ${ i endrede linjer (rømming som hører hjemme i et skript, ikke i fila):");
  for (const hit of hits.slice(0, 40)) console.error(`  ${hit.file}:${hit.lineNo}: ${hit.text.trim().slice(0, 140)}`);
  if (hits.length > 40) console.error(`  … og ${hits.length - 40} til`);
  process.exit(1);
}
console.log(`check-escaped-chars: ingen funn${range ? ` i ${range}` : " siden HEAD"}.`);
