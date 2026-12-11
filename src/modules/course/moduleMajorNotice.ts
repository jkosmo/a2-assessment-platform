// #1140 etappe 3c (doc/design/PLAN_1140_E3.md, punkt 5): beskjed til kursets eiere når en modul i kurset får en ny hovedversjon.
//
// Etter vendingen (etappe 3a) endrer en ny hovedversjon av en modul ingen kurs. Hvert kurs står på sin hovedversjon til eieren tar
// den nye i bruk («Ta i bruk» på modulens rad i kursbyggeren, og «Publiser»). Eierne får vite det på to måter: merket i kurslista og
// på raden (`countModulesBehindPerCourse`, `findCourseModuleMajors`), og denne e-posten.
//
// Alt som skriver `ModuleMajorNotice`, bor i denne fila (vakt: test/module-major-notice-write-guard.test.js).
//
//   1. RADENE (`createModuleMajorNotices`), i SAMME transaksjon som publiseringen av hovedversjonen. Kalt ett sted:
//      `publishModuleVersion` (adminContentCommands.ts) når en modul blir hovedversjon 2 eller høyere. Bare to veier gjør det:
//      modulsida med svaret hoved (`publishModuleVersioned`) og kursets «Publiser»/«Publiser kurs» med svaret hoved
//      (`publishEditionItems`; kurset som publiseres, tar den i bruk selv og er unntatt). Importen med `autoPublish`, kalibreringen
//      og gjenopprettingen gir alltid mindre. Utvalget er `findModuleMajorNoticeTargets`, det samme som tallet på modulsida
//      («Eierne av N kurs får beskjed»).
//      Hvem: eierne av kursene som har modulen, ikke er arkivert og står på en lavere hovedversjon av den
//      (`filterCoursesBehindModuleMajor`), utenom den som publiserte, og bare de som kan nås (aktive, ikke anonymisert). Én rad
//      per kurs, modul, hovedversjon og eier (unik nøkkel). Et kurs uten eiere (administratorens) får ingen.
//
//   2. JOBBEN (`runModuleMajorNoticeSchedule`, `ModuleMajorNoticeMonitor` hvert minutt i workeren når varselkanalen er på).
//      Sendekvoten er 10 e-poster i timen for hele abonnementet (ACS, Azure-domenet), delt med resultater, anker og påminnelser.
//      Derfor høyst ÉN e-post herfra per `MODULE_MAJOR_NOTICE_SPACING_MS` (20 min, altså høyst tre i timen), regnet fra den siste
//      som ble lagt i køen. Det kan aldri gå i bolk: en modul i ti kurs gir ti e-poster over vel tre timer. Før køen sjekkes raden
//      (`judgeNotice`); er den utdatert, hoppes den over uten e-post og uten å bruke plassen.
//      To runder samtidig (to workere): køplassen tas under en rådgivende lås (`MODULE_MAJOR_NOTICE_QUEUE_LOCK_KEY`), og avstanden
//      sjekkes på nytt under låsen. Den andre runden ser da at plassen nettopp ble brukt, og legger ingenting i køen.
//      Rydding: `sending` i over 30 min → `uncertain`. `queued` i over seks timer har mistet hendelsen (en gammel worker under
//      utrullingen kjente ikke typen) → tilbake til `waiting`.
//
//   3. BEHANDLEREN i utboksen (`deliverModuleMajorNotice`): det samme som jobben sjekket, én gang til, rett før sendingen; så
//      betinget `queued → sending`, og sending. ÉN E-POST PER KURS OG EIER: de andre ventende radene for samme kurs og eier blir med i
//      samme e-post. Hver sjekkes for seg med samme regel; de som ikke skal sendes, hoppes over med sin egen grunn, og resten settes
//      `skipped` med grunnen `bundled` og `bundledIntoId` = raden som sendes. Skal raden som sendes, selv ikke sendes, går ingen e-post,
//      og de andre venter på jobben som før.
//      Utfallene som 4b (courseMajorVersionEmail.ts): sendt → `sent`; kanalen av → tilbake til `waiting`; lenkesperren → `failed`;
//      avbrutt underveis → `uncertain` (aldri sendt på nytt); sikker feil → nytt forsøk, `failed` på siste. Unntak fra 4b: ACS-struping
//      (429) også etter de tre forsøkene i sendingen → tilbake til `waiting` med `queuedAt` beholdt, så jobben tar den igjen når
//      avstanden er gått. Går e-posten ikke (alt utenom sendt og `uncertain`), slippes de sammenslåtte radene tilbake til `waiting`.
//
//   4. STAGE-KOPIEN (`neutralizeModuleMajorNoticesAfterProdCopy`, kalt fra `neutralizeEmailStateAfterProdCopy`): ventende rader →
//      `skipped`, så stage aldri sender det prod har sendt eller skal sende.
import { prisma } from "../../db/prisma.js";
import { runInTransaction, type DbTransactionClient } from "../../db/transaction.js";
import { localizeContentText } from "../../i18n/content.js";
import { recipientLocale } from "../../i18n/recipientLocale.js";
import { isReachableParticipant } from "../user/participantReach.js";
import { enqueueOutboxEvents, OUTBOX_EVENT_TYPES } from "../outbox/outboxService.js";
import { sendModuleMajorNotice, type NotificationResult } from "../certification/participantNotificationService.js";
import { EmailContainsLinkError } from "../certification/illustratedEmail.js";
import { filterCoursesBehindModuleMajor, findCourseModuleMajors } from "../adminContent/moduleVersioning.js";
import { findModuleCourseReach } from "./courseVersioning.js";

