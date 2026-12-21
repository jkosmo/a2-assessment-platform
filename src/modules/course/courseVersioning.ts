// #934 skive 3: kursets versjon økes, og hva en ny hovedversjon betyr for lesingene.
//
// Produkteier 2026-11-01 (doc/DESIGN_934.md):
//   - Innholdsansvarlig velger hovedversjon eller mindre versjon når et publisert kurs endres.
//     Standarden er mindre: et feiltrykk skal ikke ta kursbeviset fra noen.
//   - Har ingen kursbevis for kursets nåværende hovedversjon, stilles ikke spørsmålet: versjonen øker
//     som mindre. Tjeneren håndhever det samme — en hovedversjon uten noen å gjelde blir mindre.
//   - Et kurs som aldri er publisert, får ingen ny versjon: det blir 1.0 når det publiseres første gang.
//     Et kurs som HAR vært publisert (avpublisert, eller med kursbevis), versjoneres som et publisert —
//     ellers kunne innholdet endres mens kurset var nede og publiseres igjen uten versjon (QA-porten).
//   - Det som allerede er gjort, teller: en seksjon som er lest, står som lest — unntatt en seksjon som
//     er endret siden forrige hovedversjon. Den leses på nytt.
//
// Regelen for seksjoner bor her, og ALLE som spør «hvilke seksjoner har deltakeren lest i dette kurset»
// går gjennom `filterReadsForCurrentVersion` (kursrepositoriet). Porten for kursbevis, fremdriften i
// «Mine kurs», lesemerket i kursdetaljen og kursrapporten må svare likt — ellers står kurset som lest
// i lista mens beviset aldri kommer.
import { recordAuditEvent } from "../../services/auditService.js";
import { auditActions, auditEntityTypes } from "../../observability/auditEvents.js";
import type { DbTransactionClient } from "../../db/transaction.js";
import type { ContentWriteTx } from "../../db/contentLock.js";
import { AppError, ConflictError, NotFoundError } from "../../errors/AppError.js";
import { env } from "../../config/env.js";
import {
  filterCoursesOnModuleLine,
  findModuleRequirementInCourse,
  lowerModuleRequirementAfterUndo,
  raiseModuleRequirementInCourse,
} from "../adminContent/moduleVersioning.js";
import {
  filterCoursesOnSectionLine,
  findSectionRequirementInCourse,
  lowerSectionRequirementAfterUndo,
  raiseSectionRequirementInCourse,
} from "./sectionVersioning.js";
import { assertNoCourseDraftBlocksWrite } from "./courseDraft.js";
import { assertNotArchived } from "../content/archivedGuard.js";

export type CourseVersionChoice = "major" | "minor";

/** Seksjon → aktiv seksjonsversjon. Lages av kursrepositoriet (`findSectionVersions`), kursets innhold-dør. */
export type SectionVersions = Record<string, string | null>;

/**
 * Øyeblikksbildet en hovedversjon trenger: seksjonsversjonene RETT FØR endringen (tatt av kalleren før den
 * skrev noe), og en måte å lese dem etter på. `after` kalles bare for en hovedversjon.
 * #934 skive 4b: også modulene som var levende i kurset før (`modulesBefore`), og etter — så e-posten kan si hvor
 * mange elementer som er nye eller endret (`changedItemCount`). Lages av kursrepositoriet (`snapshotContent`).
 */
export type SectionSnapshot = {
  before: SectionVersions;
  after: () => Promise<SectionVersions>;
  modulesBefore: string[];
  modulesAfter: () => Promise<string[]>;
};

/** Navn og beskrivelse er ikke seksjoner: endringen gir alltid mindre, og trenger ikke noe øyeblikksbilde. */
export const NO_SECTION_SNAPSHOT: SectionSnapshot = { before: {}, after: async () => ({}), modulesBefore: [], modulesAfter: async () => [] };

/**
 * #934 skive 4b: hvor mange elementer som er nye eller endret i en ny hovedversjon — det e-posten forteller.
 * Seksjoner med ny versjon eller nye i kurset, moduler som er levende i kurset nå, men ikke var det før, og (5a-3) moduler med
 * hevet krav. En modul med ny versjon som ikke hevet kravet, telles ikke: for deltakeren er ingenting nytt å ta.
 */
export function countChangedItems(
  before: SectionVersions,
  after: SectionVersions,
  modulesBefore: string[],
  modulesAfter: string[],
  raisedModuleIds: string[] = [],
): number {
  const sections = Object.keys(after).filter(
    (sectionId) => !Object.prototype.hasOwnProperty.call(before, sectionId) || before[sectionId] !== after[sectionId],
  ).length;
  const wasLive = new Set(modulesBefore);
  const modules = new Set([...modulesAfter.filter((moduleId) => !wasLive.has(moduleId)), ...raisedModuleIds]).size;
  return sections + modules;
}

// ---------------------------------------------------------------------------
// #934 skive 4b: hvem som får e-post om en ny hovedversjon
// ---------------------------------------------------------------------------

/**
 * Over så mange mottakere krever dialogen et ekstra «ja», og serveren et bekreftet tall (produkteier 2026-11-03).
 */
export const MAJOR_EMAIL_CONFIRM_THRESHOLD = 200;

type RecipientReader = Pick<DbTransactionClient, "user">;

/** Hvem en ny hovedversjon av kurset sender e-post til — se `findMajorVersionRecipients`. */
function majorVersionRecipientWhere(courseId: string) {
  return { activeStatus: true, isAnonymized: false, courseCompletions: { some: { courseId } } };
}

