import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ─────────────────────────────────────────────────────────────────────────────
// VAKT (#1140 etappe 3c, 2.210.0): `ModuleMajorNotice` skrives bare i `moduleMajorNotice.ts`, og radene lages bare fra
// `publishModuleVersion`.
//
// En rad betyr «eieren av dette kurset skal ha, eller har fått, e-post om denne hovedversjonen av modulen». Utvalget
// (`findModuleMajorNoticeTargets`) er det samme som tallet forfatteren ser på modulsida («Eierne av N kurs får beskjed»). En annen
// vei som lager rader, ville sendt e-post til andre enn tallet sa; en annen vei som endrer status, kunne sendt to ganger eller
// aldri. Og en vei som publiserer en hovedversjon uten å gå gjennom `publishModuleVersion`, ville ikke gitt noen beskjed.
//
// Migreringene skriver ikke tabellen. En ny skriver utenfor eierfila skal inn i `ALLOWED`, med begrunnelse.
// ─────────────────────────────────────────────────────────────────────────────

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCANNED = ["src", "scripts", "prisma"];
const OWNER = "src/modules/course/moduleMajorNotice.ts";
/** Filer utenom eieren som får skrive tabellen, med grunnen. Tom: radene, jobben, behandleren og stage-kopien bor i eierfila. */
const ALLOWED = new Map([]);
/** Den ene som lager radene: publiseringen av en modulversjon, i samme transaksjon. */
const CREATOR_CALLERS = ["src/modules/adminContent/adminContentCommands.ts"];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "migrations") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|js|mjs|cjs)$/.test(entry)) out.push(full);
  }
  return out;
}

function relative(file) {
  return file.slice(ROOT.length).split("\\").join("/").replace(/^\//, "");
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

const PRISMA_WRITE = /\.moduleMajorNotice\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/g;
const SQL_WRITE = /(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(\s+TABLE)?)\s+"ModuleMajorNotice"/gi;
// Skrivinger gjennom relasjonen fra Course, User eller Module.
const NESTED_WRITE = /\b(moduleMajorNotices|majorNotices)\s*:\s*\{\s*(create|createMany|connectOrCreate|upsert|update|updateMany|delete|deleteMany|set)\b/g;

/** Hver skriving av tabellen i `text`, som «fil:linje hva». */
function writesIn(rel, text) {
  const out = [];
  for (const match of text.matchAll(PRISMA_WRITE)) out.push(`${rel}:${lineOf(text, match.index)} ${match[1]} med Prisma`);
  for (const match of text.matchAll(SQL_WRITE)) out.push(`${rel}:${lineOf(text, match.index)} ${match[1].toUpperCase()} med SQL`);
  for (const match of text.matchAll(NESTED_WRITE)) out.push(`${rel}:${lineOf(text, match.index)} ${match[2]} gjennom relasjonen`);
  return out;
}

function sourceFiles() {
  return SCANNED.flatMap((dir) => walk(join(ROOT, dir))).map((file) => ({ rel: relative(file), text: readFileSync(file, "utf8") }));
}

function violations() {
  return sourceFiles()
    .filter(({ rel }) => rel !== OWNER && !ALLOWED.has(rel))
    .flatMap(({ rel, text }) => writesIn(rel, text));
}

function creatorCallers() {
  return sourceFiles()
    .filter(({ rel, text }) => rel !== OWNER && /\bcreateModuleMajorNotices\s*\(/.test(text))
    .map(({ rel }) => rel)
    .sort();
}

describe("#1140 3c: ModuleMajorNotice skrives bare i moduleMajorNotice.ts", () => {
  it("ingen andre filer i src/, scripts/ eller prisma/ lager, endrer eller sletter rader i ModuleMajorNotice", () => {
    expect(violations(), "Ny skriver av ModuleMajorNotice. Legg skrivingen i src/modules/course/moduleMajorNotice.ts, som eier regelen.").toEqual([]);
  });

  it("radene lages bare fra publiseringen av en modulversjon (`publishModuleVersion`)", () => {
    expect(creatorCallers(), "En ny vei lager rader. Gå gjennom publishModuleVersion, så tallet på modulsida og mottakerne er det samme utvalget.").toEqual(CREATOR_CALLERS);
    const commands = readFileSync(join(ROOT, CREATOR_CALLERS[0]), "utf8");
    const start = commands.indexOf("export async function publishModuleVersion(");
    expect(start, "publishModuleVersion finnes").toBeGreaterThan(-1);
    const next = commands.indexOf("\nexport ", start + 1);
    expect(commands.slice(start, next === -1 ? undefined : next)).toMatch(/\bcreateModuleMajorNotices\s*\(/);
  });

  it("KONTROLLCASE: eierfila finnes og har utvalget — ellers vokter vakta en fil som er flyttet", () => {
    expect(existsSync(join(ROOT, OWNER))).toBe(true);
    expect(readFileSync(join(ROOT, OWNER), "utf8")).toMatch(/export async function findModuleMajorNoticeTargets\(/);
  });

  it("KONTROLLCASE: mønstrene fanger Prisma over flere linjer, rå SQL i begge skrivemåter og skriving gjennom relasjonen", () => {
    const sample = [
      "await tx.moduleMajorNotice",
      "  .createMany({ data: [] });",
      "await prisma.$executeRaw`INSERT INTO \"ModuleMajorNotice\" (id) VALUES (1)`;",
      "await prisma.$executeRawUnsafe('update \"ModuleMajorNotice\" SET status = 1');",
      "await prisma.module.update({ where: { id }, data: { majorNotices: { deleteMany: {} } } });",
    ].join("\n");
    expect(writesIn("x.ts", sample)).toEqual([
      "x.ts:1 createMany med Prisma",
      "x.ts:3 INSERT INTO med SQL",
      "x.ts:4 UPDATE med SQL",
      "x.ts:5 deleteMany gjennom relasjonen",
    ]);
  });

  it("KONTROLLCASE: lesing teller ikke", () => {
    const sample = "await prisma.moduleMajorNotice.findMany({ where: { status: \"waiting\" } });\nSELECT * FROM \"ModuleMajorNotice\"";
    expect(writesIn("x.ts", sample)).toEqual([]);
  });
});
