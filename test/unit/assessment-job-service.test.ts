import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { warmModuleGraph } from "../support/moduleGraphWarmup.js";
import { decisionReason, decisionReasonCodes } from "../../src/modules/assessment/decisionReason.js";

const findNextRunnableJob = vi.fn();
const tryLockPendingJob = vi.fn();
const findAssessmentJobWithSubmissionOrThrow = vi.fn();
const updateSubmissionStatus = vi.fn();
const createLlmEvaluation = vi.fn();
const markJobSucceeded = vi.fn();
const countJobsByStatus = vi.fn();
const markJobForRetryOrFailure = vi.fn();
const findAssessmentJobOrThrow = vi.fn();
const findDecisionIdForSubmission = vi.fn();
const createAssessmentDecision = vi.fn();
const evaluatePracticalWithLlm = vi.fn();
const generateModelAnswer = vi.fn();
const recordAuditEvent = vi.fn();
const logOperationalEvent = vi.fn();
const enqueueOutboxEvents = vi.fn();

vi.mock("../../src/modules/assessment/assessmentJobRepository.js", () => {
  const repo = {
    findNextRunnableJob,
    tryLockPendingJob,
    findAssessmentJobWithSubmissionOrThrow,
    updateSubmissionStatus,
    createLlmEvaluation,
    markJobSucceeded,
    countJobsByStatus,
    markJobForRetryOrFailure,
    findAssessmentJobOrThrow,
    // #953 krav 2: motoren spør nå om innleveringen allerede er avgjort før den rører den.
    // Standard er «ingen vedtak» — ellers ville testene under stoppet før de måler noe.
    findDecisionIdForSubmission,
    countStuckFailedAssessments: vi.fn().mockResolvedValue(0),
    findExpiredRunningJobs: vi.fn().mockResolvedValue([]),
    resetExpiredJob: vi.fn().mockResolvedValue(undefined),
    findLongRunningJobs: vi.fn().mockResolvedValue([]),
  };
  // #803: createLlmEvaluation now runs inside runInTransaction via createAssessmentJobRepository(tx).
  return { assessmentJobRepository: repo, createAssessmentJobRepository: () => repo };
});

// #803: run the transaction callback inline with a throwaway tx client.
vi.mock("../../src/db/transaction.js", () => ({
  runInTransaction: (cb: (tx: unknown) => unknown) => cb({}),
}));

vi.mock("../../src/modules/assessment/decisionService.js", () => ({
  createAssessmentDecision,
}));

// #795: the decision path enqueues its side effects to the outbox — mock it so the unit test needs no DB.
vi.mock("../../src/modules/outbox/outboxService.js", () => ({
  enqueueOutboxEvents,
  OUTBOX_EVENT_TYPES: {
    assessmentNotification: "assessment_notification",
    courseCompletionCheck: "course_completion_check",
  },
}));

vi.mock("../../src/modules/assessment/llmAssessmentService.js", () => ({
  evaluatePracticalWithLlm,
  generateModelAnswer,
}));

vi.mock("../../src/services/auditService.js", () => ({
  recordAuditEvent,
}));

vi.mock("../../src/observability/operationalLog.js", () => ({
  logOperationalEvent,
}));

vi.mock("../../src/modules/assessment/sensitiveDataMaskingService.js", () => ({
  preprocessSensitiveDataForLlm: vi.fn((input) => ({
    payload: {
      responseJson: input.responseJson,
    },
    maskingEnabled: false,
    maskingApplied: false,
    totalMatches: 0,
    ruleHits: [],
    fieldsMasked: [],
  })),
}));

vi.mock("../../src/utils/hash.js", () => ({
  sha256: vi.fn(() => "hash"),
}));

vi.mock("../../src/modules/certification/index.js", () => ({
  notifyAssessmentResult: vi.fn().mockResolvedValue(undefined),
}));

