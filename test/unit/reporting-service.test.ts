import { beforeEach, describe, expect, it, vi } from "vitest";
import { SubmissionStatus } from "../../src/db/prismaRuntime.js";
import { warmModuleGraph } from "../support/moduleGraphWarmup.js";

const findSubmissionsForPassRatesReport = vi.fn();
const findSubmissionsForCompletionReport = vi.fn();
const findMcqResponsesForQualityReport = vi.fn();

vi.mock("../../src/repositories/reportingRepository.js", () => ({
  reportingRepository: {
    findSubmissionsForPassRatesReport,
    findSubmissionsForCompletionReport,
    findMcqResponsesForQualityReport,
  },
}));

vi.mock("../../src/config/assessmentRules.js", () => ({
  getAssessmentRules: () => ({
    mcqQuality: {
      minAttemptCount: 3,
      difficultyMin: 0.3,
      difficultyMax: 0.9,
      difficultyMaxByLevel: { intermediate: 0.85, advanced: 0.80 },
      discriminationMin: 0.15,
      distractorPickRateMin: 0.05,
    },
  }),
}));

vi.mock("../../src/config/reportingAnalytics.js", () => ({
  getReportingAnalyticsConfig: () => ({
    kpiDefinitions: [],
    trends: { defaultGranularity: "week" },
    cohorts: { defaultCohortBy: "month" },
    dataQuality: {
      maxMissingDecisionRate: 0.05,
      maxDecisionWithoutEvaluationRate: 0.05,
    },
  }),
}));

// #1192 punkt 1: rapportene spør `findModuleStanding` om ståstedet. Her: ingen pass, så siste forsøk avgjør som før.
const standingOf = vi.fn((_userId: string, _moduleId: string): "PASSED" | "REVISED" | null => null);
vi.mock("../../src/modules/course/moduleCredit.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/modules/course/moduleCredit.js")>()),
  findModuleStanding: async () => ({ standing: standingOf, passedUserIds: () => new Set(), passedAt: () => null }),
}));

// #994: modulgrafen leses her, ikke i første test. Se test/support/moduleGraphWarmup.ts.
warmModuleGraph(() => import("../../src/modules/reporting/index.js"));
warmModuleGraph(() => import("../../src/modules/reporting/completionReport.js"));

