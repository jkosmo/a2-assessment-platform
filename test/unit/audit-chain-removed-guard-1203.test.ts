import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// #1203: hash-kjeden og den felles låsen i revisjonssporet er fjernet. Vakta holder dem ute:
//
//   1. Ingen kode i `src` eller `scripts` nevner kjeden eller låsen (akseptansekriteriet i saken).
//   2. Modellen `AuditEvent` i Prisma-skjemaet har ikke feltene for kjeden. Det er FORUTSETNINGEN for neste utrulling: kolonnene
//      fjernes da, og Prisma henter alle felt i modellen når en spørring ikke velger felt. Et felt som står igjen, går gjennom
//      alle andre tester og feiler først i prod, i minuttene mens kolonnene forsvinner.
//   3. `recordAuditEvent` tar ingen rådgivende lås.

const ROOT = process.cwd();
const CHAIN_NAMES = ["AUDIT_CHAIN_LOCK_KEY", "verifyAuditChain", "backfillAuditChain", "computeAuditHash", "appendToAuditChain", "prevHash"];

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full));
    else if (/\.(ts|js|mjs|cjs|sql|ps1|sh)$/.test(name)) out.push(full);
  }
  return out;
}

function auditEventModel(): string {
  const schema = readFileSync(join(ROOT, "prisma", "schema.prisma"), "utf8");
  const start = schema.indexOf("model AuditEvent {");
  expect(start, "modellen AuditEvent finnes i skjemaet").toBeGreaterThan(-1);
  return schema.slice(start, schema.indexOf("\n}", start));
}

describe("#1203: hash-kjeden og låsen i revisjonssporet er borte", () => {
  it("ingen fil i src eller scripts nevner kjeden eller låsen", () => {
    const files = [...filesUnder(join(ROOT, "src")), ...filesUnder(join(ROOT, "scripts"))];
    // KONTROLL: vakta ser faktisk filene (ellers er en tom liste «ingen treff»).
    expect(files.length).toBeGreaterThan(200);
    expect(files.some((file) => file.endsWith(join("services", "auditService.ts")))).toBe(true);

    const hits: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const name of CHAIN_NAMES) if (text.includes(name)) hits.push(`${relative(ROOT, file)}: ${name}`);
      // Rå SQL mot tabellen må heller ikke nevne den andre kolonnen. (Navnet alene kan ikke sjekkes: `IdempotencyKey` har et
      // felt som heter det samme.)
      if (text.includes('"AuditEvent"') && text.includes("payloadHash")) hits.push(`${relative(ROOT, file)}: payloadHash i en fil med rå SQL mot AuditEvent`);
    }
    expect(hits).toEqual([]);
  });

  it("modellen AuditEvent har ikke feltene for kjeden, men har chainSeq", () => {
    const fields = auditEventModel()
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("//") && !line.startsWith("@@") && !line.startsWith("model "))
      .map((line) => line.split(/\s+/)[0]);
    expect(fields).not.toContain("prevHash");
    expect(fields).not.toContain("payloadHash");
    // KONTROLL: lesingen av modellen virker, og feltet vi beholder, står der.
    expect(fields).toContain("chainSeq");
    expect(fields).toContain("metadataJson");
  });

  it("recordAuditEvent tar ingen rådgivende lås og leser ikke forrige rad", () => {
    const text = readFileSync(join(ROOT, "src", "services", "auditService.ts"), "utf8");
    expect(text).toContain("export async function recordAuditEvent");
    expect(text).not.toMatch(/pg_advisory/);
    expect(text).not.toMatch(/\$executeRaw|\$queryRaw/);
    expect(text).not.toMatch(/auditEvent\.findFirst/);
  });
});
