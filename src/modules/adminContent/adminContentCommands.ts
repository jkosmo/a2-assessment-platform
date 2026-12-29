import { adminContentRepository, createAdminContentRepository, createAdminContentWriter } from "./adminContentRepository.js";
import { resolveCopiedFrom } from "../content/copiedFrom.js";
import { questionTypeOf, type McqQuestionType } from "../assessment/mcqQuestionTypes.js";
import { runContentWrite, type ContentWriteTx } from "../../db/contentLock.js";
import { assertNotArchived, assertNotArchivedBeforeLock, deleteRequiresArchivedError } from "../content/archivedGuard.js";
import { recordAuditEvent } from "../../services/auditService.js";
import { auditActions, auditEntityTypes } from "../../observability/auditEvents.js";
import { getBenchmarkExamplesConfig } from "../../config/benchmarkExamples.js";
import { assessmentPolicyCodec, type ModuleAssessmentPolicy } from "../../codecs/assessmentPolicyCodec.js";
import type { AssessmentMode } from "@prisma/client";
import { localizedTextCodec, type LocalizedText, type LocalizedTextObject } from "../../codecs/localizedTextCodec.js";
import { ConflictError, DomainRuleError, NotFoundError, type AppError } from "../../errors/AppError.js";
import {
  assertModuleNotInActiveCourse,
  courseDeleteHold,
  findAllCoursesContainingItems,
  findAllCoursesContainingModule,
  findCourseDraftDeleteBlocks,
  findCourseDraftUsesForDelete,
  type CourseUse,
  type LifecycleReader,
} from "../course/contentLifecycle.js";
import type { DeleteCheck } from "../content/deleteCheck.js";
import { prisma } from "../../db/prisma.js";
import { addContentOwner, deleteContentOwnersOf } from "../content/contentOwnershipService.js";
import {
  GENERATION_LOCALES,
  generateModuleRubric,
  localizeRubricCriteria,
  type AssessmentBlueprint,
  type CertificationLevel,
  type GenerationLocale,
  type ModuleRubric,
} from "./llmContentGenerationService.js";
import { hashBlueprint } from "./blueprintHash.js";
import { applyMinorVersionToCoursesContaining } from "../course/courseVersioning.js";
import { clientOutdatedForVersionChoice } from "../course/modulePassSwitch.js";
import { assertNotOlderMinorOfLine, type ModuleVersionKind } from "./moduleVersioning.js";
import { moduleVersionText, type ModuleText } from "../content/moduleTitle.js";
import { discardableDraft } from "../content/draftDiscard.js";

type CreateRubricVersionInput = {
  moduleId: string;
  criteria: Record<string, unknown>;
  scalingRule: Record<string, unknown>;
  active: boolean;
};

type CreatePromptTemplateVersionInput = {
  moduleId: string;
  systemPrompt: string;
  userPromptTemplate: string;
  examples: Array<Record<string, unknown>>;
  active?: boolean;
};

type CreateMcqSetVersionInput = {
  moduleId: string;
  title: string;
  active?: boolean;
  questions: Array<{
    stem: string;
    options: string[];
    correctAnswer: string;
    rationale?: string;
    // #1077: typen og typens fasit, fra mcqQuestionTypeFields. Mangler de, er spørsmålet «single».
    questionType?: McqQuestionType;
    answerKeyJson?: string | null;
  }>;
};

type CreateModuleVersionInput = {
  moduleId: string;
  /**
   * #1177: tittelen og beskrivelsen i den nye versjonen. Utelatt = modulens slik den står etter skrivingen (lagringen skriver
   * navnet først i samme transaksjon, og `POST /modules/:id/versions` har ingen tekst).
   */
  text?: ModuleText;
  // #525: for MCQ_ONLY modules taskText/rubric/prompt are absent.
  assessmentMode?: AssessmentMode;
  taskText?: string | null;
  assessorExpectedContent?: string;
  /** #1124 del 2: eksempelsvaret (språkkart). */
  modelAnswer?: string | null;
  candidateTaskConstraints?: string;
  assessmentBlueprint?: string;
  rubricVersionId?: string | null;
  promptTemplateVersionId?: string | null;
  // #578: absent for FREETEXT_ONLY modules.
  mcqSetVersionId?: string | null;
  submissionSchemaJson?: string;
  assessmentPolicyJson?: string;
};

type CreateModuleInput = {
  title: string;
  description?: string;
  certificationLevel?: string;
  // #1049: forfatterens forventede svarlengde. Utelatt = nivåets standard.
  scopeMinWords?: number | null;
  scopeMaxWords?: number | null;
  validFrom?: Date;
  validTo?: Date;
  actorId?: string;
  /** #1153: modulen dette er en kopi av. Slås opp før raden lages (`resolveCopiedFrom`); finnes den ikke, ingen kobling. */
  copiedFromId?: string | null;
};

type CreateBenchmarkExampleVersionInput = {
  moduleId: string;
  basePromptTemplateVersionId: string;
  linkedModuleVersionId?: string;
  examples: Array<Record<string, unknown>>;
  active: boolean;
  actorId?: string;
};

// #796: `repo` lets the precondition read run on the caller's transaction client, so during an import it
// sees the module created earlier in the SAME transaction (a read on the base client would not).
type AdminContentReader = ReturnType<typeof createAdminContentRepository>;

async function ensureModuleExists(moduleId: string, repo: AdminContentReader = adminContentRepository) {
  const module = await repo.findModuleSummary(moduleId);

  if (!module) {
    throw new Error("Module not found.");
  }

  return module;
}

export async function createModule(input: CreateModuleInput, tx?: ContentWriteTx) {
  if (input.validFrom && input.validTo && input.validTo < input.validFrom) {
    throw new Error("validTo must be on or after validFrom.");
  }

  const run = async (client: ContentWriteTx) => {
    const repo = createAdminContentWriter(client);
    const copiedFromId = await resolveCopiedFrom(client, "MODULE", input.copiedFromId);
    const created = await repo.createModule({
      title: input.title,
      description: input.description,
      certificationLevel: input.certificationLevel,
      scopeMinWords: input.scopeMinWords,
      scopeMaxWords: input.scopeMaxWords,
      validFrom: input.validFrom,
      validTo: input.validTo,
      ...(copiedFromId ? { copiedFromId } : {}),
    });

    await recordAuditEvent(
      {
        entityType: auditEntityTypes.module,
        entityId: created.id,
        action: auditActions.adminContent.moduleCreated,
        actorId: input.actorId,
        metadata: {
          moduleId: created.id,
          title: created.title,
          certificationLevel: created.certificationLevel ?? null,
          validFrom: created.validFrom?.toISOString() ?? null,
          validTo: created.validTo?.toISOString() ?? null,
          ...(copiedFromId ? { copiedFromId } : {}),
        },
      },
      client,
    );

    // #787 slice 4a: creator becomes sole initial owner. #963: ContentOwner er den ENESTE generasjonen
    // nå — `Module.createdById` skrives ikke lenger (kolonnen står til neste contract-migrasjon). To
    // steder som svarte på «hvem eier», der bare det ene ble lest, fikk leseren til å tro det andre
    // betydde noe. Idempotent + audited.
    // #796: created in the same transaction as the module so createModule is fully atomic.
    if (input.actorId) {
      await addContentOwner(
        { contentType: "MODULE", contentId: created.id, ownerUserId: input.actorId, actorUserId: input.actorId },
        client,
      );
    }

    return created;
  };

  return tx ? run(tx) : runContentWrite(run);
}

/**
 * #981: the base an object patch merges onto.
 *
 * A stored OBJECT names exactly the locales it has, so it is a coherent base: the patch changes
 * the locales it names and the rest survive.
 *
 * A stored PLAIN STRING is "one language, and the data does not say which" (#892, DECISIONS.md
 * «Ren streng betyr ett språk, ikke oversatt ennå»). There is nothing coherent to merge onto —
 * putting it in a locale slot is a guess, and a guess written into the data is indistinguishable
 * from a real translation forever after. So it contributes nothing to the base and the patch
 * stands alone. This is the rule `mergeLocalized` in `moduleVersionComposer` already applies to
 * `description` and `certificationLevel`; the title now agrees with its own siblings.
 *
 * This function used to fan the plain string out into `en-GB`, `nb` AND `nn`. `PATCH {nn}` onto an
 * untranslated title then produced three filled locales, `missingLocalesFor` reported nothing
 * missing, the publish gate let the module through, and an en-GB participant was served a
 * Norwegian title the system believed was translated. The fan-out was removed from the patch side
 * in #892 (see the note on `updateModuleTitle`) but survived here on the seed side.
 *
 * The one place the "which language is this?" guess is legitimate is the authoring client, where
 * the author sees the source language prefilled and can correct it before saving
 * (`LEGACY_STRING_LOCALE` in `localized-value.js`). The backend must not make it silently.
 */
function localizedTitleMergeBase(title: string | null | undefined): LocalizedTextObject {
  const parsed = localizedTextCodec.parse(title);
  return parsed && typeof parsed === "object" ? { ...parsed } : {};
}

function normalizeLocalizedTitlePatch(titlePatch: LocalizedTextObject): LocalizedTextObject {
  const normalizedEntries = Object.entries(titlePatch).filter(
    ([, value]) => typeof value === "string" && value.trim().length > 0,
  );
  return Object.fromEntries(normalizedEntries) as LocalizedTextObject;
}

function resolveNextModuleTitle(storedTitle: string, titlePatch: LocalizedText, replace = false): string {
  // A plain-string patch replaces outright: it says "the whole title is this, in one language".
  if (typeof titlePatch === "string") {
    return localizedTextCodec.serialize(titlePatch);
  }
  // #1177 skive 4 (spørsmål 5): redigereren sender hele kartet med `replaceText`. Et språk som ikke ble oversatt, står da tomt i
  // stedet for å beholde den gamle oversettelsen. Et kart der alle språk er tomme, tømmer ikke tittelen.
  if (replace) {
    const whole = normalizeLocalizedTitlePatch(titlePatch);
    return Object.keys(whole).length > 0 ? localizedTextCodec.serialize(whole) : storedTitle;
  }

  const merged = {
    ...localizedTitleMergeBase(storedTitle),
    ...normalizeLocalizedTitlePatch(titlePatch),
  };

  // A patch whose every entry was blank must not blank the title. `serialize({})` stores the
  // literal "{}", which parses back as that same two-character string and is what every locale
  // would then display. Nothing to change means leave the stored value alone.
  return Object.keys(merged).length > 0 ? localizedTextCodec.serialize(merged) : storedTitle;
}

