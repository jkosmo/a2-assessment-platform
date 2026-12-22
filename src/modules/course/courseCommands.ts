import { prisma } from "../../db/prisma.js";
import { resolveCopiedFrom } from "../content/copiedFrom.js";
import type { DbTransactionClient } from "../../db/transaction.js";
import { runContentWrite, type ContentWriteTx } from "../../db/contentLock.js";
import { ConflictError, DomainRuleError, NotFoundError } from "../../errors/AppError.js";
import { recordAuditEvent } from "../../services/auditService.js";
import { auditActions, auditEntityTypes, agentAuthoringAuditMetadata, type AgentAuthoringContext } from "../../observability/auditEvents.js";
import { clearArchiveMarksForCourse } from "./courseArchive.js";
import { assertNotArchived } from "../content/archivedGuard.js";
import { addContentOwner, deleteContentOwnersOf } from "../content/contentOwnershipService.js";
import { checkCourseDelete, lockCourseDeleteLearners } from "./courseDeleteGuard.js";
import { setCourseThemes } from "./courseThemeService.js";
import { assignCourseSlugIfMissing } from "./courseSlug.js";
import { assertCourseTextComplete } from "./courseTextGate.js";
import { applyCourseVersionChange, undoCourseMajorVersion, claimCourseRevision, isCourseEverPublished, NO_SECTION_SNAPSHOT, sameLocalizedText, type CourseVersionBump, type CourseVersionChoice, type CourseVersionRequest } from "./courseVersioning.js";

/**
 * #934 skive 4a: hvordan en lagring av kursets elementer forholder seg til telleren (`Course.contentRevision`).
 *   - `expected`: tallet skjemaet lastet. Er det endret, `409 course_changed`.
 *   - `requireUnlessDraft`: uten `expected` godtas lagringen bare for et kurs som aldri har vært ute (agent-tokenet,
 *     og et nytt kurs fra skjemaet). Ellers er det en gammel fane, og den avvises før noe skrives
 *     (`409 course_form_outdated`). Sjekkes etter innholdslåsen: et kurs kan bli publisert mens kallet venter.
 *   - utelatt (importen): telleren øker bare.
 */
export type CourseRevisionCheck = { expected?: number; requireUnlessDraft?: boolean };

export function courseFormOutdatedError() {
  return new ConflictError(
    "course_form_outdated",
    "This course form is from an older version of the platform. Reload the page and make your change again; nothing was saved.",
  );
}

async function claimRevisionForItemWrite(client: ContentWriteTx, courseId: string, revision?: CourseRevisionCheck) {
  // #1151: før sjekken av gammel fane, så et arkivert kurs svarer «arkivert» (et kurs som har vært ute, har delingslenke).
  await assertNotArchived(client, { type: "COURSE", id: courseId });
  if (revision?.expected === undefined && revision?.requireUnlessDraft && (await isCourseEverPublished(client, courseId))) {
    throw courseFormOutdatedError();
  }
  await claimCourseRevision(client, courseId, revision?.expected);
}
import { createCourseRepository } from "./courseRepository.js";
import { adoptModuleMajorsInCourse, findModuleMajorProblems, moduleMajorInvalidError, syncModuleRequirements } from "../adminContent/moduleVersioning.js";
import { adoptSectionMajorsInCourse, findSectionMajorProblems, sectionMajorInvalidError, syncSectionRequirements } from "./sectionVersioning.js";

// #934 skive 3: kursets innhold er rekkefølgen av moduler og seksjoner. Diskusjonsbryteren per element er
// ikke innhold — å slå den av eller på gir ingen ny versjon.
function itemSequenceKey(rows: ReadonlyArray<{ itemType: string; moduleId: string | null; sectionId: string | null }>) {
  return rows.map((r) => `${r.itemType}:${r.itemType === "MODULE" ? r.moduleId : r.sectionId}`).join("|");
}

// #938/#992: inngangsdøra til «arkivert innhold i et kurs» — ÉN gang, for alle innganger.
//
// Sjekken var «finnes elementet?», ikke «kan det brukes?». G2 (`contentLifecycle.ts`) nekter å
// arkivere innhold som ligger i et kurs, så den ene veien inn var stengt. Den andre sto åpen:
// allerede arkivert innhold kunne LEGGES INN. Det er slik «Samfunnsvitere» på stage fikk en
// arkivert modul som blokkerte fullføring for alltid.
//
// ⚠️ Vakta lå i `setCourseItems` alene. QA-porten fant at `setCourseModules` — legacy-inngangen bak
// `PUT /api/admin/content/courses/:courseId/modules` — skriver de samme radene UTEN den. Altså
// nøyaktig feilklassen #938 handler om, i #938 sin egen fiks: to steder som svarer ulikt på samme
// spørsmål. Derfor er den nå en delt funksjon begge kaller, ikke en kopiert blokk.
//
// `test/course-archive-entry-guard.test.js` nekter nye skrivere som ikke kaller den.
//
// Produkteier 2026-08-21: «Det er ingen legitim grunn til at arkiverte objekter skal bli i et kurs.»
export async function assertContentUsableInCourse(
  reader: DbTransactionClient | typeof prisma,
  ids: { moduleIds?: string[]; sectionIds?: string[] },
) {
  const moduleIds = ids.moduleIds ?? [];
  const sectionIds = ids.sectionIds ?? [];
  if (moduleIds.length > 0) {
    const usable = await reader.module.count({ where: { id: { in: moduleIds }, archivedAt: null } });
    if (usable !== moduleIds.length) {
      const found = await reader.module.count({ where: { id: { in: moduleIds } } });
      // ⚠️ To feil som MÅ kunne skilles. «Finnes ikke» om noe som finnes er en løgn, og forfatteren
      // mister informasjonen om hva hen skal gjøre — det var uklare feilmeldinger som ga oss #937.
      // ⚠️ #999: skillet ligger nå i KODEN, ikke bare i setningen. Kommentaren over verner om at
      // «finnes ikke» og «er arkivert» må kunne skilles — med to koder kan klienten faktisk skille
      // dem på brukerens språk, i stedet for å vise serverens engelske setning ordrett.
      throw found === moduleIds.length
        ? new DomainRuleError(
            "course_item_archived",
            "One or more modules are archived and cannot be added to a course.",
            { itemType: "MODULE" },
          )
        : new DomainRuleError(
            "course_item_not_found",
            "One or more modules do not exist.",
            { itemType: "MODULE" },
          );
    }
  }
  if (sectionIds.length > 0) {
    const usable = await reader.courseSection.count({ where: { id: { in: sectionIds }, archivedAt: null } });
    if (usable !== sectionIds.length) {
      const found = await reader.courseSection.count({ where: { id: { in: sectionIds } } });
      throw found === sectionIds.length
        ? new DomainRuleError(
            "course_item_archived",
            "One or more sections are archived and cannot be added to a course.",
            { itemType: "SECTION" },
          )
        : new DomainRuleError(
            "course_item_not_found",
            "One or more sections do not exist.",
            { itemType: "SECTION" },
          );
    }
  }
}