/**
 * ⚠️ DEN ENE REGELEN for hvem som får e-post om en ny hovedversjon (doc/DESIGN_934.md, «4b»): har kursbevis for
 * kurset (for en eldre hovedversjon — den nye har ingen ennå), er aktiv og ikke anonymisert. Én per person, uansett
 * hvor mange bevis hen har. Radene i `CourseVersionNotice` lages fra denne, og dialogene viser tallet fra
 * `countMajorVersionRecipients`, som bruker det samme vilkåret — så tallet forfatteren ser, og antall e-poster,
 * er det samme. Tallet kan være høyere enn `certificateHolders`, som bare teller nåværende hovedversjon.
 */
export async function findMajorVersionRecipients(client: RecipientReader, courseId: string): Promise<string[]> {
  const users = await client.user.findMany({ where: majorVersionRecipientWhere(courseId), select: { id: true }, orderBy: { id: "asc" } });
  return users.map((user) => user.id);
}

/** Tallet dialogene viser (`majorEmailRecipients`): det samme vilkåret som `findMajorVersionRecipients`. */
export function countMajorVersionRecipients(client: RecipientReader, courseId: string): Promise<number> {
  return client.user.count({ where: majorVersionRecipientWhere(courseId) });
}

/**
 * Lager én rad per mottaker for hovedversjonen, i transaksjonen som lager den (bare med innholdslåsen). Et nytt
 * forsøk på samme versjon lager ingen nye rader: den unike nøkkelen (kurs, hovedversjon, person) hopper over dem som
 * finnes. Radene venter (`waiting`) til workeren sender dem — også når e-posten er slått av, så ingen går tapt.
 */
export async function createMajorVersionNotices(
  client: ContentWriteTx,
  courseId: string,
  versionMajor: number,
  recipients: string[],
): Promise<number> {
  if (recipients.length === 0) return 0;
  const created = await client.courseVersionNotice.createMany({
    data: recipients.map((userId) => ({ courseId, versionMajor, userId })),
    skipDuplicates: true,
  });
  return created.count;
}

// #934 skive 4a: kurslåsene (`lockCourseRow`, `lockCourseRowShared`) er borte. Innholdslåsen (src/db/contentLock.ts)
// gjør jobben: alle som endrer versjonen, holder den eksklusivt (typen `ContentWriteTx` krever det), og en
// deltakers lesing tar den delt. Dermed er grensen `publishedAt` for en ny hovedversjon like ekte som før: en
// lesing gjort mens den gamle teksten var aktiv, er ferdig før versjonsendringen får låsen; en lesing etter, ser
// den nye teksten.

/**
 * «Har vært ute»: publisert nå, eller fikk delingslenka ved første publisering (2.121.0), eller har kursbevis
 * (eldre kurs uten lenke). Et kurs som aldri har vært ute, har ingen versjon å endre — og (4a) det er det eneste
 * kurset `PUT …/items` og `PUT …/modules` godtar uten telleren fra skjemaet.
 */
export async function isCourseEverPublished(
  client: Pick<DbTransactionClient, "course" | "courseCompletion">,
  courseId: string,
): Promise<boolean> {
  const course = await client.course.findUnique({ where: { id: courseId }, select: { publishedAt: true, slug: true } });
  if (!course) return false;
  return course.publishedAt != null || course.slug != null || (await client.courseCompletion.count({ where: { courseId } })) > 0;
}

/**
 * #934 skive 4a: telleren for kursets innhold og innstillinger. Kalles etter innholdslåsen, før noe skrives.
 *
 *   - Med `expected` (kursskjemaet sender tallet det lastet): stemmer det ikke, har noen andre lagret kurset
 *     siden skjemaet ble åpnet. `409 course_changed`, og transaksjonen rulles tilbake — ingenting er skrevet.
 *   - Uten `expected` (importen, og agent-tokenet på et utkast): telleren øker bare.
 *
 * Returnerer den nye verdien.
 */
export async function claimCourseRevision(
  client: ContentWriteTx,
  courseId: string,
  expected?: number,
  // #1140 etappe 2: bare publiseringen av utkastet setter denne. Alle andre som skriver kursets felt eller liste, stoppes
  // her når kurset har et utkast: `409 course_has_draft`, og ingenting er skrevet.
  options?: { publishingDraft?: boolean },
): Promise<number> {
  // #1151: et arkivert kurs får ikke nye felt eller ny elementliste. Først, så svaret er «kurset er arkivert» og ikke noe annet.
  await assertNotArchived(client, { type: "COURSE", id: courseId });
  if (!options?.publishingDraft) await assertNoCourseDraftBlocksWrite(client, courseId);
  if (expected === undefined) {
    const updated = await client.course.updateMany({ where: { id: courseId }, data: { contentRevision: { increment: 1 } } });
    if (updated.count === 0) throw new NotFoundError("Course", "course_not_found", "Course not found.");
  } else {
    const updated = await client.course.updateMany({
      where: { id: courseId, contentRevision: expected },
      data: { contentRevision: { increment: 1 } },
    });
    if (updated.count === 0) {
      const current = await client.course.findUnique({ where: { id: courseId }, select: { contentRevision: true } });
      if (!current) throw new NotFoundError("Course", "course_not_found", "Course not found.");
      throw new ConflictError(
        "course_changed",
        "Someone else saved this course after you opened it. Reload the page to see their changes; nothing was saved.",
        { expectedRevision: expected, currentRevision: current.contentRevision },
      );
    }
  }
  const row = await client.course.findUniqueOrThrow({ where: { id: courseId }, select: { contentRevision: true } });
  return row.contentRevision;
}

