import { prisma } from "../../db/prisma.js";
import { env } from "../../config/env.js";
import type { DbTransactionClient } from "../../db/transaction.js";
import { notifyAppealStatusTransition, notifyAssessmentResult, notifyAssessmentUnderReview, sendModuleRevisedNotification } from "../certification/index.js";
import type { AppealNotificationInput, NotificationResult } from "../certification/participantNotificationService.js";
import { checkAndIssueCourseCompletions, checkAndIssueCourseCompletionsForSection } from "../course/index.js";
import { deliverCourseMajorVersionNotice } from "../course/courseMajorVersionEmail.js";
import { deliverCourseAssignmentDigest } from "../course/courseAssignmentNotice.js";
import { deliverWeeklyDigest } from "../weeklyDigest/weeklyDigestJob.js";
import { deliverModuleMajorNotice } from "../course/moduleMajorNotice.js";
import type { SupportedLocale } from "../../i18n/locale.js";

// #795-followup: race a delivery against a wall-clock deadline so a hung handler (e.g. an ACS email call
// with no timeout) can't wedge the worker's tick. On timeout we reject; the caller retries the row. The
// abandoned handler keeps running but its effect is idempotent, so a later completion is harmless.
class OutboxDeadlineError extends Error {}
function withDeadline<T>(work: Promise<T>, deadlineMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OutboxDeadlineError(message)), deadlineMs);
    timer.unref?.();
  });
  return Promise.race([work, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// #795: a durable outbox for the post-decision side effects that used to be fire-and-forget. The decision
// path enqueues these rows (ideally in the same transaction as the decision), and the delivery worker
// leases pending rows and delivers them with bounded retries. The handlers are idempotent, so a
// re-delivery after a crash or lost lease is safe.

export const OUTBOX_EVENT_TYPES = {
  assessmentNotification: "assessment_notification",
  courseCompletionCheck: "course_completion_check",
  // #1007: ankevarsler gikk utenom outboxen (fire-and-forget etter svaret). Et tapt varsel retter
  // seg aldri — i motsetning til et tapt kursbevis, som etterslepssveipen tok (#946).
  appealNotification: "appeal_notification",
  // #997: «modulen du besto er revidert». Gjennom outboxen, ikke fire-and-forget — et tapt varsel
  // retter seg aldri (lærdommen fra #1007), og publiseringen skal ikke rulles tilbake fordi en
  // e-post feilet: raden ligger igjen og prøves på nytt.
  moduleRevisedNotification: "module_revised_notification",
  // #934 skive 4b: «kurset har fått en ny hovedversjon». Én hendelse per rad i `CourseVersionNotice`; bare jobben i
  // workeren legger dem inn (courseMajorVersionEmail.ts), og bare når COURSE_MAJOR_EMAIL_ENABLED er på — så en
  // gammel worker uten behandleren møter aldri typen.
  courseMajorVersionNotification: "course_major_version_notification",
  // «Svaret ditt har gått til en sensor». Egen type med vilje: en gammel worker under utrulling ville lest
  // `assessment_notification` uten `passFailTotal` og sendt «ikke bestått». Den kjenner ikke denne, og lar raden stå.
  assessmentUnderReviewNotification: "assessment_under_review_notification",
  // #1142: «du har fått nye kurs», én e-post per samling i `CourseAssignmentNotice` (courseAssignmentNotice.ts). Bare jobben i
  // workeren legger dem inn, og ved første utrulling tidligst 15 minutter etter jobbens første runde (vinduet): da er den
  // gamle workeren borte (doc/design/PLAN_1142.md, punkt 7).
  courseAssignmentDigest: "course_assignment_digest",
  // #1139: den ukentlige e-posten, én hendelse per rad i `WeeklyDigest` (weeklyDigestJob.ts). Bare jobben i workeren legger dem
  // inn, og bare med WEEKLY_EMAIL_ENABLED=true, som slås på når app og worker viser samme versjon: en gammel worker møter aldri
  // typen. Tilbakerulling: den gamle workeren kjenner den ikke, utboksen gir opp, ingen dobbel e-post (PLAN_1139 punkt 9).
  weeklyDigest: "weekly_digest",
  // #1156: «sjekk kursbevisene i de andre kursene med seksjonen» etter en lesing (`recordSectionRead`). Egen type, ikke
  // `course_completion_check` med `sectionId`: der ville `moduleId` vært udefinert og matchet alle publiserte kurs. En gammel worker
  // under utrullingen kjenner den ikke og gir opp etter fem forsøk; avstemmingen når «Mine kurs» åpnes, tar beviset da.
  sectionReadCompletionCheck: "section_read_completion_check",
  // #1140 etappe 3c: «en modul i kurset ditt har fått en ny hovedversjon», til kursets eiere. Én hendelse per rad i
  // `ModuleMajorNotice`; bare jobben i workeren legger dem inn (moduleMajorNotice.ts), én om gangen med god avstand. En gammel
  // worker under utrullingen kjenner ikke typen og gir opp etter fem forsøk; raden blir stående i `queued`, og jobben legger den
  // tilbake til `waiting` etter seks timer (`lost_event`), så den sendes av den nye.
  moduleMajorNotice: "module_major_notice",
} as const;

type AssessmentNotificationPayload = {
  submissionId: string;
  submittedAt: string; // ISO
  recipientEmail: string;
  recipientName: string;
  moduleTitle: string;
  moduleId: string;
  passFailTotal: boolean;
  locale: SupportedLocale;
};

export type AssessmentUnderReviewNotificationPayload = Omit<AssessmentNotificationPayload, "passFailTotal">;

type CourseCompletionCheckPayload = {
  userId: string;
  moduleId: string;
};

/** #1156: deltakeren, seksjonen og kurset lesingen ble gjort i (det er alt sjekket, i lesingens egen transaksjon). */
export type SectionReadCompletionCheckPayload = {
  userId: string;
  sectionId: string;
  readInCourseId?: string;
};

export type ModuleRevisedNotificationPayload = {
  moduleId: string;
  moduleVersionId: string;
  recipientEmail: string;
  recipientName: string | null;
  /** Tittelen for mottakerens språk — valgt der avsenderen kjenner språket. */
  moduleTitle: string;
  /** 2.101.0: kursene beståtten gjaldt, på mottakerens språk. Mangler i hendelser lagt i køen før 2.101.0. */
  courseTitles?: string[];
  locale: SupportedLocale;
};

// Samme felt som `notifyAppealStatusTransition` tar — statusene er strenger og kan lagres som de er.
export type AppealNotificationPayload = AppealNotificationInput;

/** #934 skive 4b: bare radens id. Behandleren leser resten (og sjekker det på nytt) når den sender. */
export type CourseMajorVersionNotificationPayload = { noticeId: string };

/** #1142: samlingens id. Behandleren finner radene på den og sjekker hvert kurs på nytt. `userId` står med for sporing. */
export type CourseAssignmentDigestPayload = { batchId: string; userId: string };

/** #1139: radens id i `WeeklyDigest`. Behandleren leser resten og sjekker alt på nytt rett før sending. */
export type WeeklyDigestPayload = { digestId: string };

/** #1140 etappe 3c: radens id i `ModuleMajorNotice`. Behandleren leser resten og sjekker alt på nytt rett før sending. */
export type ModuleMajorNoticePayload = { noticeId: string };

export type OutboxEnqueueInput = (
  | { type: typeof OUTBOX_EVENT_TYPES.assessmentNotification; payload: AssessmentNotificationPayload }
  | { type: typeof OUTBOX_EVENT_TYPES.assessmentUnderReviewNotification; payload: AssessmentUnderReviewNotificationPayload }
  | { type: typeof OUTBOX_EVENT_TYPES.courseCompletionCheck; payload: CourseCompletionCheckPayload }
  | { type: typeof OUTBOX_EVENT_TYPES.sectionReadCompletionCheck; payload: SectionReadCompletionCheckPayload }
  | { type: typeof OUTBOX_EVENT_TYPES.appealNotification; payload: AppealNotificationPayload }
  | { type: typeof OUTBOX_EVENT_TYPES.moduleRevisedNotification; payload: ModuleRevisedNotificationPayload }
  | { type: typeof OUTBOX_EVENT_TYPES.courseMajorVersionNotification; payload: CourseMajorVersionNotificationPayload }
  | { type: typeof OUTBOX_EVENT_TYPES.courseAssignmentDigest; payload: CourseAssignmentDigestPayload }
  | { type: typeof OUTBOX_EVENT_TYPES.weeklyDigest; payload: WeeklyDigestPayload }
  | { type: typeof OUTBOX_EVENT_TYPES.moduleMajorNotice; payload: ModuleMajorNoticePayload }
) & {
  // #934 skive 4b: når hendelsen tidligst kan leveres. Utelatt: med én gang. E-postene om ny hovedversjon spres
  // utover med denne (om lag 20 i minuttet).
  availableAt?: Date;
};

// Retry backoff: 30s, 60s, 120s, … capped at 15 min. Small enough that a transient failure recovers
// quickly, large enough that a persistently-failing handler doesn't hot-loop.
const RETRY_BASE_MS = 30_000;
const RETRY_CAP_MS = 900_000;
function backoffMs(attempts: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_CAP_MS);
}

// #795: enqueue durable outbox rows. Accepts an optional tx client so the enqueue commits atomically with
// the domain write (e.g. the assessment decision) — a crash then either has both or neither.
export function enqueueOutboxEvents(events: OutboxEnqueueInput[], tx?: DbTransactionClient) {
  if (events.length === 0) return Promise.resolve({ count: 0 });
  const client = tx ?? prisma;
  return client.outboxEvent.createMany({
    data: events.map((e) => ({ type: e.type, payloadJson: JSON.stringify(e.payload), ...(e.availableAt ? { availableAt: e.availableAt } : {}) })),
  });
}

export type ClaimedOutboxEvent = {
  id: string;
  type: string;
  payloadJson: string;
  attempts: number;
  maxAttempts: number;
  lockedBy: string;
  lockedAt: Date;
};

// Lease the next due pending row. Fenced on `availableAt` (compare-and-set): two workers that select the
// same candidate can't both win. On claim we push `availableAt` out by the lease so the row isn't
// re-selected until the lease expires (a dead worker's row becomes claimable again then).
export async function claimNextOutboxEvent(
  workerId: string,
  now: Date,
  leaseMs: number,
): Promise<ClaimedOutboxEvent | null> {
  const candidate = await prisma.outboxEvent.findFirst({
    where: { status: "pending", availableAt: { lte: now } },
    orderBy: { availableAt: "asc" },
    select: { id: true, type: true, payloadJson: true, attempts: true, maxAttempts: true, availableAt: true },
  });
  if (!candidate) return null;

  const leaseUntil = new Date(now.getTime() + leaseMs);
  const res = await prisma.outboxEvent.updateMany({
    where: { id: candidate.id, status: "pending", availableAt: candidate.availableAt },
    data: { lockedBy: workerId, lockedAt: now, availableAt: leaseUntil },
  });
  if (res.count === 0) return null; // another worker claimed it first

  return {
    id: candidate.id,
    type: candidate.type,
    payloadJson: candidate.payloadJson,
    attempts: candidate.attempts,
    maxAttempts: candidate.maxAttempts,
    lockedBy: workerId,
    lockedAt: now,
  };
}

// #1115: a notification that was not delivered is a failure the outbox must see. Before, the senders
// returned their result and the outbox ignored it: every attempt was marked delivered, and a result or
// appeal email that ACS rejected was lost without a trace.
//  · certain failure (rejected, missing address, webhook non-2xx) → throw; the row is tried again.
//  · cut off while under way (our timeout) → it may have gone through. Sending again could give the
//    participant two emails, so the row is marked failed at once — visible, not retried.
//  · nothing to send (channel disabled or log) → delivered.
export class OutboxGiveUpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboxGiveUpError";
  }
}
function settleNotification(result: NotificationResult | null, what: string): void {
  if (!result || result.delivered || result.failureReason === "channel_disabled") return;
  const reason = `${what} not delivered: ${result.failureReason ?? "unknown"}`;
  if (result.ambiguous) throw new OutboxGiveUpError(`${reason} — cut off while sending, so it may have gone through; not sent again`);
  throw new Error(reason);
}