/**
 * #1164 (produkteier 14.11.2026, doc/DECISIONS.md): «Nye kurs bør ikke være åpent for alle.» Et nytt kurs er BEGRENSET: bare de
 * som er tildelt (klasser eller enkeltvis) ser det, til forfatteren selv åpner det for alle. Gjelder hver vei som oppretter et
 * kurs, for alle går hit: «Nytt kurs» i kursbyggeren og agent-API-et (`POST /courses`), og «Importer som nytt kurs»
 * (`importCourseFromEnvelope`). Eksisterende kurs er urørt (ingen datamigrering).
 *
 * ⚠️ Skjemaets standardverdi (`@default(OPEN)` i schema.prisma) er IKKE regelen og er latt stå: den gjelder bare rader som
 * opprettes utenom denne funksjonen (testfiksturer). `test/unit/new-course-default-guard-1164.test.ts` sikrer at ingen kode i
 * `src/` oppretter kurs andre steder.
 */
export const NEW_COURSE_ENROLLMENT_POLICY = "RESTRICTED" as const;

export async function createCourse(input: {
  title: string;
  description?: string | null;
  certificationLevel?: string | null;
  enrollmentPolicy?: "OPEN" | "RESTRICTED";
  discussionsEnabled?: boolean;
  discussionOwnerNotifications?: boolean;
  /** #1093: plassering i «Mine kurs»; null eller utelatt = alfabetisk. */
  sortOrder?: number | null;
  /** 2.102.0: kursets tema i «Mine kurs». Utelatt = ingen. */
  themeIds?: string[];
  actorId?: string;
  // AA-5 (#653): agent-orchestrated creates carry a trace in the audit metadata.
  agent?: AgentAuthoringContext;
  /** #1153: kurset dette er en kopi av. Slås opp før raden lages (`resolveCopiedFrom`); finnes det ikke, ingen kobling. */
  copiedFromId?: string | null;
}, tx?: ContentWriteTx) {
  // #803: create + its audit commit atomically.
  const run = async (client: ContentWriteTx) => {
    const copiedFromId = await resolveCopiedFrom(client, "COURSE", input.copiedFromId);
    const created = await client.course.create({
      data: {
        ...(copiedFromId ? { copiedFromId } : {}),
        title: input.title,
        description: input.description ?? null,
        certificationLevel: input.certificationLevel ?? null,
        enrollmentPolicy: input.enrollmentPolicy ?? NEW_COURSE_ENROLLMENT_POLICY,
        ...(input.discussionsEnabled !== undefined ? { discussionsEnabled: input.discussionsEnabled } : {}),
        ...(input.discussionOwnerNotifications !== undefined ? { discussionOwnerNotifications: input.discussionOwnerNotifications } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      },
    });
    if (input.themeIds && input.themeIds.length > 0) await setCourseThemes(client, created.id, input.themeIds);
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.course,
        entityId: created.id,
        action: auditActions.course.created,
        actorId: input.actorId,
        metadata: { courseId: created.id, ...(copiedFromId ? { copiedFromId } : {}), ...agentAuthoringAuditMetadata(input.agent) },
      },
      client,
    );
    // #787 slice 4a: the creator becomes the sole initial owner (Q3 decision). Inert until enforcement
    // (slice 4b) — this only populates ContentOwner so creators aren't locked out once guards land.
    // Idempotent + audited. Skipped when there's no actor (system/seed creation stays admin-managed).
    if (input.actorId) {
      await addContentOwner({ contentType: "COURSE", contentId: created.id, ownerUserId: input.actorId, actorUserId: input.actorId }, client);
    }
    return created;
  };

  return tx ? run(tx) : runContentWrite(run);
}

/** Kursets felt slik `updateCourse` og publiseringen av kurset tar dem imot. Utelatt felt = urørt. */
export type CourseFieldsInput = {
  title?: string;
  description?: string | null;
  certificationLevel?: string | null;
  enrollmentPolicy?: "OPEN" | "RESTRICTED";
  discussionsEnabled?: boolean;
  discussionOwnerNotifications?: boolean;
  sortOrder?: number | null;
  /** 2.102.0: satt = kursets tema blir nøyaktig disse; utelatt = urørt. */
  themeIds?: string[];
};