/** Hvor mange som har kursbevis for kursets nåværende hovedversjon — dem en ny hovedversjon gjelder. */
export function countCertificateHolders(
  client: Pick<DbTransactionClient, "courseCompletion">,
  courseId: string,
  versionMajor: number,
): Promise<number> {
  return client.courseCompletion.count({ where: { courseId, versionMajor } });
}

export type CourseVersionBump = {
  kind: CourseVersionChoice;
  from: { major: number; minor: number };
  to: { major: number; minor: number };
  /** #934 skive 5a-3: modulene som fikk hevet kravet i kurset. Bare der det er noen. */
  raisedModuleIds?: string[];
};

/**
 * Hvordan en endring spør om versjonen (produkteier 2026-11-01/02, doc/DESIGN_934.md):
 *   - `question`: forfatteren svarer mindre eller hoved — kursskjemaet og kursets «Publiser», «Publiser
 *     kurs» med nytt innhold, import som bytter ut alt. UTEN svar avvises endringen når noen har kursbevis
 *     for kursets nåværende hovedversjon (`course_version_required`); dialogene har alltid et svar.
 *   - `minor`: designet stiller ikke spørsmålet — navn/beskrivelse, seksjon eller modul publisert fra sin egen
 *     side, import «Oppdater dette kurset», legacy `PUT …/modules`.
 *
 * #934 skive 4b: `confirmEmailRecipients` er tallet dialogen viste da forfatteren sa ja til å sende e-post til
 * over `MAJOR_EMAIL_CONFIRM_THRESHOLD` mottakere. Se `applyCourseVersionChange`.
 *
 * #934 skive 5a-3: `raiseModules` er modulene som fikk ny hovedversjon sammen med denne endringen. Blir det hovedversjon av
 * kurset, heves kravet deres her. Blir det mindre, skjer ingenting. Slik kan ikke kursets versjon og kravet komme fra to svar.
 */
export type CourseVersionRequest =
  | {
      kind: "question";
      answer?: CourseVersionChoice;
      confirmEmailRecipients?: number;
      raiseModules?: Array<{ moduleId: string; major: number }>;
      /** #1140 etappe 5b: seksjonene kurset tok en ny hovedversjon av i bruk med denne endringen. Som `raiseModules`. */
      raiseSections?: Array<{ sectionId: string; major: number }>;
    }
  | { kind: "minor" };

/**
 * Regelen for om et kurs får hovedversjon: svaret er hoved, og noen har kursbevis for den nåværende hovedversjonen. Uten
 * bevis finnes det ingen å gjelde for (svar d). Én funksjon, for dialogen, publiseringen og kravet må si det samme.
 */
export function resolveCourseVersionKind(answer: CourseVersionChoice | undefined, certificateHolders: number): CourseVersionChoice {
  return answer === "major" && certificateHolders > 0 ? "major" : "minor";
}

/**
 * ⚠️ DEN ENE VEIEN til en ny kursversjon. Alle måter innhold går live på i et kurs, eller kursets versjon
 * endres, kaller denne (eller `applyMinorVersionToCoursesContaining`, som kaller denne) — produkteier
 * 2026-11-02: «felles kode, ikke duplisert logikk». Den eier sjekken av kursbevis, regelen for manglende
 * svar, låsen, øyeblikksbildet og økningen. `test/course-version-write-guard.test.js` nekter andre skrivere.
 *
 * `snapshot.before` er seksjonsversjonene RETT FØR endringen; `snapshot.after` leser dem etter. Kalles i samme
 * transaksjon som endringen, så øyeblikksbildet og versjonen ikke kan skilles — og en avvisning ruller
 * endringen tilbake. Returnerer `null` når kurset aldri har vært publisert (det blir 1.0 ved første
 * publisering) — da økes ingenting.
 *
 * #934 skive 4b: en hovedversjon lager også e-postradene (`CourseVersionNotice`), i samme transaksjon, og avvises
 * med `409 major_email_confirm_required` når mottakerne er over grensen og tallet ikke er bekreftet. Alle veier til
 * en hovedversjon går hit, så ingen av dem kan lage en hovedversjon uten e-post, eller e-post uten regelen.
 */
