import type { AssessmentMode } from "@prisma/client";
import type { GeneratedMcqQuestion } from "./llmContentGenerationService.js";
import { localizedTextCodec } from "../../codecs/localizedTextCodec.js";

export type ValidationIssue = {
  severity: "blocking" | "warning";
  code: string;
  message: string;
  questionIndex?: number;
  // #896 S4: translation issues carry the field and the missing locales as data, not only inside
  // the message. The UI has to offer "translate what is missing", and an action that has to
  // re-parse an English sentence to know what to do is an action that breaks on the next reword.
  field?: string;
  missingLocales?: string[];
  // #914: tallene setningen trenger, som DATA. `message` er skrevet paa serverens sprak og var det
  // eneste klienten hadde — saa en norsk forfatter fikk «Blueprint suggested 10 MCQ questions but
  // the module has 2» midt i et ellers norsk grensesnitt.
  //
  // Samme kontrakt som `missingLocales` over: koden og dataene er sannheten, `message` er reserve
  // for en klient som ikke kjenner koden.
  params?: Record<string, string | number>;
};

export type McqValidationResult = {
  valid: boolean;
  issues: ValidationIssue[];
};

/**
 * Validates MCQ distractor quality based on metadata returned by the generation LLM.
 * Blocks publication if any question has eliminationRisk: "high".
 * Warns if multiple questions have eliminationRisk: "medium".
 */
export function validateMcqDistractors(questions: GeneratedMcqQuestion[]): McqValidationResult {
  const issues: ValidationIssue[] = [];
  let mediumRiskCount = 0;

  for (let index = 0; index < questions.length; index += 1) {
    const question = questions[index];
    if (!question) continue;

    if (question.eliminationRisk === "high") {
      issues.push({
        severity: "blocking",
        code: "DISTRACTOR_ELIMINATION_RISK_HIGH",
        params: { questionNumber: index + 1 },
        message: `Question ${index + 1}: one or more options can be eliminated without domain reasoning (eliminationRisk: high). Regenerate or revise this question.`,
        questionIndex: index,
      });
    } else if (question.eliminationRisk === "medium") {
      mediumRiskCount += 1;
      issues.push({
        severity: "warning",
        code: "DISTRACTOR_ELIMINATION_RISK_MEDIUM",
        params: { questionNumber: index + 1 },
        message: `Question ${index + 1}: at least one option may be eliminable without full domain reasoning (eliminationRisk: medium). Consider revising.`,
        questionIndex: index,
      });
    }

    if (question.distractorMetadata && question.distractorMetadata.length > 0) {
      const weakDistractors = question.distractorMetadata.filter(
        (d) => !d.whyTempting || !d.whyWrongUnderStem || !d.wouldBeCorrectIf,
      );
      if (weakDistractors.length > 0) {
        issues.push({
          severity: "warning",
          code: "DISTRACTOR_METADATA_INCOMPLETE",
          params: { questionNumber: index + 1, count: weakDistractors.length },
          message: `Question ${index + 1}: ${weakDistractors.length} distractor(s) have incomplete quality metadata. Plausibility may be insufficient.`,
          questionIndex: index,
        });
      }
    }
  }

  if (mediumRiskCount > Math.floor(questions.length / 2)) {
    issues.push({
      severity: "warning",
      code: "DISTRACTOR_QUALITY_PATTERN",
      params: { count: mediumRiskCount, total: questions.length },
      message: `${mediumRiskCount} of ${questions.length} questions have medium elimination risk. The overall MCQ set may be easier than intended.`,
    });
  }

  const hasBlockingIssues = issues.some((issue) => issue.severity === "blocking");
  return {
    valid: !hasBlockingIssues,
    issues,
  };
}

/**
 * Validates that a module draft has candidateTaskConstraints when assessor content is present,
 * and that the candidateTaskConstraints is not excessively long.
 */