export async function updateCourse(
  courseId: string,
  input: CourseFieldsInput,
  actorId?: string,
  // #934 skive 3: kursskjemaet lagrer navnet og innholdet i ÉN lagring. Med `items` skrives innholdet i samme
  // transaksjon, med forfatterens svar (`version`), og serveren avgjør versjonen én gang: endret innhold gir
  // forfatterens svar; bare navn eller beskrivelse endret gir mindre. Ingen klient kan slå økningen av.
  // #934 skive 4a: `expectedRevision` er telleren skjemaet lastet. Er den endret siden, har noen andre lagret
  // kurset: `409 course_changed`, og ingenting er skrevet. Rutene krever den (en gammel fane sender den ikke).
  // #934 skive 4b: `confirmEmailRecipients` — tallet dialogen viste da forfatteren sa ja til e-post til mange
  // (se `applyCourseVersionChange`).
  // #1140 etappe 3b: publiseringen av utkastet går ikke lenger hit, men til `writeCourseEditionFields` (under), som lar versjonen stå.
  options?: { items?: CourseItemInput[]; version?: CourseVersionChoice; expectedRevision?: number; confirmEmailRecipients?: number },
  // «Døp om» holder alt innholdslåsen og sender transaksjonen sin, som `setCourseItems`.
  lockedTx?: ContentWriteTx,
) {
  // #803: update + audit commit atomically.
  // #934 skive 4a: innholdslåsen først; telleren og alt annet sjekkes etter den, før noe skrives.
  const run = async (tx: ContentWriteTx) => {
    // #934 skive 3: øyeblikksbildet FØR noe skrives (bare lista kan gi en hovedversjon).
    const snapshot = options?.items ? await createCourseRepository(tx).snapshotContent(courseId) : NO_SECTION_SNAPSHOT;
    const written = await writeCourseEditionFields(tx, courseId, input, actorId, { items: options?.items, expectedRevision: options?.expectedRevision });
    let itemsBump: CourseVersionBump | null = null;
    if (written.items && (written.items.sequenceChanged || written.items.adopted.length > 0 || written.items.adoptedSections.length > 0)) {
      itemsBump = await applyCourseVersionChange(
        tx,
        courseId,
        { kind: "question", answer: options?.version, confirmEmailRecipients: options?.confirmEmailRecipients, raiseModules: written.items.adopted, raiseSections: written.items.adoptedSections },
        snapshot,
        actorId,
      );
    }
    // #934 skive 3: navn eller beskrivelse endret på et kurs som har vært ute er en mindre versjon
    // (produkteier 2026-11-01: «endrer ikke kravet»). Ingen spørsmål — og ingen ekstra økning når innholdet
    // i samme lagring allerede ga versjonen. Nivå, tilgang, diskusjon, plassering og tema er innstillinger,
    // ikke innhold, og gir ingen ny versjon.
    const textBump = written.textChanged && !itemsBump ? await applyCourseVersionChange(tx, courseId, { kind: "minor" }, NO_SECTION_SNAPSHOT, actorId) : null;
    // Svaret skal vise versjonen etter økningen, ikke raden fra før den.
    return itemsBump || textBump ? tx.course.findUniqueOrThrow({ where: { id: courseId } }) : written.course;
  };
  return lockedTx ? run(lockedTx) : runContentWrite(run);
}

/**
 * Skriver kursets felt, tema og (med `items`) elementlista, og tar telleren, UTEN å røre kursets versjon. Svarer med hva som ble
 * endret: lista (`items`, se `CourseItemsChange`) og om navnet eller beskrivelsen er endret (`textChanged`). `updateCourse` avgjør
 * versjonen etterpå; publiseringen av kurset (`publishCourseEdition`) gjør det én gang for alt som går ut (#1140 etappe 3b).
 *
 * #1140 etappe 2: `publishingDraft` settes bare når utkastet til kurset publiseres (`publishCourseEdition`). Da gjelder ikke låsen
 * som utkastet selv gir.
 */
export async function writeCourseEditionFields(
  tx: ContentWriteTx,
  courseId: string,
  input: CourseFieldsInput,
  actorId: string | undefined,
  options: { items?: CourseItemInput[]; expectedRevision?: number; publishingDraft?: boolean },
) {
  const { themeIds, ...fields } = input;
  const previous = await tx.course.findUnique({ where: { id: courseId }, select: { title: true, description: true } });
  if (!previous) throw new NotFoundError("Course", "course_not_found", "Course not found.");
  await claimCourseRevision(tx, courseId, options.expectedRevision, { publishingDraft: options.publishingDraft });
  const course = await tx.course.update({ where: { id: courseId }, data: fields });
  const items = options.items ? await writeCourseItemRows(tx, courseId, options.items, { actorId }) : null;
  const textChanged =
    (fields.title !== undefined && !sameLocalizedText(fields.title, previous.title)) ||
    (fields.description !== undefined && !sameLocalizedText(fields.description, previous.description));
  if (themeIds !== undefined) await setCourseThemes(tx, courseId, themeIds);
  // #805: a course-metadata edit is a state change and must leave a trail. Record which fields changed.
  await recordAuditEvent(
    {
      entityType: auditEntityTypes.course,
      entityId: courseId,
      action: auditActions.course.updated,
      actorId,
      metadata: {
        courseId,
        changedFields: Object.keys(input).filter((key) => input[key as keyof typeof input] !== undefined),
      },
    },
    tx,
  );
  return { course, items, textChanged };
}

// #934 skive 4a: `publishCourse` publiserer bare kursraden. Ruta og kaskaden kaller den inne i
// `publishCourseChecked`/`publishCourseCascade` (coursePublishService.ts), som ser etter upubliserte elementer
// ETTER innholdslåsen. Importen kaller den med sin egen låste transaksjon.
export async function publishCourse(courseId: string, actorId: string | undefined, tx: ContentWriteTx) {
  // #796: sjekken kjører på tx-klienten når en import komponeres, så den ser kurselementene som ble
  // laget tidligere i SAMME transaksjon.
  //
  // ⚠️ #1001: kravet er «minst ett ELEMENT», ikke «minst én modul».
  //
  // Regelen ga mening da et kurs var en beholder for moduler. Etter #916 er seksjoner likeverdige
  // kurselementer med sin egen publiseringsgate, og da ble «minst én modul» vilkårlig: et kurs som
  // bare består av lesestoff kunne ikke publiseres, uansett hvor mange publiserte seksjoner det
  // hadde.
  //
  // Produkteier 2026-08-24: «jeg tviler på at rene seksjonskurs vil trengs, men det krever
  // kompleksitet å aktivt hindre det samt at vi ville måtte forklare brukere begrensningen som
  // også krever mer.» Beslutningen er altså ikke at rene lesekurs er ØNSKET, men at det koster
  // mer å hindre dem enn å tillate dem.
  //
  // ⚠️ PORTEN FJERNES IKKE. Null elementer avvises fortsatt — det var reell beskyttelse mot å
  // publisere et tomt skall, ikke vilkårlighet. Det eneste som faller bort er filteret på
  // `itemType`.
  //
  // To steder i kodebasen behandlet allerede rene lesekurs som normale: rapportlaget regner ut
  // fullføringsgrad for dem (#969), og #916 måtte legge inn en dummy-modul i fiksturet sitt for å
  // komme forbi denne porten.
  const course = await tx.course.findUnique({
    where: { id: courseId },
    include: { _count: { select: { items: true } } },
  });
  if (!course) throw new NotFoundError("Course", "course_not_found", "Course not found.");
  // #1151: et arkivert kurs publiseres ikke («arkivert og publisert» skal aldri finnes, I3). Gjenopprett først.
  await assertNotArchived(tx, { type: "COURSE", id: courseId });
  if (course._count.items === 0) {
    // ⚠️ EGEN KODE, ikke bare en setning (#972/#999). `ValidationError` gir `validation_error`
    // uten `issues`, og da viser `api-error.js` serverens `message` ordrett — altså denne engelske
    // setningen midt i et norsk grensesnitt. Med en kode treffer den den delte oversetteren.
    throw new DomainRuleError(
      "course_has_no_items",
      "Cannot publish a course with no items. Add at least one module or section first.",
    );
  }
  // #1178 skive 2: navnet og beskrivelsen går ut til deltakerne nå, og må finnes på alle tre språk. Gjelder «Publiser» og
  // kaskaden: kaskaden kaller hit til slutt i SAMME transaksjon som publiserte elementene, så en avvisning her ruller dem
  // tilbake (målt: test/m2-course-text-gate-1178.test.ts, vei 2). Importen spør porten før den kaller hit, og holder kurset
  // tilbake i stedet (contentImportService.ts); «Publiser utkastet» spør etter at utkastet er skrevet (adminCourses.ts).
  assertCourseTextComplete(course);

  // #803: publish + audit commit atomically.
  await tx.course.update({
    where: { id: courseId },
    data: { publishedAt: new Date() },
  });
  // 2.121.0: delingslenka settes første gang kurset publiseres, og står fast etterpå.
  await assignCourseSlugIfMissing(tx, courseId);
  const updated = await tx.course.findUniqueOrThrow({ where: { id: courseId } });
  await recordAuditEvent(
    {
      entityType: auditEntityTypes.course,
      entityId: courseId,
      action: auditActions.course.published,
      actorId,
      metadata: { courseId },
    },
    tx,
  );
  return updated;
}