export async function applyCourseVersionChange(
  // #934 skive 4a: bare en transaksjon som holder innholdslåsen eksklusivt, kan endre versjonen. Låsen gjør det
  // `lockCourseRow` gjorde: to endringer som overlapper, kan ikke lese samme versjon og skrive samme neste.
  client: ContentWriteTx,
  courseId: string,
  request: CourseVersionRequest,
  snapshot: SectionSnapshot,
  actorId?: string,
): Promise<CourseVersionBump | null> {
  const { before } = snapshot;
  const course = await client.course.findUnique({
    where: { id: courseId },
    select: { publishedAt: true, slug: true, versionMajor: true, versionMinor: true },
  });
  if (!course) return null;
  if (!(await isCourseEverPublished(client, courseId))) return null;

  const from = { major: course.versionMajor, minor: course.versionMinor };
  const holders = request.kind === "question" ? await countCertificateHolders(client, courseId, course.versionMajor) : 0;
  if (request.kind === "question" && !request.answer && holders > 0) {
    throw new AppError(
      "course_version_required",
      400,
      'Participants have a course certificate for this course: say whether this is a minor or a major version (version: "minor" | "major").',
      { certificateHolders: holders },
    );
  }
  const choice: CourseVersionChoice = request.kind === "question" && request.answer ? request.answer : "minor";
  // Hovedversjon er et valg som gjelder kursbevis. Har ingen bevis for denne hovedversjonen, finnes det
  // ingen å gjelde for — og en hovedversjon ville bare krevd ny lesing av dem som er midt i kurset.
  const kind = resolveCourseVersionKind(choice, holders);

  let to: { major: number; minor: number };
  let emailRecipients: number | undefined;
  const raisedModuleIds: string[] = [];
  if (kind === "minor") {
    to = { major: from.major, minor: from.minor + 1 };
    await client.course.update({ where: { id: courseId }, data: { versionMinor: to.minor } });
  } else {
    to = { major: from.major + 1, minor: 0 };
    // #934 skive 4b: mottakerne regnes ut etter låsen, i denne transaksjonen — tallet dialogen viste, er bare et
    // forslag. Over grensen må forfatteren ha bekreftet minst så mange; ellers avvises endringen, og ingenting er
    // skrevet (transaksjonen rulles tilbake). En gammel klient sender aldri bekreftelsen og avvises over grensen.
    const recipients = await findMajorVersionRecipients(client, courseId);
    const confirmed = request.kind === "question" ? request.confirmEmailRecipients : undefined;
    if (recipients.length > MAJOR_EMAIL_CONFIRM_THRESHOLD && (confirmed === undefined || confirmed < recipients.length)) {
      throw new ConflictError(
        "major_email_confirm_required",
        `A major version e-mails ${recipients.length} participants. Confirm the number (confirmEmailRecipients) to go ahead; nothing was saved.`,
        { majorEmailRecipients: recipients.length, confirmEmailRecipients: confirmed ?? null, threshold: MAJOR_EMAIL_CONFIRM_THRESHOLD },
      );
    }
    const now = new Date();
    // #934 skive 5a-3: kravet heves i samme transaksjon, i kursene som fikk hovedversjon. Det er ingen glipe (sannhetstabellen).
    // #1201: kravet rett før hevingen huskes, så hovedversjonen kan angres innen fristen (`undoCourseMajorVersion`).
    const undo: MajorUndoRecord = { from, modules: [], sections: [], ending: { created: false, sectionVersionsJson: null } };
    for (const raise of request.kind === "question" ? (request.raiseModules ?? []) : []) {
      const before = await findModuleRequirementInCourse(client, courseId, raise.moduleId);
      if (await raiseModuleRequirementInCourse(client, courseId, raise.moduleId, raise.major)) {
        raisedModuleIds.push(raise.moduleId);
        // En rad hevingen LAGET, har ikke noe krav å gå tilbake til: den blir stående ved angring (uten rad teller ingen beståelse).
        if (before !== null) undo.modules.push({ moduleId: raise.moduleId, before, after: raise.major });
      }
    }
    // #1140 etappe 5b: det samme for seksjoner. Lesinger av en eldre hovedversjon teller ikke lenger i dette kurset.
    for (const raise of request.kind === "question" ? (request.raiseSections ?? []) : []) {
      const before = await findSectionRequirementInCourse(client, courseId, raise.sectionId);
      if (await raiseSectionRequirementInCourse(client, courseId, raise.sectionId, raise.major)) {
        // En seksjon uten rad hadde kravet 1 (`sectionReadCounts`), så det er det en rad hevingen laget, går tilbake til.
        undo.sections.push({ sectionId: raise.sectionId, before: before ?? 1, after: raise.major });
      }
    }
    // Øyeblikksbildet «etter» tas etter at kravene er hevet: en seksjon som blir hovedversjon sammen med kurset, tas i bruk av
    // kravhevingen over, og først da viser kurset den. Tatt før, ville e-posten sagt at ingenting var endret.
    const after = await snapshot.after();
    const changedItemCount = countChangedItems(before, after, snapshot.modulesBefore, await snapshot.modulesAfter(), raisedModuleIds);
    // Raden for versjonen som slutter: det som gjaldt rett før endringen. Fantes den (kurset har hatt en
    // hovedversjon før), skrives slutten av den over starten — regelen sammenligner slutten av N−1 med
    // starten av N, så en seksjon som fikk ny versjon INNENFOR N−1 (mindre versjon, #1095) ikke telles
    // som endret en gang til.
    // #1140 etappe 5b: en rad fra før 5b (`legacyReadRule`) røres ikke. Tidsregelen er fryst på den, og skrevet over ville et
    // krav om ny lesing kunne forsvinne. En nyere rad skrives over som før (ingen regel leser den lenger).
    const ending = await client.courseVersion.findUnique({
      where: { courseId_versionMajor: { courseId, versionMajor: from.major } },
      select: { id: true, legacyReadRule: true, sectionVersionsJson: true },
    });
    // #1201: raden slik den sto, så en angring kan legge den tilbake. En rad fra før 5b skrives ikke over under, så for den er
    // teksten som huskes, den som blir stående, og angringen endrer ingenting.
    undo.ending = !ending ? { created: true, sectionVersionsJson: null } : { created: false, sectionVersionsJson: ending.sectionVersionsJson };
    if (!ending) {
      await client.courseVersion.create({
        data: { courseId, versionMajor: from.major, publishedAt: course.publishedAt ?? now, sectionVersionsJson: JSON.stringify(before) },
      });
    } else if (!ending.legacyReadRule) {
      await client.courseVersion.update({ where: { id: ending.id }, data: { sectionVersionsJson: JSON.stringify(before) } });
    }
    await client.courseVersion.create({
      data: { courseId, versionMajor: to.major, publishedAt: now, sectionVersionsJson: JSON.stringify(after), changedItemCount, undoJson: JSON.stringify(undo) },
    });
    await client.course.update({ where: { id: courseId }, data: { versionMajor: to.major, versionMinor: 0 } });
    // #934 skive 4b: e-posten, én rad per mottaker, i samme transaksjon som hovedversjonen.
    await createMajorVersionNotices(client, courseId, to.major, recipients);
    emailRecipients = recipients.length;
  }

  await recordAuditEvent(
    {
      entityType: auditEntityTypes.course,
      entityId: courseId,
      action: auditActions.course.versionChanged,
      actorId,
      metadata: {
        courseId,
        kind,
        requested: choice,
        from: `${from.major}.${from.minor}`,
        to: `${to.major}.${to.minor}`,
        ...(emailRecipients !== undefined ? { emailRecipients } : {}),
        ...(raisedModuleIds.length > 0 ? { raisedModuleIds } : {}),
      },
    },
    client,
  );
  return { kind, from, to, ...(raisedModuleIds.length > 0 ? { raisedModuleIds } : {}) };
}