/**
 * The event types that send something to a person: a re-run after a cut-off could send it twice. #1142: also read by the
 * prod → stage copy (`neutralizeEmailStateAfterProdCopy`), which fails the undelivered ones so stage never sends what prod
 * has sent or will send. A new type that e-mails a person belongs here.
 */
export const SENDS_TO_A_PERSON: ReadonlySet<string> = new Set<string>([
  OUTBOX_EVENT_TYPES.assessmentNotification,
  OUTBOX_EVENT_TYPES.assessmentUnderReviewNotification,
  OUTBOX_EVENT_TYPES.appealNotification,
  OUTBOX_EVENT_TYPES.moduleRevisedNotification,
  OUTBOX_EVENT_TYPES.courseMajorVersionNotification,
  OUTBOX_EVENT_TYPES.courseAssignmentDigest,
  OUTBOX_EVENT_TYPES.weeklyDigest,
  OUTBOX_EVENT_TYPES.moduleMajorNotice,
]);

// Deliver one event by dispatching on its type. Both handlers are idempotent (completion checks whether
// the certificate already exists; the notification pipeline dedupes on its own audit trail).
// #934 skive 4b: `attempts`/`maxAttempts` (fra leasingen) sier om dette er siste forsøk — behandleren for ny
// hovedversjon markerer da raden sin `failed`, så den ikke står som `queued` etter at outboxen har gitt opp.
export async function deliverOutboxEvent(event: { type: string; payloadJson: string; attempts?: number; maxAttempts?: number }): Promise<void> {
  if (event.type === OUTBOX_EVENT_TYPES.assessmentNotification) {
    const p = JSON.parse(event.payloadJson) as AssessmentNotificationPayload;
    const result = await notifyAssessmentResult({
      submissionId: p.submissionId,
      submittedAt: new Date(p.submittedAt),
      recipientEmail: p.recipientEmail,
      recipientName: p.recipientName,
      moduleTitle: p.moduleTitle,
      moduleId: p.moduleId,
      passFailTotal: p.passFailTotal,
      locale: p.locale,
    });
    settleNotification(result, "assessment result notification");
    return;
  }
  if (event.type === OUTBOX_EVENT_TYPES.assessmentUnderReviewNotification) {
    const p = JSON.parse(event.payloadJson) as AssessmentUnderReviewNotificationPayload;
    // Raden venter fem minutter. Har sensor rukket å bli ferdig, har deltakeren alt fått resultatet, og denne ville kommet etterpå.
    // Saken hos sensor avgjør, ikke innleveringens status: en anke setter den samme innleveringen tilbake til UNDER_REVIEW.
    const openReview = await prisma.manualReview.findFirst({
      where: { submissionId: p.submissionId, reviewStatus: { in: ["OPEN", "IN_REVIEW"] } },
      select: { id: true },
    });
    if (!openReview) return;
    const result = await notifyAssessmentUnderReview({
      submissionId: p.submissionId,
      submittedAt: new Date(p.submittedAt),
      recipientEmail: p.recipientEmail,
      recipientName: p.recipientName,
      moduleTitle: p.moduleTitle,
      moduleId: p.moduleId,
      locale: p.locale,
    });
    settleNotification(result, "assessment under review notification");
    return;
  }
  if (event.type === OUTBOX_EVENT_TYPES.courseCompletionCheck) {
    const p = JSON.parse(event.payloadJson) as CourseCompletionCheckPayload;
    await checkAndIssueCourseCompletions({ userId: p.userId, moduleId: p.moduleId });
    return;
  }
  if (event.type === OUTBOX_EVENT_TYPES.sectionReadCompletionCheck) {
    const p = JSON.parse(event.payloadJson) as SectionReadCompletionCheckPayload;
    await checkAndIssueCourseCompletionsForSection({ userId: p.userId, sectionId: p.sectionId, readInCourseId: p.readInCourseId });
    return;
  }
  if (event.type === OUTBOX_EVENT_TYPES.appealNotification) {
    const p = JSON.parse(event.payloadJson) as AppealNotificationPayload;
    settleNotification(await notifyAppealStatusTransition(p), "appeal notification");
    return;
  }
  if (event.type === OUTBOX_EVENT_TYPES.moduleRevisedNotification) {
    const p = JSON.parse(event.payloadJson) as ModuleRevisedNotificationPayload;
    const result = await sendModuleRevisedNotification({
      recipientEmail: p.recipientEmail,
      recipientName: p.recipientName,
      moduleTitle: p.moduleTitle,
      courseTitles: p.courseTitles ?? [],
      moduleId: p.moduleId,
      moduleVersionId: p.moduleVersionId,
      locale: p.locale,
    });
    settleNotification(result, "module revised notification");
    return;
  }
  if (event.type === OUTBOX_EVENT_TYPES.courseMajorVersionNotification) {
    const p = JSON.parse(event.payloadJson) as CourseMajorVersionNotificationPayload;
    // Behandleren eier radens tilstand: den kaster ved en sikker feil (prøv igjen) og gir opp av seg selv ved en
    // som kan ha gått (`uncertain`). Siste forsøk: raden blir `failed` før outboxen gir opp.
    const lastAttempt = event.attempts !== undefined && event.maxAttempts !== undefined && event.attempts + 1 >= event.maxAttempts;
    await deliverCourseMajorVersionNotice(p.noticeId, { lastAttempt });
    return;
  }
  if (event.type === OUTBOX_EVENT_TYPES.courseAssignmentDigest) {
    const p = JSON.parse(event.payloadJson) as CourseAssignmentDigestPayload;
    // Som 4b: behandleren eier radenes tilstand, kaster ved en sikker feil og gir opp av seg selv ved en som kan ha gått.
    const lastAttempt = event.attempts !== undefined && event.maxAttempts !== undefined && event.attempts + 1 >= event.maxAttempts;
    await deliverCourseAssignmentDigest(p.batchId, { lastAttempt });
    return;
  }
  if (event.type === OUTBOX_EVENT_TYPES.weeklyDigest) {
    const p = JSON.parse(event.payloadJson) as WeeklyDigestPayload;
    // Som #1142: behandleren eier radens tilstand, kaster ved en sikker feil og gir opp av seg selv ved en som kan ha gått.
    const lastAttempt = event.attempts !== undefined && event.maxAttempts !== undefined && event.attempts + 1 >= event.maxAttempts;
    await deliverWeeklyDigest(p.digestId, { lastAttempt });
    return;
  }
  if (event.type === OUTBOX_EVENT_TYPES.moduleMajorNotice) {
    const p = JSON.parse(event.payloadJson) as ModuleMajorNoticePayload;
    // Som 4b: behandleren eier radens tilstand, kaster ved en sikker feil og gir opp av seg selv ved en som kan ha gått.
    const lastAttempt = event.attempts !== undefined && event.maxAttempts !== undefined && event.attempts + 1 >= event.maxAttempts;
    await deliverModuleMajorNotice(p.noticeId, { lastAttempt });
    return;
  }
  throw new Error(`Unknown outbox event type: ${event.type}`);
}

