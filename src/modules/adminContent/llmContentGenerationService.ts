import { FILL_BLANK_RE, FILL_MAX_ANSWERS, ORDER_MAX_ITEMS, ORDER_MIN_ITEMS, type McqQuestionType } from "../assessment/mcqQuestionTypes.js";
import { z } from "zod";
import { env } from "../../config/env.js";
import { fetchAzureOpenAiWithRetry } from "../llm/azureOpenAiRetry.js";
import type { LocalizedText } from "../../codecs/localizedTextCodec.js";
import { assertTranslationKeepsStructure } from "./translationStructureGuard.js";
import { sameSteps } from "#rubric-check";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CertificationLevel = "basic" | "intermediate" | "advanced";
export const GENERATION_LOCALES = ["en-GB", "nb", "nn"] as const;
export type GenerationLocale = (typeof GENERATION_LOCALES)[number];
export type GenerationMode = "ordinary" | "thorough";

// v1.2.8: scenarioMode lets the author choose whether the generated task uses a scenario.
// "auto" keeps the legacy LLM-decides behaviour; "include" forces a scenario; "exclude"
// suppresses scenario framing.
export type ScenarioMode = "auto" | "include" | "exclude";

export type ModuleDraftInput = {
  sourceMaterial: string;
  certificationLevel: CertificationLevel;
  locale: GenerationLocale;
  generationMode: GenerationMode;
  // When provided, the blueprint's learning objectives + complexityBudget constrain the
  // generated scenario so that scope, actor count, and trade-off count match the contract
  // also applied to MCQ generation. See #372.
  blueprint?: AssessmentBlueprint;
  scenarioMode?: ScenarioMode;
  /** #1049: forfatterens forventede svarlengde. Utelatt = nivåets standard. */
  scope?: ScopeOverride | null;
};

export type ModuleDraftResult = {
  taskText: string;
  assessorExpectedContent: string;
  candidateTaskConstraints: string;
  /** #1124 del 2: bare i en oversettelse, og bare når kilden hadde et eksempelsvar. */
  modelAnswer?: string;
  title?: string;
  includesScenario: boolean;
};

export type ModuleDraftRevisionInput = {
  taskText: string;
  assessorExpectedContent: string;
  candidateTaskConstraints?: string;
  instruction: string;
  locale: GenerationLocale;
};

export type McqGenerationInput = {
  sourceMaterial: string;
  certificationLevel: CertificationLevel;
  locale: GenerationLocale;
  generationMode: GenerationMode;
  questionCount: number;
  optionCount: number;
  // When provided, the blueprint's learningObjectives, keyTopics, and mcqProfile constrain
  // question distribution across topics so the MCQ set covers the contract that the
  // scenario was also generated against. See #372.
  blueprint?: AssessmentBlueprint;
  // #1062: stems already in the module's question bank. The new questions must cover other
  // ground — a bank of 30 must not be 30 paraphrases of the first 10.
  avoidStems?: string[];
  // #1077: tilfeldighetskilden for planen over «velg alle». Bare tester setter den.
  random?: () => number;
};

export type McqDistractorMetadata = {
  option: string;
  whyTempting: string;
  whyWrongUnderStem: string;
  wouldBeCorrectIf: string;
};

// #1077: «multiple» (velg alle som stemmer) har `correctAnswers` — de riktige alternativene ordrett, i
// alternativenes rekkefølge — og `correctAnswer` lik det første av dem. Uten `questionType`: ett svar.
// Leveranse 2: «order» (sett i riktig rekkefølge) har elementene i riktig rekkefølge i `options` og
// `correctAnswer` lik det første — rekkefølgen er fasiten.
export type GeneratedMcqQuestion = {
  questionType?: "multiple" | "order" | "fill";
  stem: string;
  options: string[];
  correctAnswer: string;
  correctAnswers?: string[];
  rationale: string;
  distractorMetadata?: McqDistractorMetadata[];
  eliminationRisk?: "low" | "medium" | "high";
};

export type McqGenerationResult = {
  questions: GeneratedMcqQuestion[];
  validationWarnings?: string[];
  /**
   * #1077 leveranse 2 (produkteier 2026-10-25): KI lager «sett i riktig rekkefølge» bare der kilden har
   * en fast rekkefølge — og sier fra når den ikke fant noen. Modellens begrunnelse, på innholdsspråket.
   */
  noOrderReason?: string;
  /** #1077 leveranse 3b (produkteier 2026-10-31): det samme for «fyll inn ordet som mangler». */
  noFillReason?: string;
};

export type RevisableMcqQuestion = {
  questionType?: McqQuestionType;
  stem: LocalizedText;
  options: LocalizedText[];
  correctAnswer: LocalizedText;
  correctAnswers?: LocalizedText[];
  rationale?: LocalizedText;
};

export type McqRevisionInput = {
  questions: RevisableMcqQuestion[];
  instruction: string;
  locale: GenerationLocale;
  questionCount?: number;
  optionCount?: number;
};

export type ModuleDraftLocalizationInput = {
  taskText: string;
  assessorExpectedContent: string;
  candidateTaskConstraints?: string;
  modelAnswer?: string;
  title?: string;
  sourceLocale: GenerationLocale;
  targetLocale: GenerationLocale;
};

export type McqLocalizationQuestion = {
  stem: string;
  options: string[];
  correctAnswer: string;
  // Optional: a saved question need not have one (#896 S4).
  rationale?: string;
};

export type McqLocalizationInput = {
  questions: McqLocalizationQuestion[];
  sourceLocale: GenerationLocale;
  targetLocale: GenerationLocale;
};

/** #1217: bare tekstene. Poeng, vekt og synlighet er ikke med, så de kan ikke endres av en oversettelse. */
export type CriterionText = { id: string; label?: string; description?: string };

export type RubricLocalizationInput = {
  criteria: CriterionText[];
  sourceLocale: GenerationLocale;
  targetLocale: GenerationLocale;
};

export type RubricLocalizationResult = {
  criteria: CriterionText[];
  /** Kriterier som mangler i svaret, mangler en tekst, eller fikk en annen skala eller andre trinn. */
  rejected: string[];
};

export type CourseCopyLocalizationInput = {
  title?: string;
  description?: string;
  sourceLocale: GenerationLocale;
  targetLocale: GenerationLocale;
};

export type CourseCopyLocalizationResult = {
  title?: string;
  description?: string;
};

export type SectionLocalizationInput = {
  title?: string;
  bodyMarkdown?: string;
  sourceLocale: GenerationLocale;
  targetLocale: GenerationLocale;
};

export type SectionLocalizationResult = {
  title?: string;
  bodyMarkdown?: string;
};

export type BlueprintInput = {
  sourceMaterial: string;
  certificationLevel: CertificationLevel;
  locale: GenerationLocale;
  /** #1049: forfatterens forventede svarlengde. Utelatt = nivåets standard. */
  scope?: ScopeOverride | null;
};

export type AssessmentBlueprint = {
  learningObjectives: string[];
  keyTopics: string[];
  complexityBudget: {
    actors: number;
    concepts: number;
    tradeoffs: number;
  };
  mcqProfile: {
    suggestedCount: number;
    topicDistribution: Record<string, number>;
  };
  notes: string;
};

export type ModuleRubricInput = {
  taskText: string;
  candidateTaskConstraints?: string;
  assessorExpectedContent: string;
  certificationLevel: CertificationLevel;
  locale: GenerationLocale;
  blueprint?: AssessmentBlueprint;
};

export type ModuleRubricCriterion = {
  id: string;
  label: string;
  description: string;
  maxScore: number;
  candidateVisible: boolean;
};

export type ModuleRubric = {
  criteria: ModuleRubricCriterion[];
  generatedFromTask: boolean;
  assessorNotes: string;
};

// ---------------------------------------------------------------------------
// Response codecs
// ---------------------------------------------------------------------------

const moduleDraftResponseCodec = z.object({
  taskText: z.string().min(1),
  assessorExpectedContent: z.string().min(1),
  candidateTaskConstraints: z.string().default(""),
  modelAnswer: z.string().optional(),
  title: z.string().min(1).optional(),
  includesScenario: z.boolean().default(false),
});

const mcqDistractorMetadataCodec = z.object({
  option: z.string(),
  whyTempting: z.string(),
  whyWrongUnderStem: z.string(),
  wouldBeCorrectIf: z.string(),
});

// #682: hard cap on MCQ options. Shared by the codec and the coercion step below so a single source
// of truth governs both validation and the "trim over-produced options" repair.
const MCQ_MAX_OPTIONS = 6;

const mcqGenerationResponseCodec = z.object({
  questions: z
    .array(
      z.object({
        // #1077: alt annet enn «multiple» er ett svar — også «single» eller tull fra modellen.
        questionType: z.unknown().optional(),
        stem: z.string().min(1),
        // Minst to — unntatt «fill», der alternativene er de godkjente svarene (sjekkes i parseMcqGenerationResponse).
        options: z.array(z.string().min(1)).min(1).max(MCQ_MAX_OPTIONS),
        // Valgfri her: for «multiple» fylles den inn fra correctAnswers (normalizeGeneratedQuestionType).
        correctAnswer: z.string().optional(),
        correctAnswers: z.array(z.string()).optional(),
        rationale: z.string().min(1),
        distractorMetadata: z.array(mcqDistractorMetadataCodec).optional(),
        eliminationRisk: z.enum(["low", "medium", "high"]).optional(),
      }),
    )
    .min(1),
  // Leveranse 2: hvorfor det ikke ble noe «sett i riktig rekkefølge» (bare ved generering).
  noOrderReason: z.string().optional(),
  // Leveranse 3b: hvorfor det ikke ble noe «fyll inn ordet som mangler».
  noFillReason: z.string().optional(),
});

// #682: LLMs occasionally emit a question with MORE than the allowed options (observed in MCQ
// revision: a 7-option question failed validation and hard-500'd the edit). Coerce the raw response
// into a valid shape BEFORE strict validation: trim each question's options to the cap, keeping the
// correctAnswer within the kept set. A recoverable hallucination should not block authoring.
export function clampMcqOptionCount(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const obj = raw as { questions?: unknown };
  if (!Array.isArray(obj.questions)) return raw;
  for (const entry of obj.questions) {
    if (!entry || typeof entry !== "object") continue;
    const question = entry as { questionType?: unknown; options?: unknown; correctAnswer?: unknown; correctAnswers?: unknown };
    // Leveranse 2: en rekkefølge kuttes aldri — de siste stegene ville forsvunnet stille. Den avvises.
    if (question.questionType === "order" || question.questionType === "fill") continue;
    if (Array.isArray(question.options) && question.options.length > MCQ_MAX_OPTIONS) {
      // #1077: for «velg alle» skal ALLE de riktige overleve kuttet, ikke bare correctAnswer.
      const correct = [
        ...(Array.isArray(question.correctAnswers) ? question.correctAnswers : []),
        question.correctAnswer,
      ].filter((answer): answer is string => typeof answer === "string" && (question.options as unknown[]).includes(answer));
      let kept = question.options.slice(0, MCQ_MAX_OPTIONS);
      if (correct.some((answer) => !kept.includes(answer))) {
        // Seat the correct answers first, keep the original order otherwise.
        const seated = new Set(correct);
        kept = [...question.options.filter((option) => seated.has(option)), ...question.options.filter((option) => !seated.has(option))].slice(0, MCQ_MAX_OPTIONS);
      }
      question.options = kept;
    }
  }
  return raw;
}

// Coerce-then-validate an MCQ generation/revision/localization response. Throws a descriptive error
// only when the response is still invalid after coercion.
type RawGeneratedMcqQuestion = { questionType?: unknown; options: string[]; correctAnswer?: string; correctAnswers?: string[] }
  & Omit<GeneratedMcqQuestion, "questionType" | "correctAnswer" | "correctAnswers">;

type ParsedMcqResponse = {
  questions: GeneratedMcqQuestion[];
  noOrderReason?: string;
  noFillReason?: string;
  // #1077 (QA 2.100.0): fasiter som ikke stemmer med alternativene. Generering og revisjon gir
  // modellen ett forsøk til og avviser så; de skal aldri rettes stille. Oversettelse ser bort fra
  // dem — klienten henter svaret fra alternativets plass (localizeMcqAcrossLocales).
  answerKeyProblems: AnswerKeyProblem[];
};

type AnswerKeyProblem = { index: number; text: string };

// Coerce-then-validate an MCQ generation/revision/localization response. Throws a descriptive error
// only when the response is still invalid after coercion.
function parseMcqGenerationResponse(raw: unknown, context: string): ParsedMcqResponse {
  const parsed = mcqGenerationResponseCodec.safeParse(clampMcqOptionCount(raw));
  if (!parsed.success) {
    throw new Error(`${context} failed validation: ${JSON.stringify(parsed.error.issues)}`);
  }
  // Minst to alternativer, som skjemaet krevde før «fill» kom (der ett godkjent svar er nok).
  const tooFew = parsed.data.questions.findIndex((question) => question.questionType !== "fill" && question.options.length < 2);
  if (tooFew >= 0) throw new Error(`${context} failed validation: question ${tooFew + 1} has fewer than two options.`);
  return {
    questions: parsed.data.questions.map((question) => normalizeGeneratedQuestionType(question)),
    ...(parsed.data.noOrderReason?.trim() ? { noOrderReason: parsed.data.noOrderReason.trim() } : {}),
    ...(parsed.data.noFillReason?.trim() ? { noFillReason: parsed.data.noFillReason.trim() } : {}),
    answerKeyProblems: parsed.data.questions.flatMap((question, index) => findAnswerKeyProblems(question, index).map((text) => ({ index, text }))),
  };
}

/**
 * #1077 (QA 2.100.0): hva som er galt med fasiten i ETT spørsmål fra modellen — tomt hvis ingenting.
 * Et «velg alle» der ett av de riktige ikke er et alternativ ordrett, er galt — også når resten
 * treffer. Før ble det som ikke traff, fjernet stille: modellen skrev om alternativ c, lot fasiten
 * peke på den gamle teksten, og et sant alternativ ble rettet som galt uten at noen fikk vite det.
 */
export function findAnswerKeyProblems(question: RawGeneratedMcqQuestion, index: number): string[] {
  const options = new Set(question.options.map((option) => option.trim()));
  const label = `question ${index + 1}`;
  // Leveranse 2: i en rekkefølge er alternativene fasiten — 3–6, ingen like.
  if (question.questionType === "order") {
    const items = question.options.map((option) => option.trim());
    if (items.length < ORDER_MIN_ITEMS || items.length > ORDER_MAX_ITEMS) return [`${label}: an "order" question has ${ORDER_MIN_ITEMS}–${ORDER_MAX_ITEMS} items, not ${items.length}`];
    if (new Set(items).size !== items.length) return [`${label}: an "order" question lists the same item twice`];
    return [];
  }
  // Leveranse 3: i «fyll inn» er alternativene de godkjente svarene; stammen har nøyaktig én lukke.
  if (question.questionType === "fill") {
    const answers = question.options.map((option) => option.trim());
    if (answers.length > FILL_MAX_ANSWERS) return [`${label}: a "fill" question has 1–${FILL_MAX_ANSWERS} accepted answers, not ${answers.length}`];
    if (new Set(answers).size !== answers.length) return [`${label}: a "fill" question lists the same accepted answer twice`];
    if ((question.stem.match(FILL_BLANK_RE) ?? []).length !== 1) return [`${label}: a "fill" question has exactly one blank (___) in its stem`];
    return [];
  }
  if (question.questionType === "multiple") {
    const answers = question.correctAnswers ?? [];
    if (answers.length === 0) return [`${label}: "multiple" without correctAnswers`];
    const missing = answers.filter((answer) => !options.has(answer.trim()));
    return missing.length > 0 ? [`${label}: correctAnswers ${JSON.stringify(missing)} are not among the options verbatim`] : [];
  }
  const answer = question.correctAnswer?.trim() ?? "";
  if (!answer) return [`${label}: no correctAnswer`];
  return options.has(answer) ? [] : [`${label}: correctAnswer ${JSON.stringify(answer)} is not among the options verbatim`];
}

