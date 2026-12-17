import { describe, expect, it } from "vitest";
import {
  asLocaleMap,
  changedFieldTranslations,
  changedMcqQuestions,
  keepAuthoredLocales,
  formValueIntoLocaleMap,
  mcqCorrectPositions,
  mcqQuestionFromForm,
  projectMcqQuestion,
  sameMcqQuestion,
  translationPairs,
} from "../../public/static/admin-content-localized-copy.js";

// #1177 skive 4 (doc/design/PLAN_1177_MODUL_TITTEL_I_UTKASTET.md, «4. Oversettingen»): de rene reglene bak modulens lagring i
// Rediger. Nettverket og skjemaet prøves i e2e (test/e2e/module-save-translation-1177.spec.ts).

const LOCALES = ["nb", "nn", "en-GB"];
const kart = (nb, nn, en) => ({ nb, nn, "en-GB": en });
const sporsmal = (stem, options, correct, rationale = kart("R", "R nn", "R en")) => ({
  stem,
  options,
  correctAnswer: { ...options[correct] },
  rationale,
});
const lagret = () => [
  sporsmal(kart("Hva?", "Kva?", "What?"), [kart("A", "A nn", "A en"), kart("B", "B nn", "B en")], 1),
  sporsmal(kart("Hvem?", "Kven?", "Who?"), [kart("C", "C nn", "C en"), kart("D", "D nn", "D en")], 0),
];

describe("asLocaleMap", () => {
  it("et kart beholder språkene som har tekst; en ren streng er bokmål; et JSON-kart i en streng leses som kartet", () => {
    expect(asLocaleMap({ nb: "Tittel", nn: " ", "en-GB": "Title" })).toEqual({ nb: "Tittel", "en-GB": "Title" });
    expect(asLocaleMap("Tittel")).toEqual({ nb: "Tittel" });
    expect(asLocaleMap(JSON.stringify({ nn: "Tittel" }))).toEqual({ nn: "Tittel" });
    expect(asLocaleMap(undefined)).toEqual({});
    expect(asLocaleMap("")).toEqual({});
  });
});

describe("formValueIntoLocaleMap: skjemaets tekst lagt inn i det lagrede kartet", () => {
  it("urørt felt står som det er — også når skjemaet viste et reservespråk", () => {
    // Nynorsk mangler, skjemaet viste bokmål. Den teksten er ikke skrevet på nynorsk.
    expect(formValueIntoLocaleMap({ nb: "Tittel" }, "nn", "Tittel", "Tittel")).toEqual({ nb: "Tittel" });
  });

  it("endret felt får teksten på redigeringsspråket; de andre står", () => {
    expect(formValueIntoLocaleMap(kart("Gammel", "Gammal", "Old"), "nb", " Ny ", "Gammel")).toEqual(kart("Ny", "Gammal", "Old"));
  });

  it("et tømt valgfritt felt er borte på alle språk; et tømt påkrevd felt mister bare språket", () => {
    expect(formValueIntoLocaleMap(kart("B", "B nn", "B en"), "nb", "", "B", { optional: true })).toEqual({});
    expect(formValueIntoLocaleMap(kart("B", "B nn", "B en"), "nb", "", "B")).toEqual({ nn: "B nn", "en-GB": "B en" });
  });

  it("KONTROLL: et valgfritt felt som var tomt og fortsatt er tomt, er urørt", () => {
    expect(formValueIntoLocaleMap(undefined, "nb", "", "", { optional: true })).toEqual({});
  });
});

describe("changedFieldTranslations for modulens felt", () => {
  it("bare bokmålstittelen endret: bare tittelen oversettes, til nn og en-GB", () => {
    const lagretTekst = { title: kart("T", "T nn", "T en"), taskText: kart("S", "S nn", "S en") };
    const naa = { title: formValueIntoLocaleMap(lagretTekst.title, "nb", "Ny T", "T"), taskText: formValueIntoLocaleMap(lagretTekst.taskText, "nb", "S", "S") };
    const plan = changedFieldTranslations(
      { title: { current: naa.title, saved: lagretTekst.title }, taskText: { current: naa.taskText, saved: lagretTekst.taskText } },
      { editLocale: "nb", locales: LOCALES },
    );
    expect(plan).toEqual({ title: { sourceLocale: "nb", targetLocales: ["nn", "en-GB"] } });
  });
});