export const MODULE_MAJOR_NOTICE_STATUS = {
  waiting: "waiting",
  queued: "queued",
  sending: "sending",
  sent: "sent",
  skipped: "skipped",
  uncertain: "uncertain",
  failed: "failed",
} as const;

/** Avstanden mellom to e-poster herfra: høyst tre i timen, så resten av kvoten (10 i timen) er ledig for annen e-post. */
export const MODULE_MAJOR_NOTICE_SPACING_MS = 20 * 60_000;
/** En rad i `sending` så lenge ble avbrutt uten at noen kom tilbake til den. Den kan ha gått: `uncertain`. */
export const MODULE_MAJOR_NOTICE_STUCK_SENDING_MS = 30 * 60_000;
/** En rad i `queued` så lenge har mistet hendelsen sin (utboksen ga opp, typisk en gammel worker): tilbake til `waiting`. */
export const MODULE_MAJOR_NOTICE_LOST_EVENT_MS = 6 * 3_600_000;
/** Så mange ventende rader ses på per runde (hoppes over, eller den første som skal sendes, legges i køen). */
const SCAN_LIMIT = 50;
/** Den rådgivende låsen rundt køplassen (punkt 2 øverst). Fast nøkkel; ingen andre bruker den. */
export const MODULE_MAJOR_NOTICE_QUEUE_LOCK_KEY = 1_140_301;
/** Grunnen på en rad som ble med i e-posten til en annen rad for samme kurs og eier (punkt 3 øverst). */
export const MODULE_MAJOR_NOTICE_BUNDLED = "bundled";

type Reader = DbTransactionClient | typeof prisma;
type Scope = { courseId?: { in: string[] } };

export type ModuleMajorNoticeTarget = { courseId: string; userIds: string[] };

/**
 * ⚠️ DET ENE UTVALGET: kursene som får beskjed om at modulen har fått hovedversjon `major`, med mottakerne. Brukt der radene lages
 * (`createModuleMajorNotices`) og i forhåndsvisningen på modulsida («Eierne av N kurs får beskjed», N = antall kurs her), så tallet
 * forfatteren ser, er kursene som får e-post.
 *   - kurs som har modulen og ikke er arkivert, utenom `exceptCourseId` (kurset som tar den i bruk i samme publisering);
 *   - som står på en lavere hovedversjon (`filterCoursesBehindModuleMajor`; et kurs uten lås følger nyeste og trenger ingen beskjed);
 *   - mottakerne er kursets eiere utenom den som publiserte, og bare de som kan nås. Et kurs uten slike er ikke med.
 * `major` 1 er første publisering: kursene står alt på 1, og ingen får beskjed.
 */
