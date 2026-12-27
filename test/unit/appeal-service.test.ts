import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppealStatus, DecisionType, SubmissionStatus } from "../../src/db/prismaRuntime.js";
import { ConflictError, NotFoundError } from "../../src/errors/AppError.js";
import { prisma as mockPrisma } from "../../src/db/prisma.js";
import { warmModuleGraph } from "../support/moduleGraphWarmup.js";

const findOwnedSubmissionWithLatestDecision = vi.fn();
const findActiveAppealForSubmission = vi.fn();
const findOpenByUserAndModule = vi.fn();
const supersedeMany = vi.fn();
const createAppeal = vi.fn();
const updateSubmissionStatus = vi.fn();
const findUserNotificationRecipient = vi.fn();
const findAppealForClaim = vi.fn();
const markAppealInReviewGuarded = vi.fn();
const findAppealForResolution = vi.fn();
const markAppealResolvedGuarded = vi.fn();
const findAppealById = vi.fn();
const findLatestDecision = vi.fn();
const abandonWaitingSubmissions = vi.fn();
const closeOpenReviewsForResolvedAppeal = vi.fn();
const recordAuditEvent = vi.fn();
const notifyAppealStatusTransition = vi.fn();
const logOperationalEvent = vi.fn();
const appendDecisionWithLineage = vi.fn();

// #1007: ankevarsler legges på outboxen (prisma.outboxEvent.createMany) etter commit — ikke sendt
// direkte og svelget. `outboxCreateMany` er beviset.
const outboxCreateMany = vi.fn().mockResolvedValue({ count: 1 });
// #934 skive 5a-1: låsene er SQL; her går de rett gjennom den falske transaksjonen.
vi.mock("../../src/db/contentLock.js", () => import("../support/contentLockThroughTransaction.js"));

vi.mock("../../src/db/prisma.js", () => ({
  prisma: {
    $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb({ outboxEvent: { createMany: vi.fn().mockResolvedValue({ count: 1 }) } })),
    outboxEvent: { createMany: (...args: unknown[]) => outboxCreateMany(...args) },
  },
}));

vi.mock("../../src/modules/appeal/appealRepository.js", () => ({
  appealRepository: {
    findOwnedSubmissionWithLatestDecision,
    findActiveAppealForSubmission,
    findOpenByUserAndModule,
    supersedeMany,
    findUserNotificationRecipient,
    findAppealForClaim,
    markAppealInReviewGuarded,
    findAppealForResolution,
  },
  // #1152: anken opprettes under deltakerlåsen, med en egen skriver, og sjekken av en åpen anke står i samme transaksjon.
  createAppealWriter: () => ({ createAppeal }),
  // 2.170.0: modulen og kursene den står i. `null` = ingen modul å sjekke (anken går).
  findModuleAppealScope: async () => null,
  createAppealRepository: () => ({
    findActiveAppealForSubmission,
    updateSubmissionStatus,
    markAppealResolvedGuarded,
    findAppealById,
    findLatestDecision,
    abandonWaitingSubmissions,
    findOpenByUserAndModule,
    supersedeMany,
  }),
}));

// #1218: lukkingen av den manuelle vurderingen måles mot databasen i m2-appeal-last-word-1212-1218.
vi.mock("../../src/modules/review/index.js", () => ({ closeOpenReviewsForResolvedAppeal }));

vi.mock("../../src/services/auditService.js", () => ({
  recordAuditEvent,
}));

vi.mock("../../src/modules/assessment/decisionLineageService.js", () => ({
  appendDecisionWithLineage,
}));

vi.mock("../../src/modules/certification/index.js", () => ({
  notifyAppealStatusTransition,
}));

vi.mock("../../src/observability/operationalLog.js", () => ({
  logOperationalEvent,
}));

// #994: modulgrafen leses her, ikke i første test. Se test/support/moduleGraphWarmup.ts.
warmModuleGraph(() => import("../../src/modules/appeal/appealService.js"));