export function validateModuleDraft(
  taskText: string,
  candidateTaskConstraints: string | undefined | null,
  assessorExpectedContent: string | undefined | null,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (assessorExpectedContent && assessorExpectedContent.trim().length > 0 && (!candidateTaskConstraints || candidateTaskConstraints.trim().length === 0)) {
    issues.push({
      severity: "warning",
      code: "MISSING_CANDIDATE_TASK_CONSTRAINTS",
      params: {},
      message: "Assessor content (assessorExpectedContent) is set but candidateTaskConstraints is empty. Candidates will only see the task text with no scope guidance.",
    });
  }

  if (candidateTaskConstraints && candidateTaskConstraints.split(/\s+/).length > 80) {
    issues.push({
      severity: "warning",
      code: "CANDIDATE_TASK_CONSTRAINTS_TOO_LONG",
      params: {},
      message: "candidateTaskConstraints exceeds 80 words. It should be 1–3 short sentences so it does not function as an answer outline.",
    });
  }

  if (!taskText || taskText.trim().length < 20) {
    issues.push({
      severity: "blocking",
      code: "TASK_TEXT_TOO_SHORT",
      params: {},
      message: "taskText is too short to constitute a meaningful assessment task.",
    });
  }

  return issues;
}

export type ScenarioValidationResult = {
  valid: boolean;
  issues: ValidationIssue[];
};

export function validateScenarioDraft(
  taskText: string,
  candidateTaskConstraints: string | undefined | null,
  assessorExpectedContent: string | undefined | null,
): ScenarioValidationResult {
  const issues: ValidationIssue[] = validateModuleDraft(taskText, candidateTaskConstraints, assessorExpectedContent);

  if (!assessorExpectedContent || assessorExpectedContent.trim().length === 0) {
    issues.push({
      severity: "blocking",
      code: "MISSING_ASSESSOR_EXPECTED_CONTENT",
      params: {},
      message: "assessorExpectedContent is required. It must describe what a strong response contains so assessors have grading support.",
    });
  }

  const hasBlockingIssues = issues.some((issue) => issue.severity === "blocking");
  return { valid: !hasBlockingIssues, issues };
}

// Blueprint-aware pre-publish check (#372). Compares the about-to-be-published
// content against the assessment blueprint that the author confirmed during
// generation (#372 stored on ModuleVersion). Returns blocking issues for hard
// contract violations and warnings for soft deviations.
//
// What this CAN check without an LLM call:
// - MCQ count vs blueprint's suggestedCount (off-by-many implies the set was
//   over- or under-generated relative to the calibration intent)
// - Whether key learning objectives appear at all in taskText / assessor
//   expected content (cheap substring check; not semantic, but catches the
//   "blueprint was ignored entirely" case)
//
// What this CANNOT do without an LLM:
// - Actor count, concept count, tradeoff count in taskText (needs NLP)
// - Topic distribution validation across MCQs (needs per-question tagging
//   which #370 metadata could provide but isn't propagated through validation yet)
//
// Those deeper checks are tracked as #371 follow-ups.
type BlueprintLike = {
  learningObjectives?: string[];
  keyTopics?: string[];
  complexityBudget?: { actors?: number; concepts?: number; tradeoffs?: number };
  mcqProfile?: { suggestedCount?: number };
};

export function validateBlueprintAgainstContent(
  blueprint: BlueprintLike | null | undefined,
  content: {
    taskText: string;
    assessorExpectedContent?: string | null;
    mcqQuestionCount: number;
    assessmentMode?: AssessmentMode | null;
  },
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!blueprint) return issues;

  // #1211: planen foreslår alltid et antall spørsmål, også når modulen er ren fritekst. Antallet gjelder bare en modul som skal ha
  // flervalg. Et avvik er en advarsel: forfatteren velger antallet selv etter at planen er laget. Bare en flervalgsmodul uten
  // et eneste spørsmål stoppes.
  const suggestedCount = blueprint.mcqProfile?.suggestedCount;
  if (content.assessmentMode !== "FREETEXT_ONLY" && typeof suggestedCount === "number" && suggestedCount > 0) {
    const actual = content.mcqQuestionCount;
    const ratio = actual / suggestedCount;
    if (actual === 0) {
      issues.push({
        severity: "blocking",
        code: "MCQ_COUNT_FAR_BELOW_BLUEPRINT",
        params: { suggested: suggestedCount },
        message: `The module is set up with MCQ questions but has none (the blueprint suggested ${suggestedCount}).`,
      });
    } else if (ratio < 0.8 || ratio > 1.5) {
      issues.push({
        severity: "warning",
        code: "MCQ_COUNT_DEVIATES_FROM_BLUEPRINT",
        params: { suggested: suggestedCount, actual },
        message: `Blueprint suggested ${suggestedCount} MCQ questions but ${actual} are present. Calibration may drift; consider revising.`,
      });
    }
  }

  // Substring presence check: at least one learning objective should be
  // mentionable from the visible content. This is intentionally minimal — a
  // genuine semantic check needs an LLM. Catches "blueprint was completely
  // ignored" but not "blueprint was paraphrased."
  const objectives = (Array.isArray(blueprint.learningObjectives) ? blueprint.learningObjectives : []).filter((o) => typeof o === "string" && o.trim().length > 0);
  if (objectives.length > 0) {
    const haystack = `${content.taskText} ${content.assessorExpectedContent ?? ""}`.toLowerCase();
    const matched = objectives.filter((o) => {
      // Use the first 4 alphanumeric words of the objective as a fingerprint —
      // any tighter match would over-block paraphrased content.
      const fingerprint = o.toLowerCase().split(/\W+/).filter(Boolean).slice(0, 4).join(" ");
      return fingerprint.length > 0 && haystack.includes(fingerprint);
    });
    if (matched.length === 0) {
      issues.push({
        severity: "warning",
        code: "BLUEPRINT_OBJECTIVES_NOT_REFERENCED",
        params: { count: objectives.length },
        message: `None of the ${objectives.length} learning objective(s) from the blueprint appear in taskText or assessor guidance. Check that the generation actually consumed the blueprint.`,
      });
    }
  }

  return issues;
}

