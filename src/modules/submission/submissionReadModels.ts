import { llmResponseCodec } from "../../codecs/llmResponseCodec.js";
import { localizeContentText } from "../../i18n/content.js";
import { normalizeLocale, type SupportedLocale } from "../../i18n/locale.js";
import { buildCriterionScores, withoutHiddenRationales } from "../assessment/participantCriteria.js";
import { parseDecisionReasonParams } from "../assessment/decisionReason.js";
import { resolveMcqMinPercent, resolveTotalMin, withDerivedMcqPassFail } from "../assessment/mcqPassRule.js";
import { deriveConfidenceLevel } from "../assessment/assessmentDecisionSignals.js";
import { assessmentPolicyCodec } from "../../codecs/assessmentPolicyCodec.js";
import type { AssessmentMode as AssessmentModeType } from "@prisma/client";
import { submissionModuleTitle } from "../content/moduleTitle.js";

export type SubmissionHistoryItem = {
  id: string;
  submittedAt: Date;
  submissionStatus: string;
  module: { id: string; title: string; description?: string | null };
  decisions: Array<{
    id: string;
    decisionType: string;
    passFailTotal: boolean;
    totalScore: number;
    decisionReason: string;
    finalisedAt: Date | null;
  }>;
  // #1177 skive 2: `title`/`description` er versjonens tekst (repositoryet henter dem; mangler de, gjelder modulens).
  moduleVersion?: { assessmentMode: AssessmentModeType | null; assessmentPolicyJson: string | null; title?: string | null; description?: string | null } | null;
  mcqAttempts: Array<{
    id: string;
    scaledScore: number | null;
    percentScore: number | null;
    completedAt: Date | null;
  }>;
  llmEvaluations: Array<{
    id: string;
    practicalScoreScaled: number;
    passFailPractical: boolean;
    manualReviewRecommended: boolean;
    createdAt: Date;
  }>;
};

export type OwnedSubmission = {
  id: string;
  submissionStatus: string;
  decisions: Array<{
    id: string;
    decisionReason: string;
    // #950: null når et menneske skrev grunnen selv, eller når raden er eldre enn feltet.
    decisionReasonCode?: string | null;
    decisionReasonParams?: string | null;
    // #1124: AUTOMATIC, MANUAL_OVERRIDE eller APPEAL_RESOLUTION — de to siste er et menneskes avgjørelse.
    decisionType?: string | null;
    mcqScaledScore: number;
    practicalScaledScore: number;
    totalScore: number;
  }>;
  appeals: Array<{
    id: string;
    appealStatus: string;
    createdAt: Date;
    resolvedAt: Date | null;
  }>;
  mcqAttempts: Array<{
    id: string;
    scaledScore: number | null;
    // #940: prosenten er det deltakeren skal se — «du fikk 60 %» sier noe, «du fikk 18» gjør det
    // ikke uten en nevner, og nevneren finnes ikke lagret noe sted.
    percentScore: number | null;
    completedAt: Date | null;
  }>;
  llmEvaluations: Array<{
    id: string;
    practicalScoreScaled: number;
    confidenceNote: string | null;
    responseJson: string;
  }>;
  // #940: modulens vurderingsmodus og regler. Dataene har alltid fulgt med spørringen
  // (`include: { moduleVersion: true }`); typen nevnte dem bare ikke.
  moduleVersion?: {
    assessmentMode?: string | null;
    assessmentPolicyJson?: string | null;
    rubricVersionId?: string | null;
  } | null;
};

function parseStructuredLlmResponse(responseJson: string | null | undefined) {
  if (!responseJson) {
    return null;
  }

  try {
    return llmResponseCodec.parse(JSON.parse(responseJson));
  } catch {
    return null;
  }
}

// Eksportert for at regelen skal kunne testes direkte (#951). Teksten deltakeren leser er en
// påstand om virkeligheten, og en påstand som ingen test leser kan bli usann uten at noe sier fra.
export function getSubmissionStatusExplanation(status: string) {
  if (status === "UNDER_REVIEW") {
    return "Your submission is under manual review because confidence/red-flag rules require a human decision.";
  }
  if (status === "COMPLETED") {
    return "Final decision is available.";
  }
  // ⚠️ #951: uten denne falt et forlatt forsøk gjennom til «still processing» — usant, og den
  // verste varianten av usant: deltakeren ville ventet på et svar som aldri kommer.
  //
  // Forsøket ble erstattet fordi deltakeren leverte på nytt. Det er den nye innleveringen som
  // gjelder, og den gamle får aldri et vedtak.
  if (status === "SUPERSEDED") {
    return "This attempt was replaced when you submitted again. Your most recent submission is the one that counts.";
  }
  return "Assessment is still processing.";
}

