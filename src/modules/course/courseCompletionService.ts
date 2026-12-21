import { prisma } from "../../db/prisma.js";
import { createCourseRepository } from "./courseRepository.js";
import type { ShownSectionVersion } from "./participantSectionVersion.js";
import { recordAuditEvent } from "../../services/auditService.js";
import { auditActions, auditEntityTypes } from "../../observability/auditEvents.js";
import { AppError } from "../../errors/AppError.js";
import { lockLearnersInContentWrite, runContentReadForLearner, type ContentWriteTx, type LearnerContentTx } from "../../db/contentLock.js";
import { findSectionReadCredit } from "./sectionReadCredit.js";
import { enqueueOutboxEvents, OUTBOX_EVENT_TYPES } from "../outbox/outboxService.js";
import { findCoursesVisibleToLearner } from "./enrollmentService.js";
import { findLearnersSeeingCourses } from "./learnerVisibility.js";

type CourseRepo = ReturnType<typeof createCourseRepository>;
type CreditClient = Parameters<typeof findSectionReadCredit>[0];

/**
 * #1156: det kalleren alt vet om hvilke kurs deltakeren ser (lesinger gjort i et annet kurs teller bare der). Regnet ut FØR låsene,
 * så målingen under låsene ikke slår opp noe: lesingen og utboksen vet at kurset er synlig, avstemmingen har hele svaret.
 * Utelatt: synligheten slås opp i transaksjonen (arkiveringen), i ett sett med spørringer.
 */
type KnownVisibility = { knownVisibleCourseIds: Iterable<string>; visibilityComplete?: boolean };

// #934 skive 5a-1: det som står i kursbeviset, målt i ett øyeblikk. #1145: `upgradeCompletionId` når det for denne hovedversjonen
// bare finnes et bevis registrert for et kurs tatt utenfor plattformen; det oppgraderes i stedet for at et nytt lages.
type CompletionGate = { moduleIds: string[]; requiredSectionIds: string[]; upgradeCompletionId?: string };

/**
 * Is a new certificate due for this course? Certification requires BOTH: all modules passed AND all
 * learning sections read (#525/#476). Only reads; `null` means nothing to issue.
 */