// #705: avpubliser et kurs (motstykke til publishCourse). Symmetri med modul/seksjon.
// Bevisst UTEN G3-lås: avpublisering er reversibel (republiser når som helst) og er den «myke»
// måten å ta et kurs ned på mens noen er midt i det. Den harde G3-låsen gjelder kun arkivering
// (som er pensjonering). Frontend bekrefter avpublisering med en advarsel.
/**
 * #1201: angrer kursets nåværende hovedversjon innen fristen (doc/design/PLAN_1201.md). Alt skjer i `undoCourseMajorVersion`,
 * under innholdslåsen; her bare transaksjonen.
 */
export async function undoCourseMajor(courseId: string, actorId?: string) {
  return runContentWrite((tx) => undoCourseMajorVersion(tx, courseId, actorId));
}

export async function unpublishCourse(courseId: string, actorId?: string) {
  // #803: unpublish + audit commit atomically. #934 skive 4a: innholdslåsen først, så sjekken.
  return runContentWrite(async (tx) => {
    const course = await tx.course.findUnique({ where: { id: courseId }, select: { id: true } });
    if (!course) throw new NotFoundError("Course", "course_not_found", "Course not found.");
    // #1151: et arkivert kurs er alt avpublisert (I3); en avpublisering ville bare skrevet en hendelse som ikke er sann.
    await assertNotArchived(tx, { type: "COURSE", id: courseId });
    const updated = await tx.course.update({
      where: { id: courseId },
      data: { publishedAt: null },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.course,
        entityId: courseId,
        action: auditActions.course.unpublished,
        actorId,
        metadata: { courseId },
      },
      tx,
    );
    return updated;
  });
}

// #1150 skive 2a-2: `archiveCourse` og `restoreCourse` bor i courseArchive.ts. Arkiveringen tar innholdet med seg, og
// gjenopprettingen setter det tilbake; begge i én transaksjon under innholdslåsen.

/**
 * #1152 skive 4a-2 (planen, «Etter gjennomlesingen» punkt 5): svaret fra de indre slettefunksjonene for kurs, modul og seksjon.
 * Finnes elementet ikke lenger, er svaret `not_found`, ikke en feil: to workere under en utrulling, eller jobben (4c) og knappen,
 * kan komme til samme rad. Den ytre funksjonen (ruta) gjør det til 404, som før.
 */
export type DeleteInTxResult = { deleted: true } | { deleted: false; reason: "not_found" };

/**
 * Arbeidstid for en sletting av et kurs: deltakerlåsene (opptil 3 sekunder hver i kø bak et vedtak) og målingen av kravet.
 * Slettejobben (archivedRetentionJob.ts) bruker den samme for alle tre typene.
 */
export const COURSE_DELETE_TX_TIMEOUT_MS = 20_000;

/**
 * «Slett» for et kurs, i kallerens transaksjon (som holder innholdslåsen): les på nytt, vurder, slett. Kaster når kurset ikke er
 * arkivert, eller når noe holder det igjen (courseDeleteGuard.ts). Kaskaden kaller den med `recordAudit: false` (den skriver sin
 * egen hendelse for kurset).
 *
 * Rekkefølgen er bærende: deltakerlåsene tas FØR kravet måles (låserekkefølgen i db/contentLock.ts), og kravet
 * måles FØR merkene fra kursarkiveringen nullstilles: det er merkene som sier hva som fulgte kurset inn i arkivet.
 */
