import { DecisionType, ReviewStatus, SubmissionStatus } from "../../db/prismaRuntime.js";
import { allLocaleValues } from "../../i18n/allLocaleValues.js";
import { ConflictError, NotFoundError } from "../../errors/AppError.js";
import { CLOSED_BY_APPEAL_PREFIX, manualReviewRepository, createManualReviewRepository } from "./manualReviewRepository.js";
import type { DbTransactionClient } from "../../db/transaction.js";
import { runLearnerWrite, type LearnerTx } from "../../db/contentLock.js";
import { recordAuditEvent } from "../../services/auditService.js";
import { appendDecisionWithLineage } from "../assessment/decisionLineageService.js";
import { enqueueOutboxEvents, OUTBOX_EVENT_TYPES } from "../outbox/outboxService.js";
import { logOperationalEvent } from "../../observability/operationalLog.js";
import { operationalEvents } from "../../observability/operationalEvents.js";
import { auditActions, auditEntityTypes } from "../../observability/auditEvents.js";
import { localizeContentText } from "../../i18n/content.js";
import { normalizeLocale } from "../../i18n/locale.js";
import { toManualReviewWorkspaceView } from "./manualReviewReadModels.js";
import { publishedModuleTitle, submissionModuleTitle } from "../content/moduleTitle.js";

export async function listManualReviewQueue(input: {
  statuses: Array<"OPEN" | "IN_REVIEW" | "RESOLVED" | "SUPERSEDED">;
  limit: number;
  locale: string;
}) {
  const reviews = await manualReviewRepository.findManualReviewQueue(input.statuses, input.limit);

  return reviews.map((review) => ({
    id: review.id,
    reviewStatus: review.reviewStatus,
    triggerReason: review.triggerReason,
    createdAt: review.createdAt,
    reviewedAt: review.reviewedAt,
    reviewer: review.reviewer,
    submission: {
      id: review.submission.id,
      submittedAt: review.submission.submittedAt,
      submissionStatus: review.submission.submissionStatus,
      user: review.submission.user,
      // #1177 skive 2: den nyeste publiserte versjonens tittel, som klagekøen; feltene listes ut så beskrivelsen og versjonene
      // fra utvalget ikke går ut i køen.
      module: {
        id: review.submission.module.id,
        title:
          localizeContentText(normalizeLocale(input.locale) ?? "en-GB", publishedModuleTitle(review.submission.module)) ??
          publishedModuleTitle(review.submission.module),
        // #1027: se klagekøen. #1022 lokaliserte tittelen her, men gjorde samtidig køsøket
        // smalere — det gikk før over den rå JSON-strengen og traff på tvers av alle språk.
        titleSearch: allLocaleValues(publishedModuleTitle(review.submission.module)),
      },
      latestDecision: review.submission.decisions[0] ?? null,
    },
  }));
}

export async function getManualReviewWorkspace(reviewId: string) {
  return manualReviewRepository.findManualReviewWorkspace(reviewId);
}

export async function getManualReviewWorkspaceView(reviewId: string, locale: string) {
  const workspace = await getManualReviewWorkspace(reviewId);

  return workspace ? toManualReviewWorkspaceView(workspace, locale) : null;
}

/** Hvorfor en lukket sak ikke kan tas eller avgjøres. #1218: en sak lukket av en anke sier det, så vurdereren vet hva som skjedde. */
function closedReviewError(review: { overrideReason?: string | null }) {
  return review.overrideReason?.startsWith(CLOSED_BY_APPEAL_PREFIX)
    ? new ConflictError(
        "review_closed_by_appeal",
        "The appeal of this submission has been resolved, which closed the manual review. Nothing was saved.",
      )
    : new ConflictError("review_already_resolved", "Manual review is already resolved.");
}

function isClosedReview(review: { reviewStatus: string }) {
  return review.reviewStatus === ReviewStatus.RESOLVED || review.reviewStatus === ReviewStatus.SUPERSEDED;
}

