import { describe, expect, it, vi } from "vitest";
import { buildEditorStateFromCriteriaRecord, computeCriteriaDiff } from "/static/criteria-editor.js";
import { buildPreviewHtml, criteriaMaxTotal, normalizeCriteria } from "/static/admin-content-preview.js";
import { createCriteriaTools } from "/static/admin-content-criteria.js";
import { parseRubricCriteriaForPrompt } from "../../src/modules/assessment/AssessmentInputFactory.ts";

// Tjenerens leser laster miljøoppsettet, som krever en adresse. Den brukes aldri: ingenting her snakker med en database.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://ingen:ingen@127.0.0.1:1/ingen";
});

// #1223: et kriterium er lagret som ren tekst (skillet), som en tekst per språk, eller som et objekt. Klienten leste bare objektet, så
// innstillingene viste de to andre tomme og slettet teksten når noe ble lagret. Fasiten her er TJENERENS leser: det KI-vurdereren får,
// skal være det samme før og etter en tur gjennom editoren.

const TEKST = "0–4: 0 = mangler; 2 = delvis; 4 = full";
const PER_SPRAAK = { nb: "0–2: 0 = feil står; 1 = noe rettet; 2 = alt stemmer", "en-GB": "0–2: 0 = errors remain; 1 = some fixed; 2 = all correct" };

const verktoy = () => createCriteriaTools({ t: (k) => k, tf: (k) => k, contentLocale: "nb", slugifyLabel: (s) => s });
const gjennomEditoren = (kriterier, endre = (s) => s) =>
  verktoy().buildCriteriaRecordFromEditorState(endre(buildEditorStateFromCriteriaRecord(kriterier, "nb")));
const vurdererenSer = (kriterier, spraak) => parseRubricCriteriaForPrompt(JSON.stringify(kriterier), spraak);

describe("#1223 editoren leser alle tre lagringsformene", () => {
  it("viser teksten og skalaen for ren tekst og for en tekst per språk", () => {
    const [tekst, perSpraak] = buildEditorStateFromCriteriaRecord({ a: TEKST, b: PER_SPRAAK }, "nb");
    expect(tekst).toMatchObject({ label: "A", description: TEKST, maxScore: 4, candidateVisible: true });
    expect(perSpraak).toMatchObject({ label: "B", description: PER_SPRAAK.nb, maxScore: 2, candidateVisible: true });
  });

  it("en tekst uten skala leses på plattformens 0–4, og et paragrafnummer er ikke en skala", () => {
    const [uten, paragraf] = buildEditorStateFromCriteriaRecord({ a: "Reglene er konkrete", b: "Viser til artikkel 6-1" }, "nb");
    expect(uten.maxScore).toBe(4);
    expect(paragraf.maxScore).toBe(4);
  });

  it("kontroll: et objekt leses som før, også det som bare har vekt", () => {
    const [full, vekt] = buildEditorStateFromCriteriaRecord({ a: { label: "Klarhet", description: "Er det klart?", maxScore: 7 }, b: { weight: 0.2 } }, "nb");
    expect(full).toMatchObject({ label: "Klarhet", description: "Er det klart?", maxScore: 7 });
    expect(vekt).toMatchObject({ label: "B", description: "", maxScore: 2 });
  });
});