// ---------------------------------------------------------------------------
// #1201: angre en hovedversjon innen fristen (doc/design/PLAN_1201.md)
// ---------------------------------------------------------------------------

/**
 * Det raden for en ny hovedversjon husker (`CourseVersion.undoJson`): versjonen før, kravene som ble hevet (med kravet før og
 * etter), og raden for versjonen som sluttet. Skrives av `applyCourseVersionChange` og leses av `undoCourseMajorVersion`.
 */
export type MajorUndoRecord = {
  from: { major: number; minor: number };
  modules: Array<{ moduleId: string; before: number; after: number }>;
  sections: Array<{ sectionId: string; before: number; after: number }>;
  /** `created`: raden for versjonen som sluttet, ble laget ved publiseringen (da er teksten `null`). Ellers teksten den hadde. */
  ending: { created: boolean; sectionVersionsJson: string | null };
};

function parseMajorUndo(raw: string | null): MajorUndoRecord | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as MajorUndoRecord;
    return Number.isInteger(value?.from?.major) && Number.isInteger(value?.from?.minor) && Array.isArray(value.modules) && Array.isArray(value.sections) ? value : null;
  } catch {
    return null;
  }
}

/** Fristen for å angre: den samme som e-posten venter (`COURSE_MAJOR_EMAIL_DELAY_MS`). Appen og workeren leser samme innstilling. */
export function majorUndoWindowMs(): number {
  return env.COURSE_MAJOR_EMAIL_DELAY_MS;
}

/** E-postradene som ennå ikke kan ha gått: de venter, eller er hoppet over. Alt annet er lagt i kø, på vei eller sendt. */
const UNDOABLE_NOTICE_STATUSES = ["waiting", "skipped"];

export type MajorUndoOffer = {
  /** Hovedversjonen som kan angres, og det kurset blir stående på etterpå. */
  version: string;
  backTo: string;
  publishedAt: string;
  /** Fristen: etter dette er e-posten sendt (eller på vei), og angring avvises. */
  until: string;
  /** Hvor mange e-poster som venter, og stoppes av en angring. */
  emailRecipients: number;
};

/**
 * Det kursbyggeren viser mens fristen løper: kan kursets nåværende hovedversjon angres, og til når? `null` når den ikke kan det
 * (ingen hovedversjon etter 2.222.0, fristen er ute, eller en e-post er alt lagt i kø). Bare lesing; angringen sjekker alt på nytt
 * under låsen.
 */
export async function findMajorUndoOffer(
  client: Pick<DbTransactionClient, "course" | "courseVersion" | "courseVersionNotice">,
  courseId: string,
  now: Date = new Date(),
): Promise<MajorUndoOffer | null> {
  const course = await client.course.findUnique({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true, archivedAt: true } });
  if (!course || course.archivedAt) return null;
  const row = await client.courseVersion.findUnique({
    where: { courseId_versionMajor: { courseId, versionMajor: course.versionMajor } },
    select: { publishedAt: true, undoJson: true },
  });
  const undo = parseMajorUndo(row?.undoJson ?? null);
  if (!row || !undo) return null;
  const until = new Date(row.publishedAt.getTime() + majorUndoWindowMs());
  if (now.getTime() >= until.getTime()) return null;
  const notices = await client.courseVersionNotice.groupBy({ by: ["status"], where: { courseId, versionMajor: course.versionMajor }, _count: { _all: true } });
  if (notices.some((group) => !UNDOABLE_NOTICE_STATUSES.includes(group.status))) return null;
  return {
    version: `${course.versionMajor}.${course.versionMinor}`,
    backTo: `${undo.from.major}.${undo.from.minor + 1 + course.versionMinor}`,
    publishedAt: row.publishedAt.toISOString(),
    until: until.toISOString(),
    emailRecipients: notices.find((group) => group.status === "waiting")?._count._all ?? 0,
  };
}

export type MajorUndoResult = {
  from: string;
  to: string;
  emailsStopped: number;
  certificatesDeleted: number;
  certificatesMoved: number;
};