describe("appeal service", () => {
  beforeEach(() => {
    findOwnedSubmissionWithLatestDecision.mockReset();
    findActiveAppealForSubmission.mockReset();
    findOpenByUserAndModule.mockReset();
    supersedeMany.mockReset();
    createAppeal.mockReset();
    updateSubmissionStatus.mockReset();
    findUserNotificationRecipient.mockReset();
    findAppealForClaim.mockReset();
    markAppealInReviewGuarded.mockReset();
    findAppealForResolution.mockReset();
    markAppealResolvedGuarded.mockReset();
    findAppealById.mockReset();
    // #1218: det nyeste vedtaket leses på nytt under låsen. Samme som det første oppslaget gir, der testen ikke sier noe annet.
    findLatestDecision.mockReset().mockResolvedValue({ id: "decision-1", submissionId: "submission-1" });
    abandonWaitingSubmissions.mockReset().mockResolvedValue({ count: 1 });
    closeOpenReviewsForResolvedAppeal.mockReset().mockResolvedValue(0);
    recordAuditEvent.mockReset();
    notifyAppealStatusTransition.mockReset();
    outboxCreateMany.mockClear();
    logOperationalEvent.mockReset();
    appendDecisionWithLineage.mockReset();
    vi.mocked(mockPrisma.$transaction).mockReset();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    // #946: ankeoppgjøret legger kursfullførings-sjekken på outboxen INNE i transaksjonen, så den
    // falske tx-klienten må ha tabellen. `beforeEach` overstyrte mocken fra registreringen over.
    vi.mocked(mockPrisma.$transaction).mockImplementation((cb: any) =>
      cb({ outboxEvent: { createMany: vi.fn().mockResolvedValue({ count: 1 }) } }));
  });

  it("rejects appeal creation when the submission is missing", async () => {
    findOwnedSubmissionWithLatestDecision.mockResolvedValue(null);

    const { createSubmissionAppeal } = await import("../../src/modules/appeal/appealService.js");

    await expect(
      createSubmissionAppeal({
        submissionId: "submission-1",
        appealedById: "user-1",
        appealReason: "I want this reviewed.",
      }),
    ).rejects.toBeInstanceOf(NotFoundError);

    expect(createAppeal).not.toHaveBeenCalled();
    expect(updateSubmissionStatus).not.toHaveBeenCalled();
  });

  it("creates an appeal, updates the submission, and queues the notification on the outbox (#1007)", async () => {
    findOwnedSubmissionWithLatestDecision.mockResolvedValue({
      id: "submission-1",
      decisions: [{ id: "decision-1" }],
      module: { title: "Test Module" },
    });
    findActiveAppealForSubmission.mockResolvedValue(null);
    createAppeal.mockResolvedValue({
      id: "appeal-1",
      appealStatus: AppealStatus.OPEN,
    });
    updateSubmissionStatus.mockResolvedValue({ id: "submission-1" });
    findUserNotificationRecipient.mockResolvedValue({
      id: "user-1",
      email: "user-1@company.com",
      name: "User One",
    });
    // #1007: sendes ikke direkte lenger — en feil her ville vært leveringsarbeiderens sak.
    notifyAppealStatusTransition.mockRejectedValue(new Error("skal ikke kalles"));

    const { createSubmissionAppeal } = await import("../../src/modules/appeal/appealService.js");

    const result = await createSubmissionAppeal({
      submissionId: "submission-1",
      appealedById: "user-1",
      appealReason: "I want this reviewed.",
    });

    expect(createAppeal).toHaveBeenCalledWith({
      submissionId: "submission-1",
      appealedById: "user-1",
      appealReason: "I want this reviewed.",
      appealStatus: AppealStatus.OPEN,
    });
    expect(updateSubmissionStatus).toHaveBeenCalledWith("submission-1", SubmissionStatus.UNDER_REVIEW);
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "appeal",
        entityId: "appeal-1",
        action: "appeal_created",
      }),
      expect.anything(), // tx client passed for transactional audit
    );
    // #1007: før sto det her at pipeline-feilen ble LOGGET og svelget. Nå finnes ingen direkte
    // sending å svelge: varselet er en outbox-rad, og leveringsarbeideren prøver på nytt.
    expect(notifyAppealStatusTransition).not.toHaveBeenCalled();
    expect(logOperationalEvent).not.toHaveBeenCalledWith("participant_notification_pipeline_failed", expect.anything(), "error");
    const ankeRader = outboxCreateMany.mock.calls
      .flatMap((c) => (c[0] as { data: Array<{ type: string; payloadJson: string }> }).data)
      .filter((r) => r.type === "appeal_notification");
    expect(ankeRader).toHaveLength(1);
    expect(JSON.parse(ankeRader[0].payloadJson)).toMatchObject({
      appealId: "appeal-1",
      submissionId: "submission-1",
      previousStatus: null,
      currentStatus: AppealStatus.OPEN,
      recipientUserId: "user-1",
      recipientEmail: "user-1@company.com",
    });
    expect(result).toEqual({
      id: "appeal-1",
      appealStatus: AppealStatus.OPEN,
    });
  });

  it("wraps appeal creation and submission status update in a single transaction", async () => {
    findOwnedSubmissionWithLatestDecision.mockResolvedValue({
      id: "submission-1",
      decisions: [{ id: "decision-1" }],
      module: { title: "Test Module" },
    });
    findActiveAppealForSubmission.mockResolvedValue(null);
    createAppeal.mockResolvedValue({ id: "appeal-1", appealStatus: AppealStatus.OPEN });
    updateSubmissionStatus.mockResolvedValue({ id: "submission-1" });
    findUserNotificationRecipient.mockResolvedValue(null);

    const { createSubmissionAppeal } = await import("../../src/modules/appeal/appealService.js");

    await createSubmissionAppeal({
      submissionId: "submission-1",
      appealedById: "user-1",
      appealReason: "Appeal reason.",
    });

    // Both writes must occur inside prisma.$transaction
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(createAppeal).toHaveBeenCalledTimes(1);
    expect(updateSubmissionStatus).toHaveBeenCalledTimes(1);
  });

  it("2.170.0: anke stoppes når modulen er arkivert eller bare står i arkiverte kurs; kontroll: ett aktivt kurs eller ingen kurs slipper gjennom", async () => {
    const { assertAppealAllowed } = await import("../../src/modules/appeal/appealService.js");
    const archived = { archived: true };
    const active = { archived: false };
    const stopped = (module: Parameters<typeof assertAppealAllowed>[0]) => {
      try { assertAppealAllowed(module); return null; } catch (error) { return (error as { code?: string }).code ?? "ukjent"; }
    };
    expect(stopped({ archivedAt: new Date(), courses: [active] })).toBe("appeal_course_archived");
    expect(stopped({ archivedAt: null, courses: [archived, archived] })).toBe("appeal_course_archived");
    expect(stopped({ archivedAt: null, courses: [archived, active] })).toBeNull();
    expect(stopped({ archivedAt: null, courses: [] })).toBeNull();
    expect(stopped(null)).toBeNull();
  });

  it("rejects claim when the appeal is already assigned to another handler", async () => {
    findAppealForClaim.mockResolvedValue({
      id: "appeal-1",
      submissionId: "submission-1",
      appealStatus: AppealStatus.IN_REVIEW,
      claimedAt: new Date("2026-03-11T09:00:00.000Z"),
      resolvedById: "handler-2",
      appealedBy: {
        id: "user-1",
        email: "user-1@company.com",
        name: "User One",
      },
    });

    const { claimAppeal } = await import("../../src/modules/appeal/appealService.js");

    await expect(claimAppeal("appeal-1", "handler-1")).rejects.toMatchObject({
      code: "appeal_already_assigned",
    });

    expect(markAppealInReviewGuarded).not.toHaveBeenCalled();
  });

  it("resolves an appeal by creating a new immutable decision and completing the submission", async () => {
    findAppealForResolution.mockResolvedValue({
      id: "appeal-1",
      appealStatus: AppealStatus.IN_REVIEW,
      resolvedById: "handler-1",
      appealedBy: {
        id: "user-1",
        email: "user-1@company.com",
        name: "User One",
      },
      submission: {
        decisions: [
          {
            id: "decision-1",
            submissionId: "submission-1",
            moduleVersionId: "module-version-1",
            rubricVersionId: "rubric-version-1",
            promptTemplateVersionId: "prompt-version-1",
            mcqScaledScore: 30,
            practicalScaledScore: 42,
            totalScore: 72,
            redFlagsJson: "[]",
          },
        ],
        module: { title: "Test Module" },
      },
    });
    appendDecisionWithLineage.mockResolvedValue({
      id: "decision-2",
      passFailTotal: true,
      decisionType: DecisionType.APPEAL_RESOLUTION,
    });
    markAppealResolvedGuarded.mockResolvedValue({ count: 1 });
    findAppealById.mockResolvedValue({
      id: "appeal-1",
      appealStatus: AppealStatus.RESOLVED,
    });
    notifyAppealStatusTransition.mockResolvedValue(undefined);

    const { resolveAppeal } = await import("../../src/modules/appeal/appealService.js");

    const result = await resolveAppeal({
      appealId: "appeal-1",
      handlerId: "handler-1",
      passFailTotal: true,
      decisionReason: "Appeal accepted.",
    });

    expect(appendDecisionWithLineage).toHaveBeenCalledWith(
      expect.objectContaining({
        parentDecision: expect.objectContaining({ id: "decision-1", submissionId: "submission-1" }),
        decisionType: DecisionType.APPEAL_RESOLUTION,
        passFailTotal: true,
        decisionReason: "Appeal accepted.",
        finalisedById: "handler-1",
        finalisedAt: expect.any(Date),
        auditAction: "appeal_resolution_decision_created",
      }),
      expect.anything(),
    );
    expect(markAppealResolvedGuarded).toHaveBeenCalledWith(
      "appeal-1",
      "handler-1",
      expect.any(Date),
      false,
    );
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "appeal",
        entityId: "appeal-1",
        action: "appeal_resolved",
      }),
      expect.anything(),
    );
    // #1007: varselet ligger på outboxen med hele inputen — ikke sendt direkte.
    expect(notifyAppealStatusTransition).not.toHaveBeenCalled();
    const ankeRader = outboxCreateMany.mock.calls
      .flatMap((c) => (c[0] as { data: Array<{ type: string; payloadJson: string }> }).data)
      .filter((r) => r.type === "appeal_notification");
    expect(ankeRader).toHaveLength(1);
    expect(JSON.parse(ankeRader[0].payloadJson)).toMatchObject({
      appealId: "appeal-1",
      submissionId: "submission-1",
      previousStatus: AppealStatus.IN_REVIEW,
      currentStatus: AppealStatus.RESOLVED,
      recipientUserId: "user-1",
      passFailTotal: true,
      // #1206: e-posten leser resolutionNote; den skal bære begrunnelsen til deltakeren.
      resolutionNote: "Appeal accepted.",
    });
    expect(result).toEqual({
      appeal: {
        id: "appeal-1",
        appealStatus: AppealStatus.RESOLVED,
      },
      resolutionDecision: {
        id: "decision-2",
        passFailTotal: true,
        decisionType: DecisionType.APPEAL_RESOLUTION,
      },
    });
  });

  it("rejects claim when appeal is superseded", async () => {
    findAppealForClaim.mockResolvedValue({
      id: "appeal-1",
      submissionId: "submission-1",
      appealStatus: AppealStatus.SUPERSEDED,
      claimedAt: null,
      resolvedById: null,
      appealedBy: { id: "user-1", email: "user@company.com", name: "User" },
      submission: { module: { title: "Module" } },
    });

    const { claimAppeal } = await import("../../src/modules/appeal/appealService.js");

    await expect(claimAppeal("appeal-1", "handler-1")).rejects.toMatchObject({
      code: "appeal_already_resolved",
    });
    expect(markAppealInReviewGuarded).not.toHaveBeenCalled();
  });

  it("supersedes open appeals for a user+module", async () => {
    findOpenByUserAndModule.mockResolvedValue([
      { id: "appeal-1", submissionId: "submission-old-1" },
    ]);
    supersedeMany.mockResolvedValue({ count: 1 });
    recordAuditEvent.mockResolvedValue({});

    const { supersedeEligibleAppealsForRetake } = await import("../../src/modules/appeal/appealService.js");

    const count = await supersedeEligibleAppealsForRetake("user-1", "module-1", "submission-new", {} as never);

    expect(count).toBe(1);
    expect(supersedeMany).toHaveBeenCalledWith(["appeal-1"], "submission-new", expect.any(Date));
    // #1212: og det gamle forsøket er forlatt.
    expect(abandonWaitingSubmissions).toHaveBeenCalledWith(["submission-old-1"]);
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      entityType: "appeal",
      action: "appeal_superseded",
      metadata: expect.objectContaining({ newSubmissionId: "submission-new" }),
    }), {});
  });

  it("returns 0 when no open appeals exist for the user+module", async () => {
    findOpenByUserAndModule.mockResolvedValue([]);

    const { supersedeEligibleAppealsForRetake } = await import("../../src/modules/appeal/appealService.js");

    const count = await supersedeEligibleAppealsForRetake("user-1", "module-1", "submission-new", {} as never);

    expect(count).toBe(0);
    expect(supersedeMany).not.toHaveBeenCalled();
  });
});
