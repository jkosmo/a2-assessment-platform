import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// #1140 etappe 5a (doc/design/PLAN_1140_E5.md): hvilken versjon av en seksjon et kurs viser, avgjøres ETT sted.
//   1. Raden per kurs og seksjon (`CourseSectionRequirement`) skrives og leses bare i sectionVersioning.ts.
//   2. En seksjon blir levende bare gjennom `activateSectionVersion` (som gir versjonen tall). Ingen andre setter
//      `CourseSection.activeVersionId` til noe annet enn `null`.
//   3. Deltakerrutene (routes/courses.ts) leser ikke seksjonens levende versjon selv: teksten, tittelen og sjekken ved «merk lest»
//      går gjennom participantSectionVersion.ts. En ny leser av `activeVersion` der ville gitt deltakeren seksjonens nyeste
//      uansett hva kurset viser.
// Motstykket for moduler: test/participant-module-version-guard.test.js.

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

/** Teksten uten kommentarer: en kommentar som nevner feltet, er ingen lesing eller skriving. */
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

const files = walk(SRC).map((file) => ({ rel: relative(SRC, file).replace(/\\/g, "/"), code: withoutComments(readFileSync(file, "utf8")) }));
const filesWith = (pattern) => files.filter((f) => pattern.test(f.code)).map((f) => f.rel).sort();
const codeOf = (rel) => files.find((f) => f.rel === rel).code;

/** Hvert kall `courseSection.update(…)`/`updateMany`/`create` i koden, fra navnet til den avsluttende parentesen. */
function sectionWrites(code) {
  const out = [];
  for (const match of code.matchAll(/\bcourseSection\s*\.\s*(?:update|updateMany|create|upsert)\(/g)) {
    let depth = 0;
    let end = match.index + match[0].length - 1;
    for (; end < code.length; end++) {
      if (code[end] === "(") depth++;
      else if (code[end] === ")" && --depth === 0) break;
    }
    out.push(code.slice(match.index, end + 1));
  }
  return out;
}

describe("#1140 etappe 5a: én skriver og én leser av raden per kurs og seksjon", () => {
  it("bare sectionVersioning.ts rører `courseSectionRequirement`", () => {
    expect(filesWith(/\bcourseSectionRequirement\s*\./)).toEqual(["modules/course/sectionVersioning.ts"]);
  });

  it("`findShownSectionMajors` kalles bare fra regelen (participantSectionVersion.ts)", () => {
    expect(filesWith(/\bfindShownSectionMajors\(/)).toEqual(["modules/course/participantSectionVersion.ts", "modules/course/sectionVersioning.ts"]);
  });

  it("`syncSectionRequirements` kalles der elementradene skrives, begge steder", () => {
    const code = codeOf("modules/course/courseCommands.ts");
    // To skrivere av elementradene (`deleteMany` + `createMany`), og raden per seksjon følger begge.
    expect([...code.matchAll(/\bcourseItem\s*\.\s*deleteMany\(/g)].length).toBe(2);
    expect([...code.matchAll(/\bsyncSectionRequirements\(/g)].length).toBe(2);
    expect(filesWith(/\bcourseItem\s*\.\s*(?:deleteMany|createMany|create|update|updateMany|upsert)\(/)).toEqual(["modules/course/courseCommands.ts"]);
  });
});

describe("#1140 etappe 5a: en seksjon blir levende bare gjennom `activateSectionVersion`", () => {
  it("ingen andre setter `activeVersionId` på en seksjon til noe annet enn null", () => {
    const offenders = [];
    for (const file of files) {
      if (file.rel === "modules/course/sectionVersioning.ts") continue;
      for (const write of sectionWrites(file.code)) {
        // `activeVersionIdBeforeArchive:` er et annet felt (neste tegn er ikke kolon).
        if (/\bactiveVersionId\s*:\s*(?!\s|null\b)/.test(write)) offenders.push(`${file.rel}: ${write.slice(0, 120).replace(/\s+/g, " ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("kontroll: vakta ser en skriving som setter pekeren", () => {
    const sample = "await tx.courseSection.update({ where: { id }, data: { activeVersionId: latest.id } });";
    expect(sectionWrites(sample).some((write) => /\bactiveVersionId\s*:\s*(?!\s|null\b)/.test(write))).toBe(true);
    const cleared = "await tx.courseSection.update({ where: { id }, data: { activeVersionIdBeforeArchive: current.activeVersionId, activeVersionId: null } });";
    expect(sectionWrites(cleared).some((write) => /\bactiveVersionId\s*:\s*(?!\s|null\b)/.test(write))).toBe(false);
  });

  it("`activateSectionVersion` kalles fra de tre stedene en seksjon blir levende", () => {
    expect(filesWith(/\bactivateSectionVersion\(/)).toEqual(["modules/course/sectionCommands.ts", "modules/course/sectionVersioning.ts"]);
    expect([...codeOf("modules/course/sectionCommands.ts").matchAll(/\bactivateSectionVersion\(/g)].length).toBe(3);
  });
});

describe("#1140 etappe 5a: deltakerrutene leser versjonen kurset viser", () => {
  const routes = codeOf("routes/courses.ts");

  it("routes/courses.ts leser ikke seksjonens levende versjon selv", () => {
    expect(routes).not.toMatch(/activeVersion\??\.\s*bodyMarkdown/);
    expect(routes).not.toMatch(/activeVersionId\s*!==/);
    expect(routes).not.toMatch(/\bgetSection\(/);
    expect(routes).not.toMatch(/\bpublishedSectionTitle\(/);
  });

  it("leseren og «merk lest» går gjennom participantSectionVersion.ts", () => {
    expect(routes).toMatch(/\bfindSectionShownInCourse\(/);
    expect(routes).toMatch(/\bfindShownSectionVersion\(/);
  });

  it("øyeblikksbildet og elementlista til deltakeren spør samme regel", () => {
    const repo = codeOf("modules/course/courseRepository.ts");
    expect([...repo.matchAll(/\bfindShownSectionVersions\(/g)].length).toBe(2);
  });
});
