import { AppealStatus, DecisionType, SubmissionStatus } from "../../db/prismaRuntime.js";
import { allLocaleValues } from "../../i18n/allLocaleValues.js";
import { ConflictError, DomainRuleError, NotFoundError } from "../../errors/AppError.js";
import { appealRepository, createAppealRepository, createAppealWriter, findModuleAppealScope } from "./appealRepository.js";
import { runInTransaction, type DbTransactionClient } from "../../db/transaction.js";
import { runContentReadForLearner, runLearnerWrite } from "../../db/contentLock.js";
import { recordAuditEvent } from "../../services/auditService.js";
import { buildAppealSlaSnapshot } from "./appealSla.js";
import { env } from "../../config/env.js";
import { auditActions, auditEntityTypes } from "../../observability/auditEvents.js";
import { appendDecisionWithLineage } from "../assessment/decisionLineageService.js";
import { enqueueOutboxEvents, OUTBOX_EVENT_TYPES, type AppealNotificationPayload } from "../outbox/outboxService.js";
import { logOperationalEvent } from "../../observability/operationalLog.js";
import { operationalEvents } from "../../observability/operationalEvents.js";
import { localizeContentText } from "../../i18n/content.js";
import { normalizeLocale } from "../../i18n/locale.js";
import { toAppealWorkspaceView } from "./appealReadModels.js";
import { publishedModuleTitle, submissionModuleTitle } from "../content/moduleTitle.js";
import { closeOpenReviewsForResolvedAppeal } from "../review/index.js";

/**
 * 2.170.0 (produkteier 21.11.2026, doc/DECISIONS.md): «Det skal ikke være mulig å anke et arkivert kurs … når kurset er arkivert har
 * heller ikke stryk og anke noen konsekvens». En innlevering kjenner bare modulen, så regelen går gjennom den (godkjent tolkning):
 * anke stoppes når modulen er arkivert, eller når alle kursene den står i, er arkivert. Står den i minst ett aktivt kurs, eller i
 * ingen kurs, kan den ankes; anken gjelder da det aktive kurset.
 */
export function assertAppealAllowed(
  module: { archivedAt: Date | null; courses: Array<{ archived: boolean }> } | null,
): void {
  if (!module) return;
  const onlyArchivedCourses = module.courses.length > 0 && module.courses.every((course) => course.archived);
  if (module.archivedAt || onlyArchivedCourses) {
    throw new DomainRuleError(
      "appeal_course_archived",
      "The course is archived. An archived course cannot be appealed, and a fail or an appeal has no effect on it.",
    );
  }
}

export async function createSubmissionAppeal(input: {
  submissionId: string;
  appealedById: string;
  appealReason: string;
}) {
  const submission = await appealRepository.findOwnedSubmissionWithLatestDecision(input.submissionId, input.appealedById);

  if (!submission) {
    throw new NotFoundError("Submission");
  }
  if (!submission.decisions[0]) {
    throw new ConflictError(
      "missing_decision",
      "Submission must have an assessment decision before an appeal can be created.",
    );
  }

  // #1152: under deltakerlåsen, som vedtakene. Kursslettingen tar deltakerlåsene før den måler «ingenting venter»; uten låsen her
  // kunne anken kommet mellom målingen og slettingen. Sjekken av en åpen anke står inne i samme transaksjon, så to samtidige
  // anker på samme innlevering ikke begge kommer gjennom.
  // 2.170.0 (QA-porten): innholdslåsen DELT i tillegg, så en arkivering ikke kan komme mellom sjekken under og skrivingen.
  const appeal = await runContentReadForLearner(input.appealedById, async (tx) => {
    const txRepo = createAppealRepository(tx);
    // 2.170.0 (produkteier 21.11.2026): et arkivert kurs kan ikke ankes. Sjekket under låsene, før noe skrives.
    assertAppealAllowed(await findModuleAppealScope(tx, submission.moduleId));
    const activeAppeal = await txRepo.findActiveAppealForSubmission(submission.id, [
      AppealStatus.OPEN,
      AppealStatus.IN_REVIEW,
    ]);
    if (activeAppeal) {
      throw new ConflictError("appeal_already_open", "Submission already has an open or in-review appeal.");
    }

    const createdAppeal = await createAppealWriter(tx).createAppeal({
      submissionId: submission.id,
      appealedById: input.appealedById,
      appealReason: input.appealReason,
      appealStatus: AppealStatus.OPEN,
    });

    await txRepo.updateSubmissionStatus(submission.id, SubmissionStatus.UNDER_REVIEW);

    await recordAuditEvent({
      entityType: auditEntityTypes.appeal,
      entityId: createdAppeal.id,
      action: auditActions.appeal.created,
      actorId: input.appealedById,
      metadata: {
        submissionId: submission.id,
        appealStatus: createdAppeal.appealStatus,
      },
    }, tx);

    return createdAppeal;
  });

  const appealedBy = await appealRepository.findUserNotificationRecipient(input.appealedById);

  if (appealedBy) {
    const locale = normalizeLocale(submission.locale) ?? env.DEFAULT_LOCALE;
    const moduleTitle = localizeContentText(locale, submissionModuleTitle(submission)) ?? submission.moduleId;
    await enqueueAppealNotification({
      appealId: appeal.id,
      submissionId: submission.id,
      previousStatus: null,
      currentStatus: appeal.appealStatus,
      recipientUserId: appealedBy.id,
      recipientEmail: appealedBy.email,
      recipientName: appealedBy.name,
      moduleTitle,
      moduleId: submission.moduleId,
      locale,
    });
  }

  return appeal;
}