export async function deleteCourseInTx(
  tx: ContentWriteTx,
  courseId: string,
  // `source`: hvem som slettet, i revisjonshendelsen (slettejobben: `retention`). `now`: klokka vakta regner mot (#1185), jobben gir sin.
  options: { actorId?: string; recordAudit?: boolean; source?: string; now?: Date } = {},
): Promise<DeleteInTxResult> {
  // #1151 (G4): bare et arkivert kurs kan slettes. #660: kursbevis (`CourseCompletion` er `onDelete: Restrict`). #1152: fullført
  // uten kursbevis, og besvarelser som venter. Et vedtak tar bare deltakerlåsen, så den tas for alle som har levert på kursets
  // moduler før målingen. #1152 skive 4b: utregningen er den samme som lista over arkiverte viser (`checkCourseDelete`).
  const check = await checkCourseDelete(courseId, tx, { beforeMeasure: () => lockCourseDeleteLearners(tx, courseId), now: options.now });
  if (check.status === "not_found") return { deleted: false, reason: "not_found" };
  if (check.status === "blocked") throw check.error;

  // #1152 4c: navnet står i revisjonshendelsen, for etter slettingen finnes det ingen andre steder.
  const titled = await tx.course.findUnique({ where: { id: courseId }, select: { title: true } });
  // #1150 skive 2a-2: elementer som fulgte kurset inn i arkivet, peker på det. Merket er et merke, ikke et eierskap: det
  // nullstilles, og elementene blir stående arkivert.
  await clearArchiveMarksForCourse(tx, courseId);
  await tx.course.delete({ where: { id: courseId } });
  // #1152: eierradene går med kurset (de har ingen fremmednøkkel til det).
  await deleteContentOwnersOf(tx, "COURSE", [courseId]);
  if (options.recordAudit !== false) {
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.course,
        entityId: courseId,
        // #705: a delete is a delete — was previously mislogged as `archived`.
        action: auditActions.course.deleted,
        actorId: options.actorId,
        metadata: {
          courseId,
          title: titled?.title ?? null,
          archivedAt: check.archivedAt.toISOString(),
          ...(options.source ? { source: options.source } : {}),
        },
      },
      tx,
    );
  }
  return { deleted: true };
}

export async function deleteCourse(courseId: string, actorId?: string) {
  // #803: delete + audit commit atomically. #934 skive 4a: innholdslåsen først, så sjekkene.
  const result = await runContentWrite((tx) => deleteCourseInTx(tx, courseId, { actorId }), { timeout: COURSE_DELETE_TX_TIMEOUT_MS });
  if (!result.deleted) throw new NotFoundError("Course", "course_not_found", "Course not found.");
}

/** « (kopi)» på hvert språk som har tekst, som for modul og seksjon (public/static/content-duplicate.js). Tittelen er lagret JSON. */
function withCopySuffix(storedTitle: string): string {
  try {
    const parsed: unknown = JSON.parse(storedTitle);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, unknown> = {};
      for (const [locale, value] of Object.entries(parsed as Record<string, unknown>)) {
        out[locale] = typeof value === "string" && value.trim() ? `${value} (kopi)` : value;
      }
      return JSON.stringify(out);
    }
  } catch {
    // En ren streng (eldre rader): én « (kopi)».
  }
  return storedTitle.trim() ? `${storedTitle} (kopi)` : storedTitle;
}

/**
 * Kursets rader som elementliste (`CourseItemInput`), i samme rekkefølge og MED `discussionsEnabled`. «Dupliser kurs» og «Døp om»
 * (et nytt utkast med kursets elementer) bruker den. Uten flagget ville en lagring eller publisering skrevet `?? true`, og
 * diskusjonen ville blitt slått på igjen der den var av, uten at noe sa fra.
 */
export function courseItemInputsFromRows(
  rows: ReadonlyArray<{ itemType: string; moduleId: string | null; sectionId: string | null; discussionsEnabled: boolean }>,
): CourseItemInput[] {
  return rows.map((item) => item.itemType === "MODULE"
    ? { type: "MODULE", moduleId: item.moduleId as string, discussionsEnabled: item.discussionsEnabled }
    : { type: "SECTION", sectionId: item.sectionId as string, discussionsEnabled: item.discussionsEnabled });
}

/**
 * #1169 skive 4b (doc/design/PLAN_1169_4B_DUPLISER_KURS.md; produkteier 26.11.2026, doc/DECISIONS.md punkt 2): «Dupliser kurs» er
 * et NYTT kurs med DE SAMME modulene og seksjonene — ikke kopier av dem. Klasser, tildelinger, påmeldinger, kursbevis, utkast,
 * versjoner og eiere blir ikke med; den som kopierer, blir eneste eier. Kopien er upublisert, v1.0, begrenset (#1164), uten slug og
 * fast plass. Kopien lages av kursets LAGREDE elementer (`CourseItem`), ikke av et utkast som venter.
 *
 * Én transaksjon under innholdslåsen: `createCourse` (den eneste opprettelsesveien) og `setCourseItems` (elementvaktene,
 * modulkravene, revisjonsloggen). Feiler et element (arkivert, eller to like i eldre data), er ingenting laget.
 */
export async function duplicateCourse(sourceCourseId: string, actorId: string) {
  return runContentWrite(async (tx) => {
    const source = await tx.course.findUnique({ where: { id: sourceCourseId } });
    if (!source) throw new NotFoundError("Course", "course_not_found", "Course not found.");
    // Vakta i `setCourseItems` ser bare det nye kurset; kilden sjekkes her.
    await assertNotArchived(tx, { type: "COURSE", id: sourceCourseId });
    const sourceItems = await createCourseRepository(tx).findAllCourseItems(sourceCourseId);
    // Temaene leses inne i låsen (ikke `findThemeIdsForCourse`, som leser utenfor).
    const themeIds = (await tx.courseThemeAssignment.findMany({ where: { courseId: sourceCourseId }, select: { themeId: true } })).map((row) => row.themeId);
    const items = courseItemInputsFromRows(sourceItems);
    const copy = await createCourse({
      // #1153: kopien husker kilden.
      copiedFromId: sourceCourseId,
      title: withCopySuffix(source.title),
      description: source.description,
      certificationLevel: source.certificationLevel,
      discussionsEnabled: source.discussionsEnabled,
      discussionOwnerNotifications: source.discussionOwnerNotifications,
      themeIds,
      actorId,
    }, tx);
    // Produkteier 28.11.2026: kopien krever samme versjon av hver modul som kilden, ikke modulens nåværende hovedversjon.
    await setCourseItems(copy.id, items, { actorId, revision: { expected: copy.contentRevision }, requirementsFrom: sourceCourseId }, tx);
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.course,
        entityId: copy.id,
        action: auditActions.course.duplicated,
        actorId,
        metadata: { courseId: copy.id, sourceCourseId, itemCount: items.length },
      },
      tx,
    );
    // Telleren er økt av elementene; svaret er kurset slik det står nå.
    return tx.course.findUniqueOrThrow({ where: { id: copy.id } });
  });
}