/**
 * #892: a plain-string patch means the author typed ONE title in ONE language. It is stored as a
 * plain string — exactly what `updateSectionTitle` does — and never fanned out into a copy per
 * locale.
 *
 * The old behaviour wrote the same text into `en-GB`, `nb` AND `nn`. Three things went wrong:
 * every title then looked translated, the participant was served the author's language under
 * every locale with no signal, and the "this still needs translating" state became undetectable —
 * a filled `nn` could no longer be distinguished from a deliberate one.
 *
 * Stored as a plain string the display is unchanged (`localizeContentText` falls back to it for
 * every locale), but the data is honest and a translation-status check becomes possible (#894).
 * A localized OBJECT patch still merges onto the existing map, so translating one language never
 * disturbs the others.
 *
 * #981: it merges onto the existing MAP — never onto an existing plain string, which carries no
 * locale to merge with. See `localizedTitleMergeBase`.
 */
/** #1177 skive 3 (prinsipp 6): det fanen eller lista så. Er modulen lagret siden, avvises skrivingen (409 `module_changed`). */
export type ModuleRevisionCheck = {
  /** Nummeret på den nyeste versjonen (`latestVersionNo` i lista, den nyeste i redigererens bundel); 0 når ingen finnes. */
  expectedVersionNo: number;
  /** Arbeidstittelen slik tjeneren sendte den (rå tekst). Fanger en omdøping som ikke laget en ny versjon. */
  expectedTitle?: string;
};

/**
 * #1177 skive 3: leses inne i innholdslåsen. Uten `revision` (en fane fra før utrullingen) lagres det som før, uten sjekk, i én
 * utrulling, som #1163 valgte: en 409 ville tatt lagringen fra den.
 */
export async function assertModuleRevision(tx: ContentWriteTx, moduleId: string, revision: ModuleRevisionCheck | undefined) {
  if (!revision) return;
  const current = await createAdminContentRepository(tx).findModuleTitle(moduleId);
  if (!current) throw new NotFoundError("Module", "module_not_found", "Module not found.");
  const newest = await tx.moduleVersion.findFirst({ where: { moduleId }, orderBy: { versionNo: "desc" }, select: { versionNo: true } });
  const versionChanged = (newest?.versionNo ?? 0) !== revision.expectedVersionNo;
  const titleChanged = revision.expectedTitle !== undefined && revision.expectedTitle !== current.title;
  if (versionChanged || titleChanged) {
    throw new ConflictError(
      "module_changed",
      "The module was saved somewhere else after you opened it. Nothing was saved; copy your text and reload the module.",
      { moduleId, expectedVersionNo: revision.expectedVersionNo, currentVersionNo: newest?.versionNo ?? 0, titleChanged },
    );
  }
}

export async function updateModuleTitle(
  moduleId: string,
  titlePatch: LocalizedText,
  actorId: string,
  // #906: when the caller is already composing a version, the rename has to land in the SAME
  // transaction — otherwise a failed version leaves the module renamed and nothing else changed.
  existingTx?: ContentWriteTx,
  /**
   * #1177 skive 3: `asDraft` — «Døp om» og «Oversett titlene som mangler» i lista. Navnet skrives i UTKASTET: i den nyeste versjonen
   * når den er upublisert, ellers i en ny upublisert kopi av den nyeste (samme rubrikk, prompt og spørsmålssett, som
   * gjenopprettingen). Det publiserte er urørt til noen publiserer. Lagringen (`composeModuleVersion`) lager selv versjonen med
   * navnet, og sender ikke `asDraft`. `revision`: konfliktsjekken.
   */
  options: { asDraft?: boolean; revision?: ModuleRevisionCheck; replace?: boolean } = {},
) {
  // #934 skive 4a: den lagrede tittelen leses etter innholdslåsen — en sammenslåing med en tittel fra før en
  // samtidig endring ville skrevet over den.
  const applyIn = async (tx: ContentWriteTx) => {
    const existingModule = await createAdminContentRepository(tx).findModuleTitle(moduleId);
    if (!existingModule) {
      throw new NotFoundError("Module", "module_not_found", "Module not found.");
    }
    // #1151: en arkivert modul får ikke nytt navn (også omdøping i lista og lagringen i modulsida).
    await assertNotArchived(tx, { type: "MODULE", id: moduleId });
    await assertModuleRevision(tx, moduleId, options.revision);
    const title = resolveNextModuleTitle(existingModule.title, titlePatch, options.replace === true);
    const repo = createAdminContentWriter(tx);
    const updated = await repo.updateModuleTitle(moduleId, title);
    const draft = options.asDraft ? await writeTitleIntoDraft(tx, moduleId, title) : null;
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.module,
        entityId: moduleId,
        action: auditActions.adminContent.moduleTitleUpdated,
        actorId,
        metadata: { moduleId, title, ...(draft ? { draft } : {}) },
      },
      tx,
    );
    return { ...updated, draft };
  };
  return existingTx ? applyIn(existingTx) : runContentWrite(applyIn);
}

/**
 * #1177 skive 3: navnet i utkastet. «Utkastet» er en versjon med `publishedAt IS NULL`: en versjon som har vært publisert, kan ha
 * innleveringer og beståtte og endres aldri. Svaret: `"updated"` (utkastet som lå der, fikk navnet), `"created"` (en ny upublisert
 * kopi av den nyeste), eller `null` når modulen ingen versjoner har (bare arbeidstittelen finnes).
 */
async function writeTitleIntoDraft(tx: ContentWriteTx, moduleId: string, title: string): Promise<"updated" | "created" | null> {
  const reader = createAdminContentRepository(tx);
  const newest = await tx.moduleVersion.findFirst({ where: { moduleId }, orderBy: { versionNo: "desc" }, select: { id: true, publishedAt: true, title: true } });
  if (!newest) return null;
  const writer = createAdminContentWriter(tx);
  // Et utkast gammel kode laget (`title = NULL`) leste beskrivelsen fra modulen: den følger med, så utkastet ikke mister den.
  const legacyDescription = newest.title === null ? (await requireModuleText(reader, moduleId)).description : undefined;
  if (newest.publishedAt === null && (await writer.updateDraftModuleVersionTitle(newest.id, title, legacyDescription)) === 1) return "updated";
  const source = await reader.findActiveModuleVersionForClone(newest.id);
  if (!source) throw new NotFoundError("ModuleVersion", "module_version_not_found", "Module version not found.");
  const sourceText = moduleVersionText(source, await requireModuleText(reader, moduleId));
  await writer.createModuleVersion({
    moduleId,
    versionNo: await getNextVersionNo("module", moduleId, reader),
    title,
    description: sourceText.description,
    assessmentMode: source.assessmentMode,
    taskText: source.taskText,
    assessorExpectedContent: source.assessorExpectedContent ?? undefined,
    modelAnswer: source.modelAnswer ?? undefined,
    candidateTaskConstraints: source.candidateTaskConstraints ?? undefined,
    assessmentBlueprint: source.assessmentBlueprint ?? undefined,
    rubricVersionId: source.rubricVersionId,
    promptTemplateVersionId: source.promptTemplateVersionId,
    mcqSetVersionId: source.mcqSetVersionId,
    submissionSchemaJson: source.submissionSchemaJson ?? undefined,
    assessmentPolicyJson: source.assessmentPolicyJson ?? undefined,
  });
  return "created";
}

// v1.2.11: bulk-purge alle uplubliserte moduler (activeVersionId=null) som ikke er i kurs
// og ikke har submissions. Brukt av "Rydd stage"-knappen i modul-bibliotek-toolbaren —
// kun ADMINISTRATOR. Hver modul slettes i egen transaksjon så én delvis feil ikke ruller
// tilbake hele batchen.
export type PurgeCandidate = {
  id: string;
  title: string;
  updatedAt: Date;
  submissions: number;
  courseModules: number;
  /** #1152: kursene som har modulen i et lagret utkast. Over null: modulen hoppes over. */
  courseDrafts: number;
  versions: number;
  reasonSkipped: string | null;
};

export type PurgeResult = {
  deleted: Array<{ id: string; title: string }>;
  skipped: Array<{ id: string; title: string; reason: string }>;
  failed: Array<{ id: string; title: string; message: string }>;
};

export async function listUnpublishedPurgeCandidates(): Promise<PurgeCandidate[]> {
  const candidates = await adminContentRepository.listPurgeCandidates();
  // #1152: et lagret utkast til et kurs teller som bruk, som ved «Slett». En ny modul som bare står i et utkast, er under arbeid.
  const drafts = (await findCourseDraftUsesForDelete({ moduleIds: candidates.map((m) => m.id), sectionIds: [] })).modules;
  return candidates.map((m) => {
    const reasons: string[] = [];
    if (m._count.submissions > 0) reasons.push(`${m._count.submissions} submissions`);
    // #1149: ryddingen SLETTER, så alle kurs teller her, også arkiverte (`listPurgeCandidates`).
    if (m._count.courseItems > 0) reasons.push(`in ${m._count.courseItems} course(s)`);
    if (m._count.certificationStatuses > 0) reasons.push(`${m._count.certificationStatuses} certification statuses`);
    const inDrafts = drafts.get(m.id) ?? [];
    if (inDrafts.length > 0) reasons.push(`in the saved draft of ${inDrafts.length} course(s): ${inDrafts.map((use) => use.title).join(", ")}`);
    return {
      id: m.id,
      title: m.title,
      updatedAt: m.updatedAt,
      submissions: m._count.submissions,
      courseModules: m._count.courseItems,
      courseDrafts: inDrafts.length,
      versions: m._count.versions,
      reasonSkipped: reasons.length > 0 ? reasons.join("; ") : null,
    };
  });
}

/**
 * #1152 (QA-porten 4a): `shownModuleIds` er modulene forhåndsvisningen viste som «slettes». Bare de slettes, og bare hvis de
 * fortsatt er kandidater (sjekket på nytt under låsen, `purgeUnpublishedModule`). En kandidat som ikke ble vist (laget mens dialogen
 * sto åpen), står og rapporteres som hoppet over. Før ble lista laget på nytt her, og alt i den ble slettet.
 */