async function findCompletionToIssue(
  repo: CourseRepo,
  // #1156: lesingene telles på tvers av kurs (`findSectionReadCredit`), på samme klient som resten av målingen.
  client: CreditClient,
  userId: string,
  // #945: `module.archivedAt` er PÅKREVD i typen, ikke valgfri. Alle tre repository-veiene bærer
  // det nå, og en fjerde kaller som glemmer det skal ikke kompilere — da ville arkivfilteret under
  // stille ha sluppet gjennom alt.
  course: {
    id: string;
    modules: { moduleId: string; module: { archivedAt: Date | null } | null }[];
    publishedAt?: Date | null;
    archivedAt?: Date | null;
    // #934: PÅKREVD, som `module.archivedAt` over. Beviset utstedes for kursets nåværende versjon; en
    // vei inn som glemte den, skal ikke kompilere — ellers ville et nytt bevis stille fått versjon 1.
    versionMajor: number;
    versionMinor: number;
  },
  visibility?: KnownVisibility,
): Promise<CompletionGate | null> {
  // #933 (produkteier 2026-08-19): «Utstedelse av bestått skal kun skje hvis kurset er publisert.»
  //
  // Alle tre inngangene filtrerte allerede på publisert — `findPublishedCoursesContainingModule`,
  // en eksplisitt sjekk i `checkCourseCompletionForCourse`, og `findPublishedCourses`. Vakten sto
  // altså tre steder og null steder: en fjerde kaller ville hatt ingenting å treffe.
  //
  // Dette er repoets vanligste feilklasse — «riktig regel, ufullstendig flate». Regelen hører
  // hjemme i den ene funksjonen alle tre passerer, ikke hos hver enkelt kaller. De andre sjekkene
  // står igjen: de sparer en rundtur, og de er nå redundante på den trygge måten.
  //
  // ⚠️ Verifisert ved mutasjon: å fjerne denne linja gjør INGEN test rød, fordi ingen nåværende
  // sti kan levere et upublisert kurs hit. Den er ren dybdeforsvar mot en fjerde kaller, og det er
  // skrevet her framfor å late som en test dekker den. Skulle noen legge til en kaller som ikke
  // forhåndsfiltrerer, er dette linja som redder det — og DA blir den testbar.
  if (!course.publishedAt || course.archivedAt) return null;

  // #945: arkiverte moduler filtreres nå bort, slik arkiverte seksjoner alltid har vært. Asymmetrien
  // var utilsiktet og hadde en levende konsekvens: en arkivert modul i et publisert kurs blokkerte
  // fullføring FOR ALLTID — deltakeren kom aldri over 4/5, fikk aldri bevis, og så ingen feilmelding.
  // Bekreftet på stage 2026-08-21: kurset «Samfunnsvitere» hadde nøyaktig den tilstanden.
  const moduleIds = course.modules.filter((m) => m.module?.archivedAt == null).map((m) => m.moduleId);

  // A course can be pure-reading (no assessment modules) — the LMS Tier 2 markdown-first
  // courses (#476). For those, reading every learning section is the only certification gate,
  // so we must NOT bail on `moduleIds.length === 0`. Gates are computed over BOTH modules and
  // sections, exactly matching the "completed" definition the progress view uses
  // (passed === all modules AND read === all sections). The old `if (total === 0) return` only
  // counted modules, so reading-only courses showed "Fullført" in the list yet never issued a
  // certificate (#580 follow-up).
  // #944/#938/#958: kravet er de seksjonene deltakeren FAKTISK KAN LESE — og porten spør nå den
  // SAMME døra som lesestien og kursdetaljen. Sto tidligere som `archivedAt == null` alene, og
  // fanget derfor ikke en seksjon oversettelsesgaten hadde holdt tilbake; deretter som et eget
  // predikatkall her, som var riktig men fortsatt en fjerde kopi av setningen.
  //
  // ⚠️ Produkteiers regel (doc/DECISIONS.md): arkivert innhold teller ikke i kravet, fordi et krav
  // som ALDRI kan oppfylles er verre enn ikke noe krav. Nøyaktig samme argument gjelder en
  // tilbakeholdt seksjon: deltakeren får 404 på lesestien, så å kreve den er en blindvei.
  const courseItems = await repo.findCourseItemsForParticipant(course.id);
  const requiredSectionIds = courseItems
    .filter((item) => item.itemType === "SECTION" && item.sectionId != null)
    .map((item) => item.sectionId as string);

  // Truly empty course (no modules AND no sections) is never completable.
  if (moduleIds.length === 0 && requiredSectionIds.length === 0) return null;

  // #934 skive 5a-3: regelen velges der, ut fra bryteren. I den låste veien er bryteren og beståttene lest i samme transaksjon.
  if (moduleIds.length > 0) {
    // 28.11.2026: et bestått teller bare i kurs deltakeren ser, med det samme kalleren vet om synligheten som lesingene under.
    const progress = await repo.findModuleProgress({ userIds: [userId], courses: [{ courseId: course.id, moduleIds }], ...visibility });
    if (progress.passedModuleIds(userId, course.id).size < moduleIds.length) return null;
  }

  if (requiredSectionIds.length > 0) {
    // #1156: lesinger fra alle kurs med seksjonen; en gjort et annet sted teller bare når deltakeren ser kurset. Samme
    // elementliste som kravet over (`participant`).
    const credit = await findSectionReadCredit(client, { userIds: [userId], courseIds: [course.id], items: "participant", ...visibility });
    const readSectionIds = credit.readSectionIds(userId, course.id);
    const allSectionsRead = requiredSectionIds.every((id) => readSectionIds.has(id));
    if (!allSectionsRead) return null;
  }

  // #934: ett bevis per hovedversjon. Har deltakeren bevis for en eldre hovedversjon, står det —
  // og et nytt utstedes for denne når kravet er oppfylt (produkteier 2026-11-01).
  const existing = await repo.findCourseCompletion(userId, course.id, course.versionMajor);
  // #1145: et registrert bevis (tatt utenfor plattformen) blokkerer ikke et ekte: kravet er nå målt, og beviset oppgraderes.
  if (existing && existing.source === "external") return { moduleIds, requiredSectionIds, upgradeCompletionId: existing.id };
  if (existing) return null;

  return { moduleIds, requiredSectionIds };
}