/**
 * ⚠️ DEN ENE VEIEN tilbake fra en hovedversjon (#1201, doc/design/PLAN_1201.md): hovedversjonen gjøres om til en mindre versjon.
 * Innholdet som ble publisert, blir stående. Nummeret, kravene og e-postene settes tilbake, og de gamle kursbevisene gjelder igjen
 * av seg selv (beviset sammenlignes med kursets nummer når det leses). Bare innen fristen, og bare så lenge ingen e-post er lagt i kø.
 *
 * Rekkefølgen i steg 2 er regelen: radene som venter, slettes FØRST, og det som er igjen, telles ETTERPÅ, i samme transaksjon.
 * E-postjobben tar en rad med en betinget oppdatering i sin egen transaksjon, utenfor innholdslåsen; radlåsen gjør at enten er
 * raden slettet før jobben tar den, eller så står den som `queued` når vi teller, og angringen avvises. `judgeNotice` stopper i
 * tillegg enhver rad for en høyere hovedversjon enn kursets, rett før sending.
 */
export async function undoCourseMajorVersion(client: ContentWriteTx, courseId: string, actorId?: string, now: Date = new Date()): Promise<MajorUndoResult> {
  const course = await client.course.findUnique({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } });
  if (!course) throw new NotFoundError("Course", "course_not_found", "Course not found.");
  await assertNotArchived(client, { type: "COURSE", id: courseId });

  // 1. Kan den nåværende hovedversjonen angres, og er fristen ikke ute?
  const undone = course.versionMajor;
  const row = await client.courseVersion.findUnique({
    where: { courseId_versionMajor: { courseId, versionMajor: undone } },
    select: { id: true, publishedAt: true, undoJson: true },
  });
  const undo = parseMajorUndo(row?.undoJson ?? null);
  if (!row || !undo || now.getTime() >= row.publishedAt.getTime() + majorUndoWindowMs()) {
    throw new ConflictError("major_undo_window_closed", "This major version can no longer be undone: the time limit has passed, or it was published before undo existed. Nothing was changed.", {
      version: `${course.versionMajor}.${course.versionMinor}`,
    });
  }

  // 2. E-postene: slett det som venter, og tell så det som er igjen. Er noe igjen, er en e-post lagt i kø eller sendt.
  const stopped = await client.courseVersionNotice.deleteMany({ where: { courseId, versionMajor: undone, status: "waiting" } });
  await client.courseVersionNotice.deleteMany({ where: { courseId, versionMajor: undone, status: "skipped" } });
  const left = await client.courseVersionNotice.count({ where: { courseId, versionMajor: undone } });
  if (left > 0) {
    throw new ConflictError("major_undo_email_sent", "The e-mail about this major version has already been sent or queued, so it can no longer be undone. Nothing was changed.", {
      version: `${course.versionMajor}.${course.versionMinor}`,
      emails: left,
    });
  }

  // 3. Kravene som ble hevet, settes tilbake der de fortsatt står slik hevingen satte dem. BAKLENGS: samme modul eller seksjon
  //    kan være hevet to ganger i én hovedversjon («Ta i bruk» og en egen ny hovedversjon i samme publisering, 1→2 og 2→3). Forlengs
  //    ville den første ikke truffet (kravet står på 3), og kravet ble stående ett trinn for høyt.
  const loweredModuleIds: string[] = [];
  for (const entry of [...undo.modules].reverse()) {
    if (await lowerModuleRequirementAfterUndo(client, courseId, entry.moduleId, entry.after, entry.before) && !loweredModuleIds.includes(entry.moduleId)) loweredModuleIds.push(entry.moduleId);
  }
  const loweredSectionIds: string[] = [];
  for (const entry of [...undo.sections].reverse()) {
    if (await lowerSectionRequirementAfterUndo(client, courseId, entry.sectionId, entry.after, entry.before) && !loweredSectionIds.includes(entry.sectionId)) loweredSectionIds.push(entry.sectionId);
  }

  // 4. Raden for hovedversjonen slettes (nummeret blir ledig), og raden for versjonen før settes slik den sto.
  await client.courseVersion.delete({ where: { id: row.id } });
  if (undo.ending.created) {
    await client.courseVersion.deleteMany({ where: { courseId, versionMajor: undo.from.major } });
  } else if (undo.ending.sectionVersionsJson !== null) {
    await client.courseVersion.updateMany({ where: { courseId, versionMajor: undo.from.major }, data: { sectionVersionsJson: undo.ending.sectionVersionsJson } });
  }

  // 5. Nummeret: hovedversjonen før, og neste mindre. Mindre versjoner publisert etter hovedversjonen telles med (3.2 → 2.(m+3)).
  const back = { major: undo.from.major, minor: undo.from.minor + 1 + course.versionMinor };
  await client.course.update({ where: { id: courseId }, data: { versionMajor: back.major, versionMinor: back.minor } });

  // 6. Kursbevis på den angrede hovedversjonen. En innehaver som fortsatt oppfylte kravene, fikk et nytt automatisk; det gamle
  //    gjelder igjen, og det nye slettes. Den som ikke hadde bevis fra før, beholder sitt, flyttet til hovedversjonen før.
  const issued = await client.courseCompletion.findMany({ where: { courseId, versionMajor: undone }, select: { id: true, userId: true, certificateId: true } });
  const hadBefore = new Set(
    issued.length === 0
      ? []
      : (await client.courseCompletion.findMany({ where: { courseId, versionMajor: back.major, userId: { in: issued.map((c) => c.userId) } }, select: { userId: true } })).map((c) => c.userId),
  );
  const deleted = issued.filter((c) => hadBefore.has(c.userId));
  const moved = issued.filter((c) => !hadBefore.has(c.userId));
  const toDelete = deleted.map((c) => c.id);
  const toMove = moved.map((c) => c.id);
  if (toDelete.length > 0) await client.courseCompletion.deleteMany({ where: { id: { in: toDelete } } });
  if (toMove.length > 0) await client.courseCompletion.updateMany({ where: { id: { in: toMove } }, data: { versionMajor: back.major, versionMinor: back.minor } });

  const result: MajorUndoResult = {
    from: `${course.versionMajor}.${course.versionMinor}`,
    to: `${back.major}.${back.minor}`,
    emailsStopped: stopped.count,
    certificatesDeleted: toDelete.length,
    certificatesMoved: toMove.length,
  };
  // 7. Sporet.
  await recordAuditEvent(
    {
      entityType: auditEntityTypes.course,
      entityId: courseId,
      action: auditActions.course.majorVersionUndone,
      actorId,
      // Hvem det gjaldt: dette er det ene stedet et kursbevis slettes utenom sletting av kurs og personer.
      metadata: {
        courseId,
        ...result,
        loweredModuleIds,
        loweredSectionIds,
        deletedCertificates: deleted.map((c) => ({ userId: c.userId, certificateId: c.certificateId })),
        movedCertificates: moved.map((c) => ({ userId: c.userId, certificateId: c.certificateId })),
      },
    },
    client,
  );
  return result;
}