export type CourseItemInput =
  // #1140 etappe 3b: `shownMajor` er «Ta i bruk» (courseSchemas.ts). Utelatt = som nå.
  | { type: "MODULE"; moduleId: string; discussionsEnabled?: boolean; shownMajor?: number }
  // #1140 etappe 5b: det samme for en seksjon.
  | { type: "SECTION"; sectionId: string; discussionsEnabled?: boolean; shownMajor?: number };

// Sets the full ordered sequence of a course's items — modules and learning
// sections interleaved (#486/B2). sortOrder follows array position. During the
// expand-contract transition this also re-syncs CourseModule from the MODULE
// items so the not-yet-cut-over read paths stay correct.
export async function setCourseItems(
  courseId: string,
  items: CourseItemInput[],
  // AA-5 (#653): audited write; agent runs stamp source/agentRunId into the metadata.
  // #934 skive 3: hvordan endringen spør om versjonen (courseVersioning.ts). Utelatt = spørsmålet uten svar:
  // avvises når noen har kursbevis og innholdet er endret (`course_version_required`).
  // #934 skive 4a: `revision` — se `CourseRevisionCheck`. Telleren økes alltid; utelatt (importen) gjør bare det.
  // `requirementsFrom`: «Dupliser kurs» — modulkravene tas fra kildekurset (`syncModuleRequirements`).
  options?: { actorId?: string; agent?: AgentAuthoringContext; versionRequest?: CourseVersionRequest; revision?: CourseRevisionCheck; requirementsFrom?: string },
  tx?: ContentWriteTx,
): Promise<CourseVersionBump | null> {
  // #796: when composing an import, existence checks must run on the tx client so they see the course,
  // modules, and sections created earlier in the SAME transaction.
  // #934 skive 4a: ALT sjekkes etter innholdslåsen, i samme transaksjon som skrivingen. Sjekket før, kunne en
  // modul bli arkivert mellom sjekken og innleggingen (Codex runde 1 nr. 2).
  const run = async (client: ContentWriteTx) => {
    const course = await client.course.findUnique({ where: { id: courseId }, select: { id: true } });
    if (!course) throw new NotFoundError("Course", "course_not_found", "Course not found.");
    await claimRevisionForItemWrite(client, courseId, options?.revision);
    return writeCourseItems(client, courseId, items, options);
  };
  return tx ? run(tx) : runContentWrite(run);
}

/** Et element kan bare stå én gang i et kurs. Gir id-ene tilbake, delt på type. */
function assertNoDuplicateCourseItems(items: CourseItemInput[]): { moduleIds: string[]; sectionIds: string[] } {
  const moduleIds = items.flatMap((i) => (i.type === "MODULE" ? [i.moduleId] : []));
  const sectionIds = items.flatMap((i) => (i.type === "SECTION" ? [i.sectionId] : []));
  if (new Set(moduleIds).size !== moduleIds.length) {
    throw new DomainRuleError(
      "course_duplicate_item",
      "A module may appear only once in a course.",
      { itemType: "MODULE" },
    );
  }
  if (new Set(sectionIds).size !== sectionIds.length) {
    throw new DomainRuleError(
      "course_duplicate_item",
      "A section may appear only once in a course.",
      { itemType: "SECTION" },
    );
  }
  return { moduleIds, sectionIds };
}

/**
 * #1140 etappe 2: de to sjekkene lagringen av et kurs gjør av lista (ingen dobbel, ingenting arkivert eller borte), uten å
 * skrive. Utkastet til et kurs kaller den ved lagring, så feilen kommer da og ikke først når utkastet publiseres.
 */
export async function assertCourseItemsUsable(reader: DbTransactionClient | typeof prisma, items: CourseItemInput[]) {
  await assertContentUsableInCourse(reader, assertNoDuplicateCourseItems(items));
}

/**
 * #1203: låser kursets elementer før trådene på dem leses. Kalles rett før trådene leses, alle steder der elementene slettes
 * og lages på nytt.
 *
 * En ny tråd (`createThread`) skrives UTENFOR innholdslåsen. Mens den er på vei inn, holder den en delt lås på elementet sitt
 * gjennom fremmednøkkelen. Denne setningen venter på den, og lesingen av trådene etterpå ser tråden, så den får elementet sitt
 * tilbake. En tråd som kommer etter denne setningen, venter til elementene er skrevet på nytt, og får da 404
 * `course_item_not_found` (elementet den pekte på, finnes ikke lenger). Den går gjennom når siden har lastet kurset på nytt.
 * Låsen har ingen egen ventegrense: en trådskriving er tre setninger.
 *
 * Uten låsen ble en tråd som kom midt i, ikke lest. Den mistet elementet da det ble slettet (`SetNull`), og havnet stille på
 * kursets tavle. Før #1203 endte det samme i en vranglås på veiene som hadde logget først; etter #1203 ville alle veiene
 * flyttet tråden stille.
 */
async function lockCourseItemsForRewrite(client: ContentWriteTx, courseId: string): Promise<void> {
  await client.$queryRaw`SELECT "id" FROM "CourseItem" WHERE "courseId" = ${courseId} ORDER BY "id" FOR UPDATE`;
}

/** Trådene får elementet med samme modul eller seksjon tilbake etter at elementene er skrevet på nytt (`writeCourseItems`). */
async function relinkItemThreads(
  client: ContentWriteTx,
  courseId: string,
  previous: ReadonlyArray<{ id: string; itemType: string; moduleId: string | null; sectionId: string | null }>,
  threads: ReadonlyArray<{ id: string; courseItemId: string | null; updatedAt: Date }>,
) {
  const keyOf = (row: { itemType: string; moduleId: string | null; sectionId: string | null }) =>
    `${row.itemType}:${row.itemType === "MODULE" ? row.moduleId : row.sectionId}`;
  const oldKey = new Map(previous.map((row) => [row.id, keyOf(row)]));
  const fresh = await client.courseItem.findMany({ where: { courseId }, select: { id: true, itemType: true, moduleId: true, sectionId: true } });
  const newId = new Map(fresh.map((row) => [keyOf(row), row.id]));
  for (const thread of threads) {
    const key = thread.courseItemId ? oldKey.get(thread.courseItemId) : undefined;
    const target = key ? newId.get(key) : undefined;
    if (!target) continue;
    await client.discussionThread.update({ where: { id: thread.id }, data: { courseItemId: target, updatedAt: thread.updatedAt } });
  }
}