describe("reporting service", () => {
  beforeEach(() => {
    findSubmissionsForPassRatesReport.mockReset();
    findMcqResponsesForQualityReport.mockReset();
  });

  it("filters pass-rates rows by requested outcome and computes module totals", async () => {
    findSubmissionsForPassRatesReport.mockResolvedValue([
      {
        id: "submission-1",
        userId: "user-1",
        submissionStatus: SubmissionStatus.COMPLETED,
        module: { id: "module-1", title: "Module One", description: null, versions: [] },
        decisions: [{ passFailTotal: true }],
      },
      {
        id: "submission-2",
        userId: "user-2",
        submissionStatus: SubmissionStatus.COMPLETED,
        module: { id: "module-1", title: "Module One", description: null, versions: [] },
        decisions: [{ passFailTotal: false }],
      },
      {
        id: "submission-3",
        userId: "user-3",
        submissionStatus: SubmissionStatus.UNDER_REVIEW,
        module: { id: "module-1", title: "Module One", description: null, versions: [] },
        decisions: [],
      },
    ]);

    const { getPassRatesReport } = await import("../../src/modules/reporting/index.js");

    const report = await getPassRatesReport({
      moduleId: "module-1",
      statuses: ["PASS"],
    });

    expect(findSubmissionsForPassRatesReport).toHaveBeenCalledWith({
      moduleId: "module-1",
    });
    expect(report.reportType).toBe("pass-rates");
    expect(report.rows).toEqual([
      {
        moduleId: "module-1",
        moduleTitle: "Module One",
        totalSubmissions: 1,
        decisionCount: 1,
        passCount: 1,
        failCount: 0,
        underReviewCount: 0,
        revisedCount: 0,
        passRate: 1,
      },
    ]);
    expect(report.totals).toEqual({
      totalSubmissions: 1,
      decisionCount: 1,
      passCount: 1,
      failCount: 0,
      underReviewCount: 0,
      revisedCount: 0,
      passRate: 1,
    });
  });

  it("completion: one row per module in title order, people counted once by their latest attempt", async () => {
    // Spørringen leverer nyeste først per bruker; Beta kommer før Alfa i svaret.
    findSubmissionsForCompletionReport.mockResolvedValue([
      { moduleId: "m-b", userId: "u-1", submissionStatus: SubmissionStatus.COMPLETED, module: { id: "m-b", title: "Beta", description: null, versions: [] }, decisions: [] },
      { moduleId: "m-a", userId: "u-1", submissionStatus: SubmissionStatus.UNDER_REVIEW, module: { id: "m-a", title: "Alfa", description: null, versions: [] }, decisions: [] },
      { moduleId: "m-a", userId: "u-1", submissionStatus: SubmissionStatus.COMPLETED, module: { id: "m-a", title: "Alfa", description: null, versions: [] }, decisions: [] },
    ]);
    const { getCompletionReport } = await import("../../src/modules/reporting/index.js");
    const report = await getCompletionReport({}, "nb");
    expect(report.rows.map((row) => row.moduleTitle)).toEqual(["Alfa", "Beta"]);
    expect(report.rows[0]).toMatchObject({ totalSubmissions: 1, completedSubmissions: 0, underReviewSubmissions: 1, attempts: 2 });
  });

  it("flags MCQ quality issues for easy and low-discrimination questions", async () => {
    const baseQuestion = {
      id: "question-1",
      stem: "What is governance?",
      optionsJson: '["Correct answer","Wrong A","Wrong B","Wrong C"]',
      correctAnswer: "Correct answer",
      module: { id: "module-1", title: "Module One", description: null, versions: [], certificationLevel: "intermediate" },
    };
    findMcqResponsesForQualityReport.mockResolvedValue([
      { questionId: "question-1", isCorrect: true, selectedAnswer: "Correct answer", question: baseQuestion, mcqAttempt: { id: "attempt-1", percentScore: 20 } },
      { questionId: "question-1", isCorrect: true, selectedAnswer: "Correct answer", question: baseQuestion, mcqAttempt: { id: "attempt-2", percentScore: 50 } },
      { questionId: "question-1", isCorrect: true, selectedAnswer: "Correct answer", question: baseQuestion, mcqAttempt: { id: "attempt-3", percentScore: 90 } },
    ]);

    const { getMcqQualityReport } = await import("../../src/modules/reporting/index.js");

    const report = await getMcqQualityReport({
      moduleId: "module-1",
      statuses: ["FLAGGED"],
    });

    expect(findMcqResponsesForQualityReport).toHaveBeenCalledWith({
      mcqAttempt: {
        completedAt: { not: null },
        submission: { moduleId: "module-1" },
      },
    });
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      moduleId: "module-1",
      questionId: "question-1",
      certificationLevel: "intermediate",
      attemptCount: 3,
      correctCount: 3,
      difficulty: 1,
      difficultyMaxThreshold: 0.85,
      flaggedLowQuality: true,
    });
    expect(report.rows[0].qualityFlags).toContain("TOO_EASY");
    expect(report.rows[0].qualityFlags).toContain("LOW_DISCRIMINATION");
    expect(report.rows[0].distractorUsage).toHaveLength(4);
    expect(report.rows[0].distractorUsage.find((d: { option: string }) => d.option === "Correct answer")).toMatchObject({ isCorrect: true });
    expect(report.totals).toEqual({
      questionCount: 1,
      flaggedCount: 1,
      tooDifficultCount: 0,
      tooEasyCount: 1,
      lowDiscriminationCount: 1,
      insufficientSampleCount: 0,
      rarelyChosenDistractorCount: 1,
    });
  });

  it("flags RARELY_CHOSEN_DISTRACTOR when a distractor has low pick rate with sufficient sample", async () => {
    const baseQuestion = {
      id: "question-2",
      stem: "Apply the principle?",
      optionsJson: '["Right","Plausible A","Ghost option","Plausible B"]',
      correctAnswer: "Right",
      module: { id: "module-1", title: "Module One", description: null, versions: [], certificationLevel: "advanced" },
    };
    // 10 attempts: 6 correct, 3 pick "Plausible A", 1 picks "Plausible B", nobody picks "Ghost option"
    const responses = [
      ...Array.from({ length: 6 }, (_, i) => ({ questionId: "question-2", isCorrect: true, selectedAnswer: "Right", question: baseQuestion, mcqAttempt: { id: `a${i}`, percentScore: 80 } })),
      ...Array.from({ length: 3 }, (_, i) => ({ questionId: "question-2", isCorrect: false, selectedAnswer: "Plausible A", question: baseQuestion, mcqAttempt: { id: `b${i}`, percentScore: 30 } })),
      { questionId: "question-2", isCorrect: false, selectedAnswer: "Plausible B", question: baseQuestion, mcqAttempt: { id: "c0", percentScore: 20 } },
    ];
    findMcqResponsesForQualityReport.mockResolvedValue(responses);

    const { getMcqQualityReport } = await import("../../src/modules/reporting/index.js");
    const report = await getMcqQualityReport({ moduleId: "module-1", statuses: ["FLAGGED"] });

    expect(report.rows[0].qualityFlags).toContain("RARELY_CHOSEN_DISTRACTOR");
    const ghost = report.rows[0].distractorUsage.find((d: { option: string }) => d.option === "Ghost option");
    expect(ghost).toMatchObject({ pickCount: 0, pickRate: 0, isCorrect: false, flaggedRarelyChosen: true });
    expect(report.totals.rarelyChosenDistractorCount).toBe(1);
  });

  // 2026-10-24 (funnet under kartleggingen til #1077): et spørsmål på tre språk lagrer hvert alternativ
  // som et språkkart, og deltakeren svarer med teksten på sitt språk. Telt som ren tekst fikk hvert
  // feilalternativ 0 valg — «velges sjelden» på alle spørsmål skillet lager.
  it("counts picks of a three-language question in every language, and shows the options in the report's language", async () => {
    const L = (nb: string, en: string) => JSON.stringify({ nb, nn: nb, "en-GB": en });
    const question = {
      id: "question-3",
      stem: L("Hva kommer først?", "What comes first?"),
      optionsJson: JSON.stringify([L("Mål", "Goal"), L("Plan", "Plan B"), L("Risiko", "Risk")]),
      correctAnswer: L("Mål", "Goal"),
      module: { id: "module-1", title: "Module One", description: null, versions: [], certificationLevel: "basic" },
    };
    const svar = (selectedAnswer: string, isCorrect: boolean, i: number) => ({ questionId: "question-3", isCorrect, selectedAnswer, question, mcqAttempt: { id: `q3-${i}`, percentScore: isCorrect ? 80 : 30 } });
    findMcqResponsesForQualityReport.mockResolvedValue([
      svar("Mål", true, 0), svar("Goal", true, 1), svar("Mål", true, 2), svar("Mål", true, 3), svar("Goal", true, 4),
      svar("Plan", false, 5), svar("Plan B", false, 6), svar("Risiko", false, 7), svar("Risk", false, 8), svar("Plan", false, 9),
    ]);
    const { getMcqQualityReport } = await import("../../src/modules/reporting/index.js");
    const report = await getMcqQualityReport({ moduleId: "module-1" }, "nb");
    const row = report.rows[0]!;
    expect(row.questionStem).toBe("Hva kommer først?");
    expect(row.distractorUsage.map((d: { option: string; pickCount: number; isCorrect: boolean }) => [d.option, d.pickCount, d.isCorrect])).toEqual([
      ["Mål", 5, true],
      ["Plan", 3, false],
      ["Risiko", 2, false],
    ]);
    expect(row.qualityFlags).not.toContain("RARELY_CHOSEN_DISTRACTOR");
  });

  // #1077: i «velg alle som stemmer» er svaret flere alternativer. Hvert valgte alternativ telles, og
  // de riktige er posisjonene i fasiten — ikke det ene correctAnswer som også står lagret.
  it("counts every option chosen in a «select all» question, and marks every correct one", async () => {
    const question = {
      id: "question-4",
      stem: "Which apply?",
      optionsJson: '["A","B","C","D"]',
      correctAnswer: "A",
      questionType: "multiple",
      answerKeyJson: '{"correct":[0,2]}',
      module: { id: "module-1", title: "Module One", description: null, versions: [], certificationLevel: "basic" },
    };
    const svar = (selected: number[], isCorrect: boolean, i: number) => ({ questionId: "question-4", isCorrect, selectedAnswer: selected.map((p) => "ABCD"[p]).join(" · "), answerJson: JSON.stringify({ selected }), question, mcqAttempt: { id: `q4-${i}`, percentScore: isCorrect ? 90 : 40 } });
    findMcqResponsesForQualityReport.mockResolvedValue([
      svar([0, 2], true, 0), svar([0, 2], true, 1), svar([0, 1, 2], false, 2), svar([0], false, 3), svar([2, 3], false, 4),
    ]);
    const { getMcqQualityReport } = await import("../../src/modules/reporting/index.js");
    const row = (await getMcqQualityReport({ moduleId: "module-1" }, "nb")).rows[0]!;
    expect(row.distractorUsage.map((d: { option: string; pickCount: number; isCorrect: boolean }) => [d.option, d.pickCount, d.isCorrect])).toEqual([
      ["A", 4, true],
      ["B", 1, false],
      ["C", 4, true],
      ["D", 1, false],
    ]);
  });

  // #1062 leveranse 4: med en spørsmålsbank får spørsmålene ULIKT antall svar (hvert forsøk trekker et
  // utvalg). Raden per spørsmål må regne over de svarene spørsmålet faktisk fikk, og bære telleren
  // (attemptCount) så leseren ser grunnlaget — 100 % av 2 svar er ikke det samme som 100 % av 40.
  it("#1062: per-question rows count only the responses that question received, and carry the count", async () => {
    const mod = { id: "module-1", title: "Module One", description: null, versions: [], certificationLevel: "basic" };
    const qA = { id: "qa", stem: "A?", optionsJson: '["Right","Wrong"]', correctAnswer: "Right", module: mod };
    const qB = { id: "qb", stem: "B?", optionsJson: '["Right","Wrong"]', correctAnswer: "Right", module: mod };
    // Fire forsøk; hvert trakk to av tre spørsmål. qa fikk fire svar, qb fikk to.
    findMcqResponsesForQualityReport.mockResolvedValue([
      { questionId: "qa", isCorrect: true, selectedAnswer: "Right", question: qA, mcqAttempt: { id: "a1", percentScore: 100 } },
      { questionId: "qa", isCorrect: false, selectedAnswer: "Wrong", question: qA, mcqAttempt: { id: "a2", percentScore: 50 } },
      { questionId: "qa", isCorrect: true, selectedAnswer: "Right", question: qA, mcqAttempt: { id: "a3", percentScore: 100 } },
      { questionId: "qa", isCorrect: true, selectedAnswer: "Right", question: qA, mcqAttempt: { id: "a4", percentScore: 50 } },
      { questionId: "qb", isCorrect: false, selectedAnswer: "Wrong", question: qB, mcqAttempt: { id: "a2", percentScore: 50 } },
      { questionId: "qb", isCorrect: false, selectedAnswer: "Wrong", question: qB, mcqAttempt: { id: "a4", percentScore: 50 } },
    ]);
    const { getMcqQualityReport } = await import("../../src/modules/reporting/index.js");
    const report = await getMcqQualityReport({ moduleId: "module-1" });
    const byId = Object.fromEntries(report.rows.map((row: { questionId: string }) => [row.questionId, row]));
    expect(byId.qa).toMatchObject({ attemptCount: 4, correctCount: 3, difficulty: 0.75 });
    // qb: to svar, begge feil — nevneren er 2, ikke 4.
    expect(byId.qb).toMatchObject({ attemptCount: 2, correctCount: 0, difficulty: 0 });
    // Telleren er med i det som eksporteres (CSV tar alle nøklene i raden).
    const { toCsv } = await import("../../src/modules/reporting/index.js");
    const csv = toCsv(report.rows as Array<Record<string, unknown>>);
    expect(csv.split("\n")[0]).toContain("attemptCount");
  });

  it("exports CSV with escaping for commas, quotes, and null values", async () => {
    const { toCsv } = await import("../../src/modules/reporting/index.js");

    const csv = toCsv(
      [
        {
          moduleId: "module-1",
          title: 'One, "Quoted" Module',
          note: null,
        },
      ],
      ["moduleId", "title", "note"],
    );

    expect(csv).toBe('moduleId,title,note\nmodule-1,"One, ""Quoted"" Module",');
  });
});