describe("translationPairs", () => {
  it("ett par per kilde og mål, med feltene paret har", () => {
    const pairs = translationPairs({
      title: { sourceLocale: "nb", targetLocales: ["nn", "en-GB"] },
      taskText: { sourceLocale: "nb", targetLocales: ["nn"] },
      description: { sourceLocale: "en-GB", targetLocales: ["nb"] },
    });
    expect(pairs).toEqual([
      { sourceLocale: "nb", target: "nn", fields: ["title", "taskText"] },
      { sourceLocale: "nb", target: "en-GB", fields: ["title"] },
      { sourceLocale: "en-GB", target: "nb", fields: ["description"] },
    ]);
  });

  it("KONTROLL: tom plan gir ingen par", () => {
    expect(translationPairs({})).toEqual([]);
  });
});

describe("mcqQuestionFromForm: spørsmålet fra Rediger lagt inn språk for språk (#902-klassen)", () => {
  const visning = (q, locale) => ({
    stem: q.stem[locale],
    options: q.options.map((o) => o[locale]),
    correctAnswer: q.correctAnswer[locale],
    rationale: q.rationale[locale],
  });

  it("urørt spørsmål er det lagrede, uendret", () => {
    const [q] = lagret();
    expect(mcqQuestionFromForm(q, "nb", visning(q, "nb"), visning(q, "nb"))).toBe(q);
  });

  it("endret stamme på bokmål: nynorsk og engelsk står, og fasiten er et av alternativene på hvert språk", () => {
    const [q] = lagret();
    const skjema = { ...visning(q, "nb"), stem: "Hva nå?" };
    const flettet = mcqQuestionFromForm(q, "nb", skjema, visning(q, "nb"));
    expect(flettet.stem).toEqual(kart("Hva nå?", "Kva?", "What?"));
    expect(flettet.options).toEqual(q.options);
    expect(flettet.correctAnswer).toEqual(q.options[1]);
    expect(flettet.rationale).toEqual(q.rationale);
    expect(mcqCorrectPositions(flettet)).toEqual([1]);
  });

  it("ny fasit følger plassen i skjemaet, på alle språk", () => {
    const [q] = lagret();
    const skjema = { ...visning(q, "nb"), correctAnswer: "A" };
    expect(mcqQuestionFromForm(q, "nb", skjema, visning(q, "nb")).correctAnswer).toEqual(kart("A", "A nn", "A en"));
  });

  it("«velg alle som stemmer»: fasitene følger plassene", () => {
    const [q] = lagret();
    const skjema = { questionType: "multiple", ...visning(q, "nb"), correctAnswers: ["A", "B"] };
    const flettet = mcqQuestionFromForm(q, "nb", skjema, visning(q, "nb"));
    expect(flettet.questionType).toBe("multiple");
    expect(flettet.correctAnswers).toEqual([q.options[0], q.options[1]]);
    expect(mcqCorrectPositions(flettet)).toEqual([0, 1]);
  });

  it("et nytt spørsmål (ingenting lagret) får bare redigeringsspråket", () => {
    const skjema = { stem: "Ny?", options: ["X", "Y"], correctAnswer: "Y", rationale: "Fordi" };
    expect(mcqQuestionFromForm(undefined, "nb", skjema, undefined)).toEqual({
      stem: { nb: "Ny?" }, options: [{ nb: "X" }, { nb: "Y" }], correctAnswer: { nb: "Y" }, rationale: { nb: "Fordi" },
    });
  });
});