export async function purgeUnpublishedModules(actorId: string, shownModuleIds: readonly string[]): Promise<PurgeResult> {
  const shown = new Set(shownModuleIds);
  const candidates = await listUnpublishedPurgeCandidates();
  const result: PurgeResult = { deleted: [], skipped: [], failed: [] };

  for (const candidate of candidates) {
    if (!shown.has(candidate.id)) {
      result.skipped.push({ id: candidate.id, title: candidate.title, reason: "not in the list that was confirmed" });
      continue;
    }
    if (candidate.reasonSkipped) {
      result.skipped.push({ id: candidate.id, title: candidate.title, reason: candidate.reasonSkipped });
      continue;
    }
    try {
      const purged = await purgeUnpublishedModule(candidate, actorId);
      if (!purged) {
        result.skipped.push({ id: candidate.id, title: candidate.title, reason: "changed since the list was made" });
        continue;
      }
      result.deleted.push({ id: candidate.id, title: candidate.title });
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown_error";
      result.failed.push({ id: candidate.id, title: candidate.title, message });
    }
  }

  return result;
}

/**
 * Én modul fra masseryddingen, i egen transaksjon under innholdslåsen. `false` når modulen ikke lenger skal ryddes. Egen funksjon
 * så testene kan rydde én bestemt modul: `purgeUnpublishedModules` tar alle upubliserte moduler i databasen.
 */
export async function purgeUnpublishedModule(candidate: { id: string; title: string }, actorId: string): Promise<boolean> {
  return runContentWrite(async (tx) => {
    // #934 skive 4a: kandidatlista ble laget før innholdslåsen. Etter den sjekkes det på nytt at modulen
    // fortsatt er upublisert, ikke arkivert, ikke i noe kurs og uten innleveringer eller beståtte. Har noe
    // endret seg, står modulen. #1149: «ikke i noe kurs» teller også arkiverte kurs — dette er en sletting,
    // og `CourseItem` → modul er `onDelete: Restrict`.
    const fresh = await tx.module.findUnique({
      where: { id: candidate.id },
      select: { activeVersionId: true, archivedAt: true, _count: { select: { submissions: true, courseItems: true, certificationStatuses: true } } },
    });
    if (!fresh || fresh.activeVersionId || fresh.archivedAt || fresh._count.submissions > 0 || fresh._count.courseItems > 0 || fresh._count.certificationStatuses > 0) {
      return false;
    }
    // #1152: et lagret utkast som nevner modulen, holder den igjen (samme regel som forhåndsvisningen).
    const drafts = (await findCourseDraftUsesForDelete({ moduleIds: [candidate.id], sectionIds: [] }, tx)).modules.get(candidate.id) ?? [];
    if (drafts.length > 0) return false;
    // FKs på Module-relasjoner er Restrict, så vi må slette barn først i riktig
    // rekkefølge: moduleVersions har FK til rubric/prompt/mcq-set-versions, så slett
    // moduleVersions først; deretter mcqQuestions (FK til mcqSetVersion + module);
    // deretter rubric/prompt/mcq-set-versions; til slutt selve modulen.
    await tx.moduleVersion.deleteMany({ where: { moduleId: candidate.id } });
    await tx.mCQQuestion.deleteMany({ where: { moduleId: candidate.id } });
    await tx.mCQSetVersion.deleteMany({ where: { moduleId: candidate.id } });
    await tx.rubricVersion.deleteMany({ where: { moduleId: candidate.id } });
    await tx.promptTemplateVersion.deleteMany({ where: { moduleId: candidate.id } });
    await tx.module.delete({ where: { id: candidate.id } });
    // #1152: eierradene går med modulen.
    await deleteContentOwnersOf(tx, "MODULE", [candidate.id]);
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.module,
        entityId: candidate.id,
        action: auditActions.adminContent.moduleDeleted,
        actorId,
        metadata: { moduleId: candidate.id, title: candidate.title, purged: true, source: "bulk_purge_unpublished" },
      },
      tx,
    );
    return true;
  });
}

/**
 * «Slett» for en modul. #1152: en arkivert modul uten deltakerhistorikk slettes med versjonene sine (skriverens `deleteModule`)
 * og eierradene. `actorId` er valgfri: jobben som sletter etter fristen (#1152 4c) har ingen person bak seg, og
 * `AuditEvent.actorId` peker på en bruker.
 */
export async function deleteModule(moduleId: string, actorId?: string) {
  // #934 skive 4a: alt etter innholdslåsen, i samme transaksjon som slettingen — også «ligger ikke i noe kurs»,
  // som ruta sjekket alene før. Sjekket før låsen, kunne modulen bli lagt inn i et kurs mellom sjekken og slettingen.
  const result = await runContentWrite((tx) => deleteModuleInTx(tx, moduleId, { actorId }));
  if (!result.deleted) throw new NotFoundError("Module", "module_not_found", "Module not found.");
  return result.module;
}

/**
 * #1152 skive 4a-2: «Slett» for en modul i kallerens transaksjon (som holder innholdslåsen): les på nytt, vurder, slett. Knappen
 * (`deleteModule`) og kaskaden (courseCascadeDeleteService.ts) går hit. Finnes modulen ikke lenger: `not_found`, ingen feil
 * (se `DeleteInTxResult`, courseCommands.ts). `source` står i revisjonshendelsen (kaskaden: `course_cascade_delete`).
 */
export async function deleteModuleInTx(
  tx: ContentWriteTx,
  moduleId: string,
  options: { actorId?: string; source?: string } = {},
): Promise<{ deleted: true; module: { id: string; title: string } } | { deleted: false; reason: "not_found" }> {
  const actorId = options.actorId;
  // #1152 skive 4b: «kan modulen slettes?» er den samme utregningen som lista over arkiverte viser (`checkModuleDelete`).
  const check = await checkModuleDelete(moduleId, tx);
  if (check.status === "not_found") return { deleted: false, reason: "not_found" };
  if (check.status === "blocked") throw check.error;

  const repo = createAdminContentWriter(tx);
  const deleted = await repo.deleteModule(moduleId);
  await deleteContentOwnersOf(tx, "MODULE", [moduleId]);
  await recordAuditEvent(
    {
      entityType: auditEntityTypes.module,
      entityId: moduleId,
      action: auditActions.adminContent.moduleDeleted,
      actorId,
      metadata: {
        moduleId,
        title: deleted.title,
        // #1152 4c: når den ble arkivert, så hendelsen sier hvilken frist som slettet den.
        archivedAt: check.archivedAt.toISOString(),
        ...(options.source ? { source: options.source } : {}),
      },
    },
    tx,
  );
  return { deleted: true, module: deleted };
}

type ModuleDeleteSummary = NonNullable<Awaited<ReturnType<ReturnType<typeof createAdminContentRepository>["findModuleDeleteSummary"]>>>;

/**
 * #1152 skive 4b: «kan modulen slettes?». REGLENE bor her, én gang; dataene leses av `checkModuleDelete` (én modul, «Slett», på
 * transaksjonen som holder innholdslåsen) eller `checkModuleDeletes` (mange, lista over arkiverte, uten lås). Vaktene i rekkefølge
 * (doc/DECISIONS.md, «Slettingen av moduler»): arkivert → ligger i et kurs → innleveringer → sertifiseringer → utkast. Den første som
 * slår til, er svaret. `coursesDeletedFirst`: bare lista sender det (se `withoutCoursesDeletedFirst`, contentLifecycle.ts).
 */
function moduleDeleteRules(
  moduleId: string,
  module: ModuleDeleteSummary | null,
  courses: CourseUse[],
  draftBlock: AppError | null,
  coursesDeletedFirst?: ReadonlySet<string>,
): DeleteCheck {
  if (!module) return { status: "not_found" };
  // #1151 (G4): bare en arkivert modul kan slettes. Før sto regelen bare i klienten. (Masseryddingen av upubliserte
  // moduler, `purgeUnpublishedModules`, er motsatt regel og går ikke hit.)
  if (!module.archivedAt) return { status: "blocked", error: deleteRequiresArchivedError({ type: "MODULE", id: moduleId }) };
  // G2, sletting: ALLE kurs teller, også arkiverte (#1149). Uten arkiverte kurs er svaret det ruta har gitt
  // siden #705 (`module_in_use`, 409, antall kurs); med et arkivert kurs er det `content_in_archived_course`.
  const inCourses = courseDeleteHold("Modulen", courses, coursesDeletedFirst);
  if (inCourses) return { status: "blocked", error: inCourses.error, heldBy: inCourses.courses };
  // #1152: deltakerhistorikk holder modulen igjen for alltid. Innleveringer og sertifiseringer peker på modulen med
  // `onDelete: Restrict`, så databasen ville nektet uansett; vakta gir svaret en kode og et tall.
  // #938: en modul i et utstedt kursbevis er beskyttet her: beviset krever at deltakeren besto modulen, så det finnes
  // innleveringer og en sertifisering. Derfor ingen egen `assertModuleNotInIssuedCertificate` (den kunne aldri fyre, #960).
  // Seksjoner har ingen tilsvarende avhengighet, så der er vakta reell (`assertSectionNotInIssuedCertificate`).
  if (module._count.submissions > 0) {
    return {
      status: "blocked",
      error: new DomainRuleError(
        "module_has_submissions",
        `Module cannot be deleted: participants have submitted to it (${module._count.submissions}). It stays archived, and the results are kept.`,
        { count: module._count.submissions },
      ),
    };
  }
  if (module._count.certificationStatuses > 0) {
    return {
      status: "blocked",
      error: new DomainRuleError(
        "module_has_certification",
        `Module cannot be deleted: participants hold a certification on it (${module._count.certificationStatuses}). It stays archived, and the certifications are kept.`,
        { count: module._count.certificationStatuses },
      ),
    };
  }
  // #1152: et lagret utkast til et annet kurs teller som bruk, som ved arkivering.
  if (draftBlock) return { status: "blocked", error: draftBlock };
  return { status: "deletable", archivedAt: module.archivedAt };
}