// #1192 punkt 1 (produkteier 2026-11-24): modulrapportene følger regelen fra kurset. En gjeldende bestått står uansett hva
// senere forsøk ga; et pass bare på en eldre hovedversjon er «Må ta ny versjon», og et gammelt bestått-vedtak gir det ikke tilbake.
describe("#1192 punkt 1: ståstedet avgjør, siste forsøk bare når det ikke finnes et gjeldende pass", () => {
  beforeEach(() => {
    findSubmissionsForPassRatesReport.mockReset();
    standingOf.mockReset();
    standingOf.mockImplementation(() => null);
  });

  it("personModuleOutcome: hele tabellen", async () => {
    const { personModuleOutcome } = await import("../../src/modules/reporting/completionReport.js");
    // Gjeldende pass: bestått, også når et senere forsøk strøk eller er under vurdering.
    expect(personModuleOutcome("PASSED", SubmissionStatus.COMPLETED, false)).toBe("PASSED");
    expect(personModuleOutcome("PASSED", SubmissionStatus.UNDER_REVIEW, undefined)).toBe("PASSED");
    // Bare pass på en eldre hovedversjon, og det siste forsøket er det gamle beståtte: må ta ny versjon.
    expect(personModuleOutcome("REVISED", SubmissionStatus.COMPLETED, true)).toBe("NEEDS_NEW_VERSION");
    // Revidert, men har prøvd den nye versjonen: det forsøket avgjør.
    expect(personModuleOutcome("REVISED", SubmissionStatus.COMPLETED, false)).toBe("FAILED");
    expect(personModuleOutcome("REVISED", SubmissionStatus.UNDER_REVIEW, undefined)).toBe("UNDER_REVIEW");
    // Kontroll: uten pass avgjør siste forsøk som før.
    expect(personModuleOutcome(null, SubmissionStatus.COMPLETED, false)).toBe("FAILED");
    expect(personModuleOutcome(null, SubmissionStatus.UNDER_REVIEW, undefined)).toBe("UNDER_REVIEW");
  });

  it("bestått-andelen: gjeldende pass med et senere stryk er bestått; gammelt pass er «revidert», ikke med i andelen", async () => {
    findSubmissionsForPassRatesReport.mockResolvedValue([
      // u-1: gjeldende pass, siste forsøk strøk.
      { id: "s-1", userId: "u-1", submissionStatus: SubmissionStatus.COMPLETED, module: { id: "m-1", title: "M", description: null, versions: [] }, decisions: [{ passFailTotal: false }] },
      // u-2: pass bare på en eldre hovedversjon, siste forsøk er det gamle beståtte.
      { id: "s-2", userId: "u-2", submissionStatus: SubmissionStatus.COMPLETED, module: { id: "m-1", title: "M", description: null, versions: [] }, decisions: [{ passFailTotal: true }] },
      // u-3: kontroll, ingen pass, strøk.
      { id: "s-3", userId: "u-3", submissionStatus: SubmissionStatus.COMPLETED, module: { id: "m-1", title: "M", description: null, versions: [] }, decisions: [{ passFailTotal: false }] },
    ]);
    standingOf.mockImplementation((userId: string) => (userId === "u-1" ? "PASSED" : userId === "u-2" ? "REVISED" : null));
    const { getPassRatesReport } = await import("../../src/modules/reporting/index.js");
    const report = await getPassRatesReport({ moduleId: "m-1" });
    expect(report.rows[0]).toMatchObject({ totalSubmissions: 3, passCount: 1, failCount: 1, revisedCount: 1, underReviewCount: 0, decisionCount: 2, passRate: 0.5 });
  });
});
