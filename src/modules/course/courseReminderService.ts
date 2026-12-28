import { env } from "../../config/env.js";
import { getAssessmentRules } from "../../config/assessmentRules.js";
import { localizeContentText } from "../../i18n/content.js";
import {
  getCourseReminderNotificationMessage,
  type CourseReminderKind,
} from "../../i18n/notificationMessages.js";
import { auditActions, auditEntityTypes } from "../../observability/auditEvents.js";
import { auditRepository } from "../../repositories/auditRepository.js";
import { recordAuditEvent } from "../../services/auditService.js";
import { buildNotificationEmail, deliverIllustratedEmail } from "../certification/participantNotificationService.js";
import { buildEmailLink } from "../certification/emailLinks.js";
import { EMAIL_ILLUSTRATIONS } from "../certification/illustratedEmail.js";
import { deriveStatuses } from "./enrollmentService.js";
import { pairKey } from "./learnerVisibility.js";
import { enrollmentRepository } from "./enrollmentRepository.js";
import { effectiveDeadline } from "./effectiveDeadline.js";
import { classRepository } from "./classRepository.js";
import { findActiveParticipants } from "../../repositories/userRepository.js";
import { recipientLocale } from "../../i18n/recipientLocale.js";
import type { SupportedLocale } from "../../i18n/locale.js";
import { isReachableParticipant } from "../user/participantReach.js";
import { buildSentReminderKeySet, reminderDedupKey } from "./courseReminderDedup.js";

// #497: automatiske kurs-frist-påminnelser (Epic #478, siste «Done når»-pilar). Audit-basert dedup
// gjør re-kjøring idempotent og restart-trygg. Dekker to kilder til kurs-frister:
//   1. INDIVIDUELLE (eksplisitt tildelte) CourseEnrollment.dueAt.
//   2. KLASSE-tildelte CourseGroupAssignment.dueAt (fase 2), ekspandert til medlemmer — MANUAL-
//      klasser (ClassMember-rader) + system-klassen «Alle deltakere» (alle aktive deltakere).
//      ENTRA-klasser kan ikke oppløses i en bakgrunnsjobb (ingen token/lagrede medlemskanter) og
//      hoppes over, på samme måte som e-posten om nye kurs (courseAssignmentNotice.ts, #1142).
// ⚠️ #989 fjernet resertifisering av moduler. DETTE er ikke det: en kursfrist er en frist for å bli
// FERDIG med et kurs, ikke en utløpsdato på kunnskap. Kursfrister er uendret og skal forbli det.
// Per (bruker, kurs) beregnes ÉN effektiv frist: individuell frist vinner over klasse; ved flere
// klasse-frister vinner den tidligste. Slik unngås dobbel-varsling.
// #970: språket er MOTTAKERENS — «sist sett» (`User.preferredLocale`, se recipientLocale). Før sto
// det «ingen per-bruker locale finnes ennå → nb» her, og en engelskspråklig deltaker fikk
// resultat-e-post på engelsk mandag og «Fristen nærmer seg» på norsk tirsdag.
const NOTIFICATION_TYPE = "course_reminder";

type ReminderChannel = "disabled" | "log" | "webhook" | "acs_email";

export type CourseReminderSendInput = {
  courseId: string;
  userId: string;
  recipientEmail: string;
  recipientName: string | null;
  courseTitle: string;
  locale: SupportedLocale;
  kind: CourseReminderKind;
  dueAt: Date;
  daysBefore?: number;
};

export type CourseReminderSendResult = {
  delivered: boolean;
  channel: ReminderChannel;
  failureReason?: string;
  /** Sendingen ble avbrutt underveis og kan ha gått fram (samme felt som i `NotificationResult`). */
  ambiguous?: boolean;
};

/**
 * #1220: én ordinær kjøring og forsøkene dens. Forsøkene deler datoen, så et forsøk etter midnatt (UTC) fortsatt sender forvarselet
 * for dagen kjøringen gjaldt. `uncertain` er påminnelsene som kan ha gått fram; et nytt forsøk hopper over dem.
 */