export async function listAppealQueue(input: {
  statuses: Array<"OPEN" | "IN_REVIEW" | "RESOLVED" | "REJECTED" | "SUPERSEDED">;
  limit: number;
  locale?: string;
}) {
  const appeals = await appealRepository.findAppealsForQueue(input.statuses, input.limit);

  return appeals.map((appeal) => ({
    sla: buildAppealSlaSnapshot({
      createdAt: appeal.createdAt,
      claimedAt: appeal.claimedAt,
      resolvedAt: appeal.resolvedAt,
      appealStatus: appeal.appealStatus,
    }),
    id: appeal.id,
    appealStatus: appeal.appealStatus,
    appealReason: appeal.appealReason,
    createdAt: appeal.createdAt,
    claimedAt: appeal.claimedAt,
    resolvedAt: appeal.resolvedAt,
    appealedBy: appeal.appealedBy,
    resolvedBy: appeal.resolvedBy,
    submission: {
      id: appeal.submission.id,
      submittedAt: appeal.submission.submittedAt,
      submissionStatus: appeal.submission.submissionStatus,
      user: appeal.submission.user,
      // #1027: serveren eier spørsmålet «hvilket språk viser vi». Klagekøen sendte
      // lagringsformatet og lot klienten tolke det selv — med en annen reservekjede enn serverens.
      // Køen for manuell vurdering ble rettet i #1022; denne sto igjen.
      // #1177 skive 2: køen viser den nyeste publiserte versjonens tittel (én modul, ett navn), og søket går over den samme.
      // Feltene listes ut i stedet for å spre modulen: utvalget har nå også beskrivelsen og versjonene, som ikke skal ut i køen.
      module: {
        id: appeal.submission.module.id,
        title:
          localizeContentText(normalizeLocale(input.locale) ?? "en-GB", publishedModuleTitle(appeal.submission.module)) ??
          publishedModuleTitle(appeal.submission.module),
        // ⚠️ Søket i køen gikk over den RÅ JSON-strengen, og traff derfor på tvers av alle språk.
        // Utilsiktet, men nyttig: en behandler fant saken uansett hvilket språk tittelen ble
        // skrevet på. Sender vi bare den lokaliserte tittelen, blir søket SMALERE enn før — og det
        // skjedde allerede for manuell vurdering i #1022 uten at noen merket det.
        //
        // Alle variantene følger derfor med som et eget felt. Visningen blir riktig, og søket
        // finner det man leter etter.
        titleSearch: allLocaleValues(publishedModuleTitle(appeal.submission.module)),
      },
      latestDecision: appeal.submission.decisions[0] ?? null,
    },
  }));
}

export async function getAppealWorkspace(appealId: string) {
  return appealRepository.findAppealWorkspace(appealId);
}

export async function getAppealWorkspaceView(appealId: string, locale: string) {
  const workspace = await getAppealWorkspace(appealId);

  return workspace ? toAppealWorkspaceView(workspace, locale) : null;
}