/** «Kan modulen slettes?» for én modul: «Slett» (`deleteModuleInTx`) spør her, på transaksjonen som holder innholdslåsen. */
export async function checkModuleDelete(moduleId: string, reader: LifecycleReader = prisma): Promise<DeleteCheck> {
  const [module, courses, drafts] = await Promise.all([
    createAdminContentRepository(reader).findModuleDeleteSummary(moduleId),
    findAllCoursesContainingModule(moduleId, reader),
    findCourseDraftDeleteBlocks({ moduleIds: [moduleId], sectionIds: [] }, reader),
  ]);
  return moduleDeleteRules(moduleId, module, courses, drafts.modules.get(moduleId) ?? null);
}

/**
 * «Kan modulen slettes?» for mange moduler: lista over arkiverte (archivedRetention.ts). Samme regler som «Slett»
 * (`moduleDeleteRules`); modulene, kursene og utkastene leses i én omgang.
 */
export async function checkModuleDeletes(
  moduleIds: readonly string[],
  reader: LifecycleReader = prisma,
  options: { coursesDeletedFirst?: ReadonlyMap<string, ReadonlySet<string>> } = {},
): Promise<Map<string, DeleteCheck>> {
  const ids = [...new Set(moduleIds)];
  const result = new Map<string, DeleteCheck>();
  if (ids.length === 0) return result;
  const [modules, courses, drafts] = await Promise.all([
    createAdminContentRepository(reader).findModuleDeleteSummaries(ids),
    findAllCoursesContainingItems({ moduleIds: ids, sectionIds: [] }, reader),
    findCourseDraftDeleteBlocks({ moduleIds: ids, sectionIds: [] }, reader),
  ]);
  const byId = new Map(modules.map((module) => [module.id, module]));
  for (const id of ids) {
    result.set(id, moduleDeleteRules(id, byId.get(id) ?? null, courses.modules.get(id) ?? [], drafts.modules.get(id) ?? null, options.coursesDeletedFirst?.get(id)));
  }
  return result;
}

async function getNextVersionNo(
  model: "rubric" | "prompt" | "mcq" | "module",
  moduleId: string,
  repo: AdminContentReader = adminContentRepository,
) {
  if (model === "rubric") {
    const latest = await repo.findLatestRubricVersion(moduleId);
    return (latest?.versionNo ?? 0) + 1;
  }

  if (model === "prompt") {
    const latest = await repo.findLatestPromptTemplateVersion(moduleId);
    return (latest?.versionNo ?? 0) + 1;
  }

  if (model === "mcq") {
    const latest = await repo.findLatestMcqSetVersion(moduleId);
    return (latest?.versionNo ?? 0) + 1;
  }

  const latest = await repo.findLatestModuleVersion(moduleId);
  // #1179: et nummer «Forkast utkast» har slettet, brukes aldri på nytt.
  const discardedUpTo = await repo.findModuleDiscardedUpTo(moduleId);
  return Math.max(latest?.versionNo ?? 0, discardedUpTo ?? 0) + 1;
}

/**
 * #1179 (doc/design/PLAN_1179_FORKAST_UTKAST.md; produkteier 29.11.2026): «Forkast utkast». Sletter de upubliserte versjonene over den
 * publiserte, og setter arbeidstittelen og -beskrivelsen tilbake til den publiserte versjonens. Deltakerne merker ingenting.
 *
 * Fanen skal ha sett det den forkaster (`revision` er påkrevd: 409 `module_changed`). Avvist: arkivert (#1151), ingen publisert
 * versjon (`module_not_published`: bruk «Gjenopprett vN», arkiver eller slett), ingenting å forkaste eller en innlevering på en av
 * versjonene (409). Kriteriene bare utkastet brukte, beholdes, men merkes som ikke aktive (spørsmål 1). Kursene får ingen ny versjon.
 */
export async function discardModuleDraft(input: { moduleId: string; actorId: string; revision: ModuleRevisionCheck }) {
  return runContentWrite(async (tx) => {
    const reader = createAdminContentRepository(tx);
    await ensureModuleExists(input.moduleId, reader);
    await assertNotArchived(tx, { type: "MODULE", id: input.moduleId });
    await assertModuleRevision(tx, input.moduleId, input.revision);
    const module = await reader.findModuleForDraftDiscard(input.moduleId);
    if (!module) throw new NotFoundError("Module", "module_not_found", "Module not found.");
    if (!module.activeVersion) {
      throw new DomainRuleError("module_not_published", "The module has no published version to go back to. Restore a version, archive or delete it instead.");
    }
    const draft = discardableDraft(module.activeVersion, module.versions, module.archivedAt !== null);
    const withSubmissions = draft
      ? await tx.submission.count({ where: { moduleVersionId: { in: draft.versionIds } } })
      : 0;
    if (!draft || withSubmissions > 0) {
      throw new ConflictError(
        "module_changed",
        "There is no unpublished draft to discard, or it has changed. Nothing was discarded; reload the module.",
        { moduleId: input.moduleId },
      );
    }
    const discardedIds = new Set(draft.versionIds);
    const keptRubrics = new Set(module.versions.filter((version) => !discardedIds.has(version.id)).map((version) => version.rubricVersionId).filter(Boolean));
    const inactiveRubricIds = [...new Set(module.versions
      .filter((version) => discardedIds.has(version.id))
      .map((version) => version.rubricVersionId)
      .filter((id): id is string => typeof id === "string" && !keptRubrics.has(id)))];
    const upToVersionNo = Math.max(module.discardedUpToVersionNo ?? 0, ...draft.versionNos);
    const writer = createAdminContentWriter(tx);
    await writer.discardModuleDraftVersions(input.moduleId, { versionIds: draft.versionIds, upToVersionNo, inactiveRubricIds });
    // Arbeidstittelen og -beskrivelsen blir den publiserte versjonens.
    const text = moduleVersionText(module.activeVersion, module);
    await writer.updateModuleTitle(input.moduleId, text.title);
    await writer.updateModuleDetails(input.moduleId, { description: text.description });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.module,
        entityId: input.moduleId,
        action: auditActions.adminContent.moduleDraftDiscarded,
        actorId: input.actorId,
        metadata: { moduleId: input.moduleId, discardedVersionNos: draft.versionNos, keptVersionNo: draft.keepsVersionNo },
      },
      tx,
    );
    return { moduleId: input.moduleId, discardedVersionNos: draft.versionNos, keptVersionNo: draft.keepsVersionNo };
  });
}

// #1151: kriterier, ledetekst og flervalgssett skrives under innholdslåsen, som resten av modulen. Før gikk de i en egen
// transaksjon uten låsen, og en sjekk av `archivedAt` kunne ikke gjøres trygt. Oppslagene (finnes modulen, neste nummer) står
// etter låsen, i samme transaksjon som skrivingen.
async function prepareComponentWrite(client: ContentWriteTx, moduleId: string, model: "rubric" | "prompt" | "mcq") {
  // #796: reads run on the tx client when composing an import, so they see the just-created module.
  const reader = createAdminContentRepository(client);
  await ensureModuleExists(moduleId, reader);
  await assertNotArchived(client, { type: "MODULE", id: moduleId });
  return getNextVersionNo(model, moduleId, reader);
}

export async function createRubricVersion(input: CreateRubricVersionInput, tx?: ContentWriteTx) {
  const run = async (client: ContentWriteTx) =>
    createAdminContentWriter(client).createRubricVersion({
      moduleId: input.moduleId,
      versionNo: await prepareComponentWrite(client, input.moduleId, "rubric"),
      criteriaJson: JSON.stringify(input.criteria),
      scalingRuleJson: JSON.stringify(input.scalingRule),
      active: input.active,
    });
  return tx ? run(tx) : runContentWrite(run);
}

// Generic default rubric used as fallback when LLM-based generation fails or is not yet
// available. Matches the historical shape produced by shell.js — keep in sync if behaviour
// changes (#378 / #447). 5 criteria, equal weight, weighted-sum scaling, max_total 20.
const GENERIC_RUBRIC_CRITERIA: Record<string, unknown> = {
  task_comprehension: { weight: 0.2 },
  quality_and_depth: { weight: 0.2 },
  evidence_and_examples: { weight: 0.2 },
  reasoning_and_reflection: { weight: 0.2 },
  clarity_and_structure: { weight: 0.2 },
};
const GENERIC_RUBRIC_SCALING_RULE: Record<string, unknown> = {
  practical_weight: 70,
  max_total: 20,
};

// Translates the LLM-produced ModuleRubric (array of criteria) into the storage shape
// (record keyed by id, weights derived from maxScore). Lives on the backend so shell and
// Avansert produce identical storage shapes (#447). Was previously shell-only.
function moduleRubricToStoragePayload(
  generated: ModuleRubric,
  texts: Map<string, LocalizedCriterionTexts>,
  blueprintHash: string | null = null,
): {
  criteria: Record<string, unknown>;
  scalingRule: Record<string, unknown>;
} {
  const criteria = generated.criteria ?? [];
  const totalMax = criteria.reduce((sum, c) => sum + (Number(c?.maxScore) || 0), 0) || 1;
  const criteriaRecord: Record<string, unknown> = Object.fromEntries(
    criteria.map((c) => [
      String(c.id ?? "criterion"),
      {
        label: texts.get(String(c.id ?? "criterion"))?.label ?? "",
        description: texts.get(String(c.id ?? "criterion"))?.description ?? "",
        maxScore: Number(c.maxScore) || 0,
        weight: Number(((Number(c.maxScore) || 0) / totalMax).toFixed(2)),
        candidateVisible: Boolean(c.candidateVisible),
      },
    ]),
  );
  return {
    criteria: criteriaRecord,
    scalingRule: {
      practical_weight: 70,
      max_total: totalMax,
      generated_from_task: Boolean(generated.generatedFromTask),
      assessor_notes: String(generated.assessorNotes ?? ""),
      // B3 (#450): record which blueprint produced these criteria, so we can detect
      // drift later when the blueprint changes. Null when no blueprint was used.
      ...(blueprintHash ? { generated_from_blueprint_hash: blueprintHash } : {}),
    },
  };
}

type LocalizedCriterionTexts = { label: Record<string, string>; description: Record<string, string> };