function historyModuleTitle(submission: SubmissionHistoryItem) {
  return submissionModuleTitle({
    module: { title: submission.module.title, description: submission.module.description ?? null },
    moduleVersion: submission.moduleVersion ? { title: submission.moduleVersion.title ?? null, description: submission.moduleVersion.description ?? null } : null,
  });
}

export function toSubmissionHistoryItemView(submission: SubmissionHistoryItem, locale: string) {
  const normalizedLocale = normalizeLocale(locale) ?? "en-GB";

  return {
    submissionId: submission.id,
    module: {
      id: submission.module.id,
      // #1177 skive 2: tittelen i versjonen deltakeren leverte på.
      title: localizeContentText(normalizedLocale, historyModuleTitle(submission)) ?? historyModuleTitle(submission),
    },
    submittedAt: submission.submittedAt,
    status: submission.submissionStatus,
    latestDecision: submission.decisions[0] ?? null,
    // #1005: utledet her, ikke lest fra kolonnen — samme regel som vedtaket brukte.
    latestMcqAttempt:
      withDerivedMcqPassFail(submission.mcqAttempts, submission.moduleVersion)[0] ?? null,
    latestLlmEvaluation: submission.llmEvaluations[0] ?? null,
  };
}

export function toSubmissionHistoryResponseView(submissions: SubmissionHistoryItem[], locale: string) {
  return {
    history: submissions.map((submission) => toSubmissionHistoryItemView(submission, locale)),
  };
}

/**
 * #1136: deltakerens visning av sin egen innlevering (`GET /api/submissions/:id`). Ruta sendte hele
 * raden med `moduleVersion` — også `assessorExpectedContent` (fasiten for vurdereren) — og de rå
 * KI-vurderingene, avgjørelsene og flervalgsforsøkene. Samme klasse som #387 i modulruta.
 *
 * Bare deltakerens eget: hva og når hen leverte, status, og siste klage. Vurderingen leses fra
 * `/result`, flervalget fra `/mcq-review` — de rutene har sine egne regler for hva som vises.
 * Feltene er en hvitliste: et nytt felt på raden kommer ikke med av seg selv.
 */
export function toOwnedSubmissionView(submission: {
  id: string;
  moduleId: string;
  moduleVersionId: string;
  locale: string;
  deliveryType: string;
  responseJson: string;
  attachmentUri: string | null;
  submittedAt: Date;
  submissionStatus: string;
  appeals?: Array<{ id: string; appealStatus: string; createdAt: Date; resolvedAt: Date | null }>;
}) {
  let response: unknown = {};
  try {
    response = JSON.parse(submission.responseJson);
  } catch {
    response = {};
  }
  return {
    id: submission.id,
    moduleId: submission.moduleId,
    moduleVersionId: submission.moduleVersionId,
    locale: submission.locale,
    deliveryType: submission.deliveryType,
    response,
    attachmentUri: submission.attachmentUri,
    submittedAt: submission.submittedAt,
    submissionStatus: submission.submissionStatus,
    latestAppeal: submission.appeals?.[0] ?? null,
  };
}