// #934 skive 5a-1 (doc/DESIGN_934.md, «5a-1»): den ENE veien til et kursbevis. Kurset, kravet, beståtte og lesinger
// leses inne i transaksjonen som holder innholdslåsen delt og deltakerlåsen, og beviset skrives i samme transaksjon.
//   - Innholdslåsen: en ny versjon av kurset står enten ferdig, og da gjelder beviset den, eller venter til beviset er
//     skrevet, og da teller den personen som mottaker av e-posten.
//   - Deltakerlåsen: en anke eller en lesing kan ikke komme midt i målingen. Bestått og lest var oppfylt samtidig.
// #1150 skive 2a-2: svarer om et bevis ble utstedt (eller et registrert oppgradert). Arkiveringen teller dem; de andre kallerne
// ser bort fra svaret.
async function evaluateCourseCompletionLocked(locked: LearnerContentTx, userId: string, courseId: string, visibility?: KnownVisibility): Promise<boolean> {
  const repo = createCourseRepository(locked);
  const course = await repo.findCourseById(courseId);
  if (!course) return false;
  const gate = await findCompletionToIssue(repo, locked, userId, course, visibility);
  if (!gate) return false;

  if (gate.upgradeCompletionId) {
    const upgraded = await repo.upgradeExternalCourseCompletion(locked, {
      completionId: gate.upgradeCompletionId,
      version: { major: course.versionMajor, minor: course.versionMinor },
      moduleSnapshotJson: JSON.stringify(gate.moduleIds),
      sectionSnapshotJson: JSON.stringify(gate.requiredSectionIds),
    });
    if (upgraded.count === 0) return false;
    const row = await repo.findCourseCompletion(userId, course.id, course.versionMajor);
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.course,
        entityId: course.id,
        action: auditActions.course.completionIssued,
        actorId: userId,
        metadata: { userId, courseId: course.id, certificateId: row?.certificateId ?? "", upgradedFrom: "external" },
      },
      locked,
    );
    return true;
  }

  // #933: begge halvdelene av regelen lagres nå. `requiredSectionIds` er nettopp «seksjonene kurset
  // inneholdt på det tidspunkt» — den lista gaten akkurat målte mot, ikke en ny utledning.
  const completion = await repo.createCourseCompletion(
    locked,
    userId,
    course.id,
    { major: course.versionMajor, minor: course.versionMinor },
    JSON.stringify(gate.moduleIds),
    JSON.stringify(gate.requiredSectionIds),
  );

  await recordAuditEvent(
    {
      entityType: auditEntityTypes.course,
      entityId: course.id,
      action: auditActions.course.completionIssued,
      actorId: userId,
      metadata: { userId, courseId: course.id, certificateId: completion.certificateId },
    },
    locked,
  );
  return true;
}

/**
 * #1150 skive 2a-2 (QA-porten for 2a-1, funn 1): kursbevisene som mangler, utstedt i arkiveringens egen transaksjon, før kurset
 * arkiveres. En deltaker som har gjort alle steg uten å ha fått beviset (utstedelsen glapp, eller forfatteren tok ut steget hen
 * manglet), får det ellers aldri: avstemmingen når «Mine kurs» åpnes, hopper over arkiverte kurs.
 *
 * `userIds` er et forslag (`findCourseInProgressParticipants`, «fullført uten kursbevis»). Hver av dem måles på nytt med den ENE
 * veien til et kursbevis (`evaluateCourseCompletionLocked`), under deltakerlåsen, akkurat som ellers. Et kurs som ikke er
 * publisert, utsteder ingenting (#933); de får beviset hvis kurset gjenopprettes og publiseres.
 *
 * Låsene: arkiveringen holder innholdslåsen EKSKLUSIVT, som stenger ute all annen utstedelse, lesing og innlevering. Det som
 * kan komme midt i, er et vedtak (`runLearnerWrite`), og derfor tas deltakerlåsene, alle sammen og sortert, før noe skrives
 * (`lockLearnersInContentWrite`, som også stopper hvis revisjonssporets lås alt er tatt). Svarer med dem som fikk bevis.
 */