/**
 * #1140 etappe 3: kursene som har modulen (`withModule`, også arkiverte og aldri publiserte), og de av dem som står på linja `line`
 * (`onLine`), dit en mindre versjon går. `line: null` er «ukjent linje»: alle. Samme utvalg i publiseringen og i forhåndsvisningen
 * på modulsida, så tallet forfatteren ser, er kursene som får versjonen.
 */
export async function findModuleCourseReach(
  client: Pick<DbTransactionClient, "course" | "courseModuleRequirement">,
  moduleId: string,
  line: number | null,
  exceptCourseId?: string,
): Promise<{ withModule: string[]; onLine: string[] }> {
  const courses = await client.course.findMany({
    where: { items: { some: { moduleId } }, ...(exceptCourseId ? { id: { not: exceptCourseId } } : {}) },
    select: { id: true },
  });
  const withModule = courses.map((course) => course.id);
  return { withModule, onLine: line === null ? withModule : await filterCoursesOnModuleLine(client, moduleId, line, withModule) };
}

/**
 * En seksjon eller modul går live fra sin EGEN side (publisert, lagret med alle språk, ny terskel). Den er
 * levende innhold i hvert kurs den ligger i; designet stiller ikke spørsmålet der («Ingen — mindre for
 * kursene»), så hvert kurs som har vært ute får en mindre versjon. Kursene gås i id-rekkefølge; innholdslåsen gjør at to
 * slike endringer aldri går samtidig.
 *
 * #1140 etappe 3 (punkt 2): en MODUL når bare kursene som står på linja til versjonen som nettopp ble aktiv
 * (`filterCoursesOnModuleLine`). Et kurs på en eldre hovedversjon viser ikke den nye versjonen, og får ingen kursversjon. Et kurs
 * uten kravrad for modulen følger nyeste og er med. Seksjoner er urørt (etappe 5). Dette er den ENE veien for en mindre versjon av
 * en modul: modulsida, det gamle endepunktet, modulimporten, kalibreringen, og de andre kursene ved «Publiser kurs».
 * Svarer med kursene som fikk en versjon.
 */
export async function applyMinorVersionToCoursesContaining(
  client: ContentWriteTx,
  ref: { sectionId: string } | { moduleId: string } | Array<{ sectionId: string } | { moduleId: string }>,
  actorId?: string,
  // «Publiser nye versjoner» og «Publiser kurs» avgjør versjonen for kurset de står i, med forfatterens svar.
  // De delte elementene er levende også i ANDRE kurs — de får en mindre versjon her, én gang hvert.
  options?: { exceptCourseId?: string },
): Promise<Array<{ courseId: string; version: CourseVersionBump | null }>> {
  const refs = Array.isArray(ref) ? ref : [ref];
  if (refs.length === 0) return [];
  const out: Array<{ courseId: string; version: CourseVersionBump | null }> = [];
  for (const courseId of await findMinorVersionReach(client, refs, options?.exceptCourseId)) {
    out.push({ courseId, version: await applyCourseVersionChange(client, courseId, { kind: "minor" }, NO_SECTION_SNAPSHOT, actorId) });
  }
  return out;
}

/**
 * Kursene en mindre versjon av elementene når (`applyMinorVersionToCoursesContaining`), sortert: en seksjon alle kurs den står i, en
 * modul kursene på linja til den aktive versjonen (`findModuleCourseReach`). 2.209.0: kursets «Publiser» sier tallet i dialogen før
 * publiseringen (`countEditionOtherCourses`), med SAMME utvalg, så tallet forfatteren ser, er kursene som får versjonen.
 */
