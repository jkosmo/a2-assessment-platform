import { describe, expect, it } from "vitest";
// @ts-expect-error — .mjs skill script consumed as a library
import { checkLocalization } from "../../skills/a2-authoring-api/scripts/localization-check.mjs";

// #1217: plattformen publiserer ikke en modul med kriterier på ett språk. Skillets kontroll stopper pakken før den leveres, og krever at
// skalaen og trinnene er de samme på alle språk, med samme regel som plattformens oversetter bruker (`sameSteps`).

const HELT = {
  nb: "0–4: 0 = mangler; 2 = delvis begrunnet; 4 = fullt begrunnet",
  nn: "0–4: 0 = manglar; 2 = delvis grunngjeve; 4 = fullt grunngjeve",
  "en-GB": "0–4: 0 = missing; 2 = partly justified; 4 = fully justified",
};
const NAVN = { nb: "Begrunnelse", nn: "Grunngjeving", "en-GB": "Reasoning" };
const STI = "mod-a.activeVersion.rubric.criteria.grunn";

const sjekk = (grunn: unknown, primary = "nb") => checkLocalization({
  packageFormat: "a2-authoring-package/v1",
  objects: [{ clientRef: "mod-a", type: "module", payload: { module: {}, activeVersion: { rubric: { criteria: { grunn }, scalingRule: {} } } } }],
}, { primary });

describe("#1217 skillet: kriteriene på tre språk", () => {
  it.each([
    ["ren tekst", HELT.nb, STI, ["nn", "en-GB"]],
    ["ren tekst med få ord", "0–1: 0 = nei; 1 = ja", STI, ["nn", "en-GB"]],
    ["ett språk mangler", { nb: HELT.nb, nn: HELT.nn }, STI, ["en-GB"]],
    ["objekt der bare beskrivelsen er på ett språk", { label: NAVN, description: HELT.nb, maxScore: 4 }, `${STI}.description`, ["nn", "en-GB"]],
    ["objekt der bare navnet er på ett språk", { label: "GDPR", description: HELT, maxScore: 4 }, `${STI}.label`, ["nn", "en-GB"]],
  ])("mangler språk: %s", (_navn, kriterium, path, missingLocales) => {
    const svar = sjekk(kriterium);
    expect(svar.missing).toEqual([{ path, missingLocales }]);
    expect(svar.blocks).toBe(true);
  });

  it("en ren tekst regnes som hovedspråket, også når det er engelsk", () => {
    expect(sjekk(HELT["en-GB"], "en-GB").missing).toEqual([{ path: STI, missingLocales: ["nb", "nn"] }]);
  });

  it.each([
    ["et trinn er borte på engelsk", { ...HELT, "en-GB": "0–4: 0 = missing; 4 = fully justified" }, "in: en-GB"],
    ["en annen skala på nynorsk", { ...HELT, nn: "0–5: 0 = manglar; 2 = delvis grunngjeve; 4 = fullt grunngjeve" }, "in: nn"],
    ["et trinn uten tekst", { label: NAVN, description: { ...HELT, "en-GB": "0–4: 0 = missing; 2 = ; 4 = fully justified" } }, "in: en-GB"],
  ])("trinnene er ikke like: %s", (_navn, kriterium, detalj) => {
    const svar = sjekk(kriterium);
    expect(svar.missing).toEqual([]);
    expect(svar.criterionStepChanges).toEqual([expect.objectContaining({ detail: expect.stringContaining(detalj) })]);
    expect(svar.blocks).toBe(true);
  });

  it.each([
    ["tekst per språk", HELT],
    ["objekt", { label: NAVN, description: HELT, maxScore: 4 }],
    ["objekt uten navn, slik Innstillinger lagrer det", { label: "", description: HELT }],
    ["et skjult kriterium på ett språk", { label: "Skjult kriterium", description: HELT.nb, candidateVisible: false }],
    ["bare vekt", { weight: 0.5 }],
  ])("kontroll, ingenting å melde: %s", (_navn, kriterium) => {
    const svar = sjekk(kriterium);
    expect(svar.reasons).toEqual([]);
    expect(svar.blocks).toBe(false);
  });

  it("en kopi av den norske teksten på alle språk er ikke en oversettelse", () => {
    expect(sjekk({ nb: HELT.nb, nn: HELT.nb, "en-GB": HELT.nb }).blindCopies).toEqual([{ path: STI }]);
  });
});