export async function claimAppeal(appealId: string, handlerId: string, isAdmin = false) {
  const appeal = await appealRepository.findAppealForClaim(appealId);

  if (!appeal) {
    throw new NotFoundError("Appeal");
  }
  if (appeal.appealStatus === AppealStatus.RESOLVED || appeal.appealStatus === AppealStatus.REJECTED || appeal.appealStatus === AppealStatus.SUPERSEDED) {
    throw new ConflictError(
      "appeal_already_resolved",
      "This appeal is already resolved. Refresh the queue to view the latest status.",
    );
  }
  const previousHandlerId = appeal.resolvedById;
  if (
    appeal.appealStatus === AppealStatus.IN_REVIEW &&
    previousHandlerId &&
    previousHandlerId !== handlerId
  ) {
    if (!isAdmin) {
      throw new ConflictError(
        "appeal_already_assigned",
        "This appeal is already assigned to another handler. Refresh the queue and open another case.",
      );
    }
    await recordAuditEvent({
      entityType: auditEntityTypes.appeal,
      entityId: appealId,
      action: auditActions.appeal.adminTakeover,
      actorId: handlerId,
      metadata: { submissionId: appeal.submissionId, previousHandlerId, newHandlerId: handlerId },
    });
  }

  // #790: atomic guarded claim. If a concurrent handler claimed first, count===0 → we lost the race.
  // #803: the guarded claim + its audit commit atomically.
  const claimed = await runInTransaction(async (tx) => {
    const repo = createAppealRepository(tx);
    const claimResult = await repo.markAppealInReviewGuarded(
      appealId,
      handlerId,
      isAdmin,
      appeal.claimedAt != null,
    );
    if (claimResult.count === 0) {
      throw new ConflictError(
        "appeal_already_assigned",
        "This appeal was just claimed by another handler. Refresh the queue and open another case.",
      );
    }
    const claimedAppeal = await repo.findAppealForClaim(appealId);
    if (!claimedAppeal) {
      throw new NotFoundError("Appeal");
    }

    await recordAuditEvent(
      {
        entityType: auditEntityTypes.appeal,
        entityId: claimedAppeal.id,
        action: auditActions.appeal.claimed,
        actorId: handlerId,
        metadata: {
          submissionId: appeal.submissionId,
          appealStatus: claimedAppeal.appealStatus,
          claimedAt: claimedAppeal.claimedAt?.toISOString() ?? null,
        },
      },
      tx,
    );
    return claimedAppeal;
  });

  const claimLocale = normalizeLocale(appeal.submission.locale) ?? env.DEFAULT_LOCALE;
  const claimModuleTitle = localizeContentText(claimLocale, submissionModuleTitle(appeal.submission)) ?? appeal.submissionId;
  await enqueueAppealNotification({
    appealId: claimed.id,
    submissionId: appeal.submissionId,
    previousStatus: appeal.appealStatus,
    currentStatus: claimed.appealStatus,
    recipientUserId: appeal.appealedBy.id,
    recipientEmail: appeal.appealedBy.email,
    recipientName: appeal.appealedBy.name,
    moduleTitle: claimModuleTitle,
    moduleId: appeal.submission.moduleId,
    locale: claimLocale,
  });

  return claimed;
}