/**
 * #1217: de genererte kriteriene på alle språkene. Før ble de lagret uten å si hvilket språk de er skrevet på, og lest som bokmål.
 * Feiler oversettingen til et språk, står språket tomt. Da stopper publiseringen, og «Fyll inn det som mangler» prøver på nytt.
 */
async function localizeGeneratedCriteria(generated: ModuleRubric, sourceLocale: GenerationLocale): Promise<Map<string, LocalizedCriterionTexts>> {
  const source = (generated.criteria ?? []).map((c) => ({
    id: String(c.id ?? "criterion"),
    ...(c.label?.trim() ? { label: c.label } : {}),
    ...(c.description?.trim() ? { description: c.description } : {}),
  }));
  const texts = new Map<string, LocalizedCriterionTexts>(source.map((c) => [c.id, {
    label: c.label ? { [sourceLocale]: c.label } : {},
    description: c.description ? { [sourceLocale]: c.description } : {},
  }]));
  const translatable = source.filter((c) => c.label || c.description);
  if (translatable.length === 0) return texts;
  await Promise.all(GENERATION_LOCALES.filter((locale) => locale !== sourceLocale).map(async (targetLocale) => {
    try {
      const { criteria } = await localizeRubricCriteria({ criteria: translatable, sourceLocale, targetLocale });
      for (const c of criteria) {
        const text = texts.get(c.id);
        if (text && c.label) text.label[targetLocale] = c.label;
        if (text && c.description) text.description[targetLocale] = c.description;
      }
    } catch (err) {
      console.warn(`[#1217] Criteria were not translated to ${targetLocale}. ${err instanceof Error ? err.message : String(err)}`);
    }
  }));
  return texts;
}

export type EnsureRubricVersionInput = {
  moduleId: string;
  taskText: string;
  assessorExpectedContent: string;
  candidateTaskConstraints?: string;
  certificationLevel: CertificationLevel;
  locale: GenerationLocale;
  blueprint?: AssessmentBlueprint;
  // B3 (#450): when true, skip the "existing rubric" short-circuit and always generate +
  // persist a new RubricVersion. Used by the drift-banner "Regenerer fra ny plan" action.
  force?: boolean;
};

export type EnsureRubricVersionResult = {
  rubricVersion: {
    id: string;
    moduleId: string;
    versionNo: number;
    active: boolean;
    createdAt: Date;
  };
  autoGenerated: boolean;
  reused: boolean;
  /** #1122: kriteriene som nettopp ble lagret — ikke satt når en eksisterende rubrikk ble gjenbrukt. */
  criteria?: Record<string, unknown>;
};

