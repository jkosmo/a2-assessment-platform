import { afterEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env.js";
import { sameSteps } from "../../skills/a2-authoring-api/scripts/rubric-check.mjs";
import { criteriaMissingLocales } from "../../src/modules/adminContent/criteriaTranslation.js";
import { buildRubricLocalizationPrompts, localizeRubricCriteria } from "../../src/modules/adminContent/llmContentGenerationService.js";
import { evaluateModulePublishGate } from "../../src/modules/adminContent/modulePublishGate.js";

// #1217: kriteriene på alle tre språkene. Porten ser på det som er lagret, i alle tre formene; oversettelsen kontrolleres mekanisk.

const tre = (tekst: string) => ({ nb: tekst, nn: `${tekst} (nn)`, "en-GB": `${tekst} (en)` });
const mangler = (kriterier: unknown) => criteriaMissingLocales(JSON.stringify(kriterier));
const SKALA = "0–4: 0 = mangler; 2 = delvis; 4 = full";

describe("#1217 criteriaMissingLocales", () => {
  it.each([
    ["ren tekst (skillet før 2.236.0)", { a: SKALA }, ["en-GB", "nn"]],
    ["tekst per språk, ett mangler", { a: { nb: SKALA, "en-GB": SKALA } }, ["nn"]],
    ["tekst per språk, ett er tomt", { a: { nb: SKALA, nn: " ", "en-GB": SKALA } }, ["nn"]],
    ["objekt med tekst på ett språk", { a: { label: "Klarhet", description: SKALA, maxScore: 4 } }, ["en-GB", "nn"]],
    ["objekt der bare navnet mangler", { a: { label: { nb: "Klarhet", nn: "Klarleik" }, description: tre(SKALA) } }, ["en-GB"]],
    ["objekt der bare beskrivelsen mangler", { a: { label: tre("Klarhet"), description: { nb: SKALA, nn: SKALA } } }, ["en-GB"]],
    ["to kriterier, hvert sitt hull: ett svar", { a: { nb: "x", nn: "x" }, b: { nb: "x", "en-GB": "x" } }, ["en-GB", "nn"]],
  ])("%s", (_navn, kriterier, ventet) => {
    expect(mangler(kriterier)).toEqual(ventet);
  });

  it.each([
    ["alle språk, tekst per språk", { a: tre(SKALA) }],
    ["alle språk, objekt", { a: { label: tre("Klarhet"), description: tre(SKALA), maxScore: 4 } }],
    ["et skjult kriterium", { a: { label: "Fasit", description: "Røper svaret", candidateVisible: false } }],
    ["standardrubrikken: bare vekt", { task_comprehension: { weight: 0.2 }, depth: { weight: 0.2 } }],
    ["et tomt navn er ikke et uoversatt navn", { a: { label: "", description: tre(SKALA) } }],
  ])("kontroll, ingenting mangler: %s", (_navn, kriterier) => {
    expect(mangler(kriterier)).toEqual([]);
  });

  it("uten rubrikk mangler ingenting", () => {
    expect(criteriaMissingLocales(null)).toEqual([]);
  });
});

describe("#1217 porten", () => {
  const nb3 = (t: string) => JSON.stringify(tre(t));
  const modul = (rubricCriteria: string | null, assessmentMode: "FREETEXT_ONLY" | "MCQ_ONLY" = "FREETEXT_ONLY") => evaluateModulePublishGate({
    module: { title: nb3("Modul"), description: null, archivedAt: null },
    version: { taskText: nb3("Oppgave"), candidateTaskConstraints: null, assessorExpectedContent: nb3("Fasit"), assessmentBlueprint: null, assessmentMode, rubricCriteria },
    mcqQuestions: [],
  });

  it("stopper med ETT punkt, uansett hvor mange kriterier som mangler språk", () => {
    const svar = modul(JSON.stringify({ a: SKALA, b: SKALA, c: SKALA }));
    expect(svar.valid).toBe(false);
    expect(svar.issues.filter((i) => i.code === "translation_incomplete")).toEqual([
      expect.objectContaining({ severity: "blocking", field: "rubricCriteria", missingLocales: ["en-GB", "nn"] }),
    ]);
  });

  it("kontroll: slipper gjennom når kriteriene er på alle språkene, og en flervalgsmodul uansett", () => {
    expect(modul(JSON.stringify({ a: tre(SKALA) })).valid).toBe(true);
    expect(modul(JSON.stringify({ a: SKALA }), "MCQ_ONLY").issues.filter((i) => i.field === "rubricCriteria")).toEqual([]);
  });
});

describe("#1217 oversettelsen beholder skalaen og trinnene", () => {
  it.each([
    ["samme skala og trinn", SKALA, "0–4: 0 = missing; 2 = partial; 4 = complete", true],
    ["trinn uten skala", "0 = nei; 4 = ja", "0 = no; 4 = yes", true],
    ["et trinn er borte, uten skala i teksten", "0 = nei; 2 = delvis; 4 = ja", "0 = no; 4 = yes", false],
    ["«poeng:» blir «points:»", "Behov, 0–3 poeng. 0 poeng: mangler. 3 poeng: full", "Needs, 0–3 points. 0 points: missing. 3 points: complete", true],
    ["tekst uten skala og trinn", "Er svaret klart?", "Is the answer clear?", true],
    ["et trinn er borte", SKALA, "0–4: 0 = missing; 4 = complete", false],
    ["et trinn mangler teksten sin", SKALA, "0–4: 0 = missing; 2 = ; 4 = complete", false],
    ["skalaen er endret", SKALA, "0–5: 0 = missing; 2 = partial; 4 = complete", false],
    ["skalaen er borte", SKALA, "0 = missing; 2 = partial; 4 = complete", false],
    ["et nytt trinn utenfor skalaen", SKALA, "0–4: 0 = missing; 2 = partial; 4 = complete; 5 = bonus", false],
    ["et nytt trinn", SKALA, "0–4: 0 = missing; 2 = partial; 3 = most; 4 = complete", false],
  ])("%s", (_navn, kilde, oversatt, ventet) => {
    expect(sameSteps(kilde, oversatt)).toBe(ventet);
  });
});

describe("#1217 localizeRubricCriteria", () => {
  const original = { mode: env.LLM_MODE, endpoint: env.AZURE_OPENAI_ENDPOINT, key: env.AZURE_OPENAI_API_KEY, deployment: env.AZURE_OPENAI_DEPLOYMENT, fetch: global.fetch };
  afterEach(() => {
    env.LLM_MODE = original.mode;
    env.AZURE_OPENAI_ENDPOINT = original.endpoint;
    env.AZURE_OPENAI_API_KEY = original.key;
    env.AZURE_OPENAI_DEPLOYMENT = original.deployment;
    global.fetch = original.fetch;
  });
  function modellenSvarer(svar: unknown) {
    env.LLM_MODE = "azure_openai";
    env.AZURE_OPENAI_ENDPOINT = "https://example.openai.azure.com";
    env.AZURE_OPENAI_API_KEY = "test-key";
    env.AZURE_OPENAI_DEPLOYMENT = "test-deployment";
    global.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(svar) } }] }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  }
  const inn = {
    criteria: [{ id: "a", label: "Klarhet", description: SKALA }, { id: "b", description: SKALA }, { id: "c", label: "Kilder" }, { id: "d", label: "Dybde", description: "Er det dypt?" }],
    sourceLocale: "nb" as const,
    targetLocale: "en-GB" as const,
  };

  it("hvert kriterium godtas eller forkastes for seg, og bare feltene som ble sendt, kommer tilbake", async () => {
    modellenSvarer({ criteria: [
      { id: "a", label: "Clarity", description: "0–4: 0 = missing; 2 = partial; 4 = complete", maxScore: 9 },
      { id: "b", label: "Invented", description: "0–4: 0 = missing; 4 = complete" },
      { id: "c", label: "Sources", description: "Invented" },
      { id: "d", label: "Depth", description: "" },
      { id: "z", label: "Unknown" },
    ] });
    expect(await localizeRubricCriteria(inn)).toEqual({
      criteria: [{ id: "a", label: "Clarity", description: "0–4: 0 = missing; 2 = partial; 4 = complete" }, { id: "c", label: "Sources" }],
      rejected: ["b", "d"],
    });
  });

  it("et kriterium som mangler i svaret, er forkastet; et svar uten liste er en feil", async () => {
    modellenSvarer({ criteria: [] });
    expect((await localizeRubricCriteria(inn)).rejected).toEqual(["a", "b", "c", "d"]);
    modellenSvarer({ svar: "nei" });
    await expect(localizeRubricCriteria(inn)).rejects.toThrow(/Rubric localization failed validation/);
  });

  it("ledeteksten har kriteriene og regelen om trinnene", () => {
    const { userPrompt } = buildRubricLocalizationPrompts(inn);
    expect(userPrompt).toContain(SKALA);
    expect(userPrompt).toContain("every step number");
  });
});