export async function issueMissingCompletionsBeforeArchive(locked: ContentWriteTx, courseId: string, userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const learners = await lockLearnersInContentWrite(locked, userIds);
  // Synligheten for alle kandidatene i ÉN omgang, under den eksklusive låsen; målingen per deltaker slår da ikke opp noe.
  const course = await learners.course.findUnique({ where: { id: courseId }, select: { id: true, enrollmentPolicy: true } });
  const seeing = course ? (await findLearnersSeeingCourses(learners, [course], [...userIds])).get(courseId) ?? new Set<string>() : new Set<string>();
  const issued: string[] = [];
  for (const userId of [...new Set(userIds)].sort()) {
    const visibility: KnownVisibility = { knownVisibleCourseIds: seeing.has(userId) ? [courseId] : [], visibilityComplete: true };
    if (await evaluateCourseCompletionLocked(learners, userId, courseId, visibility)) issued.push(userId);
  }
  return issued;
}

/**
 * Re-check completion for every published course containing the module that was just passed.
 * #934 skive 5a-1: én kort transaksjon per kurs. Lista er bare et forslag; alt sjekkes på nytt under låsene. Får
 * ett kurs ikke låsen, kaster den (503), og outboxen prøver hele hendelsen igjen; utstedelsen tåler det.
 */
export async function checkAndIssueCourseCompletions(input: { userId: string; moduleId: string }) {
  const courses = await createCourseRepository(prisma).findPublishedCoursesContainingModule(input.moduleId);
  if (courses.length === 0) return;
  // 28.11.2026: et bestått teller bare i kurs deltakeren ser. Synligheten før låsene, for alle kursene i ett sett med spørringer,
  // som for lesingene (`checkAndIssueCourseCompletionsForSection`). Regnet fra rollene i databasen; bevis som går tapt her
  // (Entra-grupper), tas av avstemmingen når «Mine kurs» åpnes.
  const seeing = await findLearnersSeeingCourses(prisma, courses.map((course) => ({ id: course.id, enrollmentPolicy: course.enrollmentPolicy })), [input.userId]);
  for (const course of courses) {
    if (!seeing.get(course.id)?.has(input.userId)) continue;
    await runContentReadForLearner(input.userId, (tx) =>
      evaluateCourseCompletionLocked(tx, input.userId, course.id, { knownVisibleCourseIds: [course.id] }),
    );
  }
}

/**
 * #1156: kursbevis i de ANDRE kursene med seksjonen, etter en lesing (utboksen, `section_read_completion_check`). Samme vei som
 * for moduler (`checkAndIssueCourseCompletions`): alle publiserte, ikke-arkiverte kurs med seksjonen som deltakeren ser, én kort
 * låst transaksjon per kurs. Kurset lesingen ble gjort i, er alt sjekket i lesingens egen transaksjon. Lista er et forslag:
 * utstedelsen måler alt på nytt, og teller lesingen bare i kurs deltakeren ser.
 *
 * Synligheten regnes fra rollene i databasen (workeren har ingen innlogging); bevis som går tapt der, tas av avstemmingen når
 * «Mine kurs» åpnes (`reconcileCourseCompletionsForUser`, med innloggingen).
 */
export async function checkAndIssueCourseCompletionsForSection(input: { userId: string; sectionId: string; readInCourseId?: string }) {
  const candidates = (await createCourseRepository(prisma).findPublishedCoursesContainingSection(input.sectionId)).filter(
    (course) => course.id !== input.readInCourseId,
  );
  if (candidates.length === 0) return;
  // Synligheten før låsene, for alle kursene i ett sett med spørringer; målingen under låsen slår da ikke opp noe.
  const seeing = await findLearnersSeeingCourses(prisma, candidates, [input.userId]);
  for (const course of candidates) {
    if (!seeing.get(course.id)?.has(input.userId)) continue;
    await runContentReadForLearner(input.userId, (tx) =>
      evaluateCourseCompletionLocked(tx, input.userId, course.id, { knownVisibleCourseIds: [course.id] }),
    );
  }
}