function buildSubmissionFixture() {
  return {
    id: "submission-1",
    userId: "user-1",
    moduleId: "module-1",
    moduleVersionId: "module-version-1",
    locale: "nb",
    submittedAt: new Date("2026-03-13T22:00:00.000Z"),
    responseJson: JSON.stringify({ response: "raw text", reflection: "reflection text", promptExcerpt: "prompt excerpt" }),
    user: {
      email: "participant@company.com",
      name: "Test Participant",
    },
    moduleVersion: {
      rubricVersionId: "rubric-version-1",
      promptTemplateVersionId: "prompt-version-1",
      taskText: "Task text",
      assessorExpectedContent: "Guidance text",
      assessmentPolicyJson: null,
      submissionSchemaJson: null,
      module: {
        title: "Test Module",
      },
      promptTemplateVersion: {
        systemPrompt: "system",
        userPromptTemplate: "template",
        examplesJson: "[]",
      },
      rubricVersion: {
        criteriaJson: JSON.stringify({
          relevance_for_case: "0-4",
          quality_and_utility: "0-4",
          iteration_and_improvement: "0-4",
          human_quality_assurance: "0-4",
          responsible_use: "0-4",
        }),
        scalingRuleJson: JSON.stringify({ practical_weight: 70, max_total: 20 }),
      },
    },
    mcqAttempts: [
      {
        id: "attempt-1",
        scaledScore: 0,
        percentScore: 0,
        completedAt: new Date("2026-03-13T22:42:23.669Z"),
      },
    ],
  };
}

function buildLlmResult(overrides: Record<string, unknown> = {}) {
  return {
    module_id: "module-1",
    rubric_scores: {
      relevance_for_case: 0,
      quality_and_utility: 0,
      iteration_and_improvement: 0,
      human_quality_assurance: 0,
      responsible_use: 0,
    },
    rubric_total: 0,
    practical_score_scaled: 0,
    pass_fail_practical: false,
    criterion_rationales: {
      relevance_for_case: "Submission lacks required practical reflection and MCQ completion; content is largely unrelated.",
      quality_and_utility: "Response is incoherent, not actionable, and provides no evaluative insights.",
      iteration_and_improvement: "No iteration steps, revisions, or QA notes are documented.",
      human_quality_assurance: "No QA process described; cannot verify correctness or reliability.",
      responsible_use: "No discussion of responsible AI use or data handling evident.",
    },
    improvement_advice: [
      "Provide structured reflection addressing the MCQ and explicitly note iteration steps.",
    ],
    red_flags: [],
    manual_review_recommended: true,
    confidence_note:
      "Very low confidence in assessment due to minimal and non-specific submission; requires resubmission.",
    evidence_sufficiency: "insufficient",
    recommended_outcome: "fail",
    manual_review_reason_code: "insufficient_evidence",
    ...overrides,
  };
}

// #994: modulgrafen leses her, ikke i første test. Se test/support/moduleGraphWarmup.ts.
warmModuleGraph(() => import("../../src/modules/assessment/assessmentJobService.js"));