export type CourseReminderCycle = { asOf: Date; uncertain: Set<string> };

export type CourseReminderSendImpl = (input: CourseReminderSendInput) => Promise<CourseReminderSendResult>;

export type CourseReminderScheduleSummary = {
  asOf: string;
  processed: number;
  sent: number;
  failed: number;
  /** #1220: de av `failed` som trygt kan sendes på nytt, altså ikke dem som kan ha gått fram. */
  failedRetryable: number;
  skippedAlreadySent: number;
  skippedNoTrigger: number;
  skippedCompleted: number;
  skippedInactive: number;
  skippedEntraClass: number;
  // #967: frister paa kurs som ikke er publisert, eller som er arkivert. Deltakeren kan ikke naa
  // dem, saa en paaminnelse ville bedt hen om aa gjoere noe hen ikke har adgang til.
  skippedCourseUnavailable: number;
};

// En effektiv frist-kandidat per (bruker, kurs) etter sammenslåing av individuelle + klasse-kilder.
type ReminderCandidate = {
  userId: string;
  courseId: string;
  dueAt: Date;
  /** Når fristen ble satt (#1192 punkt 2); `deriveStatuses` trenger den for kurs med ny hovedversjon. */
  dueSetAt: Date | null;
  recipientEmail: string;
  recipientName: string | null;
  courseTitle: string; // lokalisert for mottakeren
  locale: SupportedLocale;
  activeStatus: boolean;
  isAnonymized: boolean;
  source: "individual" | "class";
};

export async function defaultSendCourseReminder(input: CourseReminderSendInput): Promise<CourseReminderSendResult> {
  const message = getCourseReminderNotificationMessage(input.locale, input.kind, {
    courseTitle: input.courseTitle,
    dueAt: input.dueAt,
    daysBefore: input.daysBefore,
  });
  const result = await deliverIllustratedEmail({
    recipientEmail: input.recipientEmail,
    recipientName: input.recipientName,
    email: buildNotificationEmail({
      locale: input.locale,
      message,
      reason: "reminder",
      illustration: input.kind === "overdue" ? EMAIL_ILLUSTRATIONS.overdue : EMAIL_ILLUSTRATIONS.dueSoon,
      link: buildEmailLink(input.locale, "course", { courseId: input.courseId }),
    }),
    logPayload: {
      notificationType: NOTIFICATION_TYPE,
      courseId: input.courseId,
      userId: input.userId,
      recipientEmail: input.recipientEmail,
      kind: input.kind,
      dueAt: input.dueAt.toISOString(),
      daysBefore: input.daysBefore ?? null,
    },
  });
  return { delivered: result.delivered, channel: result.channel, failureReason: result.failureReason, ambiguous: result.ambiguous };
}

// Audit-basert dedup: en påminnelse er allerede sendt hvis det finnes en `course_reminder_sent`-rad
// på kurset med samme nøkkel (se courseReminderDedup.ts). #971: radene hentes ÉN gang per kurs og
// parses til et sett — før ble hele dumpen hentet én gang PER KANDIDAT og søkt som substring.
const sentKeysByCourse = new Map<string, Set<string>>();
async function sentReminderKeys(courseId: string): Promise<Set<string>> {
  const cached = sentKeysByCourse.get(courseId);
  if (cached) return cached;
  const rows = await auditRepository.findAuditEventMetadataByEntityAndAction(
    auditEntityTypes.course,
    courseId,
    auditActions.course.reminderSent,
  );
  const keys = buildSentReminderKeySet(rows);
  sentKeysByCourse.set(courseId, keys);
  return keys;
}

