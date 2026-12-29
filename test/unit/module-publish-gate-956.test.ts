import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { evaluateModulePublishGate, flattenStoredLocalized } from "../../src/modules/adminContent/modulePublishGate.js";

// ─────────────────────────────────────────────────────────────────────────────
// #956: tre publiseringsgater, tre feltsett, tre normaliseringer — nå én.
//
// Knappen flatet ut «en-GB → nb → nn», kaskaden flatet ikke ut i det hele tatt (målte på rå JSON),
// og importen kjørte aldri blueprint-sjekken og unntok taskText for MCQ_ONLY. Forfatteren fikk tre
// svar på «kan denne publiseres?» avhengig av dør.
//
// ⚠️ Testene under måler det som SKILTE dørene, ikke det de var enige om.
// ─────────────────────────────────────────────────────────────────────────────

const nb3 = (t: string) => JSON.stringify({ "en-GB": `${t} (en)`, nb: t, nn: `${t} (nn)` });
const nbOnly = (t: string) => JSON.stringify({ nb: t });
const blueprint = (mcq: number) => JSON.stringify({ learningObjectives: ["x"], mcqProfile: { suggestedCount: mcq } });

const langTekst = "Dette er en oppgavetekst som er lang nok til at lengdesjekken ikke reagerer på den. ".repeat(4);

function q(i: number) {
  return {
    stem: nb3(`Spørsmål ${i}`),
    optionsJson: JSON.stringify([nb3("A"), nb3("B"), nb3("C"), nb3("D")]),
    correctAnswer: nb3("A"),
    rationale: nb3("Fordi"),
  };
}

describe("#956 — flattenStoredLocalized er den ene normaliseringen", () => {
  it("⚠️ et språkkart gir TEKST, ikke JSON — kaskaden målte på JSON-en før", () => {
    expect(flattenStoredLocalized(nb3("Tekst"))).toBe("Tekst (en)");
    expect(flattenStoredLocalized(nbOnly("Bare bokmål"))).toBe("Bare bokmål");
    expect(flattenStoredLocalized("ren streng")).toBe("ren streng");
    expect(flattenStoredLocalized(null)).toBeNull();
  });
});