/**
 * #1140 etappe 3b: hva en skriving av elementlista endret i innholdet. `sequenceChanged`: rekkefølgen av moduler og seksjoner.
 * `adopted`: modulene kurset tok en nyere hovedversjon av i bruk («Ta i bruk»). Begge er endret innhold (versjonsspørsmålet).
 */
export type CourseItemsChange = {
  sequenceChanged: boolean;
  adopted: Array<{ moduleId: string; major: number }>;
  /** #1140 etappe 5b: seksjonene kurset tok en nyere hovedversjon av i bruk. */
  adoptedSections: Array<{ sectionId: string; major: number }>;
};

/** Regelen for `shownMajor` i en liste, uten å skrive: lagringen av utkastet kaller den, så feilen kommer ved lagring. */
export async function assertCourseItemMajorsAllowed(client: ContentWriteTx, courseId: string, items: CourseItemInput[]): Promise<void> {
  const problems = await findModuleMajorProblems(client, courseId, requestedMajors(items));
  if (problems.length > 0) throw moduleMajorInvalidError(problems);
  const sectionProblems = await findSectionMajorProblems(client, courseId, requestedSectionMajors(items));
  if (sectionProblems.length > 0) throw sectionMajorInvalidError(sectionProblems);
}

function requestedSectionMajors(items: CourseItemInput[]): Array<{ sectionId: string; major: number }> {
  return items.flatMap((item) => (item.type === "SECTION" && item.shownMajor !== undefined ? [{ sectionId: item.sectionId, major: item.shownMajor }] : []));
}

function requestedMajors(items: CourseItemInput[]): Array<{ moduleId: string; major: number }> {
  return items.flatMap((item) => (item.type === "MODULE" && item.shownMajor !== undefined ? [{ moduleId: item.moduleId, major: item.shownMajor }] : []));
}

/**
 * Skriver kursets elementer og avgjør versjonen. Kalles bare med låst klient, etter at telleren er tatt
 * (`setCourseItems`, og `updateCourse` som tar telleren selv).
 *
 * #1140 etappe 3b: en hovedversjon tatt i bruk er endret innhold, som en endret liste. Med hovedversjon av kurset heves kravet for
 * de modulene (`raiseModules`); med mindre står kravet (produkteier 2026-11-30, svar 1 og 5).
 */
async function writeCourseItems(
  client: ContentWriteTx,
  courseId: string,
  items: CourseItemInput[],
  options?: { actorId?: string; agent?: AgentAuthoringContext; versionRequest?: CourseVersionRequest; requirementsFrom?: string },
): Promise<CourseVersionBump | null> {
  // #934 skive 3: øyeblikksbildet tas FØR noe skrives.
  const snapshot = await createCourseRepository(client).snapshotContent(courseId);
  const change = await writeCourseItemRows(client, courseId, items, options);
  if (!change.sequenceChanged && change.adopted.length === 0 && change.adoptedSections.length === 0) return null;
  const request = options?.versionRequest ?? { kind: "question" };
  const withAdopted: CourseVersionRequest = request.kind === "question" && (change.adopted.length > 0 || change.adoptedSections.length > 0)
    ? { ...request, raiseModules: [...(request.raiseModules ?? []), ...change.adopted], raiseSections: [...(request.raiseSections ?? []), ...change.adoptedSections] }
    : request;
  return applyCourseVersionChange(client, courseId, withAdopted, snapshot, options?.actorId);
}

/**
 * Skriver elementradene, kravene og «Ta i bruk», uten å røre kursets versjon. Svarer med hva som ble endret. `writeCourseItems`
 * og publiseringen av kurset (`publishCourseEdition`, som avgjør versjonen én gang for alt som går ut) kaller den.
 */
export async function writeCourseItemRows(
  client: ContentWriteTx,
  courseId: string,
  items: CourseItemInput[],
  options?: { actorId?: string; agent?: AgentAuthoringContext; requirementsFrom?: string },
): Promise<CourseItemsChange> {
  const { moduleIds, sectionIds } = assertNoDuplicateCourseItems(items);
  await assertContentUsableInCourse(client, { moduleIds, sectionIds });

  // #502: CourseItem er eneste sannhetskilde — ingen dual-write til CourseModule lenger.
  {
    // #934 skive 3: det som gjaldt FØR endringen, lest i samme transaksjon som den skrives.
    const repo = createCourseRepository(client);
    const previous = await repo.findAllCourseItems(courseId);
    // 2.192.0 (QA-porten): elementene slettes og lages på nytt, og en tråd på en seksjon eller modul mistet elementet sitt
    // (`DiscussionThread.courseItem` er `SetNull`) og havnet på kursets tavle — ved hver lagring av kurset og hver publisering av
    // et utkast. Trådene noteres her og får elementet med samme modul eller seksjon tilbake under, med sitt eget `updatedAt` (ellers
    // ville rekkefølgen i trådlista endret seg). En tråd på et element som er tatt ut av kurset, blir på kursets tavle, som før.
    await lockCourseItemsForRewrite(client, courseId);
    const linkedThreads = await client.discussionThread.findMany({
      where: { courseId, courseItemId: { not: null } },
      select: { id: true, courseItemId: true, updatedAt: true },
    });
    await client.courseItem.deleteMany({ where: { courseId } });
    if (items.length > 0) {
      await client.courseItem.createMany({
        data: items.map((item, index) => ({
          courseId,
          sortOrder: index,
          itemType: item.type,
          moduleId: item.type === "MODULE" ? item.moduleId : null,
          sectionId: item.type === "SECTION" ? item.sectionId : null,
          // #495/T-QA-4: per-element diskusjons-toggle. Editoren sender full ønsket tilstand;
          // default true når feltet ikke er med (bakoverkompatibelt).
          discussionsEnabled: item.discussionsEnabled ?? true,
        })),
      });
    }
    if (linkedThreads.length > 0) await relinkItemThreads(client, courseId, previous, linkedThreads);
    // #934 skive 5a-2: krav for nye moduler, sletting for dem som er tatt ut, i samme transaksjon som elementene.
    await syncModuleRequirements(client, courseId, { requirementsFrom: options?.requirementsFrom });
    // #1140 etappe 5a: det samme for seksjoner (hovedversjonen kurset viser).
    await syncSectionRequirements(client, courseId, { requirementsFrom: options?.requirementsFrom });
    // #1140 etappe 3b: «Ta i bruk», etter at nye moduler har fått rad. Regelen sjekkes på nytt her, under låsen.
    const adopted = await adoptModuleMajorsInCourse(client, courseId, requestedMajors(items));
    // #1140 etappe 5b: det samme for seksjoner.
    const adoptedSections = await adoptSectionMajorsInCourse(client, courseId, requestedSectionMajors(items));
    await client.course.update({ where: { id: courseId }, data: { updatedAt: new Date() } });
    // #803: itemsUpdated audit commits atomically with the item rewrite.
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.course,
        entityId: courseId,
        action: auditActions.course.itemsUpdated,
        actorId: options?.actorId,
        metadata: { courseId, itemCount: items.length, ...agentAuthoringAuditMetadata(options?.agent) },
      },
      client,
    );
    return { sequenceChanged: courseItemSequenceChanged(previous, items), adopted, adoptedSections };
  }
}