export async function findModuleMajorNoticeTargets(
  reader: Reader,
  input: { moduleId: string; major: number; publisherId: string | null; exceptCourseId?: string },
): Promise<ModuleMajorNoticeTarget[]> {
  if (input.major <= 1) return [];
  // Kursene med modulen: samme oppslag som modulsidas tall for mindre versjoner (vakt: test/content-in-use-guard.test.js).
  const { withModule } = await findModuleCourseReach(reader, input.moduleId, null, input.exceptCourseId);
  if (withModule.length === 0) return [];
  const active = (await reader.course.findMany({ where: { id: { in: withModule }, archivedAt: null }, select: { id: true } })).map((c) => c.id);
  const behind = await filterCoursesBehindModuleMajor(reader, input.moduleId, input.major, active);
  if (behind.length === 0) return [];
  const owners = await reader.contentOwner.findMany({
    where: { contentType: "COURSE", contentId: { in: behind }, ...(input.publisherId ? { userId: { not: input.publisherId } } : {}) },
    select: { contentId: true, userId: true, user: { select: { activeStatus: true, isAnonymized: true } } },
  });
  const byCourse = new Map<string, string[]>();
  for (const owner of owners) {
    if (!isReachableParticipant(owner.user)) continue;
    byCourse.set(owner.contentId, [...(byCourse.get(owner.contentId) ?? []), owner.userId]);
  }
  return [...byCourse.entries()]
    .map(([courseId, userIds]) => ({ courseId, userIds: [...new Set(userIds)].sort() }))
    .sort((a, b) => a.courseId.localeCompare(b.courseId));
}

/**
 * Radene for e-posten, i publiseringens transaksjon (punkt 1 øverst). Svarer med hvor mange kurs som fikk rader. Finnes raden alt
 * (samme kurs, modul, hovedversjon og eier), lages den ikke på nytt.
 */
export async function createModuleMajorNotices(
  tx: DbTransactionClient,
  input: { moduleId: string; major: number; publisherId: string | null; exceptCourseId?: string },
): Promise<number> {
  const targets = await findModuleMajorNoticeTargets(tx, input);
  const rows = targets.flatMap((target) => target.userIds.map((userId) => ({ courseId: target.courseId, moduleId: input.moduleId, versionMajor: input.major, userId })));
  if (rows.length === 0) return 0;
  await tx.moduleMajorNotice.createMany({ data: rows, skipDuplicates: true });
  return targets.length;
}

type NoticeVerdict =
  | { kind: "send"; shownMajor: number }
  | { kind: "skip"; reason: "course_gone" | "course_archived" | "module_removed" | "adopted" | "newer_version" | "recipient_unreachable" | "not_owner" };

type NoticeFacts = {
  course: { archivedAt: Date | null } | null;
  moduleInCourse: boolean;
  shownMajor: number | null;
  newestMajor: number | null;
  user: { activeStatus: boolean; isAnonymized: boolean } | null;
  stillOwner: boolean;
};

/**
 * ⚠️ DEN ENE REGELEN for om en rad skal sendes nå. Jobben og behandleren bruker begge denne, så det som ble sjekket da raden ble lagt
 * i køen, og det som sjekkes rett før sendingen, er det samme.
 */
function judgeNotice(notice: { versionMajor: number }, facts: NoticeFacts): NoticeVerdict {
  if (!facts.course) return { kind: "skip", reason: "course_gone" };
  if (facts.course.archivedAt !== null) return { kind: "skip", reason: "course_archived" };
  if (!facts.moduleInCourse) return { kind: "skip", reason: "module_removed" };
  // Kurset har tatt den (eller en nyere) i bruk, eller har ingen kravrad for modulen og følger nyeste: ingenting å gjøre.
  if (facts.shownMajor === null || facts.shownMajor >= notice.versionMajor) return { kind: "skip", reason: "adopted" };
  // En nyere hovedversjon er kommet: e-posten om den gjelder (den har egen rad).
  if (facts.newestMajor !== null && facts.newestMajor > notice.versionMajor) return { kind: "skip", reason: "newer_version" };
  if (!facts.user || !isReachableParticipant(facts.user)) return { kind: "skip", reason: "recipient_unreachable" };
  if (!facts.stillOwner) return { kind: "skip", reason: "not_owner" };
  return { kind: "send", shownMajor: facts.shownMajor };
}