describe("assessment job service traffic-light policy", () => {
  beforeEach(() => {
    vi.resetModules();
    findNextRunnableJob.mockReset();
    tryLockPendingJob.mockReset();
    findAssessmentJobWithSubmissionOrThrow.mockReset();
    updateSubmissionStatus.mockReset();
    createLlmEvaluation.mockReset();
    markJobSucceeded.mockReset();
    countJobsByStatus.mockReset();
    markJobForRetryOrFailure.mockReset();
    findAssessmentJobOrThrow.mockReset();
    // #953 krav 2: standard er «ingen vedtak fra før» — ellers ville motoren stoppet før
    // testene under måler noe som helst.
    findDecisionIdForSubmission.mockReset().mockResolvedValue(null);
    createAssessmentDecision.mockReset();
    evaluatePracticalWithLlm.mockReset();
    recordAuditEvent.mockReset();
    logOperationalEvent.mockReset();
    enqueueOutboxEvents.mockReset().mockResolvedValue({ count: 2 });

    findNextRunnableJob.mockResolvedValue({
      id: "job-1",
      submissionId: "submission-1",
    });
    tryLockPendingJob.mockResolvedValue({ count: 1 });
    findAssessmentJobWithSubmissionOrThrow.mockResolvedValue({
      id: "job-1",
      submission: buildSubmissionFixture(),
    });
    createLlmEvaluation.mockResolvedValue({ id: "llm-eval-1" });
    markJobSucceeded.mockResolvedValue({ count: 1 });
    countJobsByStatus.mockResolvedValue(0);
    createAssessmentDecision.mockResolvedValue({
      decision: { id: "decision-1" },
      needsManualReview: false,
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // #953, spesifikasjonens krav 2: «Ikke rør en innlevering med et endelig vedtak fra før.»
  //
  // ⚠️ Scenarioet er ikke teoretisk. Vedtakstransaksjonen kan COMMITE rett før tidsgrensen utløper
  // uten at kjøringen rekker å returnere. Runneren ser en deadline-feil, setter jobben PENDING, og
  // gjenforsøket starter med friskt gjerde — uten denne vakta ville det overskrevet COMPLETED med
  // PROCESSING og skrevet dom nummer to, som kan være motsatt av den første.
  it("rører ikke en innlevering som allerede har et vedtak (#953 krav 2)", async () => {
    findDecisionIdForSubmission.mockResolvedValue({ id: "decision-fra-foer" });
    // Rigg resten slik at kjøringen VILLE gått igjennom uten vakta. Ellers stopper den på en
    // umocket avhengighet, og testen blir rød av feil grunn — den ville målt at fiksturen er
    // mangelfull, ikke at vakta virker.
    evaluatePracticalWithLlm.mockResolvedValue(buildLlmResult({}));
    findAssessmentJobOrThrow.mockResolvedValue({ id: "job-1", attempts: 1, maxAttempts: 6, availableAt: new Date() });
    markJobForRetryOrFailure.mockResolvedValue({ count: 1 });

    const { processNextJob } = await import("../../src/modules/assessment/assessmentJobService.js");

    await processNextJob();

    expect(updateSubmissionStatus).not.toHaveBeenCalled();
    expect(evaluatePracticalWithLlm).not.toHaveBeenCalled();
    expect(createAssessmentDecision).not.toHaveBeenCalled();
    // Jobben skal regnes som FERDIG, ikke feilet — en feilet jobb ville blitt forsøkt igjen i evighet.
    expect(markJobSucceeded).toHaveBeenCalled();
    expect(markJobForRetryOrFailure).not.toHaveBeenCalled();
  });

  it("#1177 skive 2: e-posten om vurderingen har tittelen i versjonen deltakeren leverte på, ikke arbeidstittelen", async () => {
    const submission = buildSubmissionFixture();
    findAssessmentJobWithSubmissionOrThrow.mockResolvedValue({
      id: "job-1",
      submission: { ...submission, moduleVersion: { ...submission.moduleVersion, title: "Versjonstittel", description: null } },
    });
    evaluatePracticalWithLlm.mockResolvedValue(buildLlmResult({ rubric_total: 0, practical_score_scaled: 0 }));
    const { processNextJob } = await import("../../src/modules/assessment/assessmentJobService.js");
    expect(await processNextJob()).toBe(true);
    // Tittelen fryses i utboksen når hendelsen legges inn.
    const queued = JSON.stringify(enqueueOutboxEvents.mock.calls);
    expect(queued).toContain("Versjonstittel");
    expect(queued).not.toContain("Test Module");
  });

  it("KONTROLL #1177: en versjon fra gammel kode (uten tittel) gir modulens tittel", async () => {
    evaluatePracticalWithLlm.mockResolvedValue(buildLlmResult({ rubric_total: 0, practical_score_scaled: 0 }));
    const { processNextJob } = await import("../../src/modules/assessment/assessmentJobService.js");
    expect(await processNextJob()).toBe(true);
    expect(JSON.stringify(enqueueOutboxEvents.mock.calls)).toContain("Test Module");
  });

  it("keeps clearly insufficient submissions red even when primary and secondary disagree", async () => {
    evaluatePracticalWithLlm
      .mockResolvedValueOnce(
        buildLlmResult({
          rubric_total: 0,
          practical_score_scaled: 0,
        }),
      )
      .mockResolvedValueOnce(
        buildLlmResult({
          rubric_total: 3,
          practical_score_scaled: 10.5,
          confidence_note:
            "Low confidence due to minimal content and missing assessment artifacts; requires request for expanded submission to reassess.",
        }),
      );

    const { processNextJob } = await import("../../src/modules/assessment/assessmentJobService.js");

    const processed = await processNextJob();

    expect(processed).toBe(true);
    expect(evaluatePracticalWithLlm).toHaveBeenCalledTimes(1);
    expect(createAssessmentDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        submissionId: "submission-1",
        forceManualReviewReason: undefined,
        llmResult: expect.objectContaining({
          practical_score_scaled: 0,
          pass_fail_practical: false,
        }),
      }),
    );
  });

  it("keeps clearly insufficient submissions red for the exact staging phrase 'additional material required for a reliable assessment'", async () => {
    evaluatePracticalWithLlm
      .mockResolvedValueOnce(
        buildLlmResult({
          confidence_note:
            "Low confidence in scoring due to minimal content; additional material required for a reliable assessment.",
        }),
      )
      .mockResolvedValueOnce(
        buildLlmResult({
          rubric_total: 0,
          practical_score_scaled: 0,
          confidence_note:
            "Low confidence in scoring due to minimal content; additional material required for a reliable assessment.",
        }),
      );

    const { processNextJob } = await import("../../src/modules/assessment/assessmentJobService.js");

    const processed = await processNextJob();

    expect(processed).toBe(true);
    expect(evaluatePracticalWithLlm).toHaveBeenCalledTimes(1);
    expect(createAssessmentDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        submissionId: "submission-1",
        forceManualReviewReason: undefined,
        llmResult: expect.objectContaining({
          practical_score_scaled: 0,
          pass_fail_practical: false,
        }),
      }),
    );
  });

  it("skips secondary assessment and stays red when Azure returns only insufficiency/completeness red flags", async () => {
    evaluatePracticalWithLlm.mockResolvedValueOnce(
      buildLlmResult({
        red_flags: [
          {
            code: "incomplete_submission",
            severity: "high",
            description: "Submission lacks MCQ answers, reflection depth, and QA notes.",
          },
          {
            code: "extremely_low_content",
            severity: "high",
            description: "Minimal content provided; insufficient basis for evaluation.",
          },
        ],
        recommended_outcome: "manual_review",
        manual_review_reason_code: "insufficient_evidence",
        confidence_note:
          "Very low confidence in automated scoring due to lack of content; human review required.",
      }),
    );

    const { processNextJob } = await import("../../src/modules/assessment/assessmentJobService.js");

    const processed = await processNextJob();

    expect(processed).toBe(true);
    expect(evaluatePracticalWithLlm).toHaveBeenCalledTimes(1);
    expect(createAssessmentDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        submissionId: "submission-1",
        forceManualReviewReason: undefined,
        llmResult: expect.objectContaining({
          red_flags: expect.arrayContaining([
            expect.objectContaining({
              code: "incomplete_submission",
              severity: "high",
            }),
            expect.objectContaining({
              code: "extremely_low_content",
              severity: "high",
            }),
          ]),
          recommended_outcome: "manual_review",
          manual_review_reason_code: "insufficient_evidence",
        }),
      }),
    );
  });

  it("keeps legitimately ambiguous submissions yellow when primary and secondary disagree materially", async () => {
    evaluatePracticalWithLlm
      .mockResolvedValueOnce(
        buildLlmResult({
          rubric_total: 8,
          practical_score_scaled: 28,
          pass_fail_practical: false,
          evidence_sufficiency: "uncertain",
          recommended_outcome: "manual_review",
          manual_review_reason_code: "low_confidence",
          confidence_note: "Low confidence due to ambiguous evidence and inconsistent quality signals.",
          criterion_rationales: {
            relevance_for_case: "Some relevant evidence exists, but alignment is incomplete.",
            quality_and_utility: "Useful content exists, but practical value is inconsistent.",
            iteration_and_improvement: "Some iteration is visible, but not enough to be reliable.",
            human_quality_assurance: "QA is mentioned but only partially evidenced.",
            responsible_use: "No strong safety concerns evident.",
          },
        }),
      )
      .mockResolvedValueOnce(
        buildLlmResult({
          rubric_total: 13,
          practical_score_scaled: 45.5,
          pass_fail_practical: true,
          evidence_sufficiency: "uncertain",
          recommended_outcome: "manual_review",
          manual_review_reason_code: "low_confidence",
          manual_review_recommended: false,
          confidence_note: "Medium confidence due to mixed but substantive evidence.",
          criterion_rationales: {
            relevance_for_case: "Response is mostly aligned to the task.",
            quality_and_utility: "Submission has practical utility with several omissions.",
            iteration_and_improvement: "Iteration exists but remains incomplete.",
            human_quality_assurance: "QA signals are present but inconsistent.",
            responsible_use: "Responsible-use handling appears acceptable.",
          },
          improvement_advice: ["Clarify evidence gaps and provide stronger QA notes."],
        }),
      );

    const { processNextJob } = await import("../../src/modules/assessment/assessmentJobService.js");

    const processed = await processNextJob();

    expect(processed).toBe(true);
    expect(evaluatePracticalWithLlm).toHaveBeenCalledTimes(2);
    expect(createAssessmentDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        submissionId: "submission-1",
        forceManualReviewReason: decisionReason(
          decisionReasonCodes.manualReviewLlmDisagreement,
          "Automatically routed to manual review due to disagreement between primary and secondary LLM assessments.",
        ),
        llmResult: expect.objectContaining({
          practical_score_scaled: 45.5,
          pass_fail_practical: true,
        }),
      }),
    );
  });
});
