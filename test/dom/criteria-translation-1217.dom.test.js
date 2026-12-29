import { beforeEach, describe, expect, it, vi } from "vitest";

// #1217: hva klienten sender til oversetteren, og hva som lagres når svaret er helt, delvis eller borte.
const kall = [];
let svar = null;
vi.mock("/static/api-client.js", () => ({
  apiFetch: vi.fn(async (sti, _hoder, valg) => {
    const kropp = JSON.parse(valg.body);
    kall.push({ sti, ...kropp });
    return svar ? svar(kropp) : { criteria: kropp.criteria.map((c) => ({ ...c, ...(c.label ? { label: `${c.label} [${kropp.targetLocale}]` } : {}), ...(c.description ? { description: `${c.description} [${kropp.targetLocale}]` } : {}) })) };
  }),
}));
const { translateChangedCriteria, fillCriteriaGaps } = await import("/static/admin-content-criteria-translation.js");

const tre = (t) => ({ nb: t, nn: `${t} nn`, "en-GB": `${t} en` });
const lagre = (ny, lagret, editLocale = "nb") => translateChangedCriteria(ny, lagret, { editLocale, getHeaders: () => ({}) });
const fyll = (kriterier) => fillCriteriaGaps(kriterier, { sourceOrder: ["nb", "en-GB", "nn"], getHeaders: () => ({}) });
beforeEach(() => { kall.length = 0; svar = null; });

describe("#1217 ved lagring", () => {
  const LAGRET = {
    a: { label: tre("Klarhet"), description: tre("Er det klart?"), maxScore: 4, weight: 0.5, candidateVisible: true },
    b: "0–4: 0 = nei; 4 = ja",
    c: { label: "Kilder", description: "Viser til kilder", maxScore: 4 },
  };

  it("bare det endrede feltet oversettes, og resten lagres som det var", async () => {
    const ny = { ...LAGRET, a: { ...LAGRET.a, description: { ...LAGRET.a.description, nb: "Er det helt klart?" } } };
    const { criteria, failedLocales } = await lagre(ny, LAGRET);
    expect(kall).toHaveLength(2);
    for (const targetLocale of ["nn", "en-GB"]) {
      expect(kall).toContainEqual({ sti: "/api/admin/content/generate/rubric/localize", sourceLocale: "nb", targetLocale, criteria: [{ id: "a", description: "Er det helt klart?" }] });
    }
    expect(criteria.a).toEqual({ ...LAGRET.a, description: { nb: "Er det helt klart?", nn: "Er det helt klart? [nn]", "en-GB": "Er det helt klart? [en-GB]" } });
    expect(criteria.b).toBe(LAGRET.b);
    expect(criteria.c).toBe(LAGRET.c);
    expect(failedLocales).toEqual([]);
  });

  it("ingen endret tekst gir ingen kall: likt, bare poengene endret, og et kriterium fjernet", async () => {
    const { a } = LAGRET;
    expect((await lagre({ a: { ...a, maxScore: 3 }, b: LAGRET.b }, LAGRET)).criteria).toEqual({ a: { ...a, maxScore: 3 }, b: LAGRET.b });
    expect(kall).toEqual([]);
  });

  it("et nytt kriterium oversettes fra språket det er skrevet på", async () => {
    const { criteria } = await lagre({ ny: { label: { "en-GB": "Depth" }, description: { "en-GB": "How deep?" }, maxScore: 4 } }, {}, "en-GB");
    expect(criteria.ny).toEqual({ label: { "en-GB": "Depth", nb: "Depth [nb]", nn: "Depth [nn]" }, description: { "en-GB": "How deep?", nb: "How deep? [nb]", nn: "How deep? [nn]" }, maxScore: 4 });
  });

  it("et språk som feilet, står tomt og meldes; det gamle blir ikke stående", async () => {
    svar = (k) => { if (k.targetLocale === "nn") throw new Error("nede"); return { criteria: [{ id: "a", label: "Ny en" }] }; };
    const ny = { a: { ...LAGRET.a, label: { ...LAGRET.a.label, nb: "Nytt" } } };
    const { criteria, failedLocales } = await lagre(ny, LAGRET);
    expect(criteria.a.label).toEqual({ nb: "Nytt", "en-GB": "Ny en" });
    expect(failedLocales).toEqual(["nn"]);
  });

  it("et kriterium oversetteren forkastet, står tomt; de andre er oversatt", async () => {
    svar = (k) => ({ criteria: k.criteria.filter((c) => c.id === "x").map((c) => ({ id: c.id, label: "X en" })), rejected: ["y"] });
    const { criteria, failedLocales } = await lagre({ y: { label: { nb: "Y" } }, x: { label: { nb: "X" } } }, {});
    expect(criteria.x.label).toEqual({ nb: "X", nn: "X en", "en-GB": "X en" });
    expect(criteria.y.label).toEqual({ nb: "Y" });
    expect(failedLocales.sort()).toEqual(["en-GB", "nn"]);
  });
});

describe("#1217 «Fyll inn det som mangler»", () => {
  it("alle tre lagringsformene fylles i sin egen form, og det som har tekst, står", async () => {
    const { criteria, failedLocales } = await fyll({
      tekst: "0–4: 0 = nei",
      perSpraak: { nb: "Norsk", "en-GB": "Min egen engelsk" },
      objekt: { label: { "en-GB": "Only English" }, description: "Bare tekst", maxScore: 4, weight: 0.2 },
      vekt: { weight: 0.2 },
    });
    expect(criteria.tekst).toEqual({ nb: "0–4: 0 = nei", nn: "0–4: 0 = nei [nn]", "en-GB": "0–4: 0 = nei [en-GB]" });
    expect(criteria.perSpraak).toEqual({ nb: "Norsk", nn: "Norsk [nn]", "en-GB": "Min egen engelsk" });
    expect(criteria.objekt).toEqual({
      label: { "en-GB": "Only English", nb: "Only English [nb]", nn: "Only English [nn]" },
      description: { nb: "Bare tekst", nn: "Bare tekst [nn]", "en-GB": "Bare tekst [en-GB]" },
      maxScore: 4,
      weight: 0.2,
    });
    expect(criteria.vekt).toEqual({ weight: 0.2 });
    expect(failedLocales).toEqual([]);
  });

  it("skjulte kriterier fylles, men et hull i dem regnes ikke som feilet; et synlig gjør", async () => {
    const kriterier = { skjult: { label: { nb: "Fasit" }, candidateVisible: false } };
    expect((await fyll(kriterier)).criteria.skjult.label).toEqual({ nb: "Fasit", nn: "Fasit [nn]", "en-GB": "Fasit [en-GB]" });
    svar = () => ({ criteria: [], rejected: ["skjult", "synlig"] });
    expect((await fyll(kriterier)).failedLocales).toEqual([]);
    expect((await fyll({ ...kriterier, synlig: { label: { nb: "Klart", nn: "Klart" } } })).failedLocales).toEqual(["en-GB"]);
  });

  it("er alt fylt, kalles ikke oversetteren", async () => {
    await fyll({ a: tre("Tekst"), b: { label: tre("B"), description: tre("D") } });
    expect(kall).toEqual([]);
  });
});