export type ModuleVersionPublishValidation = {
  valid: boolean;
  issues: ValidationIssue[];
};

// Composite pre-publish check that runs every available validator against the
// module version's content and returns a single roll-up.
//
// IMPORTANT: This gate is intentionally narrower than the generation-time
// validator. It blocks publish ONLY when the blueprint asks for MCQ questions and
// an MCQ module has none (#1211; before: below half of the suggested count, which
// is just a suggestion). Generation-time scenario/MCQ findings
// (missing assessorExpectedContent, weak distractors, etc.) surface as
// warnings only — those checks existed before this gate was wired in, and
// retroactively blocking publish on them would invalidate published modules
// that worked under the old rules. A future enhancement could promote them to
// blocking via a separate strict-mode flag.
/**
 * #896 S4: which locales a published field is missing.
 *
 * A value stored as a plain string is "written in one language, not translated yet" (#892/#905);
 * a locale object names exactly the languages it has. Both shapes are readable, which is the
 * whole reason this check can exist — before #905 an untranslated field arrived as three
 * identical copies and was indistinguishable from a translated one.
 *
 * Returns the missing locales, newest-first order irrelevant. An empty array means complete.
 */
export function missingLocalesFor(raw: string | null | undefined, sourceLocale = "nb"): string[] {
  const all = ["en-GB", "nb", "nn"];
  const parsed = localizedTextCodec.parse(raw ?? null);
  if (parsed === null) return [];
  if (typeof parsed === "string") {
    // One language, and we cannot tell which — the field carries no locale marker. Everything
    // except the author's working language is missing.
    return all.filter((locale) => locale !== sourceLocale);
  }
  return all.filter((locale) => {
    const value = parsed[locale as "en-GB" | "nb" | "nn"];
    return typeof value !== "string" || value.trim().length === 0;
  });
}

/**
 * #896 S4: the translation gate. Publishing is the moment content reaches participants, so it is
 * the right place to stop a half-translated module — and the only place where blocking costs the
 * author nothing they cannot immediately fix.
 *
 * Blocking, not a warning: a warning at publish is a warning nobody reads. The author gets the
 * exact field/locale pairs so the fix is mechanical.
 */
export function validateTranslationCompleteness(
  fields: Array<{ field: string; raw: string | null | undefined }>,
  sourceLocale = "nb",
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const { field, raw } of fields) {
    const missing = missingLocalesFor(raw, sourceLocale);
    if (missing.length > 0) {
      issues.push({
        severity: "blocking",
        code: "translation_incomplete",
        message: `${field}: missing ${missing.join(", ")}`,
        field,
        missingLocales: missing,
      });
    }
  }
  return issues;
}

/**
 * #896 S4: MCQ content is participant-facing too. An MCQ-only module whose questions exist only in
 * Norwegian is exactly as broken for an English participant as an untranslated task text — more so,
 * since for that module type the questions ARE the assessment.
 *
 * Reported per question rather than per option: "question 2 is missing nn" is something an author
 * can act on; eight separate issues for one question's stem, four options and answer is a wall.
 * `rationale` is included because it is shown in participant feedback after submission.
 */