describe("changedMcqQuestions: bare spørsmålene som er endret, sammenlignet på innhold", () => {
  it("KONTROLL: ingen endring gir ingenting å oversette", () => {
    expect(changedMcqQuestions(lagret(), lagret(), { editLocale: "nb", locales: LOCALES })).toEqual([]);
  });

  it("en ny rekkefølge er ingen endring", () => {
    expect(changedMcqQuestions(lagret().reverse(), lagret(), { editLocale: "nb", locales: LOCALES })).toEqual([]);
  });

  it("ett endret spørsmål: bare det, fra redigeringsspråket", () => {
    const naa = lagret();
    naa[1] = { ...naa[1], stem: kart("Hvem nå?", "Kven?", "Who?") };
    expect(changedMcqQuestions(naa, lagret(), { editLocale: "nb", locales: LOCALES })).toEqual([{ index: 1, sourceLocale: "nb", keepLocales: [] }]);
  });

  it("ny fasit er en endring; typen også", () => {
    const naa = lagret();
    naa[0] = { ...naa[0], correctAnswer: { ...naa[0].options[0] } };
    expect(changedMcqQuestions(naa, lagret(), { editLocale: "nb", locales: LOCALES }).map((c) => c.index)).toEqual([0]);
    const flere = lagret();
    flere[1] = { ...flere[1], questionType: "multiple", correctAnswers: [flere[1].options[0]] };
    // Samme fasit, men nå «velg alle som stemmer».
    expect(changedMcqQuestions(flere, lagret(), { editLocale: "nb", locales: LOCALES }).map((c) => c.index)).toEqual([1]);
  });

  it("et spørsmål uten tekst på redigeringsspråket oversettes fra det første språket som har tekst", () => {
    const nytt = { stem: { nn: "Kva no?" }, options: [{ nn: "E" }, { nn: "F" }], correctAnswer: { nn: "E" }, rationale: { nn: "Difor" } };
    expect(changedMcqQuestions([nytt], lagret(), { editLocale: "en-GB", locales: LOCALES })).toEqual([{ index: 0, sourceLocale: "nn", keepLocales: [] }]);
  });

  it("gjennomgangen av skive 4 (NO-GO): endret på bokmål, lagret fra nynorsk → kilden er bokmål, ikke den urørte nynorsken", () => {
    const naa = lagret();
    naa[1] = { ...naa[1], stem: { ...naa[1].stem, nb: "Hvem nå?" } };
    expect(changedMcqQuestions(naa, lagret(), { editLocale: "nn", locales: LOCALES })).toEqual([{ index: 1, sourceLocale: "nb", keepLocales: [] }]);
  });

  it("endret på to språk: kilden er redigeringsspråket, og det andre endrede språket står (bare det tredje oversettes)", () => {
    const naa = lagret();
    naa[1] = { ...naa[1], stem: { ...naa[1].stem, nb: "Hvem nå?", nn: "Kven no?" } };
    expect(changedMcqQuestions(naa, lagret(), { editLocale: "nn", locales: LOCALES })).toEqual([{ index: 1, sourceLocale: "nn", keepLocales: ["nb"] }]);
  });

  it("keepAuthoredLocales: forfatterens tekst på de holdte språkene, oversettelsen på resten", () => {
    const oversatt = { stem: { nb: "Hvem? [nb]", nn: "Kven no?", "en-GB": "Who now?" }, options: [{ nb: "A [nb]", nn: "A", "en-GB": "A" }], correctAnswer: { nb: "A [nb]", nn: "A", "en-GB": "A" } };
    const eget = { stem: { nb: "Hvem nå?", nn: "Kven no?" }, options: [{ nb: "A", nn: "A" }], correctAnswer: { nb: "A", nn: "A" } };
    const flettet = keepAuthoredLocales(oversatt, eget, ["nb"]);
    expect(flettet.stem).toEqual({ nb: "Hvem nå?", nn: "Kven no?", "en-GB": "Who now?" });
    expect(flettet.options[0].nb).toBe("A");
    expect(keepAuthoredLocales(oversatt, eget, [])).toBe(oversatt);
  });

  it("et helt nytt spørsmål på en plass som fantes: bare redigeringsspråket har tekst, så ingen språk holdes", () => {
    const naa = lagret();
    naa[0] = { stem: { nb: "Helt nytt?" }, options: [{ nb: "X" }, { nb: "Y" }], correctAnswer: { nb: "X" }, rationale: { nb: "R" } };
    expect(changedMcqQuestions(naa, lagret(), { editLocale: "nb", locales: LOCALES })).toEqual([{ index: 0, sourceLocale: "nb", keepLocales: [] }]);
  });

  it("sameMcqQuestion: en ren streng er bokmål, som tjeneren leser den", () => {
    const gammel = { stem: "Hva?", options: ["A", "B"], correctAnswer: "B", rationale: "R" };
    const somKart = { stem: { nb: "Hva?" }, options: [{ nb: "A" }, { nb: "B" }], correctAnswer: { nb: "B" }, rationale: { nb: "R" } };
    expect(sameMcqQuestion(gammel, somKart, LOCALES)).toBe(true);
  });
});

describe("projectMcqQuestion", () => {
  it("spørsmålet på ett språk, med typen og fasiten båret over", () => {
    const q = { questionType: "multiple", ...sporsmal(kart("Hva?", "Kva?", "What?"), [kart("A", "A nn", "A en"), kart("B", "B nn", "B en")], 0) };
    q.correctAnswers = [{ ...q.options[0] }, { ...q.options[1] }];
    expect(projectMcqQuestion(q, "nn")).toEqual({
      questionType: "multiple",
      stem: "Kva?",
      options: ["A nn", "B nn"],
      correctAnswer: "A nn",
      correctAnswers: ["A nn", "B nn"],
      rationale: "R nn",
    });
  });
});