export async function claimManualReview(reviewId: string, reviewerId: string, isAdmin = false) {
  const review = await manualReviewRepository.findManualReviewForClaim(reviewId);
  if (!review) {
    throw new NotFoundError("Manual review");
  }
  if (isClosedReview(review)) throw closedReviewError(review);
  const previousReviewerId = review.reviewerId;
  if (previousReviewerId && previousReviewerId !== reviewerId) {
    if (!isAdmin) {
      throw new ConflictError("review_already_assigned", "Manual review is already assigned to another reviewer.");
    }
    await recordAuditEvent({
      entityType: auditEntityTypes.manualReview,
      entityId: reviewId,
      action: auditActions.manualReview.adminTakeover,
      actorId: reviewerId,
      metadata: { submissionId: review.submissionId, previousReviewerId, newReviewerId: reviewerId },
    });
  }

  // #791: atomic guarded claim. count===0 → a concurrent reviewer claimed first → we lost the race.
  // #803: the guarded claim + its audit commit atomically.
  // #1220: under deltakerlåsen, som alt annet som endrer saken. Uten den kunne saken bli tatt mellom at anken leste den og lukket den, og
  // revisjonssporet sa da at ingen hadde den.
  return runLearnerWrite(review.submission.userId, async (tx) => {
    const repo = createManualReviewRepository(tx);
    const claimResult = await repo.markManualReviewClaimedGuarded(
      reviewId,
      reviewerId,
      ReviewStatus.IN_REVIEW,
      isAdmin,
    );
    if (claimResult.count === 0) {
      // Saken kan også være lukket imens (en avgjort anke, et nytt forsøk), ikke bare tatt av en annen.
      const current = await repo.findManualReviewById(reviewId);
      if (isClosedReview(current)) throw closedReviewError(current);
      throw new ConflictError("review_already_assigned", "This manual review was just claimed by another reviewer.");
    }
    const claimed = await repo.findManualReviewById(reviewId);

    await recordAuditEvent(
      {
        entityType: auditEntityTypes.manualReview,
        entityId: claimed.id,
        action: auditActions.manualReview.claimed,
        actorId: reviewerId,
        metadata: {
          submissionId: review.submissionId,
          reviewStatus: claimed.reviewStatus,
        },
      },
      tx,
    );

    return claimed;
  });
}

export async function finalizeManualReviewOverride(input: {
  reviewId: string;
  reviewerId: string;
  passFailTotal: boolean;
  decisionReason: string;
  isAdmin?: boolean;
}) {
  const review = await manualReviewRepository.findManualReviewForOverride(input.reviewId);
  if (!review) {
    throw new NotFoundError("Manual review");
  }
  if (isClosedReview(review)) throw closedReviewError(review);
  if (review.reviewerId && review.reviewerId !== input.reviewerId) {
    if (!input.isAdmin) {
      throw new ConflictError("review_already_assigned", "Manual review is already assigned to another reviewer.");
    }
    await recordAuditEvent({
      entityType: auditEntityTypes.manualReview,
      entityId: input.reviewId,
      action: auditActions.manualReview.adminTakeover,
      actorId: input.reviewerId,
      metadata: { submissionId: review.submissionId, previousReviewerId: review.reviewerId, newReviewerId: input.reviewerId },
    });
  }

  const latestDecision = review.submission.decisions[0];
  if (!latestDecision) {
    throw new ConflictError("missing_decision", "Cannot override review because no decision exists for submission.");
  }

  const finalisedAt = new Date();

  const { overrideDecision, resolvedReview } = await finalizeManualReviewOverrideCommand(
    review,
    input,
    latestDecision,
    finalisedAt,
  );

  const submissionLocale = normalizeLocale(review.submission.locale) ?? "en-GB";
  const moduleTitle = localizeContentText(submissionLocale, submissionModuleTitle(review.submission)) ?? review.submission.moduleId;
  // #1007: på outboxen, ikke fire-and-forget. Før: `notifyAssessmentResult(...).catch(log)` —
  // restartes containeren under en utrulling før promisen fullfører, får deltakeren aldri e-posten om
  // utfallet, og bare en loggrad vet det. Samme dør som den automatiske stien (#795) og kursbevisene
  // (#946); leveringsarbeideren prøver på nytt fra den lagrede raden.
  // ⚠️ Raden legges ETTER at overstyringen er committet, ikke inne i samme transaksjon (som #946
  // gjorde for kursfullføringen). Feiler selve innleggingen, står vedtaket — og svaret skal si det.
  // Da logges det som før; vinduet er «databasen feilet på ett insert rett etter et vellykket commit».
  try {
    await enqueueOutboxEvents([
      {
        type: OUTBOX_EVENT_TYPES.assessmentNotification,
        payload: {
          submissionId: review.submission.id,
          submittedAt: review.submission.submittedAt.toISOString(),
          recipientEmail: review.submission.user.email,
          recipientName: review.submission.user.name,
          moduleTitle,
          moduleId: review.submission.moduleId,
          passFailTotal: input.passFailTotal,
          locale: submissionLocale,
        },
      },
    ]);
  } catch (error: unknown) {
    logOperationalEvent(
      operationalEvents.certification.participantNotificationPipelineFailed,
      { submissionId: review.submission.id, errorMessage: error instanceof Error ? error.message : "Unknown error" },
      "error",
    );
  }

  // #946: kursfullføringen ligger nå på outboxen, lagt der inne i transaksjonen i
  // `finalizeManualReviewOverrideCommand`. Se samme begrunnelse i appealService.
  return { review: resolvedReview, overrideDecision };
}