export function toSubmissionResultView(
  submission: OwnedSubmission,
  // #1124: rubrikken innleveringen ble vurdert mot, for poengene per kriterium. Uten den: ingen poeng.
  criteria: { criteriaJson: string | null; locale: SupportedLocale } = { criteriaJson: null, locale: "en-GB" },
) {
  const decision = submission.decisions[0] ?? null;
  const latestAppeal = submission.appeals[0] ?? null;
  const llmEvaluation = submission.llmEvaluations[0] ?? null;
  const mcqAttempt = submission.mcqAttempts.find((attempt) => attempt.completedAt !== null) ?? null;
  const llmStructured = parseStructuredLlmResponse(llmEvaluation?.responseJson);

  // #940: resultatskjermen skal si «kravet var 80 %», og det tallet fantes ikke på klienten.
  //
  // ⚠️ Oppslaget MÅ være det samme som avgjørelsen brukte. Regner visningen ut kravet på egen hånd,
  // kan skjermen si 70 % mens vedtaket ble fattet på 80 — nøyaktig utakten #949 rettet.
  const assessmentPolicy = assessmentPolicyCodec.parse(submission.moduleVersion?.assessmentPolicyJson);
  const assessmentMode = submission.moduleVersion?.assessmentMode ?? null;

  return {
    submissionId: submission.id,
    status: submission.submissionStatus,
    statusExplanation: getSubmissionStatusExplanation(submission.submissionStatus),
    assessmentMode,
    requirement: {
      // null = ikke aktuelt for denne modultypen, ikke «ingen grense». Klienten må kunne skille
      // «kravet var 80 %» fra «denne modulen har ingen flervalgsport».
      mcqMinPercent: resolveMcqMinPercent(assessmentMode, assessmentPolicy),
      // ⚠️ SAMME oppslag som vedtaket. `?? null` her ville skjult kravet for enhver modul uten
      // eksplisitt grense — mens vedtaket ble fattet mot plattformens standard.
      totalMin: resolveTotalMin(assessmentPolicy),
      practicalMinPercent: assessmentPolicy?.passRules?.practicalMinPercent ?? null,
    },
    scoreComponents: {
      mcqScaledScore: decision?.mcqScaledScore ?? mcqAttempt?.scaledScore ?? null,
      mcqPercentScore: mcqAttempt?.percentScore ?? null,
      practicalScaledScore: decision?.practicalScaledScore ?? llmEvaluation?.practicalScoreScaled ?? null,
      totalScore: decision?.totalScore ?? null,
    },
    decision,
    latestAppeal,
    participantGuidance: {
      decisionReason: decision?.decisionReason ?? null,
      // #950: koden og tallene, slik at klienten kan skrive setningen på deltakerens språk i stedet
      // for å slå opp serverens engelske prosa i et kart. Null kode = et menneskes egne ord (eller
      // en rad fra før feltet fantes) — da vises `decisionReason` ordrett.
      decisionReasonCode: decision?.decisionReasonCode ?? null,
      decisionReasonParams: parseDecisionReasonParams(decision?.decisionReasonParams),
      confidenceNote: llmEvaluation?.confidenceNote ?? null,
      // #1019: nivået som en verdi. Klienten gjettet tidligere på delstrenger i den engelske
      // fritteksten over — se `deriveConfidenceLevel`.
      confidenceLevel: llmStructured ? deriveConfidenceLevel(llmStructured) : null,
      improvementAdvice: llmStructured?.improvement_advice ?? [],
      // #1124: uten begrunnelsene for skjulte kriterier — filtrert her, så klienten ikke kan vise dem.
      criterionRationales: withoutHiddenRationales(llmStructured?.criterion_rationales, criteria.criteriaJson),
      // #1124: «1 av 2» per kriterium, på kriteriets EGEN skala, og hva toppnivået krever der
      // deltakeren ikke fikk fullt. Bare kriterier deltakeren får se — se `buildCriterionScores`.
      criterionScores: llmStructured
        ? buildCriterionScores(criteria.criteriaJson, llmStructured.rubric_scores, criteria.locale)
        : [],
      // #1124 (produkteier 2026-10-27): poengene per kriterium er KI-ens. Når en vurderer har overstyrt
      // vedtaket (manuell vurdering eller anke), står de fortsatt — men med en merknad, så «2 av 2»
      // overalt ved siden av «Ikke bestått» ikke ser ut som en feil.
      finalDecisionByAssessor: decision?.decisionType === "MANUAL_OVERRIDE" || decision?.decisionType === "APPEAL_RESOLUTION",
      decisionMetadata: llmStructured
        ? {
            evidenceSufficiency: llmStructured.evidence_sufficiency ?? null,
            recommendedOutcome: llmStructured.recommended_outcome ?? null,
            manualReviewReasonCode: llmStructured.manual_review_reason_code ?? null,
          }
        : null,
    },
  };
}

export type SubmissionHistoryResponseView = ReturnType<typeof toSubmissionHistoryResponseView>;
export type SubmissionResultView = ReturnType<typeof toSubmissionResultView>;