/**
 * #1077: modellens spørsmål til ÉN form. «multiple» beholder de riktige som er alternativer, ordnet
 * som alternativene, og `correctAnswer` blir det første. Det som ikke stemmer, meldes av
 * `findAnswerKeyProblems` — denne funksjonen retter ingenting stille, den bare former.
 */
export function normalizeGeneratedQuestionType(question: RawGeneratedMcqQuestion): GeneratedMcqQuestion {
  const { questionType, correctAnswer, correctAnswers, ...rest } = question;
  if (questionType === "order") {
    return { ...rest, questionType: "order", correctAnswer: question.options[0] ?? correctAnswer ?? "" };
  }
  if (questionType === "fill") {
    return { ...rest, questionType: "fill", correctAnswer: question.options[0] ?? correctAnswer ?? "" };
  }
  if (questionType === "multiple") {
    const wanted = new Set((correctAnswers ?? []).map((answer) => answer.trim()));
    const correct = question.options.filter((option) => wanted.has(option.trim()));
    return { ...rest, questionType: "multiple", correctAnswer: correct[0] ?? correctAnswer ?? "", correctAnswers: correct };
  }
  return { ...rest, correctAnswer: correctAnswer ?? "" };
}

function answerKeyRetryDirective(problems: AnswerKeyProblem[]): string {
  return `## Answer key retry — your previous answer key did not match the options

${problems.map((problem) => `- ${problem.text}`).join("\n")}

Every correctAnswer, and every entry in correctAnswers, must be copied verbatim from that question's options. If you rewrite an option that is correct, write the new text in correctAnswers too.`;
}

const courseCopyLocalizationResponseCodec = z.object({
  title: z.string().min(1).optional(),
  description: z.string().optional(),
}).refine((value) => Boolean(value.title || value.description), {
  message: "At least one localized field is required.",
});

const sectionLocalizationResponseCodec = z.object({
  title: z.string().min(1).optional(),
  bodyMarkdown: z.string().optional(),
}).refine((value) => Boolean(value.title || value.bodyMarkdown), {
  message: "At least one localized field is required.",
});

const assessmentBlueprintResponseCodec = z.object({
  learningObjectives: z.array(z.string().min(1)).min(1),
  keyTopics: z.array(z.string().min(1)).min(1),
  complexityBudget: z.object({
    actors: z.number().int().nonnegative(),
    concepts: z.number().int().nonnegative(),
    tradeoffs: z.number().int().nonnegative(),
  }),
  mcqProfile: z.object({
    suggestedCount: z.number().int().min(1),
    topicDistribution: z.record(z.string(), z.number().min(0).max(1)),
  }),
  notes: z.string().default(""),
});

const moduleRubricResponseCodec = z.object({
  criteria: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string().min(1),
        description: z.string().min(1),
        // #527 (security/integritet): lås generert maxScore til 4 så den matcher assessor-kontrakten
        // (rubric_scores 0..4 per kriterium). Tidligere 1..10 lot LLM-en styre nevneren i scoringen.
        maxScore: z.literal(4),
        candidateVisible: z.boolean().default(true),
      }),
    )
    .min(3)
    .max(6),
  generatedFromTask: z.boolean().default(true),
  assessorNotes: z.string().default(""),
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const LOCALE_DISPLAY: Record<GenerationLocale, string> = {
  "en-GB": "British English",
  nb: "Norwegian Bokmål",
  nn: "Norwegian Nynorsk",
};

// Strong language directive injected into every prompt that takes a locale. The LLM otherwise
// tends to mirror the source material's language, so the bare "Language: X" hint is not enough.
// See #444 — MCQ generated in English when source material was English even though locale=nb.
function buildLanguageEnforcementDirective(locale: GenerationLocale): string {
  const display = LOCALE_DISPLAY[locale];
  return `## CRITICAL LANGUAGE RULE — read before authoring anything

Every visible string in your response (task text, stems, options, rationales, labels, descriptions, notes) MUST be written in ${display}. This rule overrides any tendency to mirror the source material's language.

If the source material is in a different language than ${display}, translate the relevant concepts into ${display} rather than echoing the source language. Do not produce output in any language other than ${display} under any circumstance.`;
}

// Function-word lists used by detectDominantLanguage (#444). These are deliberately small and
// high-frequency so even a 50–100 word output has multiple hits. nb and nn share most common
// words, so the heuristic only distinguishes English vs Norwegian — not nb vs nn — which is
// sufficient for the failure mode we protect against (LLM outputs English when nb/nn was asked).
const ENGLISH_FUNCTION_WORDS = new Set([
  "the", "and", "of", "to", "in", "is", "for", "with", "on", "that",
  "this", "by", "as", "be", "it", "are", "from", "or", "an", "at",
]);

const NORWEGIAN_FUNCTION_WORDS = new Set([
  "og", "å", "som", "er", "ikke", "ikkje", "for", "på", "av", "med",
  "det", "en", "ei", "et", "til", "i", "ved", "om", "kan", "skal",
]);

export type DominantLanguage = "english" | "norwegian" | "indeterminate";

export function detectDominantLanguage(text: string): DominantLanguage {
  if (!text || text.length < 50) return "indeterminate";
  const tokens = text.toLowerCase().match(/[a-zæøå]+/g) ?? [];
  if (tokens.length < 20) return "indeterminate";

  let english = 0;
  let norwegian = 0;
  for (const token of tokens) {
    if (ENGLISH_FUNCTION_WORDS.has(token)) english++;
    if (NORWEGIAN_FUNCTION_WORDS.has(token)) norwegian++;
  }

  // Require at least 3 hits and a 2x lead to declare a winner. Norwegian wins ties because
  // a handful of words ("for", "i") overlap with English and would otherwise tip toward English.
  if (Math.max(english, norwegian) < 3) return "indeterminate";
  if (english >= norwegian * 2 && english >= 3) return "english";
  if (norwegian >= english * 2 && norwegian >= 3) return "norwegian";
  return "indeterminate";
}

export function isLikelyWrongLocale(text: string, expectedLocale: GenerationLocale): boolean {
  const detected = detectDominantLanguage(text);
  if (detected === "indeterminate") return false;
  if (expectedLocale === "en-GB") return detected === "norwegian";
  return detected === "english";
}

const DISTRACTOR_GUIDELINES: Record<CertificationLevel, string> = {
  basic:
    "ALL options must be thematically plausible and relevant to the domain. A candidate with partial knowledge must pause before rejecting any option. Do not write throwaway distractors that are obviously wrong by category, length, or absurdity.",
  intermediate:
    "ALL options must be plausible to a partially informed candidate. Every incorrect option must reflect a realistic misconception, wrong priority, or near-correct principle. It must be defensible if one condition in the stem were changed. Eliminate any option a candidate could reject without domain reasoning.",
  advanced:
    "ALL options must be substantively plausible. Every distractor must represent a genuine expert-level confusion, subtle definitional error, or claim that is correct in a nearby but different context. The correct answer must not be identifiable by style, length, specificity, or qualifier patterns. A well-prepared candidate must reason carefully about each option.",
};

/**
 * #1049: KVALITATIV veiledning per nivå. Ingen tall.
 *
 * ⚠️ Tallene sto her OG i tabellen under, og begge ble sendt til modellen i samme prompt — prosaen
 * først, de strukturerte grensene rett etter. Samme sannhet to steder, i to formater, fra to
 * kilder som kan gli fra hverandre. Det er klassen som har truffet oss sju ganger.
 *
 * Verre: en forfatter som overstyrer omfanget ville fått prosaen til å motsi sin egen innstilling,
 * og vi ville ikke visst hvilken modellen fulgte.
 */
const MODULE_DRAFT_LEVEL_GUIDELINES: Record<CertificationLevel, string> = {
  basic:
    "Keep the task approachable. Use plain language, a single clear situation when a scenario is needed, and avoid layered tensions or multiple competing sub-problems.",
  intermediate:
    "Aim for moderate complexity. The task may include one realistic tension or trade-off, but it must still be easy to parse on first read.",
  advanced:
    "Use a more demanding but still readable task. It may involve ambiguity, competing considerations, or nuanced application, but avoid unnecessary complication for its own sake.",
};

/**
 * #1049: KOMPLEKSITET — hvor sammensatt oppgaven kan være. Dette hører til sertifiseringsnivået.
 */
export const LEVEL_COMPLEXITY: Record<
  CertificationLevel,
  { actorsMax: number; conceptsMax: number; tradeoffsMax: number }
> = {
  basic:        { actorsMax: 1, conceptsMax: 2, tradeoffsMax: 0 },
  intermediate: { actorsMax: 2, conceptsMax: 3, tradeoffsMax: 1 },
  advanced:     { actorsMax: 3, conceptsMax: 4, tradeoffsMax: 2 },
};

/**
 * #1049: OMFANG — hvor mye tekst og tid svaret bør ta. Dette hører IKKE til nivået.
 *
 * ⚠️ Produkteier 2026-09-06: «Det er ikke slik at det å skrive langt er vanskeligere enn å være
 * kort.» Å svare kort og presist på et sammensatt spørsmål er ofte vanskeligere enn å skrive langt.
 * Ved å ha omfanget i nivåtabellen kodet vi inn det motsatte, og hver genererte oppgave arvet det.
 *
 * Verdiene er UENDRET fra da de lå sammen med kompleksiteten, så ingen eksisterende oppgave endrer
 * seg av delingen alene. De er nå standarden en forfatter kan overstyre — ikke en påstand om at
 * nivået bestemmer lengden.
 */
export const LEVEL_SCOPE: Record<
  CertificationLevel,
  { minWords: number; maxWords: number; timeBudgetMinutes: number }
> = {
  basic:        { minWords: 100, maxWords: 200, timeBudgetMinutes: 10 },
  intermediate: { minWords: 250, maxWords: 450, timeBudgetMinutes: 20 },
  advanced:     { minWords: 400, maxWords: 700, timeBudgetMinutes: 30 },
};

/** Kompleksitet og omfang samlet, for de tre stedene som trenger begge. */
/**
 * #1049: forfatterens omfang, med nivåets verdi som standard.
 *
 * ⚠️ Kompleksiteten kan IKKE overstyres. Den følger sertifiseringsnivået, og det er hele poenget
 * med å skille de to: nivået sier hvor sammensatt oppgaven kan være, omfanget hvor mye som skal
 * skrives. Å la forfatteren flytte kompleksiteten ville gjort nivået meningsløst.
 *
 * Delvis overstyring godtas — setter forfatteren bare et minimum, arver maksimum fra nivået.
 * Et ugyldig par (min over maks) ignoreres i sin helhet framfor å produsere en umulig instruks.
 */
export type ScopeOverride = { minWords?: number | null; maxWords?: number | null };

export function budgetFor(level: CertificationLevel, override?: ScopeOverride | null) {
  const standard = LEVEL_SCOPE[level];
  const minWords = typeof override?.minWords === "number" ? override.minWords : standard.minWords;
  const maxWords = typeof override?.maxWords === "number" ? override.maxWords : standard.maxWords;
  const gyldig = minWords > 0 && maxWords >= minWords;
  return {
    ...LEVEL_COMPLEXITY[level],
    ...standard,
    ...(gyldig ? { minWords, maxWords } : {}),
  };
}

const MCQ_LEVEL_GUIDELINES: Record<CertificationLevel, string> = {
  basic:
    "Questions should test core recognition and basic understanding. Keep stems direct, avoid trick wording, and prefer distractors that are related but still clearly distinguishable to a prepared beginner.",
  intermediate:
    "Questions should test applied understanding. Use plausible distractors, but keep the stem readable and avoid stacking too many conditions into a single item.",
  advanced:
    "Questions should test nuanced understanding and discrimination. The correct answer must not stand out stylistically, and at least one distractor should be close enough that the candidate must reason carefully before choosing.",
};

const GENERATION_MODE_GUIDELINES: Record<GenerationMode, { moduleDraft: string; mcq: string }> = {
  ordinary: {
    moduleDraft:
      "Prefer a strong first-pass draft: keep the scenario realistic and self-contained, but avoid over-elaborating the situation or adding unnecessary sub-questions.",
    mcq:
      "Prefer a balanced first-pass question set: keep stems concise, ensure the level is appropriate, and avoid adding extra complexity unless it clearly improves assessment quality.",
  },
  thorough: {
    moduleDraft:
      "Take a more thorough authoring pass: improve clarity, realism and polish, but do not make the task harder just because this is a deeper pass. Use the chosen certification level to decide difficulty.",
    mcq:
      "Take a more thorough authoring pass: make stems precise, ensure distractors are substantively plausible, and improve coverage and rationale quality without automatically increasing difficulty beyond the chosen certification level.",
  },
};

// v1.2.8: scenario decision can be author-locked. "auto" preserves the legacy LLM-decides
// flow; "include" requires a scenario; "exclude" forbids one.
//
// ⚠️ Kommentaren ba tidligere om å holde denne «semantisk på linje» med en klientside-prompt i
// admin-content-external-llm.js. Den fila og hele den veien er fjernet 2026-09-06 — ekstern LLM
// går gjennom Skill-en. Kravet om å holde to prompter i takt gjelder ikke lenger, og en kommentar
// som ber om det ville sendt neste leser på leting etter en fil som ikke finnes.
function renderScenarioDirective(scenarioMode: ScenarioMode): string {
  if (scenarioMode === "include") {
    return `## Scenario (required)

The author has decided this module MUST include a scenario. Produce one.

A scenario is a short, realistic situation (4-8 sentences) that grounds the task in a concrete context.

- Place it at the very top of taskText, clearly labelled "Scenario:" followed by a blank line
- Keep it realistic, concise (4-8 sentences), and grounded in the facts from the source material without referring to that material
- The task instruction below the scenario must direct the candidate to use the scenario as the basis for their response`;
  }
  if (scenarioMode === "exclude") {
    return `## Scenario (forbidden)

The author has decided this module must NOT include a scenario.

- Do NOT include a scenario, situation, case description, or roleplay framing in taskText
- Do NOT start taskText with "Scenario:" or any similar narrative opener
- Write taskText as a direct task or question to the candidate, grounded in the relevant facts and concepts from the source material but without a constructed situation
- Keep the task clear and concrete; if context is needed to make the task self-contained, integrate it as a single short statement rather than as a multi-sentence scenario`;
  }
  return `## Scenario decision

A scenario is a short, realistic situation (4-8 sentences) that grounds the task in a concrete context.

Include a scenario in taskText when:
- The module assesses situational analysis, ethical reasoning, professional judgement, or practical application of concepts
- A concrete situation would let candidates demonstrate understanding beyond pure recall

Do NOT include a scenario when:
- The task is primarily factual recall or text summarisation
- A scenario would feel artificial or forced given the content

If including a scenario:
- Place it at the very top of taskText, clearly labelled "Scenario:" followed by a blank line
- Keep it realistic, concise (4-8 sentences), and grounded in the facts from the source material without referring to that material
- The task instruction below the scenario must direct the candidate to use the scenario as the basis for their response`;
}

function localizeForPrompt(value: LocalizedText | undefined, locale: GenerationLocale): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value[locale] ?? value.nb ?? value["en-GB"] ?? value.nn ?? Object.values(value)[0] ?? "";
}