// Idempotent: returns the module's latest RubricVersion if one exists, otherwise generates a
// task-specific rubric via LLM (falling back to generic defaults on failure) and persists
// it as a new RubricVersion. Centralises the "auto-rubric when missing" logic that previously
// lived only in shell-side JS (#447), so Avansert-save and any future save path get the same
// behaviour as shell-save.
export async function ensureRubricVersion(
  input: EnsureRubricVersionInput,
): Promise<EnsureRubricVersionResult> {
  await ensureModuleExists(input.moduleId);
  // #1151: forhåndssjekk før det betalte kallet til språkmodellen. Sjekken som gjelder, står i `createRubricVersion`, etter låsen.
  await assertNotArchivedBeforeLock({ type: "MODULE", id: input.moduleId });

  if (!input.force) {
    const existing = await adminContentRepository.findActiveRubricVersionForModule(input.moduleId);
    if (existing) {
      return {
        rubricVersion: {
          id: existing.id,
          moduleId: existing.moduleId,
          versionNo: existing.versionNo,
          active: existing.active,
          createdAt: existing.createdAt,
        },
        autoGenerated: false,
        reused: true,
      };
    }
  }

  let generated: ModuleRubric | null = null;
  try {
    generated = await generateModuleRubric({
      taskText: input.taskText,
      assessorExpectedContent: input.assessorExpectedContent,
      candidateTaskConstraints: input.candidateTaskConstraints,
      certificationLevel: input.certificationLevel,
      locale: input.locale,
      blueprint: input.blueprint,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(
      `[#447] ensureRubricVersion: LLM generation failed for module ${input.moduleId}, falling back to generic defaults. ${message}`,
    );
  }

  const blueprintHash = hashBlueprint(input.blueprint);
  const payload = generated
    ? moduleRubricToStoragePayload(generated, await localizeGeneratedCriteria(generated, input.locale), blueprintHash)
    : {
      criteria: GENERIC_RUBRIC_CRITERIA,
      scalingRule: blueprintHash
        ? { ...GENERIC_RUBRIC_SCALING_RULE, generated_from_blueprint_hash: blueprintHash }
        : GENERIC_RUBRIC_SCALING_RULE,
    };

  const rubricVersion = await createRubricVersion({
    moduleId: input.moduleId,
    criteria: payload.criteria,
    scalingRule: payload.scalingRule,
    active: true,
  });

  return {
    rubricVersion,
    autoGenerated: Boolean(generated),
    reused: false,
    criteria: payload.criteria as Record<string, unknown>,
  };
}

// B3 (#450): "Behold kriteriene"-handling. Records that the current criteria are asserted valid for
// the current blueprint — so the drift banner hides until the blueprint changes again. Returns null
// when no rubric exists yet (caller should fall back to ensure-rubric).
//
// #915: this used to PATCH the existing RubricVersion in place (new hash, same versionNo) — the one
// exception to «component versions are immutable». Restore a module version authored under
// blueprint A after «keep» had stamped its rubric with hash B, and the restored version showed
// criteria drift it never had. Now «keep» creates a NEW rubric version: same criteria, new hash,
// next versionNo — like every other component change. The caller's next save attaches it; older
// module versions keep pointing at the rubric row they were authored with.
//
// `rubricVersionId` is the rubric the author is looking at (the selected configuration's). Without
// it, the latest rubric on the module is used — which is what the selected configuration is in
// every ordinary case.
export async function syncActiveRubricBlueprintHash(
  moduleId: string,
  blueprintHash: string | null,
  options: { rubricVersionId?: string | null } = {},
): Promise<{
  rubricVersionId: string;
  previousRubricVersionId: string;
  versionNo: number;
  previousHash: string | null;
  nextHash: string | null;
  scalingRule: Record<string, unknown>;
} | null> {
  // #1151: under innholdslåsen, med oppslagene etter den. Før skrev den nye rubrikkversjonen med den globale klienten.
  return runContentWrite(async (tx) => {
    const reader = createAdminContentRepository(tx);
    await ensureModuleExists(moduleId, reader);
    await assertNotArchived(tx, { type: "MODULE", id: moduleId });
    const existing = options.rubricVersionId
      ? await reader.findRubricVersionById(options.rubricVersionId)
      : await reader.findActiveRubricVersionForModule(moduleId);
    if (!existing || existing.moduleId !== moduleId) return null;

    let scalingRule: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(existing.scalingRuleJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        scalingRule = parsed as Record<string, unknown>;
      }
    } catch {
      scalingRule = {};
    }

    const previousHash =
      typeof scalingRule.generated_from_blueprint_hash === "string"
        ? (scalingRule.generated_from_blueprint_hash as string)
        : null;

    const nextScalingRule = { ...scalingRule };
    if (blueprintHash) {
      nextScalingRule.generated_from_blueprint_hash = blueprintHash;
    } else {
      delete nextScalingRule.generated_from_blueprint_hash;
    }

    if (previousHash === blueprintHash) {
      // Nothing to assert — the rubric already carries this hash. No new row for a no-op.
      return {
        rubricVersionId: existing.id,
        previousRubricVersionId: existing.id,
        versionNo: existing.versionNo,
        previousHash,
        nextHash: blueprintHash,
        scalingRule: nextScalingRule,
      };
    }

    const versionNo = await getNextVersionNo("rubric", moduleId, reader);
    const created = await createAdminContentWriter(tx).createRubricVersion({
      moduleId,
      versionNo,
      criteriaJson: existing.criteriaJson,
      scalingRuleJson: JSON.stringify(nextScalingRule),
      active: true,
  });

  return {
    rubricVersionId: created.id,
    previousRubricVersionId: existing.id,
    versionNo: created.versionNo,
    previousHash,
    nextHash: blueprintHash,
    scalingRule: nextScalingRule,
  };
  });
}

export async function createPromptTemplateVersion(input: CreatePromptTemplateVersionInput, tx?: ContentWriteTx) {
  const run = async (client: ContentWriteTx) =>
    createAdminContentWriter(client).createPromptTemplateVersion({
      moduleId: input.moduleId,
      versionNo: await prepareComponentWrite(client, input.moduleId, "prompt"),
      systemPrompt: input.systemPrompt,
      userPromptTemplate: input.userPromptTemplate,
      examplesJson: JSON.stringify(input.examples),
      active: input.active ?? true,
    });
  return tx ? run(tx) : runContentWrite(run);
}

export async function createMcqSetVersion(input: CreateMcqSetVersionInput, tx?: ContentWriteTx) {
  const run = async (client: ContentWriteTx) =>
    createAdminContentWriter(client).createMcqSetVersion({
      moduleId: input.moduleId,
      versionNo: await prepareComponentWrite(client, input.moduleId, "mcq"),
      title: input.title,
      active: input.active ?? true,
      questions: input.questions.map((question) => ({
        moduleId: input.moduleId,
        stem: question.stem,
        optionsJson: JSON.stringify(question.options),
        correctAnswer: question.correctAnswer,
        rationale: question.rationale,
        questionType: question.questionType ?? "single",
        answerKeyJson: question.answerKeyJson ?? null,
        active: true,
      })),
    });
  return tx ? run(tx) : runContentWrite(run);
}

async function requireModuleText(reader: ReturnType<typeof createAdminContentRepository>, moduleId: string) {
  const module = await reader.findModuleText(moduleId);
  if (!module) {
    throw new NotFoundError("Module", "module_not_found", "Module not found.");
  }
  return module;
}

export async function createModuleVersion(input: CreateModuleVersionInput, tx?: ContentWriteTx) {
  // #934 skive 4a: sjekkene og versjonsnummeret etter innholdslåsen, i samme transaksjon som skrivingen — to
  // samtidige lagringer kan ellers få samme nummer.
  return tx ? createModuleVersionLocked(input, tx) : runContentWrite((locked) => createModuleVersionLocked(input, locked));
}

async function createModuleVersionLocked(input: CreateModuleVersionInput, client: ContentWriteTx) {
  // #796: reads run on the tx client when composing an import, so they see the module + rubric/prompt/mcq
  // versions created earlier in the SAME transaction.
  const reader = createAdminContentRepository(client);
  await ensureModuleExists(input.moduleId, reader);
  // #1151: en arkivert modul får ingen ny versjon (lagring, modulimport, kursets «Oppdater»).
  await assertNotArchived(client, { type: "MODULE", id: input.moduleId });
  const versionNo = await getNextVersionNo("module", input.moduleId, reader);

  const isMcqOnly = input.assessmentMode === "MCQ_ONLY";
  const isFreetextOnly = input.assessmentMode === "FREETEXT_ONLY";

  // MCQ set is required for every mode except FREETEXT_ONLY (#578), and must belong to this module.
  if (!isFreetextOnly) {
    if (!input.mcqSetVersionId) {
      throw new Error("MCQ set version is required for this module type.");
    }
    const mcqSet = await reader.findMcqSetSummary(input.mcqSetVersionId);
    if (!mcqSet || mcqSet.moduleId !== input.moduleId) {
      throw new Error("MCQ set version is missing or belongs to another module.");
    }
  }

  // Rubric + prompt are validated for the free-text modes (FREETEXT_PLUS_MCQ + FREETEXT_ONLY),
  // not for MCQ_ONLY (#525/#578).
  if (!isMcqOnly) {
    if (!input.rubricVersionId || !input.promptTemplateVersionId) {
      throw new Error("Rubric and prompt template are required for free-text modules.");
    }
    const [rubric, promptTemplate] = await reader.findVersionDependencies({
      rubricVersionId: input.rubricVersionId,
      promptTemplateVersionId: input.promptTemplateVersionId,
      // mcqSet is validated above; "" yields a null 3rd result which we ignore here.
      mcqSetVersionId: input.mcqSetVersionId ?? "",
    });
    if (!rubric || rubric.moduleId !== input.moduleId) {
      throw new Error("Rubric version is missing or belongs to another module.");
    }
    if (!promptTemplate || promptTemplate.moduleId !== input.moduleId) {
      throw new Error("Prompt template version is missing or belongs to another module.");
    }
  }

  const text = input.text ?? (await reader.findModuleText(input.moduleId));
  if (!text) {
    throw new NotFoundError("Module", "module_not_found", "Module not found.");
  }

  return createAdminContentWriter(client).createModuleVersion({
      moduleId: input.moduleId,
      versionNo,
      title: text.title,
      description: text.description ?? null,
      assessmentMode: input.assessmentMode,
      taskText: isMcqOnly ? null : input.taskText,
      assessorExpectedContent: input.assessorExpectedContent,
      modelAnswer: isMcqOnly ? null : input.modelAnswer,
      candidateTaskConstraints: input.candidateTaskConstraints,
      assessmentBlueprint: input.assessmentBlueprint,
      rubricVersionId: isMcqOnly ? null : input.rubricVersionId,
      promptTemplateVersionId: isMcqOnly ? null : input.promptTemplateVersionId,
      mcqSetVersionId: isFreetextOnly ? null : input.mcqSetVersionId,
      submissionSchemaJson: input.submissionSchemaJson,
      assessmentPolicyJson: input.assessmentPolicyJson,
    });
}

export async function createBenchmarkExampleVersion(input: CreateBenchmarkExampleVersionInput) {
  const benchmarkConfig = getBenchmarkExamplesConfig();

  if (input.examples.length === 0) {
    throw new Error("At least one benchmark example is required.");
  }

  if (input.examples.length > benchmarkConfig.maxExamplesPerVersion) {
    throw new Error(
      `Benchmark example count exceeds maxExamplesPerVersion (${benchmarkConfig.maxExamplesPerVersion}).`,
    );
  }

  for (const [index, example] of input.examples.entries()) {
    for (const requiredField of benchmarkConfig.requiredFields) {
      if (!(requiredField in example)) {
        throw new Error(`Benchmark example at index ${index} is missing required field '${requiredField}'.`);
      }
      const value = example[requiredField];
      if (typeof value === "string" && value.length > benchmarkConfig.maxTextLength) {
        throw new Error(
          `Benchmark example field '${requiredField}' at index ${index} exceeds maxTextLength (${benchmarkConfig.maxTextLength}).`,
        );
      }
    }
  }

  // #1151: under innholdslåsen, med oppslagene etter den (før: en egen transaksjon uten låsen, oppslagene før den).
  const promptTemplateVersion = await runContentWrite(async (tx) => {
    const reader = createAdminContentRepository(tx);
    await ensureModuleExists(input.moduleId, reader);
    await assertNotArchived(tx, { type: "MODULE", id: input.moduleId });

    const basePromptTemplate = await reader.findPromptTemplateSummary(input.basePromptTemplateVersionId);
    if (!basePromptTemplate || basePromptTemplate.moduleId !== input.moduleId) {
      throw new Error("Base prompt template version is missing or belongs to another module.");
    }
    if (input.linkedModuleVersionId) {
      const linkedModuleVersion = await reader.findModuleVersionSummary(input.linkedModuleVersionId);
      if (!linkedModuleVersion || linkedModuleVersion.moduleId !== input.moduleId) {
        throw new Error("Linked module version is missing or belongs to another module.");
      }
    }

    const versionNo = await getNextVersionNo("prompt", input.moduleId, reader);
    const enrichedExamples = input.examples.map((example, index) => ({
      ...example,
      benchmarkExampleIndex: index + 1,
      sourcePromptTemplateVersionId: input.basePromptTemplateVersionId,
      sourceModuleVersionId: input.linkedModuleVersionId ?? null,
      benchmarkVersionNo: versionNo,
    }));

    const created = await createAdminContentWriter(tx).createPromptTemplateVersion({
      moduleId: input.moduleId,
      versionNo,
      systemPrompt: basePromptTemplate.systemPrompt,
      userPromptTemplate: basePromptTemplate.userPromptTemplate,
      examplesJson: JSON.stringify(enrichedExamples),
      active: input.active,
    });

    await recordAuditEvent(
      {
        entityType: auditEntityTypes.promptTemplateVersion,
        entityId: created.id,
        action: auditActions.adminContent.benchmarkExampleVersionCreated,
        actorId: input.actorId,
        metadata: {
          moduleId: input.moduleId,
          promptTemplateVersionId: created.id,
          sourcePromptTemplateVersionId: input.basePromptTemplateVersionId,
          sourceModuleVersionId: input.linkedModuleVersionId ?? null,
          benchmarkExampleCount: input.examples.length,
          versionNo: created.versionNo,
        },
      },
      tx,
    );

    return created;
  });

  return {
    ...promptTemplateVersion,
    sourcePromptTemplateVersionId: input.basePromptTemplateVersionId,
    sourceModuleVersionId: input.linkedModuleVersionId ?? null,
    benchmarkExampleCount: input.examples.length,
  };
}

export async function archiveModule(moduleId: string, actorId: string) {
  // I3: arkivering auto-avpubliserer (rydder activeVersionId samtidig som archivedAt settes),
  // så tilstanden «arkivert men fortsatt publisert» aldri oppstår. Gjenopprett lander i Utkast.
  // #934 skive 4a: sjekkene etter innholdslåsen. Arkivering mot innlegging (Codex runde 1 nr. 2): den ene venter
  // på den andre, og ser hva den andre gjorde.
  const result = await runContentWrite(async (tx) => {
    const module = await createAdminContentRepository(tx).findModuleSummary(moduleId);
    if (!module) {
      throw new Error("Module not found.");
    }
    if (module.archivedAt) {
      // #1151: en kode, som for kurs og seksjon. Før en `Error`, som ruta ga videre som engelsk tekst.
      throw new DomainRuleError("module_already_archived", "The module is already archived.");
    }
    // G2 (bruk-lås): en modul som ligger i et AKTIVT kurs (publisert eller utkast) kan ikke
    // arkiveres — den ville trekkes vekk under kurset. Dette tetter hullet der en publisert
    // modul kunne avpubliseres og deretter arkiveres mens den fortsatt lå i et publisert kurs.
    // #1149: et arkivert kurs stopper ikke arkiveringen.
    await assertModuleNotInActiveCourse(moduleId, "arkiveres", tx);
    const repo = createAdminContentWriter(tx);
    const archived = await repo.archiveModule(moduleId, new Date());
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.module,
        entityId: moduleId,
        action: auditActions.adminContent.moduleArchived,
        actorId,
        metadata: { moduleId },
      },
      tx,
    );
    return archived;
  });

  return result;
}

export async function restoreModule(moduleId: string, actorId: string) {
  const result = await runContentWrite(async (tx) => {
    const module = await createAdminContentRepository(tx).findModuleSummary(moduleId);
    if (!module) {
      throw new Error("Module not found.");
    }
    if (!module.archivedAt) {
      // #1151: som over.
      throw new DomainRuleError("module_not_archived", "The module is not archived, so it cannot be restored.");
    }
    const repo = createAdminContentWriter(tx);
    const restored = await repo.restoreModule(moduleId);
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.module,
        entityId: moduleId,
        action: auditActions.adminContent.moduleRestored,
        actorId,
        metadata: { moduleId },
      },
      tx,
    );
    return restored;
  });

  return result;
}

/**
 * #1150 skive 2a-2: modulen følger kurset inn i arkivet. Kalles bare fra `archiveCourse` (courseArchive.ts), i dens transaksjon,
 * etter at analysen (`analyzeCourseArchive`, regelen «brukes andre steder») har sagt at modulen ikke brukes andre steder, og
 * forfatteren har bekreftet lista. Derfor ingen egen sjekk her (test/content-in-use-guard.test.js passer på kallerne). Samme
 * hendelse som «Arkiver», med kurset i metadata.
 */
export async function archiveModuleWithCourse(tx: ContentWriteTx, moduleId: string, courseId: string, actorId: string, now: Date) {
  const archived = await createAdminContentWriter(tx).archiveModuleWithCourse(moduleId, courseId, now);
  await recordAuditEvent(
    {
      entityType: auditEntityTypes.module,
      entityId: moduleId,
      action: auditActions.adminContent.moduleArchived,
      actorId,
      metadata: { moduleId, archivedWithCourseId: courseId, activeVersionIdBeforeArchive: archived.activeVersionIdBeforeArchive },
    },
    tx,
  );
  return archived;
}