describe("#1223 KI-vurdereren får det samme etter en lagring", () => {
  const kriterier = { ren: TEKST, spraak: PER_SPRAAK, uten_skala: "Reglene er konkrete" };

  it.each(["nb", "nn", "en-GB"])("uendrede kriterier: samme tekst, skala og trinn (%s)", (spraak) => {
    expect(vurdererenSer(gjennomEditoren(kriterier), spraak)).toEqual(vurdererenSer(kriterier, spraak));
  });

  it("ett endret kriterium: de andre lagres nøyaktig som de er lagret, uansett form", () => {
    // Ulik skala per språk, en skala over editorens ti, og et objekt med felter editoren ikke kjenner.
    const alle = {
      ...kriterier,
      ulik_skala: { nb: "0–4: 0 = nei; 4 = ja", "en-GB": "0–2: 0 = no; 2 = yes" },
      stor_skala: "0–20: 0 = ingenting; 20 = alt",
      objekt: { label: "Klarhet", description: "Er det klart? ", maxScore: 7, weight: 0.3, candidateVisible: false, notat: "beholdes" },
      bare_vekt: { weight: 0.2 },
    };
    const etter = gjennomEditoren(alle, (s) => s.map((c) => (c.id === "ren" ? { ...c, description: "0–4: 0 = ingenting; 4 = alt" } : c)));
    const { ren, ...andre } = etter;
    const { ren: _ren, ...andreFoer } = alle;
    expect(vurdererenSer({ ren }, "nb")[0]).toMatchObject({ label: null, description: "0–4: 0 = ingenting; 4 = alt", scaleMax: null });
    expect(andre).toEqual(andreFoer);
  });

  it.each([
    ["navnet", { label: "Nytt navn" }],
    ["beskrivelsen", { description: "0–4: ny" }],
    ["skalaen", { maxScore: 3 }],
    ["synligheten", { candidateVisible: false }],
  ])("hver av de fire feltene teller som en endring: %s", (_navn, endring) => {
    const { ren } = gjennomEditoren({ ren: TEKST }, (s) => s.map((c) => ({ ...c, ...endring })));
    expect(ren).toMatchObject({ manuallyEdited: true, ...(endring.maxScore ? endring : {}), candidateVisible: endring.candidateVisible ?? true });
  });

  it("ulik skala per språk: et kriterium som redigeres på engelsk, beholder begge skalaene", () => {
    const ulik = { nb: "0–4: 0 = nei; 4 = ja", "en-GB": "0–2: 0 = no; 2 = yes" };
    const paaEngelsk = buildEditorStateFromCriteriaRecord({ a: ulik }, "en-GB");
    expect(paaEngelsk[0].maxScore).toBe(2);
    expect(buildEditorStateFromCriteriaRecord({ a: ulik }, "nb")[0].maxScore).toBe(4);
    const etter = verktoy().buildCriteriaRecordFromEditorState(paaEngelsk.map((c) => ({ ...c, description: "0–2: 0 = never; 2 = always" })));
    expect(vurdererenSer(etter, "en-GB")[0]).toMatchObject({ description: "0–2: 0 = never; 2 = always", scaleMax: 2 });
    expect(vurdererenSer(etter, "nb")).toEqual(vurdererenSer({ a: ulik }, "nb").map((c) => ({ ...c, label: null })));
  });

  it("tallet lagres når forfatteren endrer det, når teksten ikke lenger sier det, og når det var lagret fra før", () => {
    const endret = (kriterium, endring) => gjennomEditoren({ a: kriterium }, (s) => s.map((c) => ({ ...c, ...endring }))).a;
    expect(endret(TEKST, { maxScore: 3 }).maxScore).toBe(3);
    expect(endret(PER_SPRAAK, { description: "Alt stemmer" }).maxScore).toBe(2);
    expect(endret({ label: "K", description: "Er det klart?", maxScore: 4 }, { description: "Er det helt klart?" }).maxScore).toBe(4);
    expect(endret(TEKST, { description: "0–4: ny" })).not.toHaveProperty("maxScore");
    expect(endret(TEKST, { description: "Er det klart?" })).not.toHaveProperty("maxScore");
  });

  it("ny skala i teksten uten at tallet er rørt: teksten gjelder; er tallet også endret, gjelder tallet", () => {
    const ny = { description: "0–2: 0 = nei; 2 = ja" };
    const lagre = (endring) => gjennomEditoren({ a: TEKST }, (s) => s.map((c) => ({ ...c, ...endring })));
    expect(vurdererenSer(lagre(ny), "nb")[0].scaleMax).toBe(2);
    expect(criteriaMaxTotal(lagre(ny), "nb")).toBe(2);
    expect(lagre({ ...ny, maxScore: 3 }).a.maxScore).toBe(3);
  });

  it("en skala over editorens ti overlever at teksten endres", () => {
    const etter = gjennomEditoren({ a: "0–20: 0 = ingenting; 20 = alt" }, (s) => s.map((c) => ({ ...c, description: "0–20: 0 = null; 20 = alt" })));
    expect(vurdererenSer(etter, "nb")[0].scaleMax).toBe(20);
  });

  it("taket regnes av skalaene på språket som vises, uansett form", () => {
    expect(criteriaMaxTotal({ a: TEKST, b: PER_SPRAAK, c: { maxScore: 5 }, d: { weight: 0.2 } }, "nb")).toBe(13);
    expect(criteriaMaxTotal({ a: { nb: "0–4: x", "en-GB": "0–2: x" } }, "en-GB")).toBe(2);
    expect(criteriaMaxTotal({ a: { nb: "0–4: x", "en-GB": "0–2: x" } }, "nb")).toBe(4);
  });

  it("navnet editoren lager av id-en, lagres bare når forfatteren endrer det", () => {
    expect(gjennomEditoren({ ren: TEKST }, (s) => s.map((c) => ({ ...c, maxScore: 3 }))).ren.label).toBe("");
    expect(gjennomEditoren({ ren: TEKST }, (s) => s.map((c) => ({ ...c, label: "Begrunnelse" }))).ren.label).toEqual({ nb: "Begrunnelse" });
  });
});

describe("#1223 forhåndsvisningen og forslagene", () => {
  it("forhåndsvisningen viser teksten", () => {
    const html = buildPreviewHtml({ title: "M", taskText: "O", criteria: { a: TEKST, b: PER_SPRAAK } }, { locale: "nb", t: (k) => k, tf: (k) => k });
    expect(html).toContain(TEKST);
    expect(html).toContain(PER_SPRAAK.nb);
  });

  it("forhåndsvisningen viser skalaen på språket som vises", () => {
    const vis = (locale) => buildPreviewHtml({ title: "M", taskText: "O", criteria: { a: { nb: "0–4: x", "en-GB": "0–2: x" } } }, { locale, t: (k) => k, tf: (k) => k });
    expect(vis("en-GB")).toContain("shell.criteria.weight: 2<");
    expect(vis("nb")).toContain("shell.criteria.weight: 4<");
  });

  it("et likt forslag er ikke en endring, og et annet er det", () => {
    const lagret = normalizeCriteria({ a: TEKST });
    const likt = { a: { description: { nb: TEKST }, maxScore: 4 } };
    expect(computeCriteriaDiff(lagret, likt, "nb").unchanged).toHaveLength(1);
    expect(computeCriteriaDiff(lagret, { a: { description: { nb: "noe annet" }, maxScore: 4 } }, "nb").changed).toHaveLength(1);
  });
});