describe("#956 — evaluateModulePublishGate", () => {
  const komplett = {
    module: { title: nb3("Modul"), description: nb3("Beskrivelse"), archivedAt: null },
    version: { taskText: nb3(langTekst), candidateTaskConstraints: null, assessorExpectedContent: nb3(langTekst), assessmentBlueprint: blueprint(4), assessmentMode: "FREETEXT_PLUS_MCQ" as const, rubricCriteria: null },
    mcqQuestions: [q(1), q(2), q(3), q(4)],
  };

  it("kontrollcase: en komplett modul går gjennom", () => {
    const r = evaluateModulePublishGate(komplett);
    expect(r.valid, JSON.stringify(r.issues)).toBe(true);
  });

  it("⚠️ taskText gates når den FINNES — også der importen før unntok MCQ_ONLY", () => {
    const r = evaluateModulePublishGate({ ...komplett, version: { ...komplett.version, taskText: nbOnly(langTekst) } });
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => i.code === "TRANSLATION_MISSING" && (i as { field?: string }).field === "taskText" || String(i.code).toLowerCase().includes("translation"))).toBe(true);
  });

  it("⚠️ en modul med flervalg, en plan og ingen spørsmål stoppes", () => {
    const r = evaluateModulePublishGate({ ...komplett, mcqQuestions: [] });
    expect(r.valid).toBe(false);
    expect(r.issues.map((i) => i.code)).toContain("MCQ_COUNT_FAR_BELOW_BLUEPRINT");
  });

  // #1211: planen er et forslag. Før stoppet 4 av 10 spørsmål kurset, mens modulens egen knapp slapp den gjennom.
  it("#1211: færre spørsmål enn planen foreslo er en advarsel, ikke en sperre", () => {
    const r = evaluateModulePublishGate({ ...komplett, version: { ...komplett.version, assessmentBlueprint: blueprint(10) } });
    expect(r.valid, JSON.stringify(r.issues)).toBe(true);
    expect(r.issues.find((i) => i.code === "MCQ_COUNT_DEVIATES_FROM_BLUEPRINT")?.severity).toBe("warning");
  });

  it("#1211: en ren fritekstmodul måles ikke mot antallet spørsmål i planen", () => {
    const r = evaluateModulePublishGate({ ...komplett, version: { ...komplett.version, assessmentBlueprint: blueprint(8), assessmentMode: "FREETEXT_ONLY" }, mcqQuestions: [] });
    expect(r.valid, JSON.stringify(r.issues)).toBe(true);
    expect(r.issues.filter((i) => String(i.code).startsWith("MCQ_COUNT"))).toEqual([]);
  });

  it("#1211: en plan med uventet form velter ikke porten", () => {
    const r = evaluateModulePublishGate({ ...komplett, version: { ...komplett.version, assessmentBlueprint: JSON.stringify({ learningObjectives: "ikke en liste" }) } });
    expect(r.valid, JSON.stringify(r.issues)).toBe(true);
  });

  it("⚠️ lengdesjekken måler tekst, ikke JSON — kaskaden fikk TASK_TEXT_TOO_SHORT på lang tekst", () => {
    // En kort tekst pakket i et språkkart er kort. En lang tekst er lang — uansett innpakning.
    const kort = evaluateModulePublishGate({ ...komplett, version: { ...komplett.version, taskText: nb3("Kort.") } });
    expect(kort.issues.map((i) => i.code)).toContain("TASK_TEXT_TOO_SHORT");
    const lang = evaluateModulePublishGate(komplett);
    expect(lang.issues.map((i) => i.code)).not.toContain("TASK_TEXT_TOO_SHORT");
  });

  it("arkivert modul blokkeres med samme kode som de andre stedene (#955)", () => {
    const r = evaluateModulePublishGate({ ...komplett, module: { ...komplett.module, archivedAt: new Date() } });
    expect(r.valid).toBe(false);
    expect(r.issues.map((i) => i.code)).toContain("item_archived");
  });

  it("fraværende valgfrie felt er ikke uoversatte", () => {
    const r = evaluateModulePublishGate({
      module: { title: nb3("MCQ-modul"), description: null, archivedAt: null },
      version: { taskText: null, candidateTaskConstraints: null, assessorExpectedContent: null, assessmentBlueprint: blueprint(4), assessmentMode: "MCQ_ONLY", rubricCriteria: null },
      mcqQuestions: [q(1), q(2), q(3), q(4)],
    });
    expect(r.valid, JSON.stringify(r.issues)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// VAKT: modulvalidatorene kalles bare fra den delte gaten. En fjerde dør som kaller
// `validateModuleVersionForPublish` direkte er en fjerde mening om «kan denne publiseres?».
// (`validateSectionTranslationCompleteness` er seksjonenes gate og får bruke oversettelsessjekken.)
// ─────────────────────────────────────────────────────────────────────────────
const SRC = fileURLToPath(new URL("../../src", import.meta.url));
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const full = join(dir, e);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : [];
  });
}
const GATE_CALL = /\b(validateModuleVersionForPublish|validateMcqTranslationCompleteness)\s*\(/;
describe("#956 — vakt: én gate", () => {
  // Testgjennomgangen 2026-11 (avsnitt 5.3): kontrollen. Får funksjonene nye navn, er vakta under grønn uten å se noe;
  // da skal denne bli rød og be om at mønsteret oppdateres.
  it("kontroll: den delte gaten kaller begge validatorene, så mønsteret treffer", () => {
    const gate = readFileSync(join(SRC, "modules", "adminContent", "modulePublishGate.ts"), "utf8");
    for (const name of ["validateModuleVersionForPublish", "validateMcqTranslationCompleteness"]) {
      expect(gate.split("\n").some((line) => GATE_CALL.test(line) && line.includes(name)), `${name}( står ikke i modulePublishGate.ts`).toBe(true);
    }
  });

  it("⚠️ validateModuleVersionForPublish / validateMcqTranslationCompleteness kalles bare fra modulePublishGate", () => {
    const treff: string[] = [];
    for (const file of walk(SRC)) {
      const rel = file.slice(SRC.length + 1).replace(/\\/g, "/");
      if (rel.endsWith("modulePublishGate.ts") || rel.endsWith("contentValidationService.ts")) continue;
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        if (line.trim().startsWith("//") || line.trim().startsWith("*")) return;
        if (GATE_CALL.test(line)) treff.push(`${rel}:${i + 1}`);
      });
    }
    expect(treff.join("\n")).toBe("");
  });
});