export function validateMcqTranslationCompleteness(
  questions: Array<{
    stem?: string | null;
    optionsJson?: string | null;
    correctAnswer?: string | null;
    rationale?: string | null;
  }>,
  sourceLocale = "nb",
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  questions.forEach((question, index) => {
    const parts: Array<string | null | undefined> = [question.stem, question.correctAnswer, question.rationale];
    // optionsJson is an array of LocalizedText, each serialized in turn.
    if (question.optionsJson) {
      try {
        const options: unknown = JSON.parse(question.optionsJson);
        if (Array.isArray(options)) {
          for (const option of options) {
            parts.push(typeof option === "string" ? option : JSON.stringify(option));
          }
        }
      } catch {
        // Unparseable options are a different defect; the translation gate says nothing about it.
      }
    }
    const missing = new Set<string>();
    for (const part of parts) {
      if (part === null || part === undefined || part === "") continue;
      for (const locale of missingLocalesFor(part, sourceLocale)) missing.add(locale);
    }
    if (missing.size > 0) {
      const missingLocales = [...missing].sort();
      issues.push({
        severity: "blocking",
        code: "translation_incomplete",
        message: `mcq.question${index + 1}: missing ${missingLocales.join(", ")}`,
        field: `mcq.question${index + 1}`,
        missingLocales,
      });
    }
  });
  return issues;
}

export function validateModuleVersionForPublish(input: {
  taskText: string;
  candidateTaskConstraints?: string | null;
  assessorExpectedContent?: string | null;
  blueprint?: BlueprintLike | null;
  mcqQuestionCount: number;
  assessmentMode?: AssessmentMode | null;
  mcqQuestions?: GeneratedMcqQuestion[];
}): ModuleVersionPublishValidation {
  // Generation-time checks — included as warnings, never blocking at publish.
  const scenarioIssues = validateScenarioDraft(
    input.taskText,
    input.candidateTaskConstraints,
    input.assessorExpectedContent,
  ).issues.map((issue) => ({ ...issue, severity: "warning" as const }));

  // Blueprint checks — an MCQ module without a single question blocks; the rest are warnings (#1211).
  const blueprintIssues = validateBlueprintAgainstContent(input.blueprint, {
    taskText: input.taskText,
    assessorExpectedContent: input.assessorExpectedContent,
    mcqQuestionCount: input.mcqQuestionCount,
    assessmentMode: input.assessmentMode,
  });

  // MCQ distractor checks — warnings only at publish.
  const mcqIssues = input.mcqQuestions
    ? validateMcqDistractors(input.mcqQuestions).issues.map((issue) => ({ ...issue, severity: "warning" as const }))
    : [];

  const issues = [...scenarioIssues, ...blueprintIssues, ...mcqIssues];
  const valid = !issues.some((i) => i.severity === "blocking");
  return { valid, issues };
}

/**
 * #916: the same publish gate as #896 S4, for learning sections.
 *
 * A section is reading material the participant meets directly — there is no assessment wrapped
 * around it and no fallback surface that re-states the content in another form. A section that
 * exists only in Norwegian reaches an English participant as Norwegian, which is the exact failure
 * the module gate was built to stop. So the rule is the same rule, not a section-flavoured one.
 *
 * The field set is the section's WHOLE participant-visible surface, which is only two fields:
 *
 * | Field | Why |
 * |-------|-----|
 * | `title` | Shown in the course spine, the section reader header and the admin list |
 * | `bodyMarkdown` | The section IS its body — this is the reading material |
 *
 * Deliberately NOT gated: the localized SVG variants of the section's figures (#657). They are an
 * enhancement with a documented fallback (an un-translated drawing renders in its source language
 * rather than not at all), they are generated from the text rather than authored, and a section
 * with no figures must not be held to a different standard than one with figures.
 *
 * `bodyMarkdown` is gated only when it is present, mirroring the module gate's rule that an absent
 * optional field is not an untranslated one. A section with no body cannot be published anyway —
 * `publishSection` rejects it earlier with `section_no_content`.
 */
export function validateSectionTranslationCompleteness(
  input: { title: string | null | undefined; bodyMarkdown: string | null | undefined },
  sourceLocale = "nb",
): ValidationIssue[] {
  return validateTranslationCompleteness(
    [
      { field: "title", raw: input.title },
      ...(input.bodyMarkdown && input.bodyMarkdown.trim().length > 0
        ? [{ field: "bodyMarkdown", raw: input.bodyMarkdown }]
        : []),
    ],
    sourceLocale,
  );
}