export async function resolveAppeal(input: {
  appealId: string;
  handlerId: string;
  passFailTotal: boolean;
  decisionReason: string;
  isAdmin?: boolean;
}) {
  const appeal = await appealRepository.findAppealForResolution(input.appealId);

  if (!appeal) {
    throw new NotFoundError("Appeal");
  }
  if (appeal.appealStatus === AppealStatus.RESOLVED || appeal.appealStatus === AppealStatus.REJECTED || appeal.appealStatus === AppealStatus.SUPERSEDED) {
    throw new ConflictError(
      "appeal_already_resolved",
      "This appeal is already resolved. Refresh the queue to view the latest status.",
    );
  }
  if (
    appeal.appealStatus === AppealStatus.IN_REVIEW &&
    appeal.resolvedById &&
    appeal.resolvedById !== input.handlerId
  ) {
    if (!input.isAdmin) {
      throw new ConflictError(
        "appeal_already_assigned",
        "This appeal is already assigned to another handler. Refresh the queue and open another case.",
      );
    }
    await recordAuditEvent({
      entityType: auditEntityTypes.appeal,
      entityId: input.appealId,
      action: auditActions.appeal.adminTakeover,
      actorId: input.handlerId,
      metadata: { submissionId: appeal.submissionId, previousHandlerId: appeal.resolvedById, newHandlerId: input.handlerId },
    });
  }

  const latestDecision = appeal.submission.decisions[0];
  if (!latestDecision) {
    throw new ConflictError(
      "missing_decision",
      "This appeal cannot be resolved yet because the submission has no decision.",
    );
  }

  const { resolutionDecision, resolvedAppeal } = await resolveAppealCommand(appeal, input);

  const resolveLocale = normalizeLocale(appeal.submission.locale) ?? env.DEFAULT_LOCALE;
  const resolveModuleTitle = localizeContentText(resolveLocale, submissionModuleTitle(appeal.submission)) ?? latestDecision.submissionId;
  await enqueueAppealNotification({
    appealId: resolvedAppeal.id,
    submissionId: latestDecision.submissionId,
    previousStatus: appeal.appealStatus,
    currentStatus: resolvedAppeal.appealStatus,
    recipientUserId: appeal.appealedBy.id,
    recipientEmail: appeal.appealedBy.email,
    recipientName: appeal.appealedBy.name,
    moduleTitle: resolveModuleTitle,
    moduleId: appeal.submission.moduleId,
    locale: resolveLocale,
    passFailTotal: input.passFailTotal,
    // #1206: feltet i hendelsen beholder navnet, så en gammel worker under utrullingen også får teksten.
    resolutionNote: input.decisionReason,
  });

  // #946: kursfullføringen ligger nå på outboxen, lagt der inne i transaksjonen i
  // `resolveAppealCommand`. Den sto tidligere her som et fire-and-forget-kall etter at svaret
  // var sendt: feilet det, var utstedelsen tapt og bare en loggrad visste om det — mens
  // påminnelsesjobben og kull-dashbordet spør «finnes rad?» og dermed så kandidaten som forfalt.
  return { appeal: resolvedAppeal, resolutionDecision };
}

type ResolutionAppeal = NonNullable<Awaited<ReturnType<typeof appealRepository.findAppealForResolution>>>;

async function resolveAppealCommand(
  appeal: ResolutionAppeal,
  input: { handlerId: string; passFailTotal: boolean; decisionReason: string; isAdmin?: boolean },
) {
  // #934 skive 5a-1: deltakerlåsen, som første setning. Innleveringens eier endres aldri, så den kan leses før.
  return runLearnerWrite(appeal.submission.userId, async (tx) => {
    const repo = createAppealRepository(tx);

    // #1218: klokkeslettet og det forrige vedtaket leses ETTER låsen. En vurderer kan ha avgjort innleveringen mens dette kallet
    // ventet. Lest før låsen kunne ankevedtaket fått et eldre klokkeslett enn vurdererens, og da hadde vurdererens vært det
    // gjeldende (det nyeste vedtaket gjelder).
    const finalisedAt = new Date();
    const latestDecision = await repo.findLatestDecision(appeal.submissionId);
    if (!latestDecision) {
      throw new ConflictError(
        "missing_decision",
        "This appeal cannot be resolved yet because the submission has no decision.",
      );
    }

    // #790: perform the guarded state transition FIRST. If a concurrent resolve already moved the appeal
    // to a terminal state, count===0 → ConflictError rolls the transaction back before we append a second
    // APPEAL_RESOLUTION decision (which would corrupt the immutable lineage with duplicate resolutions).
    const transition = await repo.markAppealResolvedGuarded(
      appeal.id,
      input.handlerId,
      finalisedAt,
      input.isAdmin ?? false,
    );
    if (transition.count === 0) {
      throw new ConflictError(
        "appeal_already_resolved",
        "This appeal was just resolved by another handler. Refresh the queue to view the latest status.",
      );
    }

    const resolutionDecision = await appendDecisionWithLineage(
      {
        parentDecision: latestDecision,
        passFailTotal: input.passFailTotal,
        decisionType: DecisionType.APPEAL_RESOLUTION,
        decisionReason: input.decisionReason,
        finalisedAt,
        finalisedById: input.handlerId,
        actorId: input.handlerId,
        auditAction: auditActions.appeal.resolutionDecisionCreated,
        auditMetadata: {
          submissionId: latestDecision.submissionId,
          appealId: appeal.id,
          parentDecisionId: latestDecision.id,
          passFailTotal: input.passFailTotal,
        },
      },
      tx,
    );

    // Re-read the plain appeal row (same shape the old update-by-id returned) now that the guard has
    // committed the transition, for the audit + the caller's response.
    const resolvedAppeal = await repo.findAppealById(appeal.id);

    await recordAuditEvent({
      entityType: auditEntityTypes.appeal,
      entityId: resolvedAppeal.id,
      action: auditActions.appeal.resolved,
      actorId: input.handlerId,
      metadata: {
        submissionId: latestDecision.submissionId,
        resolutionDecisionId: resolutionDecision.id,
        appealStatus: resolvedAppeal.appealStatus,
      },
    }, tx);

    // #1218 (produkteier 27.12.2026): ankebehandleren har siste ord. En manuell vurdering av samme innlevering som fortsatt er
    // åpen, lukkes i samme transaksjon, også når en vurderer har tatt den. Ellers kunne den satt det motsatte resultatet etterpå.
    await closeOpenReviewsForResolvedAppeal(
      { submissionId: appeal.submissionId, appealId: appeal.id, handlerId: input.handlerId, closedAt: finalisedAt },
      tx,
    );

    // #946: samme dør som den automatiske stien (AssessmentDecisionApplicationService). Hendelsen
    // commiter sammen med vedtaket, så en krasj gir enten begge eller ingen av dem — aldri et
    // bestått vedtak uten at noen kommer til å sjekke kursfullføringen.
    await enqueueOutboxEvents(
      [
        {
          type: OUTBOX_EVENT_TYPES.courseCompletionCheck,
          payload: { userId: appeal.submission.userId, moduleId: appeal.submission.moduleId },
        },
      ],
      tx,
    );

    return { resolutionDecision, resolvedAppeal };
  });
}