/** Er rekkefølgen av moduler og seksjoner en annen enn radene kurset har? Diskusjonsbryteren og `shownMajor` teller ikke her. */
export function courseItemSequenceChanged(
  previous: ReadonlyArray<{ itemType: string; moduleId: string | null; sectionId: string | null }>,
  items: CourseItemInput[],
): boolean {
  const next = items.map((item) => ({
    itemType: item.type,
    moduleId: item.type === "MODULE" ? item.moduleId : null,
    sectionId: item.type === "SECTION" ? item.sectionId : null,
  }));
  return itemSequenceKey(previous) !== itemSequenceKey(next);
}

// Legacy modules-only setter (import + admin PUT /modules). #502: skriver nå CourseItem MODULE-
// elementer i stedet for CourseModule. Erstatter modul-elementene; eventuelle SECTION-elementer
// bevares (re-indekseres etter modulene for stabil sortOrder).
export async function setCourseModules(
  courseId: string,
  modules: Array<{ moduleId: string; sortOrder: number }>,
  tx?: ContentWriteTx,
  // #934 skive 3: hvem endringen gjelder, til revisjonssporet for versjonsøkningen.
  actorId?: string,
  // #934 skive 3: hvordan endringen spør. Utelatt = mindre (legacy-ruta har ingen dialog); importen som
  // bytter ut alt sender spørsmålet med forfatterens svar.
  versionRequest?: CourseVersionRequest,
  // #934 skive 4a: som `setCourseItems`. Legacy-ruta krever telleren, unntatt for et kurs som aldri har vært ute.
  revision?: CourseRevisionCheck,
) {
  const run = async (client: ContentWriteTx) => {
    const course = await client.course.findUnique({ where: { id: courseId }, select: { id: true } });
    if (!course) throw new NotFoundError("Course", "course_not_found", "Course not found.");
    await claimRevisionForItemWrite(client, courseId, revision);
    // #992: samme dør som `setCourseItems`. Denne ruta er dokumentert som legacy, men den er ikke
    // stengt — importklienter og `PUT /api/admin/content/courses/:id/modules` bruker den — og uten
    // vakta kunne den gjenskape den ugyldige tilstanden #938 skulle gjøre uoppnåelig.
    // #934 skive 4a: etter innholdslåsen, i samme transaksjon som skrivingen.
    await assertContentUsableInCourse(client, { moduleIds: modules.map((m) => m.moduleId) });
    // #934 skive 3: samme regel som `setCourseItems` — denne inngangen har ingen dialog, så en endring av
    // et publisert kurs blir en mindre versjon.
    const repo = createCourseRepository(client);
    const previous = await repo.findAllCourseItems(courseId);
    const snapshot = await repo.snapshotContent(courseId);
    const sections = await client.courseItem.findMany({
      where: { courseId, itemType: "SECTION" },
      orderBy: { sortOrder: "asc" },
      select: { sectionId: true, discussionsEnabled: true },
    });
    // 2.192.0: som i `writeCourseItems` — trådene på elementene får elementet med samme modul eller seksjon tilbake.
    await lockCourseItemsForRewrite(client, courseId);
    const linkedThreads = await client.discussionThread.findMany({
      where: { courseId, courseItemId: { not: null } },
      select: { id: true, courseItemId: true, updatedAt: true },
    });
    await client.courseItem.deleteMany({ where: { courseId } });
    // Bevar den passerte sortOrder for moduler (uendret kontrakt fra før #502); seksjoner legges
    // etter høyeste modul-sortOrder så de overlever en modul-re-set.
    const moduleRows = modules.map((m) => ({
      courseId,
      itemType: "MODULE" as const,
      moduleId: m.moduleId,
      sortOrder: m.sortOrder,
    }));
    const maxModuleOrder = moduleRows.reduce((max, r) => Math.max(max, r.sortOrder), -1);
    const sectionRows = sections.map((s, i) => ({
      courseId,
      itemType: "SECTION" as const,
      sectionId: s.sectionId,
      sortOrder: maxModuleOrder + 1 + i,
      discussionsEnabled: s.discussionsEnabled,
    }));
    if (moduleRows.length + sectionRows.length > 0) {
      await client.courseItem.createMany({ data: [...moduleRows, ...sectionRows] });
    }
    if (linkedThreads.length > 0) await relinkItemThreads(client, courseId, previous, linkedThreads);
    // #934 skive 5a-2: samme som i `writeCourseItems`.
    await syncModuleRequirements(client, courseId);
    // #1140 etappe 5a: seksjonene er de samme som før, men radene skal finnes for et kurs gammel kode skrev.
    await syncSectionRequirements(client, courseId);
    await client.course.update({
      where: { id: courseId },
      data: { updatedAt: new Date() },
    });
    const next = [...moduleRows, ...sectionRows]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((r) => ({ itemType: r.itemType, moduleId: "moduleId" in r ? r.moduleId : null, sectionId: "sectionId" in r ? (r.sectionId ?? null) : null }));
    if (itemSequenceKey(previous) !== itemSequenceKey(next)) {
      await applyCourseVersionChange(client, courseId, versionRequest ?? { kind: "minor" }, snapshot, actorId);
    }
  };
  return tx ? run(tx) : runContentWrite(run);
}