function buildIndexedMcqPreview(questions: RevisableMcqQuestion[], locale: GenerationLocale): string {
  return questions
    .map((question, questionIndex) => {
      const optionLines = (question.options ?? [])
        .map((option, optionIndex) => `${String.fromCharCode(65 + optionIndex)}. ${localizeForPrompt(option, locale)}`)
        .join("\n");

      return [
        `Question ${questionIndex + 1}`,
        `Stem: ${localizeForPrompt(question.stem, locale)}`,
        "Options:",
        optionLines,
        question.questionType === "multiple"
          ? `Type: multiple (select all that apply)\nCorrect answers: ${(question.correctAnswers ?? []).map((answer) => localizeForPrompt(answer, locale)).join(" | ")}`
          : question.questionType === "order"
            ? "Type: order (put in the right order) — the options above ARE the correct order"
            : question.questionType === "fill"
              ? "Type: fill (fill in the missing word) — the stem has one blank (___); the options above ARE the accepted answers"
              : `Correct answer: ${localizeForPrompt(question.correctAnswer, locale)}`,
        `Rationale: ${localizeForPrompt(question.rationale, locale)}`,
      ].join("\n");
    })
    .join("\n\n");
}

function normalizeGeneratedMcqQuestions(questions: GeneratedMcqQuestion[]): string {
  return JSON.stringify(
    questions.map((question) => ({
      answerKey: mcqAnswerKeySignature(question),
      stem: question.stem.trim(),
      options: question.options.map((option) => option.trim()),
      correctAnswer: question.correctAnswer.trim(),
      rationale: question.rationale.trim(),
    })),
  );
}

// #1077: typen og hvilke plasser som er riktige. «Gjør spørsmål 3 til velg alle» endrer bare dette —
// og er en ekte endring, ikke en uendret revisjon.
function mcqAnswerKeySignature(question: GeneratedMcqQuestion): string {
  const correct = question.questionType === "multiple" ? (question.correctAnswers ?? []) : [question.correctAnswer];
  const wanted = new Set(correct.map((answer) => answer.trim()));
  const positions = question.options.map((option, index) => (wanted.has(option.trim()) ? index : -1)).filter((index) => index >= 0);
  return `${question.questionType ?? "single"}:${positions.join(",")}`;
}