async function lookUpFacts(reader: Reader, notice: { courseId: string; moduleId: string; userId: string }) {
  const [course, user, owner, reach, majors, module] = await Promise.all([
    reader.course.findUnique({ where: { id: notice.courseId }, select: { archivedAt: true, title: true } }),
    reader.user.findUnique({ where: { id: notice.userId }, select: { email: true, name: true, preferredLocale: true, activeStatus: true, isAnonymized: true } }),
    reader.contentOwner.findFirst({ where: { contentType: "COURSE", contentId: notice.courseId, userId: notice.userId }, select: { id: true } }),
    findModuleCourseReach(reader, notice.moduleId, null),
    findCourseModuleMajors(reader, notice.courseId, [notice.moduleId]),
    reader.module.findUnique({ where: { id: notice.moduleId }, select: { title: true } }),
  ]);
  const known = majors.get(notice.moduleId);
  const facts: NoticeFacts = {
    course,
    moduleInCourse: reach.withModule.includes(notice.courseId),
    shownMajor: known?.shownMajor ?? null,
    newestMajor: known?.newestMajor ?? null,
    user,
    stillOwner: owner !== null,
  };
  return { facts, course, user, module };
}

export type ModuleMajorNoticeScheduleSummary = {
  asOf: string;
  queued: number;
  skipped: number;
  uncertain: number;
  /** Rader i `queued` som hadde mistet hendelsen, og ble lagt tilbake. */
  requeued: number;
  /** Avstanden til forrige e-post er ikke gått: ingen ny i denne runden. */
  waitingForSpacing: boolean;
};

/**
 * Én runde av jobben (punkt 2 øverst). `onlyCourseIds` avgrenser den til noen kurs — for testene, som deler database med andre
 * tester. Avstanden regnes da også bare blant dem.
 */
export async function runModuleMajorNoticeSchedule(input?: { now?: Date; onlyCourseIds?: string[] }): Promise<ModuleMajorNoticeScheduleSummary> {
  const now = input?.now ?? new Date();
  const scope: Scope = input?.onlyCourseIds ? { courseId: { in: input.onlyCourseIds } } : {};
  const summary: ModuleMajorNoticeScheduleSummary = { asOf: now.toISOString(), queued: 0, skipped: 0, uncertain: 0, requeued: 0, waitingForSpacing: false };

  summary.uncertain = (await prisma.moduleMajorNotice.updateMany({
    where: { ...scope, status: MODULE_MAJOR_NOTICE_STATUS.sending, updatedAt: { lt: new Date(now.getTime() - MODULE_MAJOR_NOTICE_STUCK_SENDING_MS) } },
    data: { status: MODULE_MAJOR_NOTICE_STATUS.uncertain, reason: "interrupted" },
  })).count;
  summary.requeued = (await prisma.moduleMajorNotice.updateMany({
    where: { ...scope, status: MODULE_MAJOR_NOTICE_STATUS.queued, queuedAt: { lt: new Date(now.getTime() - MODULE_MAJOR_NOTICE_LOST_EVENT_MS) } },
    data: { status: MODULE_MAJOR_NOTICE_STATUS.waiting, queuedAt: null, reason: "lost_event" },
  })).count;

  // Første sjekk, uten lås: er plassen opptatt, er det ingen grunn til å se på radene. Den som teller, er den under låsen i `queueNotice`.
  const spacingOpen = await isSpacingOpen(prisma, scope, now);

  const candidates = await prisma.moduleMajorNotice.findMany({
    where: { ...scope, status: MODULE_MAJOR_NOTICE_STATUS.waiting },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: SCAN_LIMIT,
    select: { id: true, courseId: true, moduleId: true, versionMajor: true, userId: true },
  });
  for (const notice of candidates) {
    const { facts } = await lookUpFacts(prisma, notice);
    const verdict = judgeNotice(notice, facts);
    if (verdict.kind === "skip") {
      summary.skipped += (await prisma.moduleMajorNotice.updateMany({
        where: { id: notice.id, status: MODULE_MAJOR_NOTICE_STATUS.waiting },
        data: { status: MODULE_MAJOR_NOTICE_STATUS.skipped, reason: verdict.reason },
      })).count;
      continue;
    }
    // Høyst én e-post per avstand. Den første som skal sendes, står og venter til neste runde der avstanden er gått.
    if (!spacingOpen || summary.queued > 0) {
      summary.waitingForSpacing = true;
      break;
    }
    const queued = await queueNotice(notice.id, now, scope);
    if (queued === "queued") {
      summary.queued += 1;
      continue;
    }
    // Tok en annen runde plassen (eller raden) i mellomtiden: ingenting mer i denne runden.
    if (queued === "spacing") summary.waitingForSpacing = true;
    break;
  }
  return summary;
}