function addDays(input: Date, days: number): Date {
  const result = new Date(input);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function sameUtcDate(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

// Er dueAt-datoen (UTC) strengt før asOf-datoen (UTC)? Brukes for overdue-deteksjon uavhengig av
// klokkeslett — en frist «i går» er forfalt selv om asOf er tidlig på dagen.
function dueDateIsBefore(dueAt: Date, asOf: Date): boolean {
  const due = Date.UTC(dueAt.getUTCFullYear(), dueAt.getUTCMonth(), dueAt.getUTCDate());
  const now = Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate());
  return due < now;
}

function localizeTitle(locale: SupportedLocale, title: string): string {
  return localizeContentText(locale, title) ?? title ?? "";
}

// Samler individuelle + klasse-tildelte frister til ÉN effektiv kandidat per (bruker, kurs).
// Presedens: individuell frist vinner over klasse; ved flere klasse-frister vinner den tidligste.
async function gatherCandidates(summary: CourseReminderScheduleSummary, upperBound: Date): Promise<ReminderCandidate[]> {
  const map = new Map<string, ReminderCandidate>();
  const keyOf = (userId: string, courseId: string) => `${userId}::${courseId}`;

  // #967: et kurs deltakeren ikke kan aapne, skal ikke sende paaminnelser.
  //
  // Scenarioet er konkret: kurset avpubliseres midt i en kullkjoering. Deltakeren ser det ikke
  // lenger under «Mine kurs» og kan ikke fullfoere det — men fikk «7 dager til frist», deretter
  // «forfalt», og ble staaende som OVERDUE for alltid. For et kurs som ikke lenger fantes for hen.
  //
  // Samme regel som deltakerflaten allerede bruker (`courseRepository.findPublishedCourses`):
  // publisert OG ikke arkivert. Avpublisering er reversibel, saa fristen forsvinner ikke — den
  // varsles igjen naar kurset publiseres paa nytt.
  const courseIsReachable = (course: { publishedAt: Date | null; archivedAt: Date | null }) =>
    course.publishedAt !== null && course.archivedAt === null;

  // 1. Individuelle (eksplisitt tildelte) enrollments med frist.
  const enrollments = await enrollmentRepository.findIndividualEnrollmentsWithDueDate(upperBound);
  for (const enrollment of enrollments) {
    if (!enrollment.dueAt) continue;
    if (!courseIsReachable(enrollment.course)) {
      summary.skippedCourseUnavailable += 1;
      continue;
    }
    map.set(keyOf(enrollment.userId, enrollment.courseId), {
      userId: enrollment.userId,
      courseId: enrollment.courseId,
      dueAt: enrollment.dueAt,
      dueSetAt: enrollment.dueSetAt,
      recipientEmail: enrollment.user.email,
      recipientName: enrollment.user.name,
      courseTitle: localizeTitle(recipientLocale(enrollment.user), enrollment.course.title),
      locale: recipientLocale(enrollment.user),
      activeStatus: enrollment.user.activeStatus,
      isAnonymized: enrollment.user.isAnonymized,
      source: "individual",
    });
  }

  // 2. Klasse-tildelte frister → ekspander til medlemmer. MANUAL = ClassMember-rader;
  //    system-klassen «Alle deltakere» = alle aktive deltakere (ingen rader). ENTRA hoppes over.
  const assignments = await classRepository.findCourseGroupAssignmentsWithDueDate(upperBound);
  let allParticipants: Array<{ id: string; name: string; email: string; preferredLocale: string | null }> | null = null;

  for (const assignment of assignments) {
    if (!assignment.dueAt) continue;
    if (!courseIsReachable(assignment.course)) {
      // Én klasse-tildeling = ett undertrykt varsel i telleren, ikke ett per medlem. Medlemmene er
      // ikke ekspandert ennaa, og aa telle dem her ville blandet to enheter i samme tall.
      summary.skippedCourseUnavailable += 1;
      continue;
    }
    // #1017: vakt, ikke funksjon — ingen ENTRA-klasser kan opprettes i dag (se classConfig.ts).
    if (assignment.class.kind === "ENTRA") {
      summary.skippedEntraClass += 1;
      continue;
    }

    const members: Array<{
      id: string;
      name: string;
      email: string;
      preferredLocale: string | null;
      activeStatus: boolean;
      isAnonymized: boolean;
    }> = assignment.class.isSystem
      ? (allParticipants ??= await findActiveParticipants()).map((u) => ({
          ...u,
          activeStatus: true,
          isAnonymized: false,
        }))
      : assignment.class.members.map((m) => m.user);

    for (const user of members) {
      const key = keyOf(user.id, assignment.courseId);
      const existing = map.get(key);
      if (existing) {
        // Individuell frist vinner; ellers den tidligste klassefristen, og ved lik dato det seneste tidspunktet
        // (`effectiveDeadline`).
        if (existing.source === "class") {
          const merged = effectiveDeadline({ classes: [{ dueAt: existing.dueAt, dueSetAt: existing.dueSetAt }, { dueAt: assignment.dueAt, dueSetAt: assignment.dueSetAt }] });
          existing.dueAt = merged.dueAt!;
          existing.dueSetAt = merged.dueSetAt;
        }
        continue;
      }
      map.set(key, {
        userId: user.id,
        courseId: assignment.courseId,
        dueAt: assignment.dueAt,
        dueSetAt: assignment.dueSetAt,
        recipientEmail: user.email,
        recipientName: user.name,
        courseTitle: localizeTitle(recipientLocale(user), assignment.course.title),
        locale: recipientLocale(user),
        activeStatus: user.activeStatus,
        isAnonymized: user.isAnonymized,
        source: "class",
      });
    }
  }

  // #1192 punkt 2 (planlesingen, Codex HØY 1): en TILDELING til personen vinner over klassen også når fristen ligger utenfor
  // vinduet eller mangler. Spørringen over (`findIndividualEnrollmentsWithDueDate`) ser bare frister innen vinduet, så en
  // individuell frist langt fram tapte mot en tidligere klassefrist, og Status (som ser alle) sa noe annet enn påminnelsen. Nå
  // slås tildelingene for parene som kom fra klasser, opp uten vindu, og regelen (`effectiveDeadline`) avgjør før vinduet.
  const fromClass = Array.from(map.values()).filter((candidate) => candidate.source === "class");
  if (fromClass.length > 0) {
    const assigned = await enrollmentRepository.findAssignmentsForPairs(
      [...new Set(fromClass.map((c) => c.userId))],
      [...new Set(fromClass.map((c) => c.courseId))],
    );
    const assignedByKey = new Map(assigned.map((row) => [keyOf(row.userId, row.courseId), row]));
    for (const candidate of fromClass) {
      const individual = assignedByKey.get(keyOf(candidate.userId, candidate.courseId));
      if (!individual) continue;
      const deadline = effectiveDeadline({ individual, classes: [{ dueAt: candidate.dueAt, dueSetAt: candidate.dueSetAt }] });
      if (!deadline.dueAt || deadline.dueAt > upperBound) {
        // Tildelingen sier ingen frist, eller en frist utenfor vinduet: ingen påminnelse nå.
        map.delete(keyOf(candidate.userId, candidate.courseId));
        continue;
      }
      candidate.dueAt = deadline.dueAt;
      candidate.dueSetAt = deadline.dueSetAt;
      candidate.source = "individual";
    }
  }

  return Array.from(map.values());
}

export async function runCourseReminderSchedule(input?: {
  asOf?: Date;
  sendImpl?: CourseReminderSendImpl;
  uncertain?: Set<string>;
}): Promise<CourseReminderScheduleSummary> {
  const asOf = input?.asOf ?? new Date();
  const send = input?.sendImpl ?? defaultSendCourseReminder;
  const uncertain = input?.uncertain ?? new Set<string>();
  const asOfDate = asOf.toISOString().slice(0, 10);
  // #971: settet av alt sendt gjelder for DENNE kjøringen. En syklus skal lese databasen på nytt.
  sentKeysByCourse.clear();

  const reminderDaysBefore = Array.from(new Set(getAssessmentRules().courseReminders.reminderDaysBefore))
    .filter((value) => value >= 0)
    .sort((a, b) => b - a);

  const summary: CourseReminderScheduleSummary = {
    asOf: asOf.toISOString(),
    processed: 0,
    sent: 0,
    failed: 0,
    failedRetryable: 0,
    skippedAlreadySent: 0,
    skippedNoTrigger: 0,
    skippedCompleted: 0,
    skippedInactive: 0,
    skippedEntraClass: 0,
    skippedCourseUnavailable: 0,
  };

  // #798: bound both due-date scans to the reminder horizon (largest due-soon offset + 1 day). This still
  // includes every OVERDUE row (dueAt < asOf < upperBound), so overdue reminders are never missed; only
  // far-future-dated enrolments/assignments are pruned at the DB.
  const upperBound = addDays(asOf, (reminderDaysBefore[0] ?? 0) + 1);
  const candidates = await gatherCandidates(summary, upperBound);
  // #1156 (QA-porten): statusene for alle kandidatene i ett kall (`deriveStatuses`, et fast antall spørringer), ikke én om gangen.
  const statuses = await deriveStatuses(
    candidates.filter((candidate) => isReachableParticipant(candidate)).map((c) => ({ userId: c.userId, courseId: c.courseId, dueAt: c.dueAt, dueSetAt: c.dueSetAt })),
    asOf,
  );

  for (const candidate of candidates) {
    if (!isReachableParticipant(candidate)) {
      summary.skippedInactive += 1;
      continue;
    }

    const status = statuses.get(pairKey(candidate.userId, candidate.courseId));

    if (status === "COMPLETED") {
      summary.skippedCompleted += 1;
      continue;
    }

    // Bestem type: forfalt (dueAt < i dag) → overdue, ellers sjekk due_soon-offsets.
    let kind: CourseReminderKind | null = null;
    let daysBefore: number | undefined;

    if (dueDateIsBefore(candidate.dueAt, asOf)) {
      kind = "overdue";
    } else {
      const matched = reminderDaysBefore.find((d) => sameUtcDate(addDays(asOf, d), candidate.dueAt));
      if (matched != null) {
        kind = "due_soon";
        daysBefore = matched;
      }
    }

    if (kind == null) {
      summary.skippedNoTrigger += 1;
      continue;
    }

    const userId = candidate.userId;
    const dedupKey = reminderDedupKey({ userId, kind, daysBefore, asOfDate });
    const sentKeys = await sentReminderKeys(candidate.courseId);
    const uncertainKey = `${candidate.courseId}|${dedupKey}`;
    if (sentKeys.has(dedupKey) || uncertain.has(uncertainKey)) {
      summary.skippedAlreadySent += 1;
      continue;
    }

    summary.processed += 1;

    const result = await send({
      courseId: candidate.courseId,
      userId,
      recipientEmail: candidate.recipientEmail,
      recipientName: candidate.recipientName,
      courseTitle: candidate.courseTitle,
      locale: candidate.locale,
      kind,
      dueAt: candidate.dueAt,
      daysBefore,
    });
    // Før føringen: feiler databasen der, skal et nytt forsøk fortsatt vite at e-posten kan ha gått.
    if (!result.delivered && result.ambiguous) uncertain.add(uncertainKey);

    await recordAuditEvent({
      entityType: auditEntityTypes.course,
      entityId: candidate.courseId,
      action: result.delivered ? auditActions.course.reminderSent : auditActions.course.reminderFailed,
      actorId: undefined,
      metadata: {
        courseId: candidate.courseId,
        userId,
        kind,
        ...(daysBefore != null ? { daysBefore } : {}),
        asOfDate,
        dueAt: candidate.dueAt.toISOString(),
        channel: result.channel,
        delivered: result.delivered,
        failureReason: result.failureReason ?? null,
      },
    });

    if (result.delivered) {
      sentKeys.add(dedupKey);
      summary.sent += 1;
    } else {
      summary.failed += 1;
      if (!result.ambiguous) summary.failedRetryable += 1;
    }
  }

  return summary;
}