/**
 * Re-check completion for a single course — called after a section is marked read (#476), since
 * reading the final section can be the last gate even when all modules are already passed.
 * #934 skive 5a-1: i lesingens egen låste transaksjon, så lesingen og beviset commiter sammen (#946).
 * #1156: lesingen skrives her også (`markSectionRead`). Er den ny eller fikk den nytt tidspunkt, legges en hendelse i utboksen i
 * samme transaksjon, og kursbevisene i de andre kursene med seksjonen sjekkes etter commit
 * (`checkAndIssueCourseCompletionsForSection`). Lesetransaksjonen blir ikke lengre av det.
 */
export async function recordSectionRead(
  tx: LearnerContentTx,
  // #1140 etappe 5a: `shown` er versjonen kurset viste, den deltakeren leste (participantSectionVersion.ts).
  input: { userId: string; courseId: string; sectionId: string; shown: ShownSectionVersion },
) {
  const { changed } = await createCourseRepository(tx).markSectionRead(tx, input.userId, input.courseId, input.sectionId, input.shown);
  // Ruta har slått fast at deltakeren ser kurset (`findCourseForParticipant`, med innloggingen): ingenting slås opp under låsene.
  await evaluateCourseCompletionLocked(tx, input.userId, input.courseId, { knownVisibleCourseIds: [input.courseId] });
  if (changed) {
    await enqueueOutboxEvents(
      [{ type: OUTBOX_EVENT_TYPES.sectionReadCompletionCheck, payload: { userId: input.userId, sectionId: input.sectionId, readInCourseId: input.courseId } }],
      tx,
    );
  }
}

/**
 * Idempotent reconciliation across ALL published courses for a user. Completion + certificate
 * issuance is event-driven (fired when the last module passes or the last section is read); if that
 * event was ever missed — data created before the logic existed, a dropped fire-and-forget, or a
 * completion path that didn't trigger it — a course can show "completed" in the progress view yet
 * have no certificate. This sweep, run when the user opens their certificates page, backfills any
 * completion whose gates (all modules passed + all sections read) are now satisfied.
 * #1156: lesinger gjort i et annet kurs teller bare i kurs deltakeren ser (`findSectionReadCredit`), så avstemmingen utsteder
 * ikke bevis i et begrenset kurs hen ikke er tildelt fordi hen har lest de samme seksjonene et annet sted. Fra 28.11.2026 det samme
 * for beståtte moduler (moduleCredit.ts).
 * `viewer` er innloggingen, når ruta har den. Synligheten regnes én gang, før løkka og låsene, og er hele svaret for målingene.
 */
export async function reconcileCourseCompletionsForUser(userId: string, viewer?: { roles: string[]; groupIds?: string[] }) {
  const repo = createCourseRepository(prisma);

  const courses = await repo.findPublishedCourses();
  const visibility: KnownVisibility = { knownVisibleCourseIds: await findCoursesVisibleToLearner(userId, courses, viewer), visibilityComplete: true };
  for (const course of courses) {
    // Per-course isolation: a single malformed course must never blank the user's entire
    // certificate list (or 500 the page that triggers this sweep). Backfill is best-effort.
    try {
      // #934 skive 5a-1: siden åpnes ofte, og det er sjelden noe å gjøre. Først en sjekk uten låser; bare et kurs der
      // det ser ut til å mangle et bevis, får en låst transaksjon, og der måles alt på nytt.
      if (!(await findCompletionToIssue(repo, prisma, userId, course, visibility))) continue;
      await runContentReadForLearner(userId, (tx) => evaluateCourseCompletionLocked(tx, userId, course.id, visibility));
    } catch (error) {
      // Noen skriver innhold: det gjelder alle kursene, og hvert av dem ville ventet sine 3 sekunder. Lista vises nå;
      // beviset kommer neste gang siden åpnes.
      if (error instanceof AppError && error.code === "content_busy") return;
      console.warn(
        `[course-completion] reconcile skipped course ${course.id} for user ${userId}:`,
        error,
      );
    }
  }
}