type OverrideReview = NonNullable<Awaited<ReturnType<typeof manualReviewRepository.findManualReviewForOverride>>>;
type LatestDecision = NonNullable<OverrideReview["submission"]["decisions"][number]>;

async function finalizeManualReviewOverrideCommand(
  review: OverrideReview,
  input: { reviewerId: string; passFailTotal: boolean; decisionReason: string; isAdmin?: boolean },
  latestDecision: LatestDecision,
  finalisedAt: Date,
) {
  // #934 skive 5a-1: deltakerlåsen, som første setning. Innleveringens eier endres aldri, så den kan leses før.
  return runLearnerWrite(review.submission.userId, async (tx) => {
    const repo = createManualReviewRepository(tx);

    // #791: guarded transition FIRST. If a concurrent override already resolved this review, count===0 →
    // ConflictError rolls back before we append a second MANUAL_OVERRIDE decision (duplicate lineage).
    const transition = await repo.resolveManualReviewGuarded({
      reviewId: review.id,
      reviewerId: input.reviewerId,
      reviewStatus: ReviewStatus.RESOLVED,
      reviewedAt: finalisedAt,
      overrideDecision: input.passFailTotal ? "PASS" : "FAIL",
      allowTakeover: input.isAdmin ?? false,
    });
    if (transition.count === 0) {
      // Lukket mens dette kallet ventet på låsen (en anke, #1218), eller tatt over av en annen.
      const current = await repo.findManualReviewById(review.id);
      if (isClosedReview(current)) throw closedReviewError(current);
      throw new ConflictError("review_already_assigned", "This manual review was just claimed by another reviewer.");
    }

    const overrideDecision = await appendDecisionWithLineage(
      {
        parentDecision: latestDecision,
        passFailTotal: input.passFailTotal,
        decisionType: DecisionType.MANUAL_OVERRIDE,
        decisionReason: input.decisionReason,
        finalisedAt,
        finalisedById: input.reviewerId,
        actorId: input.reviewerId,
        auditAction: auditActions.manualReview.overrideDecisionCreated,
        auditMetadata: {
          submissionId: latestDecision.submissionId,
          reviewId: review.id,
          parentDecisionId: latestDecision.id,
          passFailTotal: input.passFailTotal,
        },
      },
      tx,
    );

    const resolvedReview = await repo.findManualReviewById(review.id);

    await recordAuditEvent({
      entityType: auditEntityTypes.manualReview,
      entityId: resolvedReview.id,
      action: auditActions.manualReview.resolved,
      actorId: input.reviewerId,
      metadata: {
        submissionId: latestDecision.submissionId,
        overrideDecisionId: overrideDecision.id,
        overrideDecision: resolvedReview.overrideDecision,
      },
    }, tx);

    // #946: samme dør som den automatiske stien og ankestien. Commiter sammen med vedtaket.
    await enqueueOutboxEvents(
      [
        {
          type: OUTBOX_EVENT_TYPES.courseCompletionCheck,
          payload: { userId: review.submission.userId, moduleId: review.submission.moduleId },
        },
      ],
      tx,
    );

    return { overrideDecision, resolvedReview };
  });
}