export async function findMinorVersionReach(
  client: Pick<DbTransactionClient, "course" | "module" | "courseModuleRequirement" | "courseSection" | "courseSectionRequirement">,
  refs: ReadonlyArray<{ sectionId: string } | { moduleId: string }>,
  exceptCourseId?: string,
): Promise<string[]> {
  const reached = new Set<string>();
  // #1140 etappe 5b: en seksjon når kursene som står på linja til den levende versjonen, som en modul. Uten tall på den levende
  // (publisert av en container fra før 5a) er linja ukjent: alle kurs med seksjonen, som før.
  for (const { sectionId } of refs.filter((one): one is { sectionId: string } => "sectionId" in one)) {
    const courses = await client.course.findMany({
      where: { items: { some: { sectionId } }, ...(exceptCourseId ? { id: { not: exceptCourseId } } : {}) },
      select: { id: true },
    });
    const withSection = courses.map((course) => course.id);
    const section = await client.courseSection.findUnique({ where: { id: sectionId }, select: { activeVersion: { select: { versionMajor: true } } } });
    const line = section?.activeVersion?.versionMajor ?? null;
    const onLine = line === null ? withSection : await filterCoursesOnSectionLine(client, sectionId, line, withSection);
    for (const id of onLine) reached.add(id);
  }
  for (const { moduleId } of refs.filter((one): one is { moduleId: string } => "moduleId" in one)) {
    const module = await client.module.findUnique({ where: { id: moduleId }, select: { activeVersion: { select: { versionMajor: true } } } });
    // Uten nummer på den aktive (skal ikke finnes etter publiseringen) vet vi ikke linja: alle kurs med modulen, som før vendingen.
    const { onLine } = await findModuleCourseReach(client, moduleId, module?.activeVersion?.versionMajor ?? null, exceptCourseId);
    for (const id of onLine) reached.add(id);
  }
  return [...reached].sort();
}

/**
 * Navn og beskrivelse lagres som språkkart i JSON. Samme tekst med nøklene i en annen rekkefølge, et tomt
 * språk med eller uten nøkkel, eller ren tekst mot `{"nb": …}` med samme tekst, er ingen endring og skal ikke
 * gi ny versjon. Ren tekst er bokmål — slik klienten leser den (`parseLocalizedFieldValues`). Kursskjemaet og
 * importen sender hele kartet ved hver lagring.
 */
export function sameLocalizedText(a: string | null | undefined, b: string | null | undefined) {
  const canonical = (value: string | null | undefined) => {
    if (value == null) return "[]";
    let map: Record<string, unknown> = { nb: value };
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) map = parsed as Record<string, unknown>;
      else if (typeof parsed === "string") map = { nb: parsed };
    } catch {
      // Ren tekst, ikke et språkkart: bokmål.
    }
    return JSON.stringify(
      Object.keys(map).sort().map((key) => [key, typeof map[key] === "string" ? (map[key] as string).trim() : (map[key] ?? "")]).filter(([, v]) => v !== ""),
    );
  };
  return canonical(a) === canonical(b);
}

/** Regelen for én hovedversjon: lesinger fra før `since` teller bare for seksjonene i `unchanged`. */
export type SectionReadRule = { since: Date; unchanged: Set<string> };

/**
 * Tidsregelen, per kurs: kravet om ny lesing fra kursets siste hovedversjon FØR #1140 etappe 5b. Et kurs uten slike rader har
 * ingen regel (`null`). Raden med høyest hovedversjon blant dem er den som gjaldt da 5b kom. Regelen er fryst: nye
 * hovedversjoner endrer den ikke (og fjerner ikke et krav som ikke er oppfylt, slik regelen gjorde før 5b).
 */
export async function loadSectionReadRules(
  client: Pick<DbTransactionClient, "courseVersion">,
  courseIds: string[],
): Promise<Map<string, SectionReadRule | null>> {
  const rules = new Map<string, SectionReadRule | null>();
  if (courseIds.length === 0) return rules;
  // #1140 etappe 5b: bare radene fra før 5b. Kravene om ny lesing som ble stilt da, står; hovedversjoner etter 5b stiller
  // kravet gjennom seksjonens hovedversjon (sectionReadCredit.ts), og radene deres leses ikke her.
  const rows = await client.courseVersion.findMany({
    where: { courseId: { in: courseIds }, legacyReadRule: true },
    select: { courseId: true, versionMajor: true, publishedAt: true, sectionVersionsJson: true },
  });
  const byCourse = new Map<string, typeof rows>();
  for (const row of rows) byCourse.set(row.courseId, [...(byCourse.get(row.courseId) ?? []), row]);
  for (const courseId of courseIds) {
    const own = byCourse.get(courseId) ?? [];
    if (own.length === 0) {
      rules.set(courseId, null);
      continue;
    }
    const current = own.reduce((a, b) => (b.versionMajor > a.versionMajor ? b : a));
    const previous = own.find((row) => row.versionMajor === current.versionMajor - 1);
    const now = parseSectionVersions(current.sectionVersionsJson);
    const then = previous ? parseSectionVersions(previous.sectionVersionsJson) : {};
    const unchanged = new Set(
      Object.keys(now).filter((sectionId) => Object.prototype.hasOwnProperty.call(then, sectionId) && then[sectionId] === now[sectionId]),
    );
    rules.set(courseId, { since: current.publishedAt, unchanged });
  }
  return rules;
}

/** Teller denne lesingen for kursets nåværende hovedversjon? */
export function readCountsForCurrentVersion(rule: SectionReadRule | null | undefined, sectionId: string, readAt: Date | null | undefined): boolean {
  if (!rule) return true;
  if (rule.unchanged.has(sectionId)) return true;
  return readAt != null && readAt.getTime() >= rule.since.getTime();
}

function parseSectionVersions(json: string): SectionVersions {
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as SectionVersions) : {};
  } catch {
    return {};
  }
}