type SupersedeTxClient = Pick<DbTransactionClient, "appeal" | "submission" | "user" | "assessmentDecision" | "auditEvent">;

export async function supersedeEligibleAppealsForRetake(
  userId: string,
  moduleId: string,
  newSubmissionId: string,
  tx: SupersedeTxClient,
): Promise<number> {
  const repo = createAppealRepository(tx);
  const appeals = await repo.findOpenByUserAndModule(userId, moduleId);
  if (appeals.length === 0) return 0;

  const now = new Date();
  await repo.supersedeMany(appeals.map((a) => a.id), newSubmissionId, now);
  // #1212: uten dette sto den gamle innleveringen som «under vurdering» for alltid, uten en sak i noen kø, og hindret at kurset ble
  // slettet.
  await repo.abandonWaitingSubmissions([...new Set(appeals.map((a) => a.submissionId))]);

  for (const appeal of appeals) {
    await recordAuditEvent({
      entityType: auditEntityTypes.appeal,
      entityId: appeal.id,
      action: auditActions.appeal.superseded,
      actorId: undefined,
      metadata: { newSubmissionId, supersededAt: now.toISOString() },
    }, tx);
  }

  return appeals.length;
}

// #1007: på outboxen, ikke fire-and-forget. `safeNotifyAppealStatusTransition` sendte og svelget
// feilen; et varsel som forsvant under en utrulling kom aldri, og bare loggen visste det. Samme dør
// som kursbevisene fikk i #946 — leveringsarbeideren prøver på nytt fra den lagrede raden.
//
// ⚠️ Raden legges ETTER at ankeskrivingen er committet. Feiler innleggingen, står vedtaket — og
// svaret skal si det; feilen logges som før. Vinduet er ett insert rett etter et vellykket commit.
async function enqueueAppealNotification(input: AppealNotificationPayload) {
  try {
    await enqueueOutboxEvents([{ type: OUTBOX_EVENT_TYPES.appealNotification, payload: input }]);
  } catch (error) {
    logOperationalEvent(
      operationalEvents.certification.participantNotificationPipelineFailed,
      {
        appealId: input.appealId,
        submissionId: input.submissionId,
        currentStatus: input.currentStatus,
        recipientUserId: input.recipientUserId,
        recipientEmail: input.recipientEmail,
        errorMessage: error instanceof Error ? error.message : "Unknown notification error",
      },
      "error",
    );
  }
}