function normalizeMcqTextForComparison(value: string | undefined): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function tokenizeMcqText(value: string | undefined): string[] {
  return normalizeMcqTextForComparison(value)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function calculateTokenOverlap(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  let shared = 0;
  for (const token of leftSet) {
    if (rightSet.has(token)) shared += 1;
  }
  return shared / Math.max(leftSet.size, rightSet.size, 1);
}

function countExtraTokens(base: string[], candidate: string[]): number {
  const baseSet = new Set(base);
  return candidate.filter((token) => !baseSet.has(token)).length;
}

function isTokenSubset(left: string[], right: string[]): boolean {
  const rightSet = new Set(right);
  return left.every((token) => rightSet.has(token));
}

function isSubstantivelyDifferentText(source: string | undefined, revised: string | undefined): boolean {
  const normalizedSource = normalizeMcqTextForComparison(source);
  const normalizedRevised = normalizeMcqTextForComparison(revised);
  if (!normalizedSource || !normalizedRevised) {
    return normalizedSource !== normalizedRevised;
  }
  if (normalizedSource === normalizedRevised) {
    return false;
  }

  const sourceTokens = tokenizeMcqText(normalizedSource);
  const revisedTokens = tokenizeMcqText(normalizedRevised);
  const tokenOverlap = calculateTokenOverlap(sourceTokens, revisedTokens);
  const charDelta = Math.abs(normalizedSource.length - normalizedRevised.length);
  const sourceContainsRevised = normalizedSource.includes(normalizedRevised);
  const revisedContainsSource = normalizedRevised.includes(normalizedSource);
  const sourceTokensSubsetOfRevised = isTokenSubset(sourceTokens, revisedTokens);
  const revisedTokensSubsetOfSource = isTokenSubset(revisedTokens, sourceTokens);
  const extraTokenCount = revisedContainsSource
    ? countExtraTokens(sourceTokens, revisedTokens)
    : sourceContainsRevised
      ? countExtraTokens(revisedTokens, sourceTokens)
      : Number.POSITIVE_INFINITY;

  if (
    tokenOverlap >= 0.85 &&
    (sourceContainsRevised || revisedContainsSource)
  ) {
    return false;
  }

  if ((sourceContainsRevised || revisedContainsSource) && extraTokenCount <= 2) {
    return false;
  }

  if (
    (sourceTokensSubsetOfRevised && countExtraTokens(sourceTokens, revisedTokens) <= 2) ||
    (revisedTokensSubsetOfSource && countExtraTokens(revisedTokens, sourceTokens) <= 2)
  ) {
    return false;
  }

  if (tokenOverlap >= 0.9 && charDelta <= 12) {
    return false;
  }

  return true;
}

export type McqRevisionTarget = {
  questionIndex: number;
  optionIndex: number | null;
};

export function extractMcqRevisionTargets(instruction: string): McqRevisionTarget[] {
  const normalized = String(instruction ?? "").toLowerCase();
  const targets: McqRevisionTarget[] = [];
  const seen = new Set<string>();

  const pushTarget = (questionIndex: number | null, optionIndex: number | null) => {
    if (!Number.isInteger(questionIndex) || questionIndex === null || questionIndex < 0) {
      return;
    }
    if (optionIndex === null) {
      for (const existing of targets) {
        if (existing.questionIndex === questionIndex && existing.optionIndex !== null) {
          return;
        }
      }
    }
    const key = `${questionIndex}:${optionIndex ?? "q"}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ questionIndex, optionIndex });
  };

  for (const match of normalized.matchAll(/\b(?:option|alternativ|answer)\s*([a-f])\s*(?:i|in)?\s*(?:question|q|spørsmål|sporsmal)\s*(\d+)\b/gi)) {
    const optionIndex = match[1].charCodeAt(0) - 97;
    const questionIndex = Number.parseInt(match[2] ?? "", 10) - 1;
    pushTarget(questionIndex, optionIndex);
  }

  for (const match of normalized.matchAll(/\b(\d+)\s*([a-f])\b/gi)) {
    const questionIndex = Number.parseInt(match[1] ?? "", 10) - 1;
    const optionIndex = match[2].charCodeAt(0) - 97;
    pushTarget(questionIndex, optionIndex);
  }

  for (const match of normalized.matchAll(/\b(?:question|q|spørsmål|sporsmal)\s*(\d+)\b/gi)) {
    const questionIndex = Number.parseInt(match[1] ?? "", 10) - 1;
    pushTarget(questionIndex, null);
  }

  return targets;
}

function hasTargetedMcqChange(
  sourceQuestions: GeneratedMcqQuestion[],
  revisedQuestions: GeneratedMcqQuestion[],
  target: McqRevisionTarget,
): boolean {
  const sourceQuestion = sourceQuestions[target.questionIndex];
  const revisedQuestion = revisedQuestions[target.questionIndex];
  if (!sourceQuestion || !revisedQuestion) {
    return false;
  }

  if (target.optionIndex !== null) {
    const sourceOption = sourceQuestion.options[target.optionIndex];
    const revisedOption = revisedQuestion.options[target.optionIndex];
    if (sourceOption === undefined || revisedOption === undefined) {
      return false;
    }
    // #1077 (QA 2.100.0): «gjør 1b riktig også» endrer fasiten, ikke teksten i 1b.
    return mcqAnswerKeySignature(sourceQuestion) !== mcqAnswerKeySignature(revisedQuestion)
      || isSubstantivelyDifferentText(sourceOption, revisedOption);
  }

  return (
    mcqAnswerKeySignature(sourceQuestion) !== mcqAnswerKeySignature(revisedQuestion) ||
    isSubstantivelyDifferentText(sourceQuestion.stem, revisedQuestion.stem) ||
    isSubstantivelyDifferentText(sourceQuestion.correctAnswer, revisedQuestion.correctAnswer) ||
    isSubstantivelyDifferentText(sourceQuestion.rationale, revisedQuestion.rationale) ||
    sourceQuestion.options.length !== revisedQuestion.options.length ||
    sourceQuestion.options.some((option, index) => {
      const revisedOption = revisedQuestion.options[index];
      return isSubstantivelyDifferentText(option, revisedOption);
    })
  );
}

export function hasMeaningfulMcqRevision(
  sourceQuestions: GeneratedMcqQuestion[],
  revisedQuestions: GeneratedMcqQuestion[],
  instruction: string,
): boolean {
  const sourceSignature = normalizeGeneratedMcqQuestions(sourceQuestions);
  const revisedSignature = normalizeGeneratedMcqQuestions(revisedQuestions);
  if (sourceSignature === revisedSignature) {
    return false;
  }

  const explicitTargets = extractMcqRevisionTargets(instruction);
  if (explicitTargets.length === 0) {
    return true;
  }

  return explicitTargets.every((target) => hasTargetedMcqChange(sourceQuestions, revisedQuestions, target));
}

function buildUrl(): string {
  const endpoint = (env.AZURE_OPENAI_ENDPOINT ?? "").trim().replace(/\/+$/, "");
  const deployment = env.AZURE_OPENAI_AUTHORING_DEPLOYMENT ?? env.AZURE_OPENAI_DEPLOYMENT ?? "";
  const apiVersion = env.AZURE_OPENAI_API_VERSION;
  return `${endpoint}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`;
}

// Normalizes a potentially-partial blueprint (e.g. from Zod-parsed request body where
// fields are nominally optional even with defaults) into the strict AssessmentBlueprint
// shape consumed by the generators. Returns undefined if input is undefined. See #372.
export type PartialAssessmentBlueprint = {
  learningObjectives?: string[];
  keyTopics?: string[];
  complexityBudget?: { actors?: number; concepts?: number; tradeoffs?: number };
  mcqProfile?: { suggestedCount?: number; topicDistribution?: Record<string, number> };
  notes?: string;
};
export function normalizeAssessmentBlueprint(
  raw: PartialAssessmentBlueprint | undefined,
): AssessmentBlueprint | undefined {
  if (!raw) return undefined;
  return {
    learningObjectives: raw.learningObjectives ?? [],
    keyTopics: raw.keyTopics ?? [],
    complexityBudget: {
      actors: raw.complexityBudget?.actors ?? 0,
      concepts: raw.complexityBudget?.concepts ?? 0,
      tradeoffs: raw.complexityBudget?.tradeoffs ?? 0,
    },
    mcqProfile: {
      suggestedCount: raw.mcqProfile?.suggestedCount ?? 10,
      topicDistribution: raw.mcqProfile?.topicDistribution ?? {},
    },
    notes: raw.notes ?? "",
  };
}

// Renders the optional assessment blueprint as a prompt section that downstream generators
// (scenario + MCQ) consume. Returns empty string when no blueprint is provided, so the
// generators fall back to the level-default complexity budget. See #372.
function renderBlueprintSection(blueprint: AssessmentBlueprint | undefined): string {
  if (!blueprint) return "";
  const objectives = blueprint.learningObjectives.length > 0
    ? blueprint.learningObjectives.map((o) => `- ${o}`).join("\n")
    : "- (none specified)";
  const topics = blueprint.keyTopics.length > 0
    ? blueprint.keyTopics.map((t) => `- ${t}`).join("\n")
    : "- (none specified)";
  const cb = blueprint.complexityBudget;
  return `
## Assessment blueprint (author-confirmed contract — follow strictly)

The blueprint defines the contract this task must satisfy. The MCQ for this module is generated against
the same blueprint, so consistent adherence here ensures the two formats stay calibrated.

Learning objectives to test:
${objectives}

Key topics covered by source material:
${topics}

Refined complexity targets (override defaults below if more specific):
- Actors in scenario: ${cb.actors}
- Distinct concepts to integrate: ${cb.concepts}
- Trade-offs or dilemmas: ${cb.tradeoffs}

Author notes: ${blueprint.notes || "(none)"}
`;
}

export function buildModuleDraftPrompts(input: ModuleDraftInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are a module content author for a professional certification platform. Return strict JSON only - no markdown, no commentary.";

  const userPrompt = `Generate a certification module draft using the source material below as hidden author background only.

${buildLanguageEnforcementDirective(input.locale)}

Certification level: ${input.certificationLevel}
Language: ${LOCALE_DISPLAY[input.locale]}
Generation mode: ${input.generationMode}
${renderBlueprintSection(input.blueprint)}
## Authoring constraints

- The source material is for you only. The candidate will NOT see it.
- Write taskText so it is fully self-contained and usable on its own.
- Do not mention "source material", "the text above", "the material", "the document", "the attachment", or equivalent wording.
- Do not tell the candidate to read, review, use, cite, or refer to any unseen material.
- Any facts, context, terminology, or scenario details needed by the candidate must be embedded directly in the generated task itself.
- Do not reuse a case, worked example or finished answer from the source material as the task. Use a related but different situation — other names, numbers or circumstances — so the candidate cannot answer by recalling the example (#1121).
- Use the certification level as the primary difficulty control.
- ${MODULE_DRAFT_LEVEL_GUIDELINES[input.certificationLevel]}
- ${GENERATION_MODE_GUIDELINES[input.generationMode].moduleDraft}

## Complexity budget (enforce strictly)

Respect these limits for ${input.certificationLevel} level:
- Maximum actors in scenario: ${budgetFor(input.certificationLevel, input.scope).actorsMax}
- Maximum distinct concepts required: ${budgetFor(input.certificationLevel, input.scope).conceptsMax}
- Maximum trade-offs or dilemmas: ${budgetFor(input.certificationLevel, input.scope).tradeoffsMax}
- Expected answer length: ${budgetFor(input.certificationLevel, input.scope).minWords}–${budgetFor(input.certificationLevel, input.scope).maxWords} words
- Expected completion time: ${budgetFor(input.certificationLevel, input.scope).timeBudgetMinutes} minutes

Before finalising, verify that a candidate can start a reasonable answer using only taskText and candidateTaskConstraints, plus expected prerequisite knowledge for this certification level. Do not introduce scenario elements that are not necessary to test the learning objective.

${renderScenarioDirective(input.scenarioMode ?? "auto")}

## Two separate output fields — do not mix their roles

**candidateTaskConstraints** (visible to candidate):
- 1–3 short sentences shown to the candidate alongside the task
- Clarify expected answer format, reasoning type, and scope
- Do NOT give away the answer, list expected points, or act as a scoring rubric
- Example: "Answer with a short recommendation and justify it with the most important considerations from the scenario. State your assumptions clearly. You do not need to cover every possible measure."

**assessorExpectedContent** (hidden from candidate — assessor use only):
- Concrete scoring support for the assessor
- Name the key points, trade-offs, and distinctions a strong response should cover
- May be more specific than the task itself — the candidate will NOT see this
- Include at least one note about what NOT to penalise if the task did not explicitly ask for it

## Source material (hidden author background)

${input.sourceMaterial}

## Return format

Return a single JSON object:
{
  "taskText": "full task text in ${LOCALE_DISPLAY[input.locale]}, including scenario at top if appropriate",
  "candidateTaskConstraints": "1–3 sentence visible candidate guidance in ${LOCALE_DISPLAY[input.locale]}",
  "assessorExpectedContent": "hidden assessor scoring support in ${LOCALE_DISPLAY[input.locale]}",
  "includesScenario": true or false
}`;

  return { systemPrompt, userPrompt };
}

// #1077 leveranse 1b — produkteier 2026-10-24, tredje avgjørelse: et TILFELDIG antall spørsmål, mellom
// 10 % og 50 % av settet, på tilfeldige plasser, er «velg alle», og hvert av dem har et tilfeldig antall
// riktige (fra ett til alle). Plattformen trekker planen; modellen konstruerer spørsmålene og leter i
// kilden etter fakta som bærer akkurat det antallet. Fast andel og plass ville blitt et mønster
// deltakeren lærer; «kilden avgjør» (første avgjørelse) ga null av tretti på stage.
// Ved revisjon som ber om det generelt, vurderer modellen selv hvor mange, høyst halvparten.
export type MultiplePlanEntry = { index: number; correctCount: number };

export function planMultipleQuestions(questionCount: number, optionCount: number, random: () => number = Math.random): MultiplePlanEntry[] {
  const min = Math.ceil(questionCount * 0.1);
  const max = Math.floor(questionCount * 0.5);
  if (max < 1 || max < min) return [];
  const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
  const count = between(min, max);
  const indexes = Array.from({ length: questionCount }, (_, i) => i);
  for (let i = indexes.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [indexes[i], indexes[j]] = [indexes[j]!, indexes[i]!];
  }
  return indexes
    .slice(0, count)
    .sort((a, b) => a - b)
    .map((index) => ({ index, correctCount: between(1, optionCount) }));
}

export function maxMultipleForRevision(questionCount: number): number {
  return Math.floor(questionCount / 2);
}

export function countMultipleQuestions(questions: Array<{ questionType?: string }>): number {
  return questions.filter((question) => question.questionType === "multiple").length;
}

// Reglene for hvordan et «velg alle» SKRIVES, felles for generering og revisjon.
const MULTIPLE_QUESTION_WRITING_RULES = `For a "multiple" question:
- "correctAnswers" lists every correct option verbatim. At least one option is correct; ALL options may be correct when that is genuinely so — the candidate is not told how many.
- "correctAnswer" is the first item of "correctAnswers".
- The stem must not reveal or hint at how many options are correct (no "which two", no "name the three"). The platform itself tells the candidate to select all that apply.
- Write the stem the same way whatever the number of correct options: in the plural ("Which of these …", "Hvilke av disse …", "Kva for nokre …"), never in the singular ("Which one …", "Hvilket …", "Hvilken …", "Kva for ein …") — a singular stem tells the candidate that exactly one is correct.
- Every option, correct or not, must be a single, independently true-or-false statement under the stem. No option may contain or depend on another ("all of the above", "both A and B" are forbidden).
- Correct options must not stand out from incorrect ones by length, detail or tone — the option-parity rules apply to the whole set.
- The rationale says, for each option, why it is or is not correct.
- distractorMetadata covers the incorrect options only (none when every option is correct).`;

// Leveranse 2 (produkteier 2026-10-25): høyst én «sett i riktig rekkefølge», og bare der kilden har en
// fast rekkefølge. Ingen tilfeldig plan som for «velg alle» — en rekkefølge plattformen tvinger fram, blir
// kunstig. Felles for generering og revisjon.
export const MAX_ORDER_QUESTIONS = 1;
const ORDER_QUESTION_WRITING_RULES = `For an "order" question ("put in the right order"):
- "options" lists ${ORDER_MIN_ITEMS} to ${ORDER_MAX_ITEMS} items IN THE CORRECT ORDER — that order is the answer key. The platform shuffles them for the candidate. Leave out "correctAnswers"; "correctAnswer" is the first item.
- Only where the source material states that the steps, phases or events happen in this order (a procedure, a process, a sequence in time). Never invent an order the source does not give, and never use it for items whose order is a matter of preference.
- Each item is a short step or event, distinct from the others, and none gives away its own position ("first", "finally", "step 3").
- The rationale explains the order.`;

function buildOrderQuestionSection(): string {
  return `## «Put in the right order»

You may make AT MOST ${MAX_ORDER_QUESTIONS} question "questionType": "order", in place of a question with one correct answer — never in place of a planned "multiple" question. Make one only where the source material describes steps, phases or events in a fixed, stated order; then it is a good question to include.
If the source has no such order, make none, and set the top-level field "noOrderReason" to one short sentence, in the output language, saying why (for example that the material describes principles, not a sequence).

${ORDER_QUESTION_WRITING_RULES}`;
}

// Leveranse 3b (produkteier 2026-10-31): høyst én «fyll inn ordet som mangler», og bare der kilden har et
// entydig ord — et begrep, et tall, en frist, et navn. KI skriver alle vanlige skrivemåter av det samme
// svaret som godkjente svar, aldri et annet ord med annen mening. Felles for generering og revisjon.
export const MAX_FILL_QUESTIONS = 1;
const FILL_QUESTION_WRITING_RULES = `For a "fill" question ("fill in the missing word"):
- The stem is one statement from the source material with exactly one blank written as three underscores (___) where a single key word or number stands: a defined term, a number, a deadline, a name. The candidate types what is missing; there are no options to choose from.
- Only where the source material states that word plainly, and only one word or short expression can fill the blank under the stem. Never blank out a word that a synonym or another true word could also fill, a common word ("the", "must", "not"), or a whole clause.
- "options" are the accepted answers: every common way to write that same answer — the number in words and in digits ("three", "3"), an abbreviation and the full name — 1 to ${FILL_MAX_ANSWERS} of them, none twice. Never a word with another meaning. "correctAnswer" is the first of them; leave out "correctAnswers" and "distractorMetadata".
- The platform accepts any letter case, surrounding spaces and trailing punctuation, and one wrong letter in an answer of seven letters or more; do not list such spelling variants.
- The rationale says where the source states the answer.`;

function buildFillQuestionSection(): string {
  return `## «Fill in the missing word»

You may make AT MOST ${MAX_FILL_QUESTIONS} question "questionType": "fill", in place of a question with one correct answer — never in place of a planned "multiple" question, and never as the "order" question. Make one only where the source material states a key term, number, deadline or name that only one word can be under the stem; then it is a good question to include.
If the source has no such word, make none, and set the top-level field "noFillReason" to one short sentence, in the output language, saying why (for example that the key points are judgements, not terms or figures).

${FILL_QUESTION_WRITING_RULES}`;
}

function buildGenerationQuestionTypeSection(plan: MultiplePlanEntry[], optionCount: number): string {
  if (plan.length === 0) {
    return `## Question type

Every question has exactly one correct answer — leave out "questionType" — except for the one "order" question and the one "fill" question described below, if the source has a sequence and a key word.

${buildOrderQuestionSection()}

${buildFillQuestionSection()}`;
  }
  const lines = plan.map((entry) => `- Question ${entry.index + 1}: "multiple", exactly ${entry.correctCount} of ${optionCount} options correct${entry.correctCount === optionCount ? " (every option is correct)" : ""}.`);
  return `## Question type — the platform's plan for this set

These questions (counting from 1, in the order you return them) must be "questionType": "multiple" (select all that apply), with exactly the number of correct options given:
${lines.join("\n")}

Every other question has exactly one correct answer — leave out "questionType" and "correctAnswers" — except for the one "order" question and the one "fill" question described below, if the source has a sequence and a key word.

Construct each planned question for that purpose: search the source material for facts where several statements hold for the same question — the required contents of something, the principles or conditions that all apply, the steps or roles that all belong, the consequences that all follow — and build the question so that exactly the planned number of options are statements the source supports. The incorrect options are plausible statements the source contradicts or does not support. Take each planned question from a different part of the source.

${MULTIPLE_QUESTION_WRITING_RULES}

${buildOrderQuestionSection()}

${buildFillQuestionSection()}`;
}

export function buildMcqGenerationPrompts(
  input: McqGenerationInput,
  plan: MultiplePlanEntry[] = planMultipleQuestions(input.questionCount, input.optionCount),
): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are an MCQ question author for a professional certification platform. Return strict JSON only - no markdown, no commentary.";

  // Render MCQ-specific guidance from blueprint (topic distribution constrains which key topics
  // each question targets; learning objectives steer cognitive level). Empty when no blueprint.
  let mcqBlueprintSection = "";
  if (input.blueprint) {
    const dist = Object.entries(input.blueprint.mcqProfile.topicDistribution);
    const distLines = dist.length > 0
      ? dist.map(([topic, weight]) => `- ${topic}: ~${Math.round(weight * 100)}% of questions`).join("\n")
      : "- (no topic distribution specified — distribute evenly across key topics)";
    const objectives = input.blueprint.learningObjectives.length > 0
      ? input.blueprint.learningObjectives.map((o) => `- ${o}`).join("\n")
      : "- (none specified)";
    const topics = input.blueprint.keyTopics.length > 0
      ? input.blueprint.keyTopics.map((t) => `- ${t}`).join("\n")
      : "- (none specified)";
    mcqBlueprintSection = `
## Assessment blueprint (author-confirmed contract — follow strictly)

The scenario task for this module is generated against the same blueprint. Adhere to the
contract so MCQ and scenario stay calibrated against each other.

Learning objectives the MCQ set must test:
${objectives}

Key topics from the source material:
${topics}

Target topic distribution for the ${input.questionCount} questions:
${distLines}

Author notes: ${input.blueprint.notes || "(none)"}
`;
  }

  const avoidSection = input.avoidStems && input.avoidStems.length > 0
    ? [
        "",
        "",
        "## Already in the question bank — do NOT repeat, paraphrase or trivially vary these",
        "",
        "The module already asks the following. Cover other facts, concepts, conditions or situations from the source material. A new question that tests the same point as one below is a failure even if the wording differs.",
        "",
        ...input.avoidStems.map((stem) => `- ${stem}`),
      ].join("\n")
    : "";
  const userPrompt = `Generate EXACTLY ${input.questionCount} multiple-choice questions (not fewer, not more) using the source material below as hidden author background only. The questions array in your JSON response must contain exactly ${input.questionCount} items.${mcqBlueprintSection}${avoidSection}

${buildLanguageEnforcementDirective(input.locale)}

Certification level: ${input.certificationLevel}
Language: ${LOCALE_DISPLAY[input.locale]}
Generation mode: ${input.generationMode}

## Authoring constraints

- The source material is for you only. The candidate will NOT see it.
- Each question must be self-contained and understandable without any external text.
- Do not mention "source material", "text above", "document", "attachment", or any unseen reference material.
- Do not write stems, options, or rationales that assume the candidate can inspect the hidden source material.
- If background facts are needed, incorporate them directly into the question stem.
- Set situational questions in a related but different situation than the worked examples in the source material, and write the correct option in your own words — not a sentence copied from the source. A candidate must not pass by recognising wording (#1119, #1121).

## Mandatory distractor quality — applies to every question

${DISTRACTOR_GUIDELINES[input.certificationLevel]}
${MCQ_LEVEL_GUIDELINES[input.certificationLevel]}
${GENERATION_MODE_GUIDELINES[input.generationMode].mcq}

Every option must be plausible to a partially informed candidate. Do not create throwaway distractors.

For each incorrect option, all three of the following must be true:
1. It reflects a realistic misconception, overgeneralisation, wrong priority, or nearby correct principle.
2. It would be correct or defensible if one relevant condition in the stem were different.
3. It cannot be eliminated without domain reasoning.

The correct answer must be the best answer under the exact conditions in the stem, not the only answer that sounds professional.

Reject and rewrite the question if any option is obviously wrong, irrelevant, too broad, too narrow, stylistically weaker, or categorically different from the correct answer.

## Option parity

All ${input.optionCount} options in a question must be comparable in length and level of detail. This is critical: a candidate should not be able to identify the correct answer by noticing that one option is longer, more specific, or more qualified than the others.

Rules:
- Write all options at the same level of specificity — if the correct answer contains a qualifier or clause, the distractors must too.
- If the correct answer is a short phrase, keep all options short. If it is a full sentence, make all options full sentences of similar length.
- Never pad distractors with vague filler words just to match length; instead, write distractors that are substantively comparable but wrong.
- Review each set of ${input.optionCount} options before finalising: if any single option stands out in length or detail, rewrite it.
- The correct answer must NOT have clearly more professional wording, more specific qualifiers, or a more "textbook" tone than the distractors.

Each question must have exactly ${input.optionCount} answer options — except an "order" question, which has its items, and a "fill" question, which has its accepted answers. The correctAnswer must be one of the options verbatim.
Write all text in ${LOCALE_DISPLAY[input.locale]}.

${buildGenerationQuestionTypeSection(plan, input.optionCount)}

## Source material (hidden author background)

${input.sourceMaterial}

## Return format

Return a single JSON object. For each incorrect option, include distractorMetadata with whyTempting, whyWrongUnderStem, and wouldBeCorrectIf. Set eliminationRisk to "low" if all distractors require domain reasoning to reject, "medium" if one could be eliminated without reasoning, "high" if one or more can be eliminated by non-domain reasoning (length, category, absurdity).

{
  "questions": [
    {
      "stem": "question text",
      "options": ["option 1", "option 2", "option 3", "option 4"],
      "correctAnswer": "option 1",
      "rationale": "explanation of why the correct answer is right and why each distractor is wrong",
      "distractorMetadata": [
        {
          "option": "option 2",
          "whyTempting": "why a partially informed candidate might choose this",
          "whyWrongUnderStem": "why it is wrong given the exact conditions in the stem",
          "wouldBeCorrectIf": "which condition in the stem would need to change for this to be correct"
        }
      ],
      "eliminationRisk": "low"
    }
  ]
}${plan.length > 0
    ? `

A "multiple" question has the same fields plus "questionType": "multiple" and "correctAnswers", e.g. "questionType": "multiple", "correctAnswers": ["option 1", "option 3"], "correctAnswer": "option 1".`
    : ""}

An "order" question has "questionType": "order", "options" with the items in the correct order, "correctAnswer" equal to the first item, a "rationale", and no "correctAnswers" or "distractorMetadata", e.g. {"questionType": "order", "stem": "Put the steps in order.", "options": ["step A", "step B", "step C"], "correctAnswer": "step A", "rationale": "why this order"}.
When no question is "order", add the top-level field "noOrderReason", e.g. {"questions": [...], "noOrderReason": "The material describes principles, not a sequence of steps."}.

A "fill" question has "questionType": "fill", a "stem" with exactly one blank (___), "options" with the accepted answers, "correctAnswer" equal to the first of them, a "rationale", and no "correctAnswers" or "distractorMetadata", e.g. {"questionType": "fill", "stem": "The deadline for an appeal is ___ weeks.", "options": ["three", "3"], "correctAnswer": "three", "rationale": "where the source states it"}.
When no question is "fill", add the top-level field "noFillReason", e.g. {"questions": [...], "noFillReason": "The key points are judgements, not terms or figures."}.`;

  return { systemPrompt, userPrompt };
}

export function buildModuleDraftRevisionPrompts(input: ModuleDraftRevisionInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are a module content editor for a professional certification platform. Revise the provided draft based on the user's change request. Return strict JSON only - no markdown, no commentary.";

  const candidateConstraintsSection = input.candidateTaskConstraints
    ? `\ncandidateTaskConstraints (visible to candidate):\n${input.candidateTaskConstraints}`
    : "";

  const userPrompt = `Revise the following certification module draft based on the instruction below.

${buildLanguageEnforcementDirective(input.locale)}

Language: ${LOCALE_DISPLAY[input.locale]}

## Revision rules

- Apply the requested change directly to the draft.
- Keep taskText self-contained for candidates.
- Do not mention hidden source material or the editing process.
- Preserve the overall structure unless the instruction clearly asks for structural changes.
- If the task includes a scenario, keep it at the top of taskText labelled "Scenario:".
- candidateTaskConstraints is visible to the candidate — keep it brief (1–3 sentences) and do not turn it into an answer outline.
- assessorExpectedContent is hidden from the candidate — it is assessor-only scoring support.

## Current draft

taskText:
${input.taskText}
${candidateConstraintsSection}

assessorExpectedContent (hidden assessor notes):
${input.assessorExpectedContent}

## Revision instruction

${input.instruction}

## Return format

Return a single JSON object:
{
  "taskText": "revised task text in ${LOCALE_DISPLAY[input.locale]}",
  "candidateTaskConstraints": "revised 1–3 sentence visible candidate guidance in ${LOCALE_DISPLAY[input.locale]}",
  "assessorExpectedContent": "revised hidden assessor scoring support in ${LOCALE_DISPLAY[input.locale]}",
  "includesScenario": true or false
}`;

  return { systemPrompt, userPrompt };
}

export function buildMcqRevisionPrompts(input: McqRevisionInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const questionCount = input.questionCount ?? input.questions.length;
  const optionCount = input.optionCount ?? Math.max(...input.questions.map((question) => question.options.length));
  const serializedQuestions = JSON.stringify(input.questions, null, 2);
  const indexedQuestions = buildIndexedMcqPreview(input.questions, input.locale);
  const systemPrompt =
    "You are an MCQ content editor for a professional certification platform. Revise the provided question set based on the user's change request. Return strict JSON only - no markdown, no commentary.";

  const userPrompt = `Revise the following multiple-choice questions based on the instruction below.

${buildLanguageEnforcementDirective(input.locale)}

Language: ${LOCALE_DISPLAY[input.locale]}

## Revision rules

- Preserve the number of questions unless the instruction clearly asks for a different count.
- Preserve the number of answer options per question unless the instruction clearly asks for a different count.
- Keep each question self-contained and understandable without external context.
- The correctAnswer must match one of the options verbatim.
- Keep distractors comparable in length and level of detail to the correct answer.
- If the instruction points to a specific question or option reference such as "question 3", "Q3", "3b", "option B in question 3", or "third alternative in question 3", apply the change to that exact target.
- When the instruction asks for a local change to one option, one question, or one rationale, keep the rest of the question set unchanged unless a broader rewrite is explicitly requested.
- The revised output must contain a concrete, material change that satisfies the instruction. Do not return the original wording unchanged.
- A local revision must be substantively different, not just a cosmetic rephrasing or a minor wording tweak.

Target question count: ${questionCount}
Target option count per question: ${optionCount}

## Question types

A question either has one correct answer (no "questionType"), is "questionType": "multiple" — select all that apply, with "correctAnswers" — or is "questionType": "order" — put in the right order, with the items in "options" IN THE CORRECT ORDER — or is "questionType": "fill" — fill in the missing word: the stem has exactly one blank (___), and "options" are the accepted answers for it (spellings of the same answer, such as "three" and "3"), with "correctAnswer" equal to the first.
- Keep every question's type, keep the correct options of a "multiple" question correct, and keep the items of an "order" question in the correct order, unless the instruction asks to change them. You may reword the items of an "order" question, but never reorder them unless the instruction says the order is wrong.
- Keep a "fill" question a "fill" question with exactly one blank (___) in its stem, and its accepted answers in "options", unless the instruction asks to change it.
- Change types only when the instruction asks for it. When it names questions, change those. When it asks in general — for "select all that apply" questions (for example "make some of them select-all", "use more multiple-answer questions") or for a harder test — you may convert questions without being told which: choose yourself which and how many, from where several options can genuinely all be correct under the stem and where the set needs to be harder. Any other instruction keeps every type as it is.
- At most ${revisionMultipleCap(input.questions, questionCount)} of the ${questionCount} questions may be "multiple" in the result.
- At most ${revisionOrderCap(input.questions)} question may be "order" in the result. Convert a question to "order" only when the instruction asks for it (by name, or in general), and only where its content is a sequence the material states.
- At most ${revisionFillCap(input.questions)} question may be "fill" in the result. Convert a question to "fill" only when the instruction asks for it (by name, or in general), and only where its answer is a key term, number, deadline or name that only one word can be under the stem.

${MULTIPLE_QUESTION_WRITING_RULES}

${ORDER_QUESTION_WRITING_RULES}

${FILL_QUESTION_WRITING_RULES}

## Current questions (indexed review view)

${indexedQuestions}

## Current questions (JSON source of truth)

${serializedQuestions}

## Revision instruction

${input.instruction}

## Return format

Return a single JSON object:
{
  "questions": [
    {
      "stem": "question text",
      "options": ["option 1", "option 2", "option 3"],
      "correctAnswer": "option 1",
      "rationale": "why the correct answer is right, and why the most tempting wrong option is wrong"
    },
    {
      "questionType": "multiple",
      "stem": "question text",
      "options": ["option 1", "option 2", "option 3"],
      "correctAnswer": "option 1",
      "correctAnswers": ["option 1", "option 3"],
      "rationale": "for each option, why it is or is not correct"
    },
    {
      "questionType": "order",
      "stem": "question text",
      "options": ["first step", "second step", "third step"],
      "correctAnswer": "first step",
      "rationale": "why this is the order"
    },
    {
      "questionType": "fill",
      "stem": "a statement with one ___ in it",
      "options": ["accepted answer", "another spelling of it"],
      "correctAnswer": "accepted answer",
      "rationale": "where the source states it"
    }
  ]
}`;

  return { systemPrompt, userPrompt };
}

// #1077: høyst halvparten (produkteier) — men et sett forfatteren selv har gjort til mer enn det,
// skal ikke tvinges ned av en revisjon som ikke handlet om typene.
export function revisionMultipleCap(questions: Array<{ questionType?: string }>, questionCount: number): number {
  return Math.max(maxMultipleForRevision(questionCount), countMultipleQuestions(questions));
}

/** Leveranse 2: høyst én «sett i riktig rekkefølge» — eller så mange forfatteren alt hadde. */
export function revisionOrderCap(questions: Array<{ questionType?: string }>): number {
  return Math.max(MAX_ORDER_QUESTIONS, questions.filter((question) => question.questionType === "order").length);
}

/** Leveranse 3b: høyst én «fyll inn» — eller så mange forfatteren alt hadde. */
export function revisionFillCap(questions: Array<{ questionType?: string }>): number {
  return Math.max(MAX_FILL_QUESTIONS, questions.filter((question) => question.questionType === "fill").length);
}

export function buildModuleDraftLocalizationPrompts(input: ModuleDraftLocalizationInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are a professional translator for a certification platform. Translate the provided module draft faithfully and return strict JSON only - no markdown, no commentary.";

  const titleSection = input.title
    ? `\ntitle:\n${input.title}\n`
    : "";

  const candidateConstraintsSection = input.candidateTaskConstraints
    ? `\ncandidateTaskConstraints (visible to candidate):\n${input.candidateTaskConstraints}\n`
    : "";

  const titleReturnField = input.title
    ? `\n  "title": "translated title in ${LOCALE_DISPLAY[input.targetLocale]}",`
    : "";

  // #1124 del 2: eksempelsvaret vises deltakeren etter vurderingen — oversettes bare når det finnes.
  const modelAnswerSection = input.modelAnswer
    ? `\nmodelAnswer (a strong example answer, shown to the candidate after assessment):\n${input.modelAnswer}\n`
    : "";
  const modelAnswerRule = input.modelAnswer
    ? "\n- modelAnswer is a complete example answer — translate it in full, keep its structure (headings, lists, line breaks) and every fact in it."
    : "";
  const modelAnswerReturnField = input.modelAnswer
    ? `\n  "modelAnswer": "translated example answer in ${LOCALE_DISPLAY[input.targetLocale]}",`
    : "";

  const userPrompt = `Translate the following certification module draft from ${LOCALE_DISPLAY[input.sourceLocale]} to ${LOCALE_DISPLAY[input.targetLocale]}.

${buildLanguageEnforcementDirective(input.targetLocale)}

## Translation rules

- Preserve meaning, structure, tone and difficulty.
- Keep taskText fully self-contained for candidates.
- If taskText starts with "Scenario:", preserve that label in the target language.
- candidateTaskConstraints is visible to the candidate — translate faithfully and keep it brief (1–3 sentences).
- assessorExpectedContent is hidden assessor-only content — translate faithfully and preserve all scoring details.${modelAnswerRule}
- Do not add or remove assessment requirements.
- Do not summarise.

## Source draft
${titleSection}
taskText:
${input.taskText}
${candidateConstraintsSection}
assessorExpectedContent (hidden assessor notes):
${input.assessorExpectedContent}
${modelAnswerSection}
## Return format

Return a single JSON object:
{${titleReturnField}
  "taskText": "translated task text in ${LOCALE_DISPLAY[input.targetLocale]}",
  "candidateTaskConstraints": "translated 1–3 sentence visible candidate guidance in ${LOCALE_DISPLAY[input.targetLocale]}",
  "assessorExpectedContent": "translated hidden assessor scoring support in ${LOCALE_DISPLAY[input.targetLocale]}",${modelAnswerReturnField}
  "includesScenario": true or false
}`;

  return { systemPrompt, userPrompt };
}

export function buildRubricLocalizationPrompts(input: RubricLocalizationInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are a professional translator for a certification platform. Translate the provided assessment criteria faithfully and return strict JSON only - no markdown, no commentary.";

  const userPrompt = `Translate the following assessment criteria from ${LOCALE_DISPLAY[input.sourceLocale]} to ${LOCALE_DISPLAY[input.targetLocale]}.

${buildLanguageEnforcementDirective(input.targetLocale)}

## Translation rules

- Translate "label" and "description" only. Keep every "id" exactly as it is.
- Return every criterion, with the same fields it has in the source.
- A description may state a scale ("0–4") and what each step earns ("0 = …; 2 = …; 4 = …"). Keep the scale, every step number and the mark after it ("=", ":" or ")") exactly as in the source, in the same order. Translate only the words.
- Do not add, merge, remove or reorder steps, and do not make a step stricter or more lenient.

## Source criteria

${JSON.stringify(input.criteria, null, 2)}

## Return format

Return a single JSON object:
{
  "criteria": [
    { "id": "same id as the source", "label": "translated label", "description": "translated description" }
  ]
}`;

  return { systemPrompt, userPrompt };
}

export function buildMcqLocalizationPrompts(input: McqLocalizationInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are a professional translator for a certification platform. Translate the provided MCQ set faithfully and return strict JSON only - no markdown, no commentary.";

  const serializedQuestions = JSON.stringify(input.questions, null, 2);
  // #1077 leveranse 3: en «fyll inn» har én lukke i stammen, og alternativene er de godkjente svarene.
  const hasBlank = input.questions.some((question) => (question.stem.match(FILL_BLANK_RE) ?? []).length > 0);
  const blankRule = hasBlank
    ? "\n- A stem with a blank (___) is a fill-in question: keep exactly one blank (___) in the translated stem, where the missing word belongs in the target language. Its options are the accepted answers for the blank — translate each so it fits the blank; keep numbers and symbols as they are."
    : "";
  const userPrompt = `Translate the following multiple-choice questions from ${LOCALE_DISPLAY[input.sourceLocale]} to ${LOCALE_DISPLAY[input.targetLocale]}.

${buildLanguageEnforcementDirective(input.targetLocale)}

## Translation rules

- Preserve meaning, difficulty, structure and question count.
- Preserve the number of answer options for each question.
- Keep each question self-contained.
- correctAnswer must match one of the translated options verbatim.
- Translate rationale as well.
- Do not add or remove questions or options.${blankRule}

## Source questions

${serializedQuestions}

## Return format

Return a single JSON object:
{
  "questions": [
    {
      "stem": "translated question text",
      "options": ["translated option 1", "translated option 2"],
      "correctAnswer": "one of the translated options verbatim",
      "rationale": "translated rationale"
    }
  ]
}`;

  return { systemPrompt, userPrompt };
}

export function buildCourseCopyLocalizationPrompts(input: CourseCopyLocalizationInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are a professional translator for a certification platform. Translate the provided course metadata faithfully and return strict JSON only - no markdown, no commentary.";

  const titleSection = typeof input.title === "string" && input.title.trim().length > 0
    ? `\ntitle:\n${input.title.trim()}\n`
    : "";

  const descriptionSection = typeof input.description === "string" && input.description.trim().length > 0
    ? `\ndescription:\n${input.description.trim()}\n`
    : "";

  const returnFields: string[] = [];
  if (titleSection) {
    returnFields.push(`  "title": "translated title in ${LOCALE_DISPLAY[input.targetLocale]}"`);
  }
  if (descriptionSection) {
    returnFields.push(`  "description": "translated description in ${LOCALE_DISPLAY[input.targetLocale]}"`);
  }

  const userPrompt = `Translate the following course metadata from ${LOCALE_DISPLAY[input.sourceLocale]} to ${LOCALE_DISPLAY[input.targetLocale]}.

${buildLanguageEnforcementDirective(input.targetLocale)}

## Translation rules

- Preserve meaning, tone and intended audience.
- Keep the course title concise and natural in the target language.
- Keep the description faithful; do not add marketing copy or extra detail.
- If a phrase should stay unchanged across languages, keep it unchanged.
- Do not add or remove fields.

## Source metadata
${titleSection}
${descriptionSection}
## Return format

Return a single JSON object:
{
${returnFields.join(",\n")}
}`;

  return { systemPrompt, userPrompt };
}

export function buildModuleRubricPrompts(input: ModuleRubricInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are an assessment design specialist. Derive a module-specific scoring rubric from the assignment text and assessor expectations. Return strict JSON only - no markdown, no commentary. Criteria must be specific to THIS task, not generic placeholders like 'quality and depth' or 'clarity'.";

  const constraintsSection = input.candidateTaskConstraints
    ? `## Visible constraints / instructions to the candidate\n\n${input.candidateTaskConstraints}\n\n`
    : "";

  const blueprintSection = input.blueprint
    ? `## Assessment blueprint (use to align criteria with learning objectives)\n\nLearning objectives:\n${input.blueprint.learningObjectives.map((o) => `- ${o}`).join("\n")}\n\nKey topics:\n${input.blueprint.keyTopics.map((t) => `- ${t}`).join("\n")}\n\nAuthor notes: ${input.blueprint.notes || "(none)"}\n\n`
    : "";

  const userPrompt = `Design a scoring rubric tailored to this specific module. The rubric must reflect what THIS assignment actually requires — not generic essay criteria.

${buildLanguageEnforcementDirective(input.locale)}

Language for labels and descriptions: ${LOCALE_DISPLAY[input.locale]}
Certification level: ${input.certificationLevel}

## Task text (what the candidate sees and must respond to)

${input.taskText}

${constraintsSection}## Assessor expectations (hidden — describes what a strong response covers)

${input.assessorExpectedContent}

${blueprintSection}## Authoring rules

- Produce 3-6 criteria. Each must name a specific dimension the task actually tests (e.g. "Trade-off between privacy and audit obligation", not "Quality of reasoning").
- Each \`description\` must reference concrete content from the task or assessor expectations so a human assessor can apply it without guessing.
- Each \`description\` describes the scale step by step, at least the lowest, the middle and the highest score, each as something an assessor can observe in an answer: "0 = …; 2 = …; 4 = …". One line for the whole scale is not enough (#1122).
- Each criterion assesses something the task text explicitly asks the candidate to do. A candidate who answers what was asked must not lose points for something the task did not ask for.
- \`maxScore\` per criterion must be exactly 4, matching the assessor scale (0-4 per criterion). Produce 3-6 criteria.
- \`id\` is short snake_case (e.g. "scenario_application", "priority_reasoning"). Stable across runs.
- \`candidateVisible: true\` means the criterion text is appropriate to show the candidate before they submit. Set false only for criteria that would leak the expected answer.
- \`assessorNotes\` is a short paragraph with one or two judgement calls the assessor should make consistently across submissions (e.g. don't penalise for missing X unless the task asked for it). Keep it under 60 words.
- \`generatedFromTask\` must be true.

## Return format

Return a single JSON object:
{
  "criteria": [
    {
      "id": "snake_case_id",
      "label": "Short label in ${LOCALE_DISPLAY[input.locale]}",
      "description": "What the assessor checks for, grounded in the task, then each step: 0 = …; 2 = …; 4 = ….",
      "maxScore": 4,
      "candidateVisible": boolean
    }
  ],
  "generatedFromTask": true,
  "assessorNotes": "Short calibration note for assessors."
}`;

  return { systemPrompt, userPrompt };
}

export function buildBlueprintPrompts(input: BlueprintInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are a certification content architect. Analyse the provided source material and return a structured assessment blueprint as strict JSON only - no markdown, no commentary.";

  const budget = budgetFor(input.certificationLevel, input.scope);

  const userPrompt = `Analyse the source material below and produce an assessment blueprint for a ${input.certificationLevel}-level certification module.

${buildLanguageEnforcementDirective(input.locale)}

Language for labels: ${LOCALE_DISPLAY[input.locale]}

## Complexity limits for ${input.certificationLevel} level

- Maximum actors in scenario: ${budget.actorsMax}
- Maximum distinct concepts required: ${budget.conceptsMax}
- Maximum trade-offs or dilemmas: ${budget.tradeoffsMax}
- Expected answer length: ${budget.minWords}–${budget.maxWords} words
- Expected completion time: ${budget.timeBudgetMinutes} minutes

## Source material (hidden author background)

${input.sourceMaterial}

## Return format

Return a single JSON object:
{
  "learningObjectives": ["1-4 specific, measurable learning objectives the assessment should test"],
  "keyTopics": ["3-8 key topics or concepts covered by the source material"],
  "complexityBudget": {
    "actors": number — recommended actor count for scenario (≤ ${budget.actorsMax}),
    "concepts": number — recommended distinct concepts to test (≤ ${budget.conceptsMax}),
    "tradeoffs": number — recommended trade-offs or dilemmas (≤ ${budget.tradeoffsMax})
  },
  "mcqProfile": {
    "suggestedCount": number — recommended number of MCQ questions (5-15),
    "topicDistribution": { "topic": fractional weight, ... } — keys are topic labels, values sum to 1.0
  },
  "notes": "brief author notes on how to use this material for assessment, potential pitfalls, or caveats"
}`;

  return { systemPrompt, userPrompt };
}

// #479/#603: Azure OpenAI 429/5xx retry now lives in the shared `azureOpenAiRetry` module so the
// assessment client uses the identical policy. Re-exported here for back-compat with existing tests.
export { parseRetryAfterMs, computeLlmBackoffMs } from "../llm/azureOpenAiRetry.js";

async function callLlm(systemPrompt: string, userPrompt: string, maxTokens = 4000): Promise<unknown> {
  if (env.LLM_MODE !== "azure_openai") {
    throw new Error("LLM content generation requires LLM_MODE=azure_openai.");
  }

  const url = buildUrl();
  // Resolve token parameter: authoring-specific setting overrides the shared setting.
  // Use max_tokens by default (chat completion models); set AZURE_OPENAI_AUTHORING_TOKEN_LIMIT_PARAMETER
  // to max_completion_tokens when the authoring deployment is a reasoning model (o3/o4-series).
  const tokenLimitPref =
    env.AZURE_OPENAI_AUTHORING_TOKEN_LIMIT_PARAMETER ?? env.AZURE_OPENAI_TOKEN_LIMIT_PARAMETER;
  const tokenParam = tokenLimitPref === "max_completion_tokens" ? "max_completion_tokens" : "max_tokens";
  const body = {
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: env.AZURE_OPENAI_AUTHORING_TEMPERATURE ?? 0.4,
    [tokenParam]: maxTokens,
  };

  const response = await fetchAzureOpenAiWithRetry(
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": env.AZURE_OPENAI_API_KEY ?? "",
      },
      body: JSON.stringify(body),
    },
    {
      onRetry: ({ status, waitMs, attempt, maxAttempts }) =>
        console.warn(
          `[#479] Azure OpenAI ${status} — retrying in ${waitMs}ms (attempt ${attempt}/${maxAttempts}).`,
        ),
    },
  );

  if (!response || !response.ok) {
    const status = response?.status ?? 0;
    const text = response ? await response.text().catch(() => "") : "";
    throw new Error(`Azure OpenAI generation failed (${status}): ${text.slice(0, 200)}`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  };
  const choice = payload.choices?.[0];
  if (choice?.finish_reason === "length") {
    throw new Error(
      `LLM output truncated (finish_reason=length, tokenParam=${tokenParam}, maxTokens=${maxTokens}). ` +
        `Increase AZURE_OPENAI_MAX_TOKENS or reduce the request size.`,
    );
  }
  const content = choice?.message?.content ?? "";
  const unfenced = content
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(unfenced);
  } catch {
    throw new Error(`LLM returned non-JSON content: ${unfenced.slice(0, 200)}`);
  }
}

// ---------------------------------------------------------------------------
// Module draft generation (#245)
// ---------------------------------------------------------------------------

export async function generateModuleDraft(input: ModuleDraftInput): Promise<ModuleDraftResult> {
  const { systemPrompt, userPrompt } = buildModuleDraftPrompts(input);

  const attempt = async (extraDirective: string | null): Promise<ModuleDraftResult> => {
    const promptToUse = extraDirective ? `${userPrompt}\n\n${extraDirective}` : userPrompt;
    const raw = await callLlm(systemPrompt, promptToUse);
    const parsed = moduleDraftResponseCodec.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Module draft LLM response failed validation: ${JSON.stringify(parsed.error.issues)}`);
    }
    return parsed.data;
  };

  const first = await attempt(null);
  const sampleText = `${first.taskText}\n${first.assessorExpectedContent}`;
  if (!isLikelyWrongLocale(sampleText, input.locale)) {
    return first;
  }
  console.warn(
    `[#444] generateModuleDraft language mismatch: expected ${input.locale}, detected ${detectDominantLanguage(sampleText)}. Retrying with stronger directive.`,
  );
  const retryDirective = `## Language retry — your previous attempt was in the wrong language.\n\nYour previous response used the wrong language. Re-do the entire response with every visible string in ${LOCALE_DISPLAY[input.locale]}. The source material's language is irrelevant — output language is determined ONLY by this directive.`;
  const second = await attempt(retryDirective);
  const secondSample = `${second.taskText}\n${second.assessorExpectedContent}`;
  if (isLikelyWrongLocale(secondSample, input.locale)) {
    console.warn(
      `[#444] generateModuleDraft language retry also produced wrong language (expected ${input.locale}). Returning result anyway — operator must verify.`,
    );
  }
  return second;
}

// ---------------------------------------------------------------------------
// MCQ generation (#246)
// ---------------------------------------------------------------------------

// #551: deterministic guard against the "correct answer is almost always the longest" length cue.
// The generation prompt already mandates option parity, but the LLM doesn't always comply — this
// flags sets where the correct option is the longest in a high proportion of questions so the
// author is prompted to review/regenerate. Exported for unit testing.
export function detectCorrectAnswerLengthBias(
  questions: Array<{ options: string[]; correctAnswer: string }>,
  { minQuestions = 3, ratioThreshold = 0.7 }: { minQuestions?: number; ratioThreshold?: number } = {},
): { biased: boolean; longestCorrectRatio: number; consideredCount: number } {
  const considered = questions.filter(
    (q) => Array.isArray(q.options) && q.options.length >= 2 && typeof q.correctAnswer === "string",
  );
  if (considered.length < minQuestions) {
    return { biased: false, longestCorrectRatio: 0, consideredCount: considered.length };
  }
  let longestCorrect = 0;
  for (const q of considered) {
    const correct = q.correctAnswer.trim();
    const correctLen = correct.length;
    const distractorLengths = q.options
      .map((o) => o.trim())
      .filter((o) => o !== correct)
      .map((o) => o.length);
    const maxDistractor = distractorLengths.length > 0 ? Math.max(...distractorLengths) : 0;
    if (correctLen > maxDistractor) longestCorrect++;
  }
  const longestCorrectRatio = longestCorrect / considered.length;
  return {
    biased: longestCorrectRatio >= ratioThreshold,
    longestCorrectRatio,
    consideredCount: considered.length,
  };
}

function appendLengthBiasWarning(result: McqGenerationResult): McqGenerationResult {
  // #1077: lengdesignalet gjelder «det ene riktige mot de gale». I et «velg alle» er det ikke ett, og i
  // «sett i rekkefølge» og «fyll inn» er alternativene ikke gale svar (elementene, de godkjente svarene).
  const { biased, longestCorrectRatio } = detectCorrectAnswerLengthBias(result.questions.filter((q) => q.questionType === undefined));
  if (!biased) return result;
  const pct = Math.round(longestCorrectRatio * 100);
  const warning = `Length cue: the correct answer is the longest option in ${pct}% of questions — review option parity so the answer isn't guessable by length (#551).`;
  return { ...result, validationWarnings: [...(result.validationWarnings ?? []), warning] };
}

// #1077 (produkteier 2026-10-24): de planlagte spørsmålene skal være «velg alle» med nøyaktig det
// planlagte antallet riktige, og bare de. Hva som avviker, i ord modellen kan rette etter — tomt når
// settet følger planen.
export function multiplePlanProblems(questions: GeneratedMcqQuestion[], plan: MultiplePlanEntry[]): string[] {
  const wanted = new Map(plan.map((entry) => [entry.index, entry.correctCount]));
  const problems: string[] = [];
  // Leveranse 2: høyst én rekkefølge, og aldri på en planlagt «velg alle»-plass.
  const orders = questions.filter((question) => question.questionType === "order").length;
  if (orders > MAX_ORDER_QUESTIONS) problems.push(`at most ${MAX_ORDER_QUESTIONS} question may be "order", not ${orders}; make the others questions with one correct answer.`);
  // Leveranse 3b: høyst én «fyll inn», og heller ikke den på en planlagt «velg alle»-plass.
  const fills = questions.filter((question) => question.questionType === "fill").length;
  if (fills > MAX_FILL_QUESTIONS) problems.push(`at most ${MAX_FILL_QUESTIONS} question may be "fill", not ${fills}; make the others questions with one correct answer.`);
  questions.forEach((question, index) => {
    const correctCount = wanted.get(index);
    const multiple = question.questionType === "multiple";
    if (correctCount === undefined && question.questionType === "order") return;
    if (correctCount !== undefined && !multiple) {
      problems.push(`question ${index + 1} must be "multiple" with exactly ${correctCount} correct options, but has one correct answer; construct it on facts from the source where ${correctCount === 1 ? "one statement holds and the others do not" : "several statements hold"}.`);
    } else if (correctCount !== undefined && (question.correctAnswers?.length ?? 0) !== correctCount) {
      problems.push(`question ${index + 1} must have exactly ${correctCount} correct options, not ${question.correctAnswers?.length ?? 0}.`);
    } else if (correctCount === undefined && multiple) {
      problems.push(`question ${index + 1} must have exactly one correct answer, not "multiple".`);
    }
  });
  return problems;
}

// Sikkerhetsnettet etter det nye forsøket: advarsel, ikke avslag — spørsmålene kan være gode hver for
// seg, og forfatteren kan bytte type med bryteren.
function appendMultiplePlanWarning(result: McqGenerationResult, plan: MultiplePlanEntry[]): McqGenerationResult {
  const problems = multiplePlanProblems(result.questions, plan);
  if (problems.length === 0) return result;
  const warning = `The question types differ from the plan for this set: ${problems.join(" ")} Review the types.`;
  return { ...result, validationWarnings: [...(result.validationWarnings ?? []), warning] };
}

export async function generateMcqQuestions(input: McqGenerationInput): Promise<McqGenerationResult> {
  // #1077: planen trekkes ÉN gang — instruksen og kontrollen må se den samme.
  const plan = planMultipleQuestions(input.questionCount, input.optionCount, input.random);
  const { systemPrompt, userPrompt } = buildMcqGenerationPrompts(input, plan);

  // Each question with distractorMetadata (3 verbose fields per distractor) needs ~800 tokens.
  // Floor at 4000 so single-question calls don't under-allocate.
  const maxTokens = Math.max(4000, input.questionCount * input.optionCount * 200);

  const attempt = async (extraDirective: string | null): Promise<McqGenerationResult & { answerKeyProblems: AnswerKeyProblem[] }> => {
    const promptToUse = extraDirective ? `${userPrompt}\n\n${extraDirective}` : userPrompt;
    const raw = await callLlm(systemPrompt, promptToUse, maxTokens);
    const parsed = { data: parseMcqGenerationResponse(raw, "MCQ generation LLM response") };
    // Defensive guard: the LLM occasionally returns one extra question even when the prompt
    // says "exactly N". Truncate to the requested count. If it returned fewer, leave as-is
    // and let downstream validation surface that. See #424.
    if (parsed.data.questions.length !== input.questionCount) {
      console.warn(
        `MCQ generation count mismatch: requested ${input.questionCount}, LLM returned ${parsed.data.questions.length}. ` +
        `${parsed.data.questions.length > input.questionCount ? "Truncating to requested count." : "Returning fewer than requested."}`,
      );
      if (parsed.data.questions.length > input.questionCount) {
        return {
          // Begrunnelsene for at det ikke ble rekkefølge eller «fyll inn» følger med også når settet kuttes.
          ...parsed.data,
          questions: parsed.data.questions.slice(0, input.questionCount),
          answerKeyProblems: parsed.data.answerKeyProblems.filter((problem) => problem.index < input.questionCount),
        };
      }
    }
    return parsed.data;
  };

  // Ett nytt forsøk dekker begge feilene: feil språk (#444) og en fasit som ikke stemmer med
  // alternativene (#1077, QA 2.100.0). Språket slippes gjennom med en advarsel som før; fasiten ikke —
  // et spørsmål der et sant alternativ rettes som galt, skal ikke nå forfatteren.
  const finish = ({ answerKeyProblems: _problems, ...result }: McqGenerationResult & { answerKeyProblems: AnswerKeyProblem[] }) =>
    appendMultiplePlanWarning(appendLengthBiasWarning(result), plan);
  const first = await attempt(null);
  const sampleText = mcqSampleForLanguageCheck(first);
  const wrongLanguage = isLikelyWrongLocale(sampleText, input.locale);
  // #1077: andelen telles av plattformen, ikke overlates til modellens skjønn.
  const shareProblems = multiplePlanProblems(first.questions, plan);
  if (!wrongLanguage && first.answerKeyProblems.length === 0 && shareProblems.length === 0) {
    return finish(first);
  }
  const directives: string[] = [];
  if (wrongLanguage) {
    console.warn(
      `[#444] generateMcqQuestions language mismatch: expected ${input.locale}, detected ${detectDominantLanguage(sampleText)}. Retrying with stronger directive.`,
    );
    directives.push(`## Language retry — your previous attempt was in the wrong language.\n\nYour previous response used the wrong language. Re-do every stem, option, correctAnswer and rationale in ${LOCALE_DISPLAY[input.locale]}. The source material's language is irrelevant — output language is determined ONLY by this directive.`);
  }
  if (first.answerKeyProblems.length > 0) {
    console.warn(`[#1077] generateMcqQuestions answer key mismatch: ${first.answerKeyProblems.map((p) => p.text).join("; ")}. Retrying.`);
    directives.push(answerKeyRetryDirective(first.answerKeyProblems));
  }
  if (shareProblems.length > 0) {
    console.warn(`[#1077] generateMcqQuestions question-type share: ${shareProblems.join("; ")} Retrying.`);
    directives.push(`## Question type retry\n\n${shareProblems.map((problem) => `- ${problem}`).join("\n")}`);
  }
  const second = await attempt(directives.join("\n\n"));
  if (second.answerKeyProblems.length > 0) {
    throw new Error(`MCQ generation produced an answer key that does not match the options (${second.answerKeyProblems.map((p) => p.text).join("; ")}). Please try again.`);
  }
  if (isLikelyWrongLocale(mcqSampleForLanguageCheck(second), input.locale)) {
    console.warn(
      `[#444] generateMcqQuestions language retry also produced wrong language (expected ${input.locale}). Returning result anyway — operator must verify.`,
    );
  }
  return finish(second);
}

function mcqSampleForLanguageCheck(result: McqGenerationResult): string {
  const parts: string[] = [];
  for (const question of result.questions.slice(0, 3)) {
    parts.push(question.stem ?? "");
    parts.push((question.options ?? []).join(" "));
    parts.push(question.rationale ?? "");
  }
  return parts.join(" ");
}

export async function reviseModuleDraft(input: ModuleDraftRevisionInput): Promise<ModuleDraftResult> {
  const { systemPrompt, userPrompt } = buildModuleDraftRevisionPrompts(input);

  const raw = await callLlm(systemPrompt, userPrompt);
  const parsed = moduleDraftResponseCodec.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Module draft revision LLM response failed validation: ${JSON.stringify(parsed.error.issues)}`);
  }
  return parsed.data;
}

export async function reviseMcqQuestions(input: McqRevisionInput): Promise<McqGenerationResult> {
  const { systemPrompt, userPrompt } = buildMcqRevisionPrompts(input);

  const parseRevision = async (promptText: string) => {
    const raw = await callLlm(systemPrompt, promptText);
    return parseMcqGenerationResponse(raw, "MCQ revision LLM response");
  };

  const sourceQuestions: GeneratedMcqQuestion[] = input.questions.map((question) => ({
    ...(question.questionType === "multiple"
      ? { questionType: "multiple" as const, correctAnswers: (question.correctAnswers ?? []).map((answer) => localizeForPrompt(answer, input.locale)) }
      : question.questionType === "order" || question.questionType === "fill"
        ? { questionType: question.questionType }
        : {}),
    stem: localizeForPrompt(question.stem, input.locale),
    options: (question.options ?? []).map((option) => localizeForPrompt(option, input.locale)),
    correctAnswer: localizeForPrompt(question.correctAnswer, input.locale),
    rationale: localizeForPrompt(question.rationale, input.locale),
  }));
  // #1077: høyst halvparten «velg alle» (eller så mange forfatteren alt hadde). Brytes grensen, får
  // modellen ett forsøk til; brytes den igjen, avvises revisjonen — et tak produkteier har satt.
  const multipleCap = revisionMultipleCap(input.questions, input.questionCount ?? input.questions.length);
  const orderCap = revisionOrderCap(input.questions);
  const fillCap = revisionFillCap(input.questions);
  const countOrders = (revised: GeneratedMcqQuestion[]) => revised.filter((question) => question.questionType === "order").length;
  const countFills = (revised: GeneratedMcqQuestion[]) => revised.filter((question) => question.questionType === "fill").length;
  const withinMultipleCap = (revised: GeneratedMcqQuestion[]) =>
    countMultipleQuestions(revised) <= multipleCap && countOrders(revised) <= orderCap && countFills(revised) <= fillCap;
  // #688: a TARGETED edit (e.g. "endre alternativ 1b") must edit one question in place and keep the
  // rest — it must NOT change the question count. The LLM sometimes collapses to just the edited
  // question (10 → 1, silent data loss). For instructions with an explicit target, require the count
  // to be preserved; for open-ended instructions, allow the count to change.
  const hasExplicitTarget = extractMcqRevisionTargets(input.instruction).length > 0;
  const countPreserved = (revised: GeneratedMcqQuestion[]) =>
    !hasExplicitTarget || revised.length === sourceQuestions.length;
  const meaningful = (revised: GeneratedMcqQuestion[]) => hasMeaningfulMcqRevision(sourceQuestions, revised, input.instruction);
  const isAcceptable = (attempt: ParsedMcqResponse) =>
    meaningful(attempt.questions) && countPreserved(attempt.questions) && withinMultipleCap(attempt.questions) && attempt.answerKeyProblems.length === 0;
  const result = (attempt: ParsedMcqResponse): McqGenerationResult => ({ questions: attempt.questions });

  const firstAttempt = await parseRevision(userPrompt);
  if (isAcceptable(firstAttempt)) {
    return result(firstAttempt);
  }

  // QA 2.100.0: forsøksteksten sier hva som var galt — ikke «ikke konkret nok» når grunnen var taket
  // eller fasiten. Den generelle «endre målet synlig»-regelen gjelder bare når endringen manglet.
  const retryReasons: string[] = [];
  if (!meaningful(firstAttempt.questions) || !countPreserved(firstAttempt.questions)) {
    retryReasons.push(`Your previous attempt did not apply the requested change concretely enough.
If the instruction names a specific question or option reference such as "question 3", "Q3", "3b", or "option B in question 3", you must change that exact target in a clearly visible way.
You MUST return ALL ${sourceQuestions.length} questions — edit only the targeted one(s) and keep every other question unchanged. Do not drop, merge, or add questions.
Return a revised question set where the requested change is concrete, visible, and materially different from the source questions.`);
  }
  if (!withinMultipleCap(firstAttempt.questions)) {
    retryReasons.push(`At most ${multipleCap} questions may be "questionType": "multiple", at most ${orderCap} "order" and at most ${fillCap} "fill"; your previous attempt had ${countMultipleQuestions(firstAttempt.questions)}, ${countOrders(firstAttempt.questions)} and ${countFills(firstAttempt.questions)}.`);
  }
  if (firstAttempt.answerKeyProblems.length > 0) {
    retryReasons.push(answerKeyRetryDirective(firstAttempt.answerKeyProblems));
  }
  const retryPrompt = `${userPrompt}

## Retry rule

${retryReasons.join("\n\n")}`;
  const secondAttempt = await parseRevision(retryPrompt);

  if (secondAttempt.answerKeyProblems.length > 0) {
    throw new Error(
      `MCQ revision produced an answer key that does not match the options (${secondAttempt.answerKeyProblems.map((p) => p.text).join("; ")}). Please try again.`,
    );
  }

  if (!withinMultipleCap(secondAttempt.questions)) {
    throw new Error(
      `MCQ revision made ${countMultipleQuestions(secondAttempt.questions)} questions «select all that apply» (at most ${multipleCap}), ${countOrders(secondAttempt.questions)} «put in the right order» (at most ${orderCap}) and ${countFills(secondAttempt.questions)} «fill in the missing word» (at most ${fillCap}). Please try again.`,
    );
  }

  // A targeted edit that still dropped/changed the question count is wrong — reject rather than
  // silently lose questions (#688).
  if (!countPreserved(secondAttempt.questions)) {
    throw new Error(
      `MCQ revision unexpectedly changed the number of questions (${sourceQuestions.length} → ${secondAttempt.questions.length}). ` +
        `Please make the instruction more specific (e.g. name the exact question and option) and try again.`,
    );
  }

  // #682: the "meaningful revision" heuristic drives the RETRY, but must not hard-fail on a false
  // negative. Only a genuine no-op — byte-identical to the source — is surfaced as an error.
  if (normalizeGeneratedMcqQuestions(sourceQuestions) === normalizeGeneratedMcqQuestions(secondAttempt.questions)) {
    throw new Error("MCQ revision produced no change. Please describe the change you want and try again.");
  }

  return result(secondAttempt);
}

export async function localizeModuleDraft(input: ModuleDraftLocalizationInput): Promise<ModuleDraftResult> {
  const { systemPrompt, userPrompt } = buildModuleDraftLocalizationPrompts(input);

  const raw = await callLlm(systemPrompt, userPrompt);
  const parsed = moduleDraftResponseCodec.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Module draft localization failed validation: ${JSON.stringify(parsed.error.issues)}`);
  }
  // #1109: samme rammer som kilden, ellers forkastes språket (TranslationStructureError, 422).
  assertTranslationKeepsStructure(input.targetLocale, [
    { field: "title", source: input.title, translated: parsed.data.title },
    { field: "taskText", source: input.taskText, translated: parsed.data.taskText },
    { field: "candidateTaskConstraints", source: input.candidateTaskConstraints, translated: parsed.data.candidateTaskConstraints },
    { field: "assessorExpectedContent", source: input.assessorExpectedContent, translated: parsed.data.assessorExpectedContent },
    { field: "modelAnswer", source: input.modelAnswer, translated: parsed.data.modelAnswer },
  ]);
  // #1124 del 2: ba vi om et eksempelsvar, må det komme tilbake — ellers står språket med et tomt felt
  // som publiseringskontrollen stopper, uten at forfatteren ser hvorfor.
  if (input.modelAnswer && !parsed.data.modelAnswer?.trim()) {
    throw new Error("Module draft localization returned no modelAnswer although the source has one. Please try again.");
  }
  return parsed.data;
}

const rubricLocalizationResponseCodec = z.object({
  criteria: z.array(z.object({ id: z.string(), label: z.string().nullish(), description: z.string().nullish() })),
});

/**
 * #1217: kriteriene oversatt til ett språk. Hvert kriterium godtas eller forkastes for seg, så ett dårlig svar ikke koster de andre.
 * Kontrollen er mekanisk (`sameSteps`): en regel i en prompt er et ønske, ikke en kontroll.
 */
export async function localizeRubricCriteria(input: RubricLocalizationInput): Promise<RubricLocalizationResult> {
  const { systemPrompt, userPrompt } = buildRubricLocalizationPrompts(input);
  const parsed = rubricLocalizationResponseCodec.safeParse(await callLlm(systemPrompt, userPrompt, 6000));
  if (!parsed.success) {
    throw new Error(`Rubric localization failed validation: ${JSON.stringify(parsed.error.issues)}`);
  }
  const answers = new Map(parsed.data.criteria.map((criterion) => [criterion.id, criterion]));
  const criteria: CriterionText[] = [];
  const rejected: string[] = [];
  for (const source of input.criteria) {
    const label = answers.get(source.id)?.label?.trim();
    const description = answers.get(source.id)?.description?.trim();
    const complete = (!source.label || label) && (!source.description || description);
    if (!complete || (source.description && description && !sameSteps(source.description, description))) {
      rejected.push(source.id);
      continue;
    }
    criteria.push({ id: source.id, ...(source.label ? { label } : {}), ...(source.description ? { description } : {}) });
  }
  return { criteria, rejected };
}

export async function localizeMcqQuestions(input: McqLocalizationInput): Promise<McqGenerationResult> {
  const { systemPrompt, userPrompt } = buildMcqLocalizationPrompts(input);

  const raw = await callLlm(systemPrompt, userPrompt);
  const parsed = parseMcqGenerationResponse(raw, "MCQ localization");
  // Fasiten i en oversettelse leses ikke — klienten henter svaret fra alternativets plass. Men et
  // svar helt uten correctAnswer var ugyldig før #1077, og forblir det.
  const empty = parsed.questions.findIndex((question) => !question.correctAnswer.trim());
  if (empty >= 0) throw new Error(`MCQ localization failed validation: question ${empty + 1} has no correctAnswer.`);
  return { questions: parsed.questions };
}

// ---------------------------------------------------------------------------
// Scenario answerability check (#374)
// ---------------------------------------------------------------------------

export type ScenarioAnswerabilityInput = {
  taskText: string;
  candidateTaskConstraints: string | undefined | null;
  assessorExpectedContent: string | undefined | null;
  certificationLevel: CertificationLevel;
  /** #1049: forfatterens forventede svarlengde. Utelatt = nivåets standard. */
  scope?: ScopeOverride | null;
};

export type ScenarioAnswerabilityResult = {
  answerableWithoutHiddenInfo: boolean;
  minimalPassingAnswerWordCount: number;
  hiddenExpectationFlags: string[];
  warnings: string[];
};

const scenarioAnswerabilityResponseCodec = z.object({
  answerableWithoutHiddenInfo: z.boolean(),
  minimalPassingAnswerWordCount: z.number().int().nonnegative(),
  hiddenExpectationFlags: z.array(z.string()).default([]),
  warnings: z.array(z.string()).default([]),
});

function buildScenarioAnswerabilityPrompts(input: ScenarioAnswerabilityInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are a quality control system for a professional certification platform. Return strict JSON only - no markdown, no commentary.";

  const constraintsSection = input.candidateTaskConstraints?.trim()
    ? `\ncandidate task constraints (visible to candidate):\n${input.candidateTaskConstraints.trim()}`
    : "";

  const assessorSection = input.assessorExpectedContent?.trim()
    ? `\nassessor expected content (hidden from candidate):\n${input.assessorExpectedContent.trim()}`
    : "";

  const budget = budgetFor(input.certificationLevel, input.scope);

  const userPrompt = `Check if a candidate can answer the following task using only the information visible to them.

## Task (visible to candidate)
${input.taskText.trim()}${constraintsSection}

## Certification level: ${input.certificationLevel}
## Expected answer length: ${budget.minWords}–${budget.maxWords} words
${assessorSection}

## Instructions
1. Without consulting the assessor expected content, write the shortest answer that would deserve a passing mark at this certification level.
2. Count its approximate word count.
3. Check whether the assessor expected content contains expectations not reasonably derivable from the visible task and standard prerequisites for this certification level.
4. Flag each hidden expectation.

## Return format
{
  "answerableWithoutHiddenInfo": true if a well-prepared candidate can give a passing answer using only the visible task, false if they would need information absent from the visible task,
  "minimalPassingAnswerWordCount": approximate word count of the minimal passing answer,
  "hiddenExpectationFlags": ["description of each expectation in assessorExpectedContent not implied by the visible task — leave empty array if none"],
  "warnings": ["any other concerns about task quality — leave empty array if none"]
}`;

  return { systemPrompt, userPrompt };
}

export async function checkScenarioAnswerability(
  input: ScenarioAnswerabilityInput,
): Promise<ScenarioAnswerabilityResult> {
  if (env.LLM_MODE !== "azure_openai") {
    return { answerableWithoutHiddenInfo: true, minimalPassingAnswerWordCount: 0, hiddenExpectationFlags: [], warnings: [] };
  }
  const { systemPrompt, userPrompt } = buildScenarioAnswerabilityPrompts(input);
  try {
    const raw = await callLlm(systemPrompt, userPrompt, 1500);
    const parsed = scenarioAnswerabilityResponseCodec.safeParse(raw);
    if (!parsed.success) {
      return { answerableWithoutHiddenInfo: true, minimalPassingAnswerWordCount: 0, hiddenExpectationFlags: [], warnings: [`Answerability check returned unexpected format.`] };
    }
    return parsed.data;
  } catch {
    return { answerableWithoutHiddenInfo: true, minimalPassingAnswerWordCount: 0, hiddenExpectationFlags: [], warnings: [`Answerability check could not be completed.`] };
  }
}

export async function localizeCourseCopy(input: CourseCopyLocalizationInput): Promise<CourseCopyLocalizationResult> {
  const { systemPrompt, userPrompt } = buildCourseCopyLocalizationPrompts(input);

  const raw = await callLlm(systemPrompt, userPrompt);
  const parsed = courseCopyLocalizationResponseCodec.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Course copy localization failed validation: ${JSON.stringify(parsed.error.issues)}`);
  }
  // #1109: kursets tekst tegner ingen rammer i dag, men oversetteren er den samme — og en ramme som
  // dukker opp eller forsvinner i en oversettelse er feil uansett hvor teksten står.
  assertTranslationKeepsStructure(input.targetLocale, [
    { field: "title", source: input.title, translated: parsed.data.title },
    { field: "description", source: input.description, translated: parsed.data.description },
  ]);
  return parsed.data;
}

// Markdown-preserving translation of a learning section (#514). Unlike course
// copy, bodyMarkdown must keep its markdown structure and {{asset:...}}
// placeholders intact — only human-readable text is translated.
export function buildSectionLocalizationPrompts(input: SectionLocalizationInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    // #894: samme oversetter brukes nå også til en ren tittel fra modul- eller seksjonslista.
    // Ordlyden sier derfor «content», ikke «learning-section content» — den var ikke sann for en
    // modultittel, og en prompt som beskriver noe annet enn det den får, er en kilde til rar
    // oversettelse.
    "You are a professional translator for a certification platform. Translate the provided content faithfully and return strict JSON only - no commentary.";

  const titleSection = typeof input.title === "string" && input.title.trim().length > 0
    ? `\ntitle:\n${input.title.trim()}\n`
    : "";
  const bodySection = typeof input.bodyMarkdown === "string" && input.bodyMarkdown.trim().length > 0
    ? `\nbodyMarkdown:\n${input.bodyMarkdown.trim()}\n`
    : "";

  const returnFields: string[] = [];
  if (titleSection) returnFields.push(`  "title": "translated title in ${LOCALE_DISPLAY[input.targetLocale]}"`);
  if (bodySection) returnFields.push(`  "bodyMarkdown": "translated markdown body in ${LOCALE_DISPLAY[input.targetLocale]}"`);

  const userPrompt = `Translate the following content from ${LOCALE_DISPLAY[input.sourceLocale]} to ${LOCALE_DISPLAY[input.targetLocale]}.

${buildLanguageEnforcementDirective(input.targetLocale)}

## Translation rules

- Translate ONLY human-readable text. Preserve meaning, tone and intended audience.
- Keep ALL markdown formatting exactly: headings (#), lists, links, emphasis, code blocks, tables, images.
- Keep block markers exactly as written: a line \`:::kort\`, \`:::cards\`, \`:::tenk\`, \`:::think\`, \`:::sjekk\`, \`:::check\`, \`:::steg\`, \`:::steps\`, \`:::skriv\`, \`:::write\`, \`:::repetisjon\`, \`:::flashcards\`, \`:::par\`, \`:::pairs\`, \`:::feil\` or \`:::errors\` keeps its marker word untranslated, and a closing line \`:::\` stays. Translate the text after the marker word on the same line (the question, the task or the title), and the text inside the block.
- In a \`:::sjekk\` / \`:::check\` block, each option line starts with \`- [ ]\` or \`- [x]\`. Keep that start EXACTLY (the \`x\` marks the right answer — never move it); translate only the option text after it. An indented line right under an option is that option's feedback: keep it indented right under the same option, and translate its text.
- In a \`:::par\` / \`:::pairs\` block, every line is \`- term = explanation\`. Keep the \`- \` and the \` = \` exactly and keep every line; translate the term and the explanation.
- In a \`:::feil\` / \`:::errors\` block, each sentence line starts with \`- [ ]\` (right) or \`- [x]\` (contains an error). Keep that start EXACTLY on the same sentence and keep every line — the error must stay in the same sentence in every language; translate only the sentence. An indented line right under a sentence explains its error: keep it indented right under the same sentence, and translate its text.
- In a \`:::skriv\` / \`:::write\` block, the lines at the end that start with \`- [ ]\` are the learner's checklist. Keep that start EXACTLY and keep every line; translate only the text after it.
- In a \`:::steg\` / \`:::steps\` and a \`:::repetisjon\` / \`:::flashcards\` block, every heading starts a step or a card. Keep every heading as a heading at the same level, and the same number of them; translate the heading text and the text under it.
- A fenced block marked \`prompt\` (\`\`\`prompt … \`\`\`) is NOT code: it is a prompt the learner copies into an AI tool, written in natural language. Translate its text like the rest, including what stands in [square brackets]; keep the fence lines \`\`\`prompt and \`\`\` exactly.
- Do NOT translate or alter URLs, code, or {{asset:...}} placeholders.
- Do not add or remove content, fields, or markdown structure.

## Source content
${titleSection}
${bodySection}
## Return format

Return a single valid JSON object. Keep real line breaks inside the markdown (do NOT write the
two characters backslash + n; use actual newlines, which JSON encodes automatically):
{
${returnFields.join(",\n")}
}`;

  return { systemPrompt, userPrompt };
}

// Defensive: some models emit literal "\n" (backslash + n) instead of real
// newlines despite instructions (observed for nn but not en-GB). Normalise them
// back to newlines so markdown renders. Only touches backslash-n sequences.
export function normaliseLiteralNewlines(value: string | undefined): string | undefined {
  if (typeof value !== "string") return value;
  return value.includes("\\n") ? value.replace(/\\r\\n|\\n/g, "\n") : value;
}

/**
 * #894: én tittel oversatt til ett språk.
 *
 * ⚠️ Ingen ny prompt. En tittel er tekst, og oversetteren over tar allerede tittel alene (kroppen
 * er valgfri). To prompter for samme jobb ville drevet fra hverandre — det er mønsteret #941
 * handlet om. Denne finnes bare for at kallstedet skal si hva det gjør: lista skal ikke kalle noe
 * som heter «section content» for å døpe om en modul.
 */
export async function localizeTitle(input: {
  title: string;
  sourceLocale: GenerationLocale;
  targetLocale: GenerationLocale;
}): Promise<string | undefined> {
  const result = await localizeSectionContent({
    title: input.title,
    sourceLocale: input.sourceLocale,
    targetLocale: input.targetLocale,
  });
  return result.title;
}

export async function localizeSectionContent(input: SectionLocalizationInput): Promise<SectionLocalizationResult> {
  // Stub mode (local dev / CI): return a deterministic, clearly-tagged localisation
  // so the translate client→server flow is exercisable without a live LLM. Real
  // translation quality is validated against azure_openai on staging.
  let result: SectionLocalizationResult;
  if (env.LLM_MODE !== "azure_openai") {
    const tag = `[${input.targetLocale}]`;
    result = {
      title: input.title ? `${tag} ${input.title}` : undefined,
      // #1109: merket står på en egen linje. «[nb] :::sjekk …» er ikke lenger en åpningslinje, så en
      // tekst som begynner med en ramme mistet rammen i stubben — og stubben skal oversette slik en
      // riktig oversettelse gjør, ellers stopper kontrollen under hver lokal kjøring.
      bodyMarkdown: input.bodyMarkdown ? `${tag}\n\n${input.bodyMarkdown}` : undefined,
    };
  } else {
    const { systemPrompt, userPrompt } = buildSectionLocalizationPrompts(input);

    const raw = await callLlm(systemPrompt, userPrompt);
    const parsed = sectionLocalizationResponseCodec.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Section localization failed validation: ${JSON.stringify(parsed.error.issues)}`);
    }
    result = {
      title: parsed.data.title,
      bodyMarkdown: normaliseLiteralNewlines(parsed.data.bodyMarkdown),
    };
  }
  // #1109: samme rammer som kilden, ellers forkastes språket (TranslationStructureError, 422). Gjelder
  // også en tittel alene (`localizeTitle`) og modulens felt som publiseringsporten oversetter ett og ett.
  assertTranslationKeepsStructure(input.targetLocale, [
    { field: "title", source: input.title, translated: result.title },
    { field: "bodyMarkdown", source: input.bodyMarkdown, translated: result.bodyMarkdown },
  ]);
  return result;
}

// ---------------------------------------------------------------------------
// SVG text localisation (#657)
// ---------------------------------------------------------------------------
// Translates the short, ordered text runs extracted from a section SVG drawing. Strings are
// translated as a batch so the model sees sibling labels together (better consistency for a
// diagram's terminology). The response MUST preserve order and count so the caller can map each
// translation back to its source run by index.

export interface SvgTextLocalizationInput {
  texts: string[];
  sourceLocale: GenerationLocale;
  targetLocale: GenerationLocale;
}

const svgTextLocalizationResponseCodec = z.object({
  translations: z.array(z.string()),
});

export function buildSvgTextLocalizationPrompts(input: SvgTextLocalizationInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt =
    "You are a professional translator for a certification platform. You translate the short text labels found inside a vector drawing (SVG). Return strict JSON only - no commentary.";
  const userPrompt = `Translate each text label of an SVG diagram from ${LOCALE_DISPLAY[input.sourceLocale]} to ${LOCALE_DISPLAY[input.targetLocale]}.

${buildLanguageEnforcementDirective(input.targetLocale)}

## Rules
- Translate ONLY the human-readable label text. Preserve meaning and terminology consistency across labels.
- Keep translations concise — these render inside fixed-size drawings and do not reflow.
- Do NOT translate numbers, units, codes, or proper nouns that should stay as-is.
- Return EXACTLY one translation per input label, in the SAME order. Never add, drop, merge, or reorder.

## Labels (JSON array, in order)
${JSON.stringify(input.texts)}

## Return format
A single valid JSON object with a "translations" array of the same length and order:
{
  "translations": ["translated label 1", "translated label 2"]
}`;
  return { systemPrompt, userPrompt };
}

export async function localizeSvgTexts(input: SvgTextLocalizationInput): Promise<string[]> {
  if (input.texts.length === 0) return [];

  // Stub mode (local dev / CI): deterministic, clearly-tagged output that preserves order/count so
  // the apply-back round-trip is exercisable without a live LLM.
  if (env.LLM_MODE !== "azure_openai") {
    return input.texts.map((text) => `[${input.targetLocale}] ${text}`);
  }

  const { systemPrompt, userPrompt } = buildSvgTextLocalizationPrompts(input);
  const raw = await callLlm(systemPrompt, userPrompt, 2000);
  const parsed = svgTextLocalizationResponseCodec.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`SVG text localization failed validation: ${JSON.stringify(parsed.error.issues)}`);
  }
  if (parsed.data.translations.length !== input.texts.length) {
    throw new Error(
      `SVG text localization returned ${parsed.data.translations.length} translations for ${input.texts.length} labels.`,
    );
  }
  return parsed.data.translations;
}

// ---------------------------------------------------------------------------
// Assessment blueprint generation (#372)
// ---------------------------------------------------------------------------

export async function generateAssessmentBlueprint(input: BlueprintInput): Promise<AssessmentBlueprint> {
  const { systemPrompt, userPrompt } = buildBlueprintPrompts(input);
  const raw = await callLlm(systemPrompt, userPrompt, 2000);
  const parsed = assessmentBlueprintResponseCodec.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Assessment blueprint LLM response failed validation: ${JSON.stringify(parsed.error.issues)}`);
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// Source material condensation (#454 Phase 4)
// ---------------------------------------------------------------------------
// When combined source material exceeds 50K chars, run a single condensation LLM call
// before the blueprint/draft/MCQ/rubric pipeline. Keeps facts, definitions, key claims;
// drops navigation, boilerplate, repetitive content. Result is reused across all
// downstream calls so we pay 1 condensation cost instead of 4× full-context cost.

export interface CondenseSourceMaterialInput {
  sourceMaterial: string;
  certificationLevel: CertificationLevel;
  locale: GenerationLocale;
  targetMaxChars?: number;
}

export interface CondenseSourceMaterialResult {
  condensedText: string;
  originalLength: number;
  condensedLength: number;
}

function buildCondensationPrompts(input: CondenseSourceMaterialInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const targetMax = input.targetMaxChars ?? 30_000;
  const systemPrompt = `You condense source material for assessment-module authoring.

Goal: produce a faithful, fact-dense extract of the source material in ${LOCALE_DISPLAY[input.locale]} that an authoring LLM can use to generate a ${input.certificationLevel}-level module (blueprint, task text, MCQ, rubric criteria) WITHOUT seeing the original.

KEEP:
- Concrete facts, dates, names, numbers, definitions
- Key claims, conclusions, and the reasoning behind them
- Specific examples that could appear in test questions
- Structural information (sections, themes, distinctions)
- Direct quotes when they carry specific information
- Any technical terms or domain vocabulary

DROP:
- Navigation, page headers/footers, cookie banners
- Repetitive content, marketing fluff, generic transitions
- Tangential digressions not useful for assessment
- Already-summarized "this article will cover…" preambles
- Image/figure references where the image isn't accessible

OUTPUT FORMAT:
- One JSON object with a single field "condensedText" containing the condensed text in ${LOCALE_DISPLAY[input.locale]}
- The condensed text must be max ${targetMax.toLocaleString()} characters
- Preserve source attribution markers ([filename] / [hostname]) when present in input
- No meta-commentary about your process — just the condensed material inside condensedText
- No "Here is the condensed version:" preamble — start directly with the content`;

  const userPrompt = `Condense the following source material per the system instructions.

## Source material

${input.sourceMaterial}

## Return format

Return one JSON object:
{
  "condensedText": "the condensed material in ${LOCALE_DISPLAY[input.locale]}, max ${targetMax.toLocaleString()} characters"
}`;

  return { systemPrompt, userPrompt };
}

// #479: every LLM request must fit the deployment's tokens-per-minute quota (staging 20K, prod
// 40K TPM). ~30K chars ≈ 7.5K input tokens; with the 8K-token output budget that's ~15.5K
// tokens/request — safely under 20K TPM. The frontend allows up to 1M chars of source, which as a
// single condense request is ~250K tokens — 12× over quota, so it 429s FOREVER (no retry can help).
// Source larger than one chunk is therefore condensed in chunks: each chunk fits a single request,
// they run sequentially (callLlm's 429 retry/backoff spaces them across minutes so the per-minute
// budget is respected), and the condensed chunks are combined — with one final pass if still large.
const CONDENSE_CHUNK_CHARS = 30_000;

// Splits text into <=maxChars chunks, preferring a paragraph/sentence boundary near the end of each
// chunk so we don't cut mid-sentence (which would degrade the LLM's condensation).
export function splitIntoChunks(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return text.trim() ? [text] : [];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) {
      const window = text.slice(start, end);
      const paraBreak = window.lastIndexOf("\n\n");
      const sentenceBreak = window.lastIndexOf(". ");
      const breakAt = paraBreak > maxChars * 0.8 ? paraBreak : sentenceBreak;
      if (breakAt > maxChars * 0.8) end = start + breakAt + 1;
    }
    const piece = text.slice(start, end).trim();
    if (piece) chunks.push(piece);
    start = end;
  }
  return chunks;
}

async function condenseOnce(input: CondenseSourceMaterialInput): Promise<string> {
  const { systemPrompt, userPrompt } = buildCondensationPrompts(input);
  // 8000 tokens ≈ 30K-40K chars output budget; matches default target of 30K.
  const raw = await callLlm(systemPrompt, userPrompt, 8000);
  const condensedText = typeof (raw as { condensedText?: unknown })?.condensedText === "string"
    ? (raw as { condensedText: string }).condensedText.trim()
    : "";
  if (!condensedText) {
    throw new Error("Condensation LLM response missing condensedText.");
  }
  return condensedText;
}

export async function condenseSourceMaterial(
  input: CondenseSourceMaterialInput,
): Promise<CondenseSourceMaterialResult> {
  const originalLength = input.sourceMaterial.length;
  const targetMax = input.targetMaxChars ?? 30_000;

  // Small enough for a single request — original single-pass behaviour.
  if (originalLength <= CONDENSE_CHUNK_CHARS) {
    const condensedText = await condenseOnce(input);
    return { condensedText, originalLength, condensedLength: condensedText.length };
  }

  // Too large for one request: condense each chunk to a proportional share of the target budget,
  // then combine. Each chunk request fits the TPM quota; callLlm spaces them via 429 backoff.
  const chunks = splitIntoChunks(input.sourceMaterial, CONDENSE_CHUNK_CHARS);
  const perChunkTarget = Math.max(2_000, Math.floor(targetMax / Math.max(1, chunks.length)));
  const condensedChunks: string[] = [];
  for (const chunk of chunks) {
    condensedChunks.push(
      await condenseOnce({ ...input, sourceMaterial: chunk, targetMaxChars: perChunkTarget }),
    );
  }
  let combined = condensedChunks.join("\n\n").trim();

  // If the combined condensate is itself still larger than one chunk, condense it once more so the
  // downstream blueprint/draft calls also stay within the token budget.
  if (combined.length > CONDENSE_CHUNK_CHARS) {
    combined = await condenseOnce({ ...input, sourceMaterial: combined, targetMaxChars: targetMax });
  }

  if (!combined) {
    throw new Error("Condensation produced empty output.");
  }
  return { condensedText: combined, originalLength, condensedLength: combined.length };
}

// ---------------------------------------------------------------------------
// Module-specific rubric generation (#378)
// ---------------------------------------------------------------------------

export async function generateModuleRubric(input: ModuleRubricInput): Promise<ModuleRubric> {
  const { systemPrompt, userPrompt } = buildModuleRubricPrompts(input);
  const raw = await callLlm(systemPrompt, userPrompt, 2500);
  const parsed = moduleRubricResponseCodec.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Module rubric LLM response failed validation: ${JSON.stringify(parsed.error.issues)}`);
  }
  return parsed.data;
}