/**
 * #1218: en avgjort anke lukker de åpne manuelle vurderingene av samme innlevering, også en sak en vurderer har tatt. Statusen er
 * `SUPERSEDED` (saken fikk ikke et eget vedtak), og merket i `overrideReason` sier at det var anken. Innleveringens status røres ikke:
 * ankevedtaket har satt den til `COMPLETED`. Kalles under deltakerlåsen, i transaksjonen som skriver ankevedtaket.
 */
export async function closeOpenReviewsForResolvedAppeal(
  input: { submissionId: string; appealId: string; handlerId: string; closedAt: Date },
  tx: LearnerTx,
): Promise<number> {
  const repo = createManualReviewRepository(tx);
  const reviews = await repo.findOpenBySubmission(input.submissionId);
  if (reviews.length === 0) return 0;

  await repo.closeForAppeal(reviews.map((review) => review.id), input.appealId, input.closedAt);
  for (const review of reviews) {
    await recordAuditEvent({
      entityType: auditEntityTypes.manualReview,
      entityId: review.id,
      action: auditActions.manualReview.closedByAppeal,
      actorId: input.handlerId,
      metadata: {
        submissionId: input.submissionId,
        appealId: input.appealId,
        previousStatus: review.reviewStatus,
        reviewerId: review.reviewerId,
      },
    }, tx);
  }
  return reviews.length;
}

type SupersedeTxClient = Pick<DbTransactionClient, "manualReview" | "assessmentDecision" | "submission" | "auditEvent">;

export async function supersedeEligibleReviewsForRetake(
  userId: string,
  moduleId: string,
  newSubmissionId: string,
  tx: SupersedeTxClient,
): Promise<number> {
  const repo = createManualReviewRepository(tx);
  const reviews = await repo.findOpenByUserAndModule(userId, moduleId);
  if (reviews.length === 0) return 0;

  const now = new Date();
  await repo.supersedeMany(reviews.map((r) => r.id), newSubmissionId, now);

  for (const review of reviews) {
    // ⚠️ SUPERSEDED, IKKE COMPLETED (#951). Forsøket ble forlatt da deltakeren leverte på nytt, og
    // et menneske rakk aldri å avgjøre det. Det er ikke et utfall.
    //
    // Denne veien er den ENESTE stien som setter en sluttstatus uten å gå via
    // `appendDecisionWithLineage`, og det er riktig at den ikke gjør det: å skrive et vedtak her
    // ville tatt det gamle AUTOMATISKE resultatet og gjort det endelig. Sa det «bestått», ville vi
    // gitt kursbevis for et forsøk sensoren aldri fikk se — og en deltaker kunne unngått
    // vurderingen ved å levere på nytt.
    //
    // Feilen lå derfor på LESESIDEN: rapportene så COMPLETED og talte det gamle vedtaket som
    // endelig. Med en egen status er tilstanden synlig for alle som leser, i stedet for at hver
    // rapport må huske å slå opp sensorsakens status.
    await repo.updateSubmissionStatus(review.submissionId, SubmissionStatus.SUPERSEDED);
    await recordAuditEvent({
      entityType: auditEntityTypes.manualReview,
      entityId: review.id,
      action: auditActions.manualReview.superseded,
      actorId: undefined,
      metadata: { newSubmissionId, supersededAt: now.toISOString() },
    }, tx);
  }

  return reviews.length;
}