// Fenced terminal writes: only the lease holder (lockedBy + lockedAt) may settle the row, so a row
// re-leased by another worker after a lost lease is never clobbered.
export function markOutboxDelivered(id: string, lockedBy: string, lockedAt: Date, deliveredAt: Date) {
  return prisma.outboxEvent.updateMany({
    where: { id, lockedBy, lockedAt },
    data: { status: "delivered", deliveredAt, lockedBy: null, lockedAt: null, lastError: null },
  });
}

export function markOutboxRetryOrFailed(
  id: string,
  lockedBy: string,
  lockedAt: Date,
  now: Date,
  attempts: number,
  maxAttempts: number,
  errorMessage: string,
) {
  const willRetry = attempts < maxAttempts;
  return prisma.outboxEvent.updateMany({
    where: { id, lockedBy, lockedAt },
    data: {
      attempts,
      status: willRetry ? "pending" : "failed",
      availableAt: willRetry ? new Date(now.getTime() + backoffMs(attempts)) : now,
      lockedBy: null,
      lockedAt: null,
      lastError: errorMessage.slice(0, 1000),
    },
  });
}

// Process at most one due event. Returns true if an event was handled (so a caller can loop until empty).
export async function processNextOutboxEvent(workerId: string, leaseMs: number): Promise<boolean> {
  const now = new Date();
  const claimed = await claimNextOutboxEvent(workerId, now, leaseMs);
  if (!claimed) return false;

  try {
    // #795-followup: bound each delivery so a hung handler can't wedge the worker tick.
    await withDeadline(
      deliverOutboxEvent(claimed),
      env.OUTBOX_DELIVERY_TIMEOUT_MS,
      `Outbox delivery for ${claimed.id} (${claimed.type}) exceeded ${env.OUTBOX_DELIVERY_TIMEOUT_MS}ms.`,
    );
    await markOutboxDelivered(claimed.id, claimed.lockedBy, claimed.lockedAt, new Date());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown outbox delivery error";
    // #1115: a send that may have gone through is not tried again. That is a cut-off inside the send
    // (OutboxGiveUpError) — and our own deadline on an event that sends to a person, because the
    // abandoned send keeps running and may still succeed.
    const giveUp = error instanceof OutboxGiveUpError || (error instanceof OutboxDeadlineError && SENDS_TO_A_PERSON.has(claimed.type));
    await markOutboxRetryOrFailed(
      claimed.id,
      claimed.lockedBy,
      claimed.lockedAt,
      new Date(),
      giveUp ? claimed.maxAttempts : claimed.attempts + 1,
      claimed.maxAttempts,
      message,
    );
  }
  return true;
}