/**
 * #1150 skive 2a-2: modulen kommer tilbake med kurset, publisert med versjonen den hadde (se skriveren). Kalles bare fra
 * `restoreCourse` (courseArchive.ts), for en modul som fortsatt ligger i kurset, er arkivert og har merket som peker på det.
 */
export async function restoreModuleWithCourse(tx: ContentWriteTx, moduleId: string, courseId: string, actorId: string, now: Date) {
  const restored = await createAdminContentWriter(tx).restoreModuleWithCourse(moduleId, actorId, now);
  await recordAuditEvent(
    {
      entityType: auditEntityTypes.module,
      entityId: moduleId,
      action: auditActions.adminContent.moduleRestored,
      actorId,
      metadata: { moduleId, restoredWithCourseId: courseId, activeVersionId: restored.activeVersionId, ...(restored.asDraft ? { asDraft: restored.asDraft } : {}) },
    },
    tx,
  );
  return restored;
}

export async function unpublishModule(moduleId: string, actorId: string) {
  const result = await runContentWrite(async (tx) => {
    await ensureModuleExists(moduleId, createAdminContentRepository(tx));
    // #1151: en arkivert modul er alt avpublisert (I3); en avpublisering ville bare skrevet en hendelse som ikke er sann.
    await assertNotArchived(tx, { type: "MODULE", id: moduleId });
    // G2 (bruk-lås): kan ikke avpublisere en modul som ligger i et aktivt kurs — det ville gi en
    // blindvei i kurset. Fjern den fra kursene først. #934 skive 4a: etter innholdslåsen.
    // #1149: et arkivert kurs stopper ikke avpubliseringen.
    await assertModuleNotInActiveCourse(moduleId, "avpubliseres", tx);
    const repo = createAdminContentWriter(tx);
    const unpublished = await repo.unpublishModule(moduleId);
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.module,
        entityId: moduleId,
        action: auditActions.adminContent.moduleUnpublished,
        actorId,
        metadata: {
          moduleId,
          previousActiveVersionId: unpublished.previousActiveVersionId,
        },
      },
      tx,
    );
    return unpublished;
  });

  return result;
}

/**
 * Setter en modulversjon live. Mindre versjon, med mindre en av de nye endepunktene (`moduleVersionKind`) sier hoved.
 *
 * #997-avkrysningen (`supersedesEarlierPasses: true`) tok beståtten fra alle som hadde bestått modulen, i alle kurs. Med regelen
 * om beståtte per kurs (#934 5a-3, på i prod siden 2026-11-06) avgjør forfatteren det per kurs i stedet, og avkrysningen gir
 * `409 client_outdated` uten at noe er skrevet. Veien som skrev `SUPERSEDED` og sendte #997-e-posten, er fjernet (2026-11-08).
 */
export async function publishModuleVersion(
  moduleId: string,
  moduleVersionId: string,
  actorId: string,
  tx?: ContentWriteTx,
  // #934 skive 3: `courseVersionHandledByCaller` — «Publiser nye versjoner» og «Publiser kurs» avgjør kursets
  // versjon selv. Alle andre (modulens egen side, modulimport) gir kursene modulen ligger i en mindre versjon;
  // modulens eget hoved/mindre-valg per kurs kommer i skive 5.
  // #934 skive 5a-3: `moduleVersionKind` brukes bare av de nye endepunktene (`versionedPublishService.ts`), som står for kursene
  // selv. #1140 etappe 3: modulsida (`publishModuleVersioned`) gir en mindre versjon til kursene på linja med samme funksjon
  // (`applyMinorVersionToCoursesContaining`), og en hovedversjon endrer ingen kurs.
  options?: { supersedesEarlierPasses?: boolean; courseVersionHandledByCaller?: boolean; moduleVersionKind?: ModuleVersionKind },
) {
  const now = new Date();

  const run = async (client: ContentWriteTx) => {
    // #934 skive 5a-3: avkrysningen sier ingenting om kursene og kan ikke oversettes trygt. Regelen om beståtte per kurs har vært på i
    // prod siden 2026-11-06, og veien med bryteren av (#997: `SUPERSEDED`, e-post til alle som hadde bestått) er fjernet.
    if (options?.supersedesEarlierPasses) {
      throw clientOutdatedForVersionChoice({ moduleId });
    }
    // #796: the read runs on the tx client when composing an import, so it sees the just-created module.
    // #934 skive 4a: og etter innholdslåsen, så «hva var aktiv før» er det som faktisk byttes ut.
    const module = await ensureModuleExists(moduleId, createAdminContentRepository(client));
    // #1151: en arkivert modul publiseres ikke (knappen, modulimporten med `autoPublish`, kaskaden, «Publiser nye versjoner»).
    // Her i kommandoen, ikke i skriveren: skriveren er felles (gjenopprettingen med kurset bruker den også, etter at den har
    // nullstilt `archivedAt`, `restoreModuleWithCourse`), og vakta hører til de veiene en forfatter starter.
    await assertNotArchived(client, { type: "MODULE", id: moduleId });
    // #1140 etappe 3 (avgjørelse 2): en eldre versjon i samme hovedversjon settes ikke live igjen; den gjenopprettes som ny
    // versjon. Her, ikke i skriveren, av samme grunn som vakta over. Et nytt forsøk på den aktive setter ingenting live.
    if (module.activeVersionId !== moduleVersionId) await assertNotOlderMinorOfLine(client, moduleId, moduleVersionId);
    const result = await createAdminContentWriter(client).publishModuleVersion(
      moduleId,
      moduleVersionId,
      actorId,
      now,
      // Hovedversjon bare fra de nye endepunktene, som hever kravet per kurs selv. Alt annet er mindre, også modulimporten.
      options?.moduleVersionKind ?? "minor",
    );
    // Et nytt forsøk på en versjon som alt er aktiv, setter ingenting live — ingen ny kursversjon (QA-porten).
    if (module.activeVersionId !== moduleVersionId && !options?.courseVersionHandledByCaller && !options?.moduleVersionKind) {
      await applyMinorVersionToCoursesContaining(client, { moduleId }, actorId);
    }

    await recordAuditEvent(
      {
        entityType: auditEntityTypes.moduleVersion,
        entityId: moduleVersionId,
        action: auditActions.adminContent.moduleVersionPublished,
        actorId,
        metadata: {
          moduleId,
          moduleVersionId,
          versionNo: result.versionNo,
          versionMajor: result.versionMajor,
          versionMinor: result.versionMinor,
          previousActiveVersionId: module.activeVersionId,
          publishedAt: result.publishedAt?.toISOString() ?? null,
        },
      },
      client,
    );

    return result;
  };

  return tx ? run(tx) : runContentWrite(run);
}

/**
 * #896 S5: restore an earlier saved version as a NEW draft.
 *
 * History is append-only. Restoring copies the chosen version's content forward into a fresh
 * version rather than rewinding the module to it — so the versions created after the one being
 * restored stay in the list, and "I restored the wrong one" is itself undoable. Rewinding would
 * make the restore action the one operation in this workspace that can destroy work.
 *
 * The new version is a DRAFT, never published, even when the source was. Restoring says "go back
 * to this text", not "put this in front of participants" — publishing stays the separate,
 * deliberate act it is everywhere else, and it still has to pass the translation gate.
 *
 * Component versions (rubric, prompt, MCQ set) are REFERENCED, not copied. They are versioned
 * rows, so pointing at the same ones reproduces the source version; copying them would add rows
 * nobody can tell apart from the originals.
 *
 * #915 closed the one exception there was: «Behold kriteriene» used to patch a RubricVersion IN
 * PLACE (new blueprint hash, same versionNo), so a restored version could show criteria drift it
 * never had. It now creates a new rubric version, and the invariant holds without special cases.
 */
export async function restoreModuleVersion(input: {
  moduleId: string;
  sourceModuleVersionId: string;
  actorId: string;
}) {
  // #934 skive 4a: oppslagene og versjonsnummeret etter innholdslåsen.
  return runContentWrite(async (tx) => {
    const reader = createAdminContentRepository(tx);
    await ensureModuleExists(input.moduleId, reader);
    // #1151: en eldre versjon av en arkivert modul hentes ikke fram som nytt utkast før modulen er gjenopprettet.
    await assertNotArchived(tx, { type: "MODULE", id: input.moduleId });

    const sourceVersion = await reader.findActiveModuleVersionForClone(input.sourceModuleVersionId);
    if (!sourceVersion) {
      throw new NotFoundError("ModuleVersion", "module_version_not_found", "Module version not found.");
    }
    // A version id from a different module would silently graft that module's content onto this one.
    if (sourceVersion.moduleId !== input.moduleId) {
      throw new NotFoundError("ModuleVersion", "module_version_not_found", "The module version does not belong to this module.");
    }

    const versionNo = await getNextVersionNo("module", input.moduleId, reader);
    // #1177 (produkteier 28.11, spørsmål 4): en gjenoppretting er hele versjonen, også tittelen og beskrivelsen.
    const restoredText = moduleVersionText(sourceVersion, await requireModuleText(reader, input.moduleId));
    const repo = createAdminContentWriter(tx);
    const restored = await repo.createModuleVersion({
      moduleId: input.moduleId,
      versionNo,
      title: restoredText.title,
      description: restoredText.description,
      assessmentMode: sourceVersion.assessmentMode,
      taskText: sourceVersion.taskText,
      assessorExpectedContent: sourceVersion.assessorExpectedContent ?? undefined,
      modelAnswer: sourceVersion.modelAnswer ?? undefined,
      candidateTaskConstraints: sourceVersion.candidateTaskConstraints ?? undefined,
      assessmentBlueprint: sourceVersion.assessmentBlueprint ?? undefined,
      rubricVersionId: sourceVersion.rubricVersionId,
      promptTemplateVersionId: sourceVersion.promptTemplateVersionId,
      mcqSetVersionId: sourceVersion.mcqSetVersionId,
      submissionSchemaJson: sourceVersion.submissionSchemaJson ?? undefined,
      assessmentPolicyJson: sourceVersion.assessmentPolicyJson ?? undefined,
    });
    // #1177 skive 3 (spørsmål 4): arbeidstittelen og -beskrivelsen blir vN sine, så en lagring eller «Døp om» etterpå bygger på dem.
    await repo.updateModuleTitle(input.moduleId, restoredText.title);
    await repo.updateModuleDetails(input.moduleId, { description: restoredText.description });

    await recordAuditEvent(
      {
        entityType: auditEntityTypes.moduleVersion,
        entityId: restored.id,
        action: auditActions.adminContent.moduleVersionRestored,
        actorId: input.actorId,
        metadata: {
          moduleId: input.moduleId,
          moduleVersionId: restored.id,
          sourceModuleVersionId: sourceVersion.id,
          sourceVersionNo: sourceVersion.versionNo,
        },
      },
      tx,
    );

    return restored;
  });
}