/** Er avstanden til den siste e-posten som ble lagt i køen (innenfor `scope`), gått? */
async function isSpacingOpen(reader: Reader, scope: Scope, now: Date): Promise<boolean> {
  const last = await reader.moduleMajorNotice.aggregate({ where: { ...scope, queuedAt: { not: null } }, _max: { queuedAt: true } });
  const lastAt = last._max.queuedAt?.getTime() ?? null;
  return lastAt === null || now.getTime() - lastAt >= MODULE_MAJOR_NOTICE_SPACING_MS;
}

/**
 * Raden og hendelsen i samme transaksjon, under låsen, med avstanden sjekket på nytt (punkt 2 øverst). To runder samtidig — også i to
 * workere — legger da høyst én e-post i køen per avstand, og aldri samme rad to ganger.
 */
async function queueNotice(noticeId: string, now: Date, scope: Scope): Promise<"queued" | "spacing" | "gone"> {
  return runInTransaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${MODULE_MAJOR_NOTICE_QUEUE_LOCK_KEY}::bigint)`;
    if (!(await isSpacingOpen(tx, scope, now))) return "spacing";
    const claimed = await tx.moduleMajorNotice.updateMany({
      where: { id: noticeId, status: MODULE_MAJOR_NOTICE_STATUS.waiting },
      data: { status: MODULE_MAJOR_NOTICE_STATUS.queued, queuedAt: now, reason: null },
    });
    if (claimed.count === 0) return "gone";
    await enqueueOutboxEvents([{ type: OUTBOX_EVENT_TYPES.moduleMajorNotice, payload: { noticeId }, availableAt: now }], tx);
    return "queued";
  });
}

export type ModuleMajorNoticeSend = typeof sendModuleMajorNotice;

/** En sikker feil: e-posten gikk ikke. Utboksen prøver igjen. */
class NoticeNotDeliveredError extends Error {}

/** Behandleren i utboksen for én rad (punkt 3 øverst). `send` kan byttes ut i testene. */
export async function deliverModuleMajorNotice(noticeId: string, options?: { lastAttempt?: boolean; send?: ModuleMajorNoticeSend }): Promise<void> {
  const send = options?.send ?? sendModuleMajorNotice;
  const notice = await prisma.moduleMajorNotice.findUnique({
    where: { id: noticeId },
    select: { id: true, status: true, courseId: true, moduleId: true, versionMajor: true, userId: true, createdAt: true },
  });
  if (!notice) return;
  if (notice.status === MODULE_MAJOR_NOTICE_STATUS.sending) {
    // Et tidligere forsøk ble avbrutt etter at det tok raden. E-posten kan ha gått: synlig, ikke sendt på nytt (#1115).
    await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.sending, { status: MODULE_MAJOR_NOTICE_STATUS.uncertain, reason: "interrupted" });
    return;
  }
  if (notice.status !== MODULE_MAJOR_NOTICE_STATUS.queued) return;
  // Et tidligere forsøk som ikke kom til slippet: radene det slo sammen, er med i vurderingen på nytt.
  await releaseBundle(notice.id);

  let looked;
  let others;
  try {
    looked = await lookUpFacts(prisma, notice);
    others = await lookUpOthersForSameCourseAndOwner(notice);
  } catch (error) {
    // Ingenting er sendt. Gir utboksen opp nå, legges raden tilbake, så jobben tar den igjen.
    if (options?.lastAttempt) await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.queued, { status: MODULE_MAJOR_NOTICE_STATUS.waiting, queuedAt: null });
    throw error;
  }
  const verdict = judgeNotice(notice, looked.facts);
  if (verdict.kind === "skip" || !looked.course || !looked.user) {
    // Ingen e-post. De andre radene for kurset og eieren venter på jobben, som ser på dem hver for seg.
    await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.queued, {
      status: MODULE_MAJOR_NOTICE_STATUS.skipped,
      reason: verdict.kind === "skip" ? verdict.reason : "course_gone",
    });
    return;
  }

  // Én e-post per kurs og eier: hver av de andre radene sjekkes med samme regel. Den som ikke skal sendes, hoppes over med sin grunn.
  const joining: Array<{ notice: BundleRow; module: { title: string } | null; shownMajor: number }> = [];
  for (const other of others) {
    const otherVerdict = judgeNotice(other.notice, other.facts);
    if (otherVerdict.kind === "skip") {
      await setStatus(other.notice.id, MODULE_MAJOR_NOTICE_STATUS.waiting, { status: MODULE_MAJOR_NOTICE_STATUS.skipped, reason: otherVerdict.reason });
      continue;
    }
    joining.push({ notice: other.notice, module: other.module, shownMajor: otherVerdict.shownMajor });
  }

  // Raden tas og de andre slås sammen med den i én transaksjon, betinget. En rad jobben rakk å legge i køen i mellomtiden, er ikke med.
  const bundledIds = await runInTransaction(async (tx) => {
    const claimed = await tx.moduleMajorNotice.updateMany({
      where: { id: notice.id, status: MODULE_MAJOR_NOTICE_STATUS.queued },
      data: { status: MODULE_MAJOR_NOTICE_STATUS.sending },
    });
    if (claimed.count === 0) return null;
    if (joining.length > 0) {
      await tx.moduleMajorNotice.updateMany({
        where: { id: { in: joining.map((row) => row.notice.id) }, status: MODULE_MAJOR_NOTICE_STATUS.waiting },
        data: { status: MODULE_MAJOR_NOTICE_STATUS.skipped, reason: MODULE_MAJOR_NOTICE_BUNDLED, bundledIntoId: notice.id },
      });
    }
    const bundled = await tx.moduleMajorNotice.findMany({
      where: { bundledIntoId: notice.id, status: MODULE_MAJOR_NOTICE_STATUS.skipped, reason: MODULE_MAJOR_NOTICE_BUNDLED },
      select: { id: true },
    });
    return new Set(bundled.map((row) => row.id));
  });
  if (bundledIds === null) return;

  const locale = recipientLocale(looked.user);
  const modules = [
    { notice, module: looked.module, shownMajor: verdict.shownMajor },
    ...joining.filter((row) => bundledIds.has(row.notice.id)),
  ]
    .sort((a, b) => a.notice.createdAt.getTime() - b.notice.createdAt.getTime() || a.notice.id.localeCompare(b.notice.id))
    .map((row) => ({
      moduleId: row.notice.moduleId,
      title: localizeContentText(locale, row.module?.title ?? "") ?? row.module?.title ?? "",
      versionMajor: row.notice.versionMajor,
      shownMajor: row.shownMajor,
    }));

  let result: NotificationResult;
  try {
    result = await send({
      noticeId: notice.id,
      courseId: notice.courseId,
      recipientEmail: looked.user.email,
      recipientName: looked.user.name,
      courseTitle: localizeContentText(locale, looked.course.title) ?? looked.course.title,
      modules,
      locale,
    });
  } catch (error) {
    if (error instanceof EmailContainsLinkError) {
      await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.sending, { status: MODULE_MAJOR_NOTICE_STATUS.failed, reason: "contains_link" });
      await releaseBundle(notice.id);
      return;
    }
    const reason = error instanceof Error ? error.message : String(error);
    await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.sending, {
      status: options?.lastAttempt ? MODULE_MAJOR_NOTICE_STATUS.failed : MODULE_MAJOR_NOTICE_STATUS.queued,
      reason: reason.slice(0, 500),
    });
    await releaseBundle(notice.id);
    throw error;
  }

  if (result.delivered) {
    await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.sending, { status: MODULE_MAJOR_NOTICE_STATUS.sent, sentAt: new Date(), reason: null });
    return;
  }
  if (result.failureReason === "channel_disabled") {
    await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.sending, { status: MODULE_MAJOR_NOTICE_STATUS.waiting, queuedAt: null, reason: "channel_disabled" });
    await releaseBundle(notice.id);
    return;
  }
  const reason = (result.failureReason ?? "unknown").slice(0, 500);
  if (result.ambiguous) {
    // Kan ha gått: de sammenslåtte radene blir stående som `bundled`, så ingen av modulene sendes på nytt.
    await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.sending, { status: MODULE_MAJOR_NOTICE_STATUS.uncertain, reason });
    return;
  }
  if (result.throttled) {
    // ACS strupet også etter de tre forsøkene i sendingen: kvoten er brukt opp for nå. Tilbake til `waiting`, ikke `failed`; jobben
    // tar den igjen når avstanden er gått (`queuedAt` beholdes, så den regnes fra dette forsøket). Utboksen prøver ikke igjen straks.
    await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.sending, { status: MODULE_MAJOR_NOTICE_STATUS.waiting, reason: "throttled" });
    await releaseBundle(notice.id);
    return;
  }
  await setStatus(notice.id, MODULE_MAJOR_NOTICE_STATUS.sending, {
    status: options?.lastAttempt ? MODULE_MAJOR_NOTICE_STATUS.failed : MODULE_MAJOR_NOTICE_STATUS.queued,
    reason,
  });
  await releaseBundle(notice.id);
  throw new NoticeNotDeliveredError(`module major notice not delivered: ${reason}`);
}

type BundleRow = { id: string; courseId: string; moduleId: string; versionMajor: number; userId: string; createdAt: Date };

/** De andre ventende radene for samme kurs og eier, med det `judgeNotice` trenger for hver. */
async function lookUpOthersForSameCourseAndOwner(notice: { id: string; courseId: string; userId: string }) {
  const rows = await prisma.moduleMajorNotice.findMany({
    where: { courseId: notice.courseId, userId: notice.userId, status: MODULE_MAJOR_NOTICE_STATUS.waiting, id: { not: notice.id } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: SCAN_LIMIT,
    select: { id: true, courseId: true, moduleId: true, versionMajor: true, userId: true, createdAt: true },
  });
  return Promise.all(
    rows.map(async (row: BundleRow) => {
      const { facts, module } = await lookUpFacts(prisma, row);
      return { notice: row, facts, module };
    }),
  );
}

/** E-posten gikk ikke: radene som var slått sammen med `mainId`, venter igjen og tas av jobben (eller av neste forsøk). */
function releaseBundle(mainId: string) {
  return prisma.moduleMajorNotice.updateMany({
    where: { bundledIntoId: mainId, status: MODULE_MAJOR_NOTICE_STATUS.skipped, reason: MODULE_MAJOR_NOTICE_BUNDLED },
    data: { status: MODULE_MAJOR_NOTICE_STATUS.waiting, reason: null, bundledIntoId: null },
  });
}

/** Betinget: endrer bare en rad som fortsatt står i `from`. */
function setStatus(id: string, from: string, data: { status: string; reason?: string | null; queuedAt?: Date | null; sentAt?: Date }) {
  return prisma.moduleMajorNotice.updateMany({ where: { id, status: from }, data });
}

/** Prod → stage-kopi (punkt 4 øverst): ventende rader → `skipped`, i kopiens transaksjon. */
export async function neutralizeModuleMajorNoticesAfterProdCopy(tx: Pick<DbTransactionClient, "moduleMajorNotice">, reason: string): Promise<number> {
  const { count } = await tx.moduleMajorNotice.updateMany({
    where: { status: { in: [MODULE_MAJOR_NOTICE_STATUS.waiting, MODULE_MAJOR_NOTICE_STATUS.queued, MODULE_MAJOR_NOTICE_STATUS.sending] } },
    data: { status: MODULE_MAJOR_NOTICE_STATUS.skipped, reason },
  });
  return count;
}