// #1062: fyll på spørsmålsbanken uten å røre noe annet. Ny MCQSetVersion = de aktive spørsmålene
// i gjeldende sett + de nye; ny modulversjon (utkast, ikke publisert) som ellers er lik kilden.
// Skillet bruker denne — det kan ikke `replaceExisting` (#651), og det skal ikke måtte sende hele
// modulen på nytt for å legge til ti spørsmål.
export async function appendMcqQuestions(input: {
  moduleId: string;
  questions: CreateMcqSetVersionInput["questions"];
  actorId: string;
}) {
  // #934 skive 4a: kilden leses etter innholdslåsen — ellers kunne påfyllingen bygge på en versjon som ble byttet
  // ut i mellomtiden, og den nye modulversjonen ville mistet den andres endring.
  return runContentWrite(async (tx) => {
    const reader = createAdminContentRepository(tx);
    await ensureModuleExists(input.moduleId, reader);
    // #1151: påfyllingen (også fra agent-API-et) lager en ny modulversjon; ikke på en arkivert modul.
    await assertNotArchived(tx, { type: "MODULE", id: input.moduleId });
    const module = await reader.findModuleActiveVersion(input.moduleId);
    const sourceVersion = module?.activeVersion ?? (await reader.findLatestModuleVersionRow(input.moduleId));
    if (!sourceVersion) {
      throw new NotFoundError("ModuleVersion", "module_version_not_found", "The module has no version yet.");
    }
    if (!sourceVersion.mcqSetVersionId) {
      throw new ConflictError("module_has_no_mcq", "The module has no multiple-choice component; change the module type first.");
    }
    const currentSet = await reader.findMcqSetVersionWithQuestions(sourceVersion.mcqSetVersionId);
    if (!currentSet) {
      throw new NotFoundError("MCQSetVersion", "mcq_set_not_found", "The module's MCQ set was not found.");
    }
    const existing = currentSet.questions
      .filter((question) => question.active)
      .map((question) => ({
        stem: question.stem,
        options: JSON.parse(question.optionsJson) as string[],
        correctAnswer: question.correctAnswer,
        rationale: question.rationale ?? undefined,
        // #1077: kopien beholder typen. Uten den ble et «velg alle som stemmer» et vanlig spørsmål
        // første gang noen fylte på banken.
        questionType: questionTypeOf(question),
        answerKeyJson: question.answerKeyJson ?? null,
      }));

    const mcqSet = await createMcqSetVersion({
      moduleId: input.moduleId,
      title: currentSet.title,
      active: true,
      questions: [...existing, ...input.questions],
    }, tx);
    const versionNo = await getNextVersionNo("module", input.moduleId, createAdminContentRepository(tx));
    // #1177: innholdet bygger på den aktive, men teksten er den NYESTE versjonens, så en omdøping i et utkast ikke forsvinner.
    const newestText = await reader.findNewestModuleText(input.moduleId);
    if (!newestText) {
      throw new NotFoundError("Module", "module_not_found", "Module not found.");
    }
    const version = await createAdminContentWriter(tx).createModuleVersion({
      moduleId: input.moduleId,
      versionNo,
      title: newestText.title,
      description: newestText.description,
      assessmentMode: sourceVersion.assessmentMode,
      taskText: sourceVersion.taskText,
      assessorExpectedContent: sourceVersion.assessorExpectedContent ?? undefined,
      modelAnswer: sourceVersion.modelAnswer ?? undefined,
      candidateTaskConstraints: sourceVersion.candidateTaskConstraints ?? undefined,
      assessmentBlueprint: sourceVersion.assessmentBlueprint ?? undefined,
      rubricVersionId: sourceVersion.rubricVersionId,
      promptTemplateVersionId: sourceVersion.promptTemplateVersionId,
      mcqSetVersionId: mcqSet.id,
      submissionSchemaJson: sourceVersion.submissionSchemaJson ?? undefined,
      assessmentPolicyJson: sourceVersion.assessmentPolicyJson ?? undefined,
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.moduleVersion,
        entityId: version.id,
        action: auditActions.adminContent.mcqQuestionsAppended,
        actorId: input.actorId,
        metadata: {
          moduleId: input.moduleId,
          moduleVersionId: version.id,
          mcqSetVersionId: mcqSet.id,
          existingCount: existing.length,
          addedCount: input.questions.length,
        },
      },
      tx,
    );
    return { moduleVersion: version, mcqSetVersion: mcqSet, existingCount: existing.length, addedCount: input.questions.length };
  });
}

type PublishThresholdsInput = {
  moduleId: string;
  totalMin: number;
  mcqMinPercent?: number;
  practicalMinPercent?: number;
  actorId: string;
};

// #896 S4 note — this is the one publish path deliberately NOT behind the translation gate.
// It clones the module's currently ACTIVE (already published) version and changes only the pass
// thresholds; not one character of participant-facing text is new. Gating here could not prevent
// an untranslated module from going live — it is already live — and would instead block threshold
// calibration on modules published before the gate existed. The gate belongs where new content
// reaches participants: the module-publish route, the course cascade, and import auto-publish.
export async function publishModuleVersionWithThresholds(input: PublishThresholdsInput) {
  // #934 skive 4a: kalibreringen kloner den AKTIVE versjonen — slått opp etter innholdslåsen. Slått opp før, kunne
  // en ny versjon bli publisert i mellomtiden, og kalibreringen ville publisert en kopi av den gamle over den
  // (Codex runde 2 nr. 10).
  const { published } = await runContentWrite(async (tx) => {
    const reader = createAdminContentRepository(tx);
    const module = await ensureModuleExists(input.moduleId, reader);
    // #1151: før sjekken av aktiv versjon, så svaret er «arkivert» og ikke en feil uten kode (en arkivert modul har ingen).
    await assertNotArchived(tx, { type: "MODULE", id: input.moduleId });

    if (!module.activeVersionId) {
      throw new Error("Module has no active version to base thresholds on.");
    }

    const sourceVersion = await reader.findActiveModuleVersionForClone(module.activeVersionId);

    if (!sourceVersion) {
      throw new Error("Active module version not found.");
    }

    const existingPolicy: ModuleAssessmentPolicy = assessmentPolicyCodec.parse(sourceVersion.assessmentPolicyJson) ?? {};

    const newPassRules: ModuleAssessmentPolicy["passRules"] = {
      ...(existingPolicy.passRules ?? {}),
      totalMin: input.totalMin,
    };
    if (input.mcqMinPercent !== undefined) {
      newPassRules.mcqMinPercent = input.mcqMinPercent;
    }
    if (input.practicalMinPercent !== undefined) {
      newPassRules.practicalMinPercent = input.practicalMinPercent;
    }

    const newPolicy: ModuleAssessmentPolicy = {
      ...existingPolicy,
      passRules: newPassRules,
    };

    const versionNo = await getNextVersionNo("module", input.moduleId, reader);
    const now = new Date();

    // #1177: klonen av den aktive publiseres straks, så den har den aktives tekst (et nyere utkast blir liggende som før).
    const activeText = moduleVersionText(sourceVersion, await requireModuleText(reader, input.moduleId));
    const repo = createAdminContentWriter(tx);
    const newVersion = await repo.createModuleVersion({
      moduleId: input.moduleId,
      versionNo,
      title: activeText.title,
      description: activeText.description,
      // #896 S5: carry the mode. Without it the clone fell back to the schema default and an
      // MCQ_ONLY module came back as FREETEXT_PLUS_MCQ after a threshold calibration.
      assessmentMode: sourceVersion.assessmentMode,
      taskText: sourceVersion.taskText,
      assessorExpectedContent: sourceVersion.assessorExpectedContent ?? undefined,
      modelAnswer: sourceVersion.modelAnswer ?? undefined,
      candidateTaskConstraints: sourceVersion.candidateTaskConstraints ?? undefined,
      assessmentBlueprint: sourceVersion.assessmentBlueprint ?? undefined,
      rubricVersionId: sourceVersion.rubricVersionId,
      promptTemplateVersionId: sourceVersion.promptTemplateVersionId,
      mcqSetVersionId: sourceVersion.mcqSetVersionId,
      submissionSchemaJson: sourceVersion.submissionSchemaJson ?? undefined,
      assessmentPolicyJson: assessmentPolicyCodec.serialize(newPolicy),
    });
    // #934 skive 5a-2: kalibrering endrer bare tersklene. Mindre versjon, som for kursene under.
    const published = await repo.publishModuleVersion(input.moduleId, newVersion.id, input.actorId, now, "minor");
    // #934 skive 3: nye terskler er levende i kursene modulen ligger i — mindre versjon for dem.
    await applyMinorVersionToCoursesContaining(tx, { moduleId: input.moduleId }, input.actorId);

    await recordAuditEvent(
      {
        entityType: auditEntityTypes.moduleVersion,
        entityId: newVersion.id,
        action: auditActions.adminContent.calibrationThresholdsPublished,
        actorId: input.actorId,
        metadata: {
          moduleId: input.moduleId,
          moduleVersionId: newVersion.id,
          versionNo: newVersion.versionNo,
          sourceVersionId: sourceVersion.id,
          totalMin: input.totalMin,
          mcqMinPercent: input.mcqMinPercent ?? null,
          practicalMinPercent: input.practicalMinPercent ?? null,
          publishedAt: published.publishedAt?.toISOString() ?? null,
        },
      },
      tx,
    );

    return { newVersion, published };
  });

  return published;
}
