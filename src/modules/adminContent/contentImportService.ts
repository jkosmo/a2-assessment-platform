// Module + course import from a2-content-export/v1 envelopes (#433 phase 3).
import { mcqQuestionTypeFields } from "./adminContentSchemas.js";
//
// Design notes:
// - Source-environment audit attributes (publishedBy/publishedAt/versionNo) are
//   preserved as opaque display-only strings in the import audit event. They
//   are NEVER linked to the destination's user table or used as foreign keys.
// - createNew always generates fresh module + version IDs in the destination.
// - replaceExisting appends a NEW version chain to the existing module (the
//   destination's history is preserved; the source's version history is NOT
//   replayed — only the activeVersion from the envelope is imported).
// - Failures partway through leave half-imported state behind. createModule +
//   createRubricVersion etc. are not wrapped in a transaction today; this
//   matches the existing admin-content commands' behavior. Cleanup is a
//   follow-up if/when import becomes a frequent operation.

import {
  createModule,
  createRubricVersion,
  createPromptTemplateVersion,
  createMcqSetVersion,
  createModuleVersion,
  publishModuleVersion,
} from "./adminContentCommands.js";
import { adminContentRepository, createAdminContentRepository, createAdminContentWriter } from "./adminContentRepository.js";
import type { DbTransactionClient } from "../../db/transaction.js";
import { runContentWrite, type ContentWriteTx } from "../../db/contentLock.js";
import { prisma } from "../../db/prisma.js";
import { createCourseRepository } from "../course/courseRepository.js";
import { createCourse, setCourseModules, setCourseItems, publishCourse, assertCourseItemsUsable, assertCourseItemMajorsAllowed, type CourseItemInput } from "../course/courseCommands.js";
import { courseTextGateIssues } from "../course/courseTextGate.js";
import { applyCourseVersionChange, NO_SECTION_SNAPSHOT, sameLocalizedText, type CourseVersionChoice, type CourseVersionRequest } from "../course/courseVersioning.js";
import { randomUUID } from "node:crypto";
import { createSection, nextSectionVersionNo } from "../course/sectionCommands.js";
import { moduleExportPayloadSchema, sectionExportPayloadSchema } from "./adminContentSchemas.js";
import { stageSectionAssets, reclaimAssetBlobs, type StagedSectionAsset } from "../course/assetCommands.js";
import { AppError, ConflictError, DomainRuleError, ForbiddenError, ValidationError } from "../../errors/AppError.js";
import { assertContentOwnership } from "../content/contentOwnershipService.js";
import { assertNotArchived } from "../content/archivedGuard.js";
import { localizedTextCodec, type LocalizedText } from "../../codecs/localizedTextCodec.js";
import { recordAuditEvent } from "../../services/auditService.js";
import type { AuditAction, AuditEntityType } from "../../observability/auditEvents.js";
import { evaluateModulePublishGate } from "./modulePublishGate.js";
import { planCourseUpdate, type CourseUpdatePlan } from "./courseUpdatePlan.js";
import { findCourseModuleExportVersions } from "./courseModuleExportVersions.js";
import { findCourseSectionExportVersions } from "./courseSectionExportVersions.js";
import {
  courseDraftPayloadSchema,
  courseHasLeftoverDraftError,
  findCourseDraft,
  readCourseDraftPayload,
  saveCourseDraftLocked,
  type CourseDraftPayload,
} from "../course/courseDraft.js";
import { addContentOwner, listContentOwnerUserIds } from "../content/contentOwnershipService.js";
import {
  auditActions,
  auditEntityTypes,
  agentAuthoringAuditMetadata,
  envelopeProvenanceAuditMetadata,
  type AgentAuthoringContext,
} from "../../observability/auditEvents.js";
import type {
  ExportEnvelope,
  ModuleExportPayload,
  SectionExportPayload,
} from "./adminContentSchemas.js";

export type ImportMode = "createNew" | "replaceExisting" | "updateExisting";

/** #1095: hva en oppdatering gjorde med kurset — til dialogen og revisjonssporet. */
export interface CourseUpdateSummary {
  updatedSections: number;
  updatedModules: number;
  createdSections: number;
  createdModules: number;
  removedSections: number;
  removedModules: number;
  /**
   * #1140 etappe 4b (produkteier 2026-12-12, avgjørelse 1): elementer fila endret som forfatteren ikke eier, er KLONET. Klonen har
   * filas innhold, er upublisert, eies av kursets eiere, og står i lista der originalen sto. Originalen er urørt.
   */
  clonedIds: Array<{ type: "SECTION" | "MODULE"; originalId: string; cloneId: string }>;
  /**
   * #1095: elementer forfatteren ikke eier som står som de er fordi fila ikke endret dem (`unchanged`). En klon ville
   * nullstilt deltakernes fullføring for ingenting.
   */
  keptUnownedIds: Array<{ type: "SECTION" | "MODULE"; id: string; reason: "unchanged" }>;
  /**
   * #1095 fase B: forfatterens egne elementer som fila ikke endret (samme innhold som plattformens
   * nyeste versjon). De får ingen ny versjon — skillet leverer hele kurset ordrett, og en liten
   * justering skal ikke legge N versjoner klar til gjennomsyn.
   */
  unchangedIds: string[];
}

// #749 (Layer A): the course-import route carries inlined section assets (base64), so the JSON body
// can be far larger than the 5 MB global parser allows. Sized to cover the 25 MB total-asset cap
// after base64 inflation (~1.33×) plus JSON/markdown headroom. Applied to ONLY the course-import
// route in app.ts (module import cannot carry assets — modules have no sections). Keeping every
// other endpoint at 5 MB limits the large-body surface.
export const COURSE_IMPORT_BODY_LIMIT_BYTES = 35 * 1024 * 1024; // 35 MB

// #796: a content import builds its whole module/course graph in one interactive transaction, which can
// exceed Prisma's 5s default (many rows; a large course). Asset blob uploads are staged BEFORE the tx, so
// no network I/O happens inside it — this bounds only the DB work.
const IMPORT_TX_TIMEOUT_MS = 30_000;

// #749 (Layer A): rewrite every `asset:<sourceId>` reference in the serialised section markdown
// to `asset:<newAssetId>` using the source→new id map produced when the section's assets are
// re-created. Refs with no mapping are left untouched (defensive — an author-mistyped ref should
// not be silently mangled). The markdown is the JSON-serialised localized string, so the replace
// runs across every locale value at once. Grammar is the canonical `[a-zA-Z0-9_-]` asset-ref set
// (#754): agent fallback files carry invented sourceIds like `fig-styringslogikker` — a narrower
// class would match only up to the first hyphen and leave the ref dangling.
function remapAssetRefs(serializedMarkdown: string, idMap: Map<string, string>): string {
  if (idMap.size === 0) return serializedMarkdown;
  return serializedMarkdown.replace(/asset:([a-zA-Z0-9_-]+)/g, (whole, sourceId: string) => {
    const mapped = idMap.get(sourceId);
    return mapped ? `asset:${mapped}` : whole;
  });
}

// #796: a section prepared for a transactional course import. Its asset blobs are already written to
// storage (staged, keyed by the pre-generated `sectionId`); its `bodyMarkdown` already has `asset:<id>`
// refs rewritten to the pre-generated asset row ids; and `blobPaths` lists every blob written so a
// rolled-back import can reclaim them. `persistStagedSection` creates the DB rows inside the import tx.
type StagedImportSection = {
  sectionId: string;
  title: string;
  bodyMarkdown: string;
  // #1163: det deltakerne så ved kilden, når fila bar et utkast over det (`publishedVersion`). Samme bilder, samme omskriving.
  published?: { title: string; bodyMarkdown: string };
  stagedAssets: Array<{ id: string; rowData: StagedSectionAsset["rowData"] }>;
  blobPaths: string[];
};

// #796 (staging half — runs BEFORE the import transaction, does blob I/O, no DB writes): pre-generate the
// section id + its asset row ids, write the asset blobs to storage, and rewrite the markdown's
// `asset:<sourceId>` refs to the new asset ids so the persisted version never references source ids.
async function stageSectionForImport(
  section: SectionExportPayload,
  // #916: the standalone `replaceExisting` import stages onto an EXISTING section id, so its asset
  // blobs land under that section's own `sections/<id>/…` prefix instead of an orphan one.
  existingSectionId?: string,
): Promise<StagedImportSection> {
  const sectionId = existingSectionId ?? randomUUID();
  const serializedMarkdown = serializeRequired(section.bodyMarkdown);
  const title = serializeRequired(section.title);
  const assets = section.assets ?? [];
  const published = section.publishedVersion
    ? { title: serializeRequired(section.publishedVersion.title), bodyMarkdown: serializeRequired(section.publishedVersion.bodyMarkdown) }
    : undefined;

  if (assets.length === 0) {
    return { sectionId, title, bodyMarkdown: serializedMarkdown, ...(published ? { published } : {}), stagedAssets: [], blobPaths: [] };
  }

  let staged: StagedSectionAsset[];
  try {
    staged = await stageSectionAssets(sectionId, assets);
  } catch (error) {
    const label = typeof section.title === "string" ? section.title : JSON.stringify(section.title);
    const detail = error instanceof Error ? error.message : String(error);
    // Keep the client-error status (asset validation failures are 400) while adding section context.
    // ⚠️ #999: seksjonen og den underliggende grunnen som felt. Grunnen er dynamisk og kan ikke
    // oversettes, men HVILKEN seksjon som feilet kan navngis på brukerens språk rundt den.
    throw new DomainRuleError(
      "section_asset_import_failed",
      `Failed to import assets for section "${label}": ${detail}`,
      { label, detail },
    );
  }

  const idMap = new Map<string, string>();
  const stagedAssets = staged.map((asset) => {
    const id = randomUUID();
    idMap.set(asset.sourceId, id);
    return { id, rowData: asset.rowData };
  });

  return {
    sectionId,
    title,
    bodyMarkdown: remapAssetRefs(serializedMarkdown, idMap),
    ...(published ? { published: { title: published.title, bodyMarkdown: remapAssetRefs(published.bodyMarkdown, idMap) } } : {}),
    stagedAssets,
    blobPaths: staged.flatMap((asset) => asset.blobPaths),
  };
}

// #796 (persist half — runs INSIDE the import transaction): create the section (with its pre-generated id
// and already-remapped markdown) and its SectionAsset rows (with pre-generated ids referencing the staged
// blobs). No blob I/O here.
async function persistStagedSection(
  tx: ContentWriteTx,
  staged: StagedImportSection,
  actorId: string,
  // #916: the standalone section import lands UNPUBLISHED (the same rule module import follows
  // after #896 §9 — imported content is reviewed before it reaches participants), so the new door
  // passes `draft: true`.
  //
  // ⚠️ QA 2026-08-18: the note that used to sit here said course import "keeps its existing
  // behaviour — the section is created live". That stopped being true the moment #916 added the
  // gate to `createSection`: `heldBackByTranslationGate = !input.draft && !gate.ok`, and course
  // import passes no flag at all. A section with a one-language title is therefore held back —
  // correctly — but the caller never learned it, so the course was published on top of a section
  // with `activeVersionId: null`. The participant got 200 with an empty body and could still mark
  // it read towards their certificate.
  //
  // The gate state is returned now, exactly as `importModulePayload` already does for modules.
  // #1153: seksjonen dette er en kopi av (bare der regelen sier det; se `resolveCopiedFrom`).
  options?: { draft?: boolean; agent?: AgentAuthoringContext; copiedFromId?: string | null },
): Promise<{ sectionId: string; heldBackByTranslationGate: boolean }> {
  // #1163: bar fila et utkast over den publiserte versjonen, og seksjonen skal publiseres (kursimporten «nytt kurs»), blir den
  // publiserte versjonen v1 (aktiv, gjennom porten som før) og utkastet v2, upublisert over. Uten dette ville utkastet gått rett
  // ut til deltakerne i det nye kurset. Lander seksjonen som utkast uansett (`draft: true`), er det bare utkastet som teller.
  const published = options?.draft ? undefined : staged.published;
  const created = await createSection(
    {
      id: staged.sectionId,
      title: published?.title ?? staged.title,
      bodyMarkdown: published?.bodyMarkdown ?? staged.bodyMarkdown,
      actorId,
      draft: options?.draft,
      agent: options?.agent,
      copiedFromId: options?.copiedFromId,
    },
    tx,
  );
  if (published) {
    await tx.courseSectionVersion.create({
      data: { sectionId: staged.sectionId, versionNo: 2, title: staged.title, bodyMarkdown: staged.bodyMarkdown, publishedBy: null, publishedAt: null },
    });
    // Arbeidstittelen er utkastets, som etter en lagring.
    await tx.courseSection.update({ where: { id: staged.sectionId }, data: { title: staged.title } });
  }
  for (const asset of staged.stagedAssets) {
    await tx.sectionAsset.create({ data: { id: asset.id, sectionId: staged.sectionId, ...asset.rowData } });
  }
  return { sectionId: staged.sectionId, heldBackByTranslationGate: created.heldBackByTranslationGate };
}

/**
 * #1177 skive 2: det «Oppdater kurs» sammenligner for forfatterens egen modul: versjonen og teksten i den. `file` avgjør om
 * beskrivelsen er med: mangler den i fila, er den ikke en endring.
 */
function moduleUpdateComparable(payload: ModuleExportPayload, file: ModuleExportPayload) {
  // #1211: en fil eksportert før 2.230.0 har aldri planen. Mangler den i fila, er den ikke en endring (og en ny versjon beholder
  // modulens plan, se `keptBlueprint`). Uten dette ville hver modul med plan fått en ny, lik versjon ved «Oppdater dette kurset».
  const { assessmentBlueprint, ...version } = payload.activeVersion;
  return {
    activeVersion: file.activeVersion.assessmentBlueprint == null ? version : { ...version, assessmentBlueprint },
    title: payload.module.title,
    ...(file.module.description === undefined ? {} : { description: payload.module.description ?? null }),
  };
}

function serializeLocalized(value: LocalizedText | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return localizedTextCodec.serialize(value as LocalizedText);
}

function serializeRequired(value: LocalizedText): string {
  return localizedTextCodec.serialize(value);
}

// #1095: er fila sitt element det samme som det plattformen har? `audit` (tidsstempler, hvem) teller
// ikke, og rekkefølgen på nøkler teller ikke — skillet kan ha skrevet fila på nytt. Alt annet teller:
// ulik tekst, et bilde til, et spørsmål mindre. Begge sider har vært gjennom eksportskjemaet (zod
// stripper nøkler skjemaet ikke kjenner, som rå `createdAt`-datoer), så formen er lik før sammenligningen.
function stripAudit(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripAudit);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      if (key === "audit") continue;
      out[key] = stripAudit((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}
function samePayload(a: unknown, b: unknown): boolean {
  return JSON.stringify(stripAudit(a)) === JSON.stringify(stripAudit(b));
}

// #1163: det «Oppdater dette kurset» sammenligner for en seksjon — det en ny versjon ville bære: tittel, tekst og bilder.
// `publishedVersion` er med i fila for import som nytt kurs og sammenlignes ikke (oppdateringen legger bare et utkast klar).
function sectionUpdateComparable(p: SectionExportPayload) {
  return { title: p.title, bodyMarkdown: p.bodyMarkdown, assets: p.assets ?? [] };
}

// Porten en modulpakke må gjennom for å publiseres ved import — samme som publiser-knappen (#956).
// Egen funksjon (#1095) så byttet av et element forfatteren ikke eier kan spørre FØR transaksjonen
// om den levende versjonen lar seg publisere på nytt som kopiens v1.
function moduleImportGate(payload: ModuleExportPayload) {
  return evaluateModulePublishGate({
    module: {
      title: serializeRequired(payload.module.title),
      description: (payload.module.description ? serializeLocalized(payload.module.description) : null) ?? null,
      archivedAt: null,
    },
    version: {
      taskText: payload.activeVersion.taskText ? serializeRequired(payload.activeVersion.taskText) : null,
      candidateTaskConstraints: (payload.activeVersion.candidateTaskConstraints
        ? serializeLocalized(payload.activeVersion.candidateTaskConstraints)
        : null) ?? null,
      assessorExpectedContent: (payload.activeVersion.assessorExpectedContent
        ? serializeLocalized(payload.activeVersion.assessorExpectedContent)
        : null) ?? null,
      modelAnswer: (payload.activeVersion.modelAnswer
        ? serializeLocalized(payload.activeVersion.modelAnswer)
        : null) ?? null,
      // #1211: planen er alt en JSON-streng i pakken. Pakket inn én gang til kunne porten ikke lese den.
      assessmentBlueprint: payload.activeVersion.assessmentBlueprint ?? null,
      assessmentMode: payload.activeVersion.assessmentMode ?? "FREETEXT_PLUS_MCQ",
      rubricCriteria: payload.activeVersion.rubric ? JSON.stringify(payload.activeVersion.rubric.criteria) : null,
    },
    mcqQuestions: (payload.activeVersion.mcqSet?.questions ?? []).map((question) => ({
      stem: serializeRequired(question.stem),
      optionsJson: JSON.stringify(question.options.map((option) => serializeRequired(option))),
      correctAnswer: serializeRequired(mcqQuestionTypeFields(question).correctAnswer),
      rationale: question.rationale ? serializeRequired(question.rationale) : null,
    })),
  });
}

async function importModulePayload(
  payload: ModuleExportPayload,
  options: {
    actorId: string;
    mode: ImportMode;
    targetModuleId?: string;
    // v1.2.14 (#456): når false, auto-publiserer ikke selv om kildens audit.publishedAt er
    // satt. Brukes av in-app dupliseringen — kopien skal alltid være utkast inntil
    // forfatter eksplisitt publiserer. Default true bevarer fil-import-flytens atferd.
    autoPublish?: boolean;
    // #1153: modulen dette er en kopi av. Brukes bare når en ny modul lages (`createNew`), aldri for `replaceExisting`.
    copiedFromId?: string | null;
  },
  // #796: the whole module graph is built on this single transaction client, so a failure partway
  // through rolls back every row (no standalone module / partial versions / missing audit).
  tx: ContentWriteTx,
  // #896 S4: `heldBackByTranslationGate` is true when the source was published but the package is
  // missing a locale, so this module stayed a draft. A course import needs to know, or it publishes
  // a course whose module is not live.
): Promise<{ moduleId: string; moduleVersionId: string; heldBackByTranslationGate: boolean; published: boolean }> {
  let moduleId: string;
  if (options.mode === "replaceExisting") {
    if (!options.targetModuleId) {
      throw new Error("targetModuleId is required when mode is replaceExisting.");
    }
    const existing = await createAdminContentRepository(tx).findModuleTitle(options.targetModuleId);
    if (!existing) {
      throw new Error("Target module not found for replaceExisting.");
    }
    // #1151: en arkivert modul får ingen ny versjon (og publiseres ikke med `autoPublish`), også fra kursets «Oppdater». Vakta
    // står i det som skrives under (komponentene og modulversjonen), før noe publiseres.
    moduleId = options.targetModuleId;
  } else {
    const newModule = await createModule({
      title: serializeRequired(payload.module.title),
      description: serializeLocalized(payload.module.description),
      certificationLevel: payload.module.certificationLevel
        ? serializeLocalized(payload.module.certificationLevel as LocalizedText)
        : undefined,
      actorId: options.actorId,
      copiedFromId: options.copiedFromId,
    }, tx);
    moduleId = newModule.id;
  }

  // #525/#547/#578: MCQ_ONLY has no rubric/prompt; FREETEXT_ONLY has no MCQ set — skip on import.
  const isMcqOnly = payload.activeVersion.assessmentMode === "MCQ_ONLY";
  const isFreetextOnly = payload.activeVersion.assessmentMode === "FREETEXT_ONLY";

  const rubric =
    isMcqOnly || !payload.activeVersion.rubric
      ? null
      : await createRubricVersion({
          moduleId,
          criteria: payload.activeVersion.rubric.criteria,
          scalingRule: payload.activeVersion.rubric.scalingRule,
          active: true,
        }, tx);

  const promptTemplate =
    isMcqOnly || !payload.activeVersion.promptTemplate
      ? null
      : await createPromptTemplateVersion({
          moduleId,
          systemPrompt: serializeRequired(payload.activeVersion.promptTemplate.systemPrompt),
          userPromptTemplate: serializeRequired(payload.activeVersion.promptTemplate.userPromptTemplate),
          examples: payload.activeVersion.promptTemplate.examples ?? [],
          active: true,
        }, tx);

  const mcqSet =
    isFreetextOnly || !payload.activeVersion.mcqSet
      ? null
      : await createMcqSetVersion({
          moduleId,
          title: serializeRequired(payload.activeVersion.mcqSet.title),
          active: true,
          questions: payload.activeVersion.mcqSet.questions.map((question) => {
            const typed = mcqQuestionTypeFields(question);
            return {
              stem: serializeRequired(question.stem),
              options: question.options.map((option) => serializeRequired(option)),
              correctAnswer: serializeRequired(typed.correctAnswer),
              rationale: question.rationale ? serializeRequired(question.rationale) : undefined,
              questionType: typed.questionType,
              answerKeyJson: typed.answerKeyJson,
            };
          }),
        }, tx);

  // #1177: `module.title` i fila er tittelen i den eksporterte versjonen. `replaceExisting` tar den inn i den nye versjonen
  // (modulens arbeidstittel endres ikke her). En fil uten beskrivelse lar den nyeste versjonens stå.
  const fileDescription = serializeLocalized(payload.module.description);
  const keptDescription = fileDescription === undefined && options.mode === "replaceExisting"
    ? (await createAdminContentRepository(tx).findNewestModuleText(moduleId))?.description ?? null
    : null;
  // #1211: det samme for planen, som filer fra før 2.230.0 aldri har.
  const keptBlueprint = payload.activeVersion.assessmentBlueprint == null && options.mode === "replaceExisting"
    ? await createAdminContentRepository(tx).findLatestAssessmentBlueprint(moduleId)
    : null;
  const moduleVersion = await createModuleVersion({
    moduleId,
    text: {
      title: serializeRequired(payload.module.title),
      description: fileDescription ?? keptDescription,
    },
    assessmentMode: payload.activeVersion.assessmentMode,
    taskText: isMcqOnly || !payload.activeVersion.taskText
      ? undefined
      : serializeRequired(payload.activeVersion.taskText),
    assessorExpectedContent: serializeLocalized(payload.activeVersion.assessorExpectedContent),
    modelAnswer: isMcqOnly ? undefined : serializeLocalized(payload.activeVersion.modelAnswer),
    candidateTaskConstraints: serializeLocalized(payload.activeVersion.candidateTaskConstraints),
    assessmentBlueprint: payload.activeVersion.assessmentBlueprint ?? keptBlueprint ?? undefined,
    rubricVersionId: rubric?.id,
    promptTemplateVersionId: promptTemplate?.id,
    mcqSetVersionId: mcqSet?.id,
    submissionSchemaJson: payload.activeVersion.submissionSchema
      ? JSON.stringify(payload.activeVersion.submissionSchema)
      : undefined,
    assessmentPolicyJson: payload.activeVersion.assessmentPolicy
      ? JSON.stringify(payload.activeVersion.assessmentPolicy)
      : undefined,
  }, tx);
  // #1177 skive 3 (gjennomgangen): `replaceExisting` («Oppdater kurs», «Erstatt fra fil») gir arbeidstittelen og -beskrivelsen
  // fila sin tekst, som gjenopprettingen gjør. Ellers ville neste lagring uten tittelendring skrevet den gamle tittelen inn i et nytt
  // utkast, og neste publisering gitt deltakerne det gamle navnet tilbake.
  if (options.mode === "replaceExisting") {
    const writer = createAdminContentWriter(tx);
    await writer.updateModuleTitle(moduleId, serializeRequired(payload.module.title));
    await writer.updateModuleDetails(moduleId, { description: fileDescription ?? keptDescription });
  }

  // If the source had this module published (audit.publishedAt set), auto-
  // publish the imported version too. Matches the user's design choice for
  // audit-history preservation: if the source was live, the destination
  // should be live. Without this, imported modules end up as drafts and
  // participants get "module not available" when the course references them.
  //
  // v1.2.14 (#456): in-app duplisering passerer autoPublish=false så kopier alltid
  // starter som utkast — forfatter skal eksplisitt publisere etter gjennomgang.
  //
  // #896 S4: auto-publish is the third door into publishing, and the only one that can bring in
  // content no author ever reviewed here. If the package is missing a language, the import still
  // succeeds — failing the whole transaction over a translation gap would lose the import — but
  // the module stays a DRAFT. That is also the agreed import model: imported modules are drafts
  // and publishing is an explicit act. The author publishes it once the gaps are filled, and the
  // ordinary gate tells them which ones.
  // #956: SAME gate as the module-publish button and the cascade — `evaluateModulePublishGate`.
  // This door used to run only the translation checks, with its own field set: it skipped
  // `taskText` for MCQ_ONLY even when the text existed (the other doors gated it), and it never
  // ran the blueprint check, so `MCQ_COUNT_FAR_BELOW_BLUEPRINT` — the one blocking rule there —
  // did not exist on this door. A gate that checks fewer things here is a gate with a hole shaped
  // exactly like an import.
  const importGate = moduleImportGate(payload);
  const importTranslationIssues = importGate.issues.filter((issue) => issue.severity === "blocking");
  // `heldBackByTranslationGate` is reported to the caller, not just acted on locally. A course
  // import publishes the course after its modules; if a module was held back and the course goes
  // live anyway, the published course points at a module with no active version — participants get
  // "module not available", which is invariant I1 violated by the very gate meant to protect them.
  // #956: the name predates the shared gate; it now means «held back by the publish gate» — any
  // blocking issue, translation or blueprint. Kept for the API surface.
  const heldBackByTranslationGate =
    options.autoPublish !== false
    && Boolean(payload.activeVersion.audit?.publishedAt)
    && !importGate.valid;

  let published = false;
  if (options.autoPublish !== false && payload.activeVersion.audit?.publishedAt && !heldBackByTranslationGate) {
    await publishModuleVersion(moduleId, moduleVersion.id, options.actorId, tx);
    published = true;
  }

  // #1095: `published` sier om modulen har en levende versjon etter importen. Kursimporten trenger
  // det: en modul som reiste som utkast (kurseksporten bærer nyeste versjon) lander upublisert, og
  // da kan kurset ikke publiseres uten å bryte I1 — på samme måte som når publiseringsporten holder
  // modulen tilbake.
  return { moduleId, moduleVersionId: moduleVersion.id, heldBackByTranslationGate, published };
}

export async function importModuleFromEnvelope(
  envelope: ExportEnvelope,
  options: {
    actorId: string;
    mode: ImportMode;
    targetModuleId?: string;
    autoPublish?: boolean;
    // AA-5 (#653): agent-orchestrated imports carry a trace in the audit metadata.
    agent?: AgentAuthoringContext;
    // #1153: kalleren er et agent-token (`request.context.agentToken`). Da kobles ingen kopi: agenten lager nytt innhold. Ikke
    // `agent` over, som er revisjonsloggens spor og sendes for alle.
    viaAgentToken?: boolean;
  },
): Promise<{ moduleId: string; moduleVersionId: string; heldBackByTranslationGate: boolean; published: boolean }> {
  // #995: returtypen strupte flagget som faktisk ble returnert i runtime (den eksisterende
  // enhetstesten målte på det). Modulimport-ruta kunne derfor ikke fortelle kalleren at pakken ble
  // holdt tilbake — samme mønster som #957 for kurs, annen rute.
  if (envelope.scope !== "module" || !envelope.module) {
    throw new Error("Envelope is not a module export.");
  }
  const moduleEnvelope = envelope.module;

  // #796: the whole module graph (module + rubric/prompt/mcq versions + module version + publish) and its
  // import audit commit in ONE transaction. A failure on any step rolls the entire import back — no
  // standalone module, partial versions, or missing audit. Modules carry no blobs, so this is pure DB.
  // #934 skive 4a: innholdslåsen er det første transaksjonen gjør.
  return runContentWrite(
    async (tx) => {
      // #1153: «Dupliser» og en fil fra denne installasjonen kobler kopien til originalen. Ikke en agent (den lager nytt innhold).
      const copiedFromId = options.mode === "createNew" && !options.viaAgentToken ? envelope.origin?.moduleId ?? null : null;
      const result = await importModulePayload(moduleEnvelope, { ...options, copiedFromId }, tx);
      await recordAuditEvent(
        {
          entityType: auditEntityTypes.module,
          entityId: result.moduleId,
          action: auditActions.adminContent.moduleImported,
          actorId: options.actorId,
          metadata: {
            moduleId: result.moduleId,
            moduleVersionId: result.moduleVersionId,
            mode: options.mode,
            sourcePublishedAt: moduleEnvelope.activeVersion.audit.publishedAt ?? null,
            sourcePublishedBy: moduleEnvelope.activeVersion.audit.publishedBy ?? null,
            sourceVersionNo: moduleEnvelope.activeVersion.audit.sourceVersionNo ?? null,
            ...envelopeProvenanceAuditMetadata(envelope.provenance),
            ...agentAuthoringAuditMetadata(options.agent),
          },
        },
        tx,
      );
      return result;
    },
    { timeout: IMPORT_TX_TIMEOUT_MS },
  );
}

// Standalone learning-section import from an `a2-content-export/v1` envelope with `scope: "section"`
// (#916). Counterpart to GET /sections/:id/export-package.
//
// It deliberately reuses the SAME staging path the course import uses — `stageSectionAssets` writes
// the blobs (with #763's SVG sanitisation) before the transaction opens, and `persistStagedSection`
// creates the rows inside it. A second asset path for "the same thing but standalone" is exactly the
// duplication this codebase spent an epic removing.
//
// Two deliberate differences from a course-inlined section:
//   1. It lands UNPUBLISHED (#896 §9's rule for imported content: a human reviews before
//      participants read it). The publish gate (#916) then applies when the author publishes.
//   2. `replaceExisting` appends a NEW, inactive version to an existing section, so a live section
//      keeps serving its current version until the author reviews the import and publishes.
// #1095/#916: en ny, UPUBLISERT versjon på en seksjon som finnes. Den levende versjonen rører
// vi ikke; forfatteren publiserer den nye i seksjonens egen flate.
// #1163: tittelen følger med i versjonen (erstatter #931 pkt 3s `keepLiveTitle`). Deltakerne leser den publiserte versjonens
// tittel, så filas tittel kan alltid bli arbeidstittelen uten å nå noen før den er publisert.
async function appendInactiveSectionVersion(
  tx: ContentWriteTx,
  staged: StagedImportSection,
  targetSectionId: string,
): Promise<{ sectionVersionId: string; versionNo: number }> {
  // #1151: en arkivert seksjon får ingen ny versjon, verken fra seksjonsimporten eller fra kursets «Oppdater dette kurset».
  await assertNotArchived(tx, { type: "SECTION", id: targetSectionId });
  // #1179: neste nummer fra den felles funksjonen, så et forkastet nummer aldri brukes på nytt.
  const nextVersionNo = await nextSectionVersionNo(tx, targetSectionId);
  await tx.courseSection.update({
    where: { id: targetSectionId },
    data: { title: staged.title, updatedAt: new Date() },
  });
  const created = await tx.courseSectionVersion.create({
    data: {
      sectionId: targetSectionId,
      versionNo: nextVersionNo,
      title: staged.title,
      bodyMarkdown: staged.bodyMarkdown,
      publishedBy: null,
      publishedAt: null,
    },
    select: { id: true, versionNo: true },
  });
  for (const asset of staged.stagedAssets) {
    await tx.sectionAsset.create({ data: { id: asset.id, sectionId: targetSectionId, ...asset.rowData } });
  }
  return { sectionVersionId: created.id, versionNo: created.versionNo };
}

/**
 * #1140 etappe 4b: det «Oppdater dette kurset» bygger på. Har et publisert kurs et utkast, er det utkastets liste og felt (fila er
 * eksportert derfra, 4a); ellers kursets. `discussionsEnabled` og «Ta i bruk» (`shownMajor`) per element står her og ikke i fila,
 * og hentes herfra etter id når den nye lista bygges.
 */
type CourseUpdateGround = {
  course: { publishedAt: Date | null; contentRevision: number } | null;
  draft: { id: string; revision: number; payload: CourseDraftPayload } | null;
  items: CourseItemInput[];
};

async function readCourseUpdateGround(reader: DbTransactionClient | typeof prisma, courseId: string): Promise<CourseUpdateGround> {
  // Kurset leses FØR utkastet og elementene: kommer en lagring mellom, er telleren den gamle, og importen avvises etter låsen.
  const course = await reader.course.findUnique({ where: { id: courseId }, select: { publishedAt: true, contentRevision: true } });
  const draftRow = await findCourseDraft(reader, courseId);
  if (draftRow) {
    const payload = readCourseDraftPayload(draftRow);
    return { course, draft: { id: draftRow.id, revision: draftRow.revision, payload }, items: payload.items };
  }
  const rows = await createCourseRepository(reader).findAllCourseItems(courseId);
  const items: CourseItemInput[] = [];
  for (const row of rows) {
    if (row.itemType === "SECTION" && row.section) {
      items.push({ type: "SECTION", sectionId: row.section.id, discussionsEnabled: row.discussionsEnabled });
    } else if (row.itemType === "MODULE") {
      const moduleId = row.moduleId ?? row.module?.id;
      if (moduleId) items.push({ type: "MODULE", moduleId, discussionsEnabled: row.discussionsEnabled });
    }
  }
  return { course, draft: null, items };
}

/**
 * #1140 etappe 4b (produkteier 2026-12-12, avgjørelse 2): fila må være laget fra kursets nåværende utkast, eller fra kurset når det
 * ikke har utkast. Ellers avvises den, og ingenting skrives. Et upublisert kurs med en fil uten de nye feltene (fra før 4a, eller
 * fra et eldre skill) går som før: der skriver importen rett i kurset, og planens grunnlag sjekkes under låsen.
 */
function assertFileMadeFromCurrentEdition(
  courseId: string,
  origin: { contentRevision?: number; draft?: { id: string; revision: number } | null } | undefined,
  provenance: { producer: string } | undefined,
  ground: CourseUpdateGround,
): void {
  const carriesEdition = origin?.contentRevision !== undefined && origin.draft !== undefined;
  if (!carriesEdition) {
    if (ground.course?.publishedAt == null) return;
    if (provenance?.producer === "agent_authoring") {
      throw new ConflictError(
        "import_skill_outdated",
        "The file was made with an older edition of the skill, which leaves out what the platform needs to update the course safely. Nothing was imported. Get the newest edition of the skill, export the course again and put the new file into the chat you are using to update the course.",
        { courseId },
      );
    }
    throw courseChangedSinceExportError(courseId);
  }
  const same = ground.draft
    ? origin!.draft?.id === ground.draft.id && origin!.draft.revision === ground.draft.revision
    : origin!.draft === null && origin!.contentRevision === ground.course?.contentRevision;
  if (!same) throw courseChangedSinceExportError(courseId);
}

function courseChangedSinceExportError(courseId: string): ConflictError {
  return new ConflictError(
    "import_course_changed",
    "The course has changed since this file was exported, so nothing was imported. Export the course again and put the new file into the chat you are using to update the course.",
    { courseId },
  );
}

/**
 * #934 skive 4a: det en «Oppdater dette kurset»-plan bygger på, som én tekst: grunnlagets elementer i rekkefølge (med bryterne per
 * element), om kurset er publisert, kursets teller (`contentRevision`), utkastet (id og teller, #1140 4b), og for hvert element
 * planen oppdaterer, den aktive og den nyeste versjonen. Planen regnes
 * ut før innholdslåsen; inne i transaksjonen regnes dette ut på nytt, og er det endret, avvises importen (409).
 * Ellers kunne planen for eksempel lagt en ny versjon oppå en versjon noen publiserte i mellomtiden, eller tatt ut
 * et element som nettopp ble lagt inn.
 */
async function courseUpdateBasis(
  reader: DbTransactionClient | typeof prisma,
  plan: CourseUpdatePlan,
  // Det planen faktisk er regnet ut fra (QA-porten 2.131.0, runde 3). Leses grunnlaget på nytt etter planen, kan det
  // vise en lagring planen ikke så, og sammenligningen etter låsen slipper den utdaterte planen gjennom.
  ground: CourseUpdateGround,
): Promise<string> {
  // Telleren er med (QA-porten 2.131.0, runde 2): en lagring fra kursskjemaet som bare endret navn, innstillinger
  // eller diskusjonsbryteren per element, endrer verken elementene eller versjonene — men importen ville skrevet
  // over den. Telleren øker ved hver lagring, så den fanger alle.
  const course = ground.course;
  const entries: string[] = [];
  for (const entry of plan.entries) {
    if (entry.action !== "update") continue;
    if (entry.type === "SECTION") {
      const section = await reader.courseSection.findUnique({ where: { id: entry.targetId }, select: { activeVersionId: true } });
      const newest = await reader.courseSectionVersion.findFirst({ where: { sectionId: entry.targetId }, orderBy: { versionNo: "desc" }, select: { id: true } });
      entries.push(`SECTION:${entry.targetId}:${section?.activeVersionId ?? "-"}:${newest?.id ?? "-"}`);
    } else {
      const module = await reader.module.findUnique({ where: { id: entry.targetId }, select: { activeVersionId: true } });
      const newest = await reader.moduleVersion.findFirst({ where: { moduleId: entry.targetId }, orderBy: { versionNo: "desc" }, select: { id: true } });
      entries.push(`MODULE:${entry.targetId}:${module?.activeVersionId ?? "-"}:${newest?.id ?? "-"}`);
    }
  }
  return JSON.stringify({
    published: course?.publishedAt != null,
    revision: course?.contentRevision ?? null,
    draft: ground.draft ? `${ground.draft.id}:${ground.draft.revision}` : null,
    items: ground.items.map((item) => `${item.type}:${item.type === "MODULE" ? item.moduleId : item.sectionId}:${item.discussionsEnabled !== false}:${item.shownMajor ?? "-"}`),
    entries,
  });
}

export async function importSectionFromEnvelope(
  envelope: ExportEnvelope,
  options: {
    actorId: string;
    mode: ImportMode;
    targetSectionId?: string;
    agent?: AgentAuthoringContext;
    // #1153: kalleren er et agent-token; da kobles ingen kopi (som modulimporten).
    viaAgentToken?: boolean;
    // #937: sann når konvolutten ble laget av OSS rundt et fragment forfatteren lastet opp, ikke av
    // eksportøren. Da er `exportedAt` importtidspunktet — ikke et eksporttidspunkt.
    envelopeSynthesized?: boolean;
  },
): Promise<{ sectionId: string; sectionVersionId: string; assetCount: number }> {
  if (envelope.scope !== "section" || !envelope.section) {
    throw new Error("Envelope is not a section export.");
  }
  const payload = envelope.section;

  let targetSectionId: string | undefined;
  // #931 pkt 3: en LEVENDE seksjon beholder tittelen sin til forfatteren publiserer. #1163: det gjør den nå av seg selv —
  // tittelen ligger i den nye, upubliserte versjonen, og deltakerne leser den publiserte versjonens tittel.
  if (options.mode === "replaceExisting") {
    if (!options.targetSectionId) {
      throw new Error("targetSectionId is required when mode is replaceExisting.");
    }
    const existing = await prisma.courseSection.findUnique({
      where: { id: options.targetSectionId },
      select: { id: true, activeVersionId: true },
    });
    if (!existing) {
      throw new Error("Target section not found for replaceExisting.");
    }
    // #1151: en arkivert seksjon avvises i `appendInactiveSectionVersion`, etter låsen; bildene som alt er lastet opp, ryddes bort.
    targetSectionId = existing.id;
  }

  // #796's split: blob I/O BEFORE the transaction, DB rows inside it.
  const staged = await stageSectionForImport(payload, targetSectionId);

  try {
    return await runContentWrite(
      async (tx) => {
        let sectionId: string;
        if (targetSectionId) {
          // #934 skive 4a: om seksjonen er levende, avgjøres etter innholdslåsen — den kan være publisert eller
          // slettet mens bildene ble lastet opp.
          const current = await tx.courseSection.findUnique({ where: { id: targetSectionId }, select: { activeVersionId: true } });
          if (!current) throw new Error("Target section not found for replaceExisting.");
          // Content (and, #1163, title) becomes a new INACTIVE version — what participants see does not change
          // until the author publishes (and passes the gate).
          await appendInactiveSectionVersion(tx, staged, targetSectionId);
          sectionId = targetSectionId;
        } else {
          // Always a draft on this door, so the gate result adds nothing the caller does not
          // already know — the section is unpublished either way.
          ({ sectionId } = await persistStagedSection(tx, staged, options.actorId, {
            draft: true,
            agent: options.agent,
            // #1153: som modulimporten — `origin` fra fila, bare for en ny seksjon, ikke med agent-token.
            copiedFromId: options.viaAgentToken ? null : envelope.origin?.sectionId ?? null,
          }));
        }

        const latest = await tx.courseSectionVersion.findFirstOrThrow({
          where: { sectionId },
          orderBy: { versionNo: "desc" },
          select: { id: true },
        });

        await recordAuditEvent(
          {
            entityType: auditEntityTypes.courseSection,
            entityId: sectionId,
            action: auditActions.adminContent.sectionImported,
            actorId: options.actorId,
            metadata: {
              sectionId,
              sectionVersionId: latest.id,
              mode: options.mode,
              assetCount: staged.stagedAssets.length,
              sourcePublishedAt: payload.audit?.publishedAt ?? null,
              sourceVersionNo: payload.audit?.sourceVersionNo ?? null,
              // Uten dette ville revisjonsraden vært bit for bit lik en import av en EKTE
              // eksportpakke, og ingen kunne i ettertid sett at opphavsdataene var våre egne.
              // Føres bare når den er sann, så eksisterende rader ikke endrer form.
              ...(options.envelopeSynthesized ? { envelopeSynthesized: true, syntheticExportedAt: envelope.exportedAt } : {}),
              ...envelopeProvenanceAuditMetadata(envelope.provenance),
              ...agentAuthoringAuditMetadata(options.agent),
            },
          },
          tx,
        );

        return { sectionId, sectionVersionId: latest.id, assetCount: staged.stagedAssets.length };
      },
      { timeout: IMPORT_TX_TIMEOUT_MS },
    );
  } catch (error) {
    // Same reclaim contract as the course import: a rolled-back import leaves no orphaned blobs.
    if (staged.blobPaths.length > 0) {
      await reclaimAssetBlobs(staged.blobPaths);
    }
    throw error;
  }
}

export async function importCourseFromEnvelope(
  envelope: ExportEnvelope,
  options: {
    actorId: string;
    mode: ImportMode;
    targetCourseId?: string;
    // #1095: `updateExisting` skriver nye versjoner på seksjoner og moduler som kan ha andre eiere
    // enn kurset. Eierskapet sjekkes derfor PER ELEMENT, som seksjons- og modulimporten gjør, og
    // vakta trenger rollene (administrator går forbi). Uten roller behandles kalleren som vanlig
    // forfatter — strengt, ikke åpent.
    actorRoles?: string[];
    // #934 skive 3: `replaceExisting` bytter ut alt innholdet. Har noen kursbevis for kursets nåværende
    // hovedversjon, kreves forfatterens svar (mindre eller hovedversjon), som i dialogen. Uten kursbevis: som før.
    version?: CourseVersionChoice;
    // #934 skive 4b: tallet forfatteren bekreftet når en hovedversjon sender e-post til over 200 (se
    // `applyCourseVersionChange`).
    confirmEmailRecipients?: number;
    // #1140 etappe 4c: sporet etter et agent-token (`tokenId` fra forespørselen, `agentRunId`/`clientRef` når de sendes). Føres i
    // `course_imported`, i lagringen av utkastet og i raden for hvert element. Uten token: tomt, som før.
    agent?: AgentAuthoringContext;
  },
  // #957: samme form som søsterfunksjonene — `importModulePayload` (:336) og `persistStagedSection`
  // (:169) rapporterer begge `heldBackByTranslationGate` oppover. Kursimporten regnet ut flagget,
  // brukte det til å holde kurset som utkast, og kastet det så. Kommentaren over `anyContentHeldBack`
  // lovet at flagget «is reported to the caller, not just acted on locally» — nå gjør det det.
  // #1140 etappe 4b: `draft` er utkastet «Oppdater dette kurset» skrev til, når kurset er publisert.
): Promise<{ courseId: string; moduleIds: string[]; heldBackByTranslationGate: boolean; summary?: CourseUpdateSummary; draft?: { id: string; revision: number } }> {
  if (envelope.scope !== "course" || !envelope.course) {
    throw new Error("Envelope is not a course export.");
  }
  const payload = envelope.course;

  // #512: prefer the full mixed `items` sequence; fall back to the legacy modules-only list (v1 files).
  const orderedItems =
    payload.course.items && payload.course.items.length > 0
      ? [...payload.course.items].sort((a, b) => a.sortOrder - b.sortOrder)
      : null;

  // #1095: en oppdatering av kurset fila hører til. Planen regnes ut FØR noe skrives, mot kursets
  // nåværende elementer: hva blir ny versjon, hva opprettes, hva tas ut — og hva som er feil.
  let updatePlan: CourseUpdatePlan | null = null;
  // #1140 etappe 4b (produkteier 2026-12-12, avgjørelse 1): `clone`: elementet er ikke forfatterens (#903), og fila har endret det.
  // Det klones: et nytt, upublisert element med filas innhold tar plassen i lista. Originalen røres ikke. En seksjon får id-en sin
  // her, fordi bildene lastes opp under den før transaksjonen.
  const updateTargets = new Map<number, { targetId: string; clone?: { newSectionId?: string }; keep?: boolean }>();
  const keptUnownedIds: CourseUpdateSummary["keptUnownedIds"] = [];
  const unchangedIds: string[] = [];
  // #1140 etappe 4b: et PUBLISERT kurs får alt inn i utkastet (felt og liste), og ingenting deltakerne ser, endres før «Publiser».
  // Et upublisert kurs skrives det rett i, som før.
  let targetCourseIsPublished = false;
  let ground: CourseUpdateGround | null = null;
  let planBasis: string | null = null;
  // #1140 etappe 4b: `replaceExisting` for kurs er fjernet (planen, punkt 2). Ingen side og ikke skillet brukte den, og den byttet
  // ut alt innholdet i et kurs utenom utkastet. Ruta svarer det samme før fila leses; dette er for andre kallere.
  if (options.mode === "replaceExisting") {
    throw new DomainRuleError("import_mode_unsupported", "A course cannot be replaced from a file. Use updateExisting to update the course the file was exported from, or createNew.");
  }
  if (options.mode === "updateExisting") {
    // #999: domeneregler bærer koder, så klienten kan si det på brukerens språk.
    if (!options.targetCourseId) throw new DomainRuleError("import_target_required", "targetCourseId is required when mode is updateExisting.");
    if (!orderedItems) throw new DomainRuleError("import_items_required", "The file has no items; an update needs the full item sequence.");
    const originCourseId = payload.course.origin?.courseId;
    if (originCourseId && originCourseId !== options.targetCourseId) {
      throw new DomainRuleError("origin_mismatch", "The file was exported from a different course; it cannot update this one.", { originCourseId, targetCourseId: options.targetCourseId });
    }
    ground = await readCourseUpdateGround(prisma, options.targetCourseId);
    if (!ground.course) throw new DomainRuleError("import_target_not_found", "Target course not found for updateExisting.");
    targetCourseIsPublished = ground.course.publishedAt != null;
    // Et upublisert kurs med et utkast liggende igjen (avpublisert med utkast): som før, svaret låsen ville gitt.
    if (!targetCourseIsPublished && ground.draft) throw courseHasLeftoverDraftError(options.targetCourseId);
    // Avgjørelse 2: fila må være laget fra akkurat dette grunnlaget. Sjekkes FØR planen, så svaret er «eksporter på nytt» og ikke
    // en følgefeil av at lista er en annen (`origin_mismatch`).
    assertFileMadeFromCurrentEdition(options.targetCourseId, payload.course.origin, envelope.provenance, ground);
    const existingSectionIds = ground.items.flatMap((item) => (item.type === "SECTION" ? [item.sectionId] : []));
    const existingModuleItems = ground.items.flatMap((item) => (item.type === "MODULE" ? [{ moduleId: item.moduleId, shownMajor: item.shownMajor }] : []));
    updatePlan = planCourseUpdate(orderedItems, { sectionIds: existingSectionIds, moduleIds: existingModuleItems.map((item) => item.moduleId) });
    if (updatePlan.problems.length > 0) {
      throw new DomainRuleError("origin_mismatch", `The file does not match this course: ${updatePlan.problems.join("; ")}.`, { problems: updatePlan.problems });
    }
    // #934 skive 4a: planen over er regnet ut FØR innholdslåsen (fila må leses og bildene lastes opp utenfor
    // transaksjonen). Det den bygger på, sjekkes på nytt etter låsen; se `courseUpdateBasis`.
    planBasis = await courseUpdateBasis(prisma, updatePlan, ground);
    // #1140 etappe 4a: versjonen eksporten NÅ ville gitt av hver modul, for den som importerer (samme regel som eksporten:
    // utkastets liste med «Ta i bruk» når kurset har et utkast).
    const exportVersions = await findCourseModuleExportVersions(
      options.targetCourseId,
      existingModuleItems,
      { userId: options.actorId, roles: options.actorRoles ?? [] },
    );
    // #1140 etappe 5c: det samme for seksjonene kurset står på en eldre hovedversjon av (bare de er med i svaret).
    const sectionExportVersions = await findCourseSectionExportVersions(
      options.targetCourseId,
      ground.items.flatMap((item) => (item.type === "SECTION" ? [{ sectionId: item.sectionId, shownMajor: item.shownMajor }] : [])),
    );
    for (const entry of updatePlan.entries) {
      if (entry.action !== "update") continue;
      let currentVersionNo: number | null = null;
      let newestVersionId: string | null = null;
      let discardedUpTo: number | null = null;
      if (entry.type === "SECTION") {
        const section = await prisma.courseSection.findUnique({ where: { id: entry.targetId }, select: { discardedUpToVersionNo: true } });
        discardedUpTo = section?.discardedUpToVersionNo ?? null;
        const newest = await prisma.courseSectionVersion.findFirst({ where: { sectionId: entry.targetId }, orderBy: { versionNo: "desc" }, select: { id: true, versionNo: true } });
        currentVersionNo = newest?.versionNo ?? null;
        newestVersionId = newest?.id ?? null;
      } else {
        const module = await prisma.module.findUnique({ where: { id: entry.targetId }, select: { discardedUpToVersionNo: true } });
        discardedUpTo = module?.discardedUpToVersionNo ?? null;
        const newest = await prisma.moduleVersion.findFirst({ where: { moduleId: entry.targetId }, orderBy: { versionNo: "desc" }, select: { id: true, versionNo: true } });
        currentVersionNo = newest?.versionNo ?? null;
        newestVersionId = newest?.id ?? null;
      }
      // #1140 etappe 4a: versjonen eksporten nå ville gitt (moduler), og den «uendret» sammenlignes mot. Seksjoner: den nyeste, som før.
      const exportVersion = entry.type === "MODULE" ? exportVersions.get(entry.targetId) ?? null : null;
      // #1140 etappe 5c: en seksjon kurset står på en eldre hovedversjon av: versjonen kurset viser, som eksporten gir.
      const sectionExportVersion = entry.type === "SECTION" ? sectionExportVersions.get(entry.targetId) ?? null : null;
      const compareVersionId = exportVersion?.versionId ?? sectionExportVersion?.versionId ?? newestVersionId;
      // #1179 (produkteier 29.11.2026, spørsmål 4): fila har med et utkast som er forkastet siden (nummeret er over det som finnes,
      // men ikke over det forkastingen slettet). Avvis, så en forkasting ikke angres ved et uhell; forfatteren eksporterer på nytt.
      const discarded = entry.exportedVersionNo !== undefined
        && discardedUpTo !== null
        && entry.exportedVersionNo > (currentVersionNo ?? 0)
        && entry.exportedVersionNo <= discardedUpTo;
      // Utdatert fil: elementet er endret etter eksporten (noen har justert det i plattformen, eller en
      // annen fil kom først). Da ville denne fila skrive over den endringen uten at forfatteren vet det.
      // Avvis; forfatteren eksporterer på nytt og justerer den fila.
      // Sjekkes FØR eierskapet: også et element forfatteren ikke eier, byttes ut fra fila — og
      // kopiens v2 ville da manglet eierens siste retting.
      // #1140 etappe 4a: for en modul er regelen at eksporten NÅ ville gitt en annen versjon enn fila bærer
      // (`findCourseModuleExportVersions`). Den gamle regelen, «nyere enn den nyeste», ville avvist hver modul kurset står på en
      // eldre hovedversjon av, og godtatt en fil med andres utkast som eksporten ikke lenger gir.
      const stale = entry.exportedVersionNo !== undefined && !discarded && (
        entry.type === "MODULE"
          ? exportVersion !== null && exportVersion.versionNo !== entry.exportedVersionNo
          : sectionExportVersion !== null
            ? sectionExportVersion.versionNo !== entry.exportedVersionNo
            : currentVersionNo !== null && currentVersionNo > entry.exportedVersionNo
      );
      if (stale) {
        const nowVersionNo = exportVersion?.versionNo ?? sectionExportVersion?.versionNo ?? currentVersionNo;
        throw new DomainRuleError("origin_stale", `The file is out of date: ${entry.type.toLowerCase()} ${entry.targetId} is at version ${nowVersionNo}, the file was exported at version ${entry.exportedVersionNo}.`, {
          type: entry.type,
          id: entry.targetId,
          exportedVersionNo: entry.exportedVersionNo,
          currentVersionNo: nowVersionNo,
        });
      }
      if (discarded) {
        throw new DomainRuleError("origin_discarded", `The file has a draft that was discarded: ${entry.type.toLowerCase()} ${entry.targetId} version ${entry.exportedVersionNo}. Export again.`, {
          type: entry.type,
          id: entry.targetId,
          exportedVersionNo: entry.exportedVersionNo,
          currentVersionNo,
        });
      }
      // Eierskap per element: kursets eier kan ha satt inn en annen forfatters modul eller seksjon
      // (#903). Den får ikke ny versjon herfra uten at forfatteren eier den (eller er administrator)
      // — samme vakt som `POST /sections/import` og `POST /modules/import` med `replaceExisting`.
      // #1140 etappe 4b (produkteier 2026-12-12, avgjørelse 1 og 3): et element forfatteren ikke eier, KLONES når fila har endret
      // det. Klonen er et nytt, upublisert element med filas innhold, og tar plassen i lista (i utkastet for et publisert kurs).
      // Originalen røres ikke: ingen arkivering, ingen flytting av lesinger, og det deltakerne har gjort i originalen, teller ikke
      // for klonen. Før 4b ble elementet byttet med en kopi rett i kurset, med den levende versjonen som publisert v1.
      // Bare når fila faktisk ENDRET elementet: skillet leverer hele kurset ordrett, og en klon av et uendret element ville
      // nullstilt deltakernes fullføring for ingenting.
      const fileItem = orderedItems[entry.index]!;
      try {
        await assertContentOwnership({
          contentType: entry.type,
          contentId: entry.targetId,
          actorUserId: options.actorId,
          roles: options.actorRoles ?? [],
        });
      } catch (error) {
        if (!(error instanceof ForbiddenError)) throw error;
        const queries = await import("./adminContentQueries.js");
        if (entry.type === "SECTION" && fileItem.type === "SECTION") {
          const newest = compareVersionId ? await queries.buildSectionExportPayload(entry.targetId, undefined, compareVersionId) : null;
          // Fila er lest gjennom skjemaet (standardverdier, ukjente nøkler); den ferske pakken må samme vei.
          // Bare det byttet faktisk BRUKER teller: tittel, brødtekst og bilder. #1163: tittelen er en del av versjonen (kopiens
          // v2 får filas tittel, deltakerne ser v1s til den er publisert), så en ren tittelendring er en endring som andre.
          const brukt = sectionUpdateComparable;
          if (newest && samePayload(brukt(sectionExportPayloadSchema.parse(newest)), brukt(fileItem.section))) {
            keptUnownedIds.push({ type: "SECTION", id: entry.targetId, reason: "unchanged" });
            updateTargets.set(entry.index, { targetId: entry.targetId, keep: true });
            continue;
          }
          updateTargets.set(entry.index, { targetId: entry.targetId, clone: { newSectionId: randomUUID() } });
        } else if (entry.type === "MODULE" && fileItem.type === "MODULE") {
          // #1140 etappe 4a: mot versjonen eksporten gir (`compareVersionId`), ikke den nyeste: eierens utkast reiser ikke med fila.
          const newest = compareVersionId ? (await queries.buildModuleExportEnvelope(entry.targetId, { userId: null, email: null }, compareVersionId)).module ?? null : null;
          // Samme mål som for forfatterens egne moduler under (`moduleUpdateComparable`): versjonen, tittelen og beskrivelsen. Før
          // 2.214.0 telte bare versjonen her, så en ren tittelendring på en annens modul forsvant stille (QA-porten, runde 2).
          if (newest && samePayload(moduleUpdateComparable(moduleExportPayloadSchema.parse(newest), fileItem.module), moduleUpdateComparable(fileItem.module, fileItem.module))) {
            keptUnownedIds.push({ type: "MODULE", id: entry.targetId, reason: "unchanged" });
            updateTargets.set(entry.index, { targetId: entry.targetId, keep: true });
            continue;
          }
          updateTargets.set(entry.index, { targetId: entry.targetId, clone: {} });
        }
        continue;
      }
      // Forfatterens eget element, uendret i fila: ingen ny versjon. Samme mål som for fremmede
      // elementer — det byttet/oppdateringen faktisk bruker (brødtekst og bilder; modulversjonen).
      if (compareVersionId) {
        const queries = await import("./adminContentQueries.js");
        let same = false;
        if (entry.type === "SECTION" && fileItem.type === "SECTION") {
          const newest = sectionExportPayloadSchema.parse(await queries.buildSectionExportPayload(entry.targetId, undefined, compareVersionId));
          // #1163: tittelen teller alltid — den er en del av versjonen oppdateringen ville lagt klar.
          same = samePayload(sectionUpdateComparable(newest), sectionUpdateComparable(fileItem.section));
        } else if (entry.type === "MODULE" && fileItem.type === "MODULE") {
          // #1140 etappe 4a: mot versjonen eksporten gir, som over.
          const newest = (await queries.buildModuleExportEnvelope(entry.targetId, { userId: null, email: null }, compareVersionId)).module;
          // #1177 skive 2: tittelen og beskrivelsen er en del av versjonen oppdateringen ville lagt klar (`replaceExisting` tar
          // fila sin tekst inn i den nye versjonen), som for seksjonene. En fil uten beskrivelse teller som uendret på den.
          same = Boolean(newest) && samePayload(moduleUpdateComparable(moduleExportPayloadSchema.parse(newest), fileItem.module), moduleUpdateComparable(fileItem.module, fileItem.module));
        }
        if (same) {
          unchangedIds.push(entry.targetId);
          updateTargets.set(entry.index, { targetId: entry.targetId, keep: true });
          continue;
        }
      }
      // #1140 etappe 4a (planen, punkt 1): en egen modul fila har endret, som kurset står på en eldre hovedversjon av (kurset på 1,
      // modulen på 2). Fila bærer den eldre linjas tekst, og en ny versjon ville lagt den oppå den nyeste: den ville gått ut som en
      // versjon kurset aldri får, med den eldre teksten. Avvis; forfatteren tar i bruk den nyeste i kursbyggeren og eksporterer på nytt.
      if (exportVersion?.olderLine) {
        const title = (await prisma.module.findUnique({ where: { id: entry.targetId }, select: { title: true } }))?.title ?? null;
        throw new DomainRuleError("import_module_older_line", `The course shows an older major version of module ${entry.targetId}. Adopt the newest in the course builder, export again and make the change there.`, {
          type: "MODULE",
          id: entry.targetId,
          title,
        });
      }
      // #1140 etappe 5c: det samme for en egen seksjon fila har endret, som kurset står på en eldre hovedversjon av. En ny versjon
      // legger seg alltid på seksjonens nyeste linje, som kurset ikke viser.
      if (sectionExportVersion) {
        const title = (await prisma.courseSection.findUnique({ where: { id: entry.targetId }, select: { title: true } }))?.title ?? null;
        throw new DomainRuleError("import_section_older_line", `The course shows an older major version of section ${entry.targetId}. Adopt the newest in the course builder, export again and make the change there.`, {
          type: "SECTION",
          id: entry.targetId,
          title,
        });
      }
      updateTargets.set(entry.index, { targetId: entry.targetId });
    }
  }

  // #796: STAGE every section's asset blobs BEFORE the transaction — blob I/O must not happen inside the
  // DB tx (a B1 pool must not hold a connection open across uploads, and the tx would blow its timeout).
  // Each staged section carries its pre-generated id + remapped markdown so the graph builds atomically.
  const stagedSections = new Map<number, StagedImportSection>();
  const stagedBlobPaths: string[] = [];
  if (orderedItems) {
    for (let i = 0; i < orderedItems.length; i += 1) {
      const entry = orderedItems[i];
      if (entry.type === "SECTION") {
        const target = updateTargets.get(i);
        if (target?.keep) continue;
        if (target?.clone?.newSectionId) {
          // #1140 etappe 4b: klonen får sin egen id, og filas bilder lastes opp under den.
          const staged = await stageSectionForImport(entry.section, target.clone.newSectionId);
          stagedSections.set(i, staged);
          stagedBlobPaths.push(...staged.blobPaths);
          continue;
        }
        // #1095: en seksjon som finnes, får bildene sine under sin egen id (#916).
        const staged = await stageSectionForImport(entry.section, target?.targetId);
        stagedSections.set(i, staged);
        stagedBlobPaths.push(...staged.blobPaths);
      }
    }
  }

  try {
    // #796: build (or extend) the whole course graph — course, sections + their asset rows, modules +
    // their version graphs, the ordered items, the publish flip, and the import audit — in ONE
    // transaction. A failure on any item rolls the entire import back (no standalone modules/sections,
    // partial versions, or a course with no final audit).
    return await runContentWrite(
      async (tx) => {
        // #1151: et arkivert målkurs, rett etter låsen, før kursraden og elementene skrives.
        if (options.mode !== "createNew" && options.targetCourseId) {
          await assertNotArchived(tx, { type: "COURSE", id: options.targetCourseId });
        }
        let courseId: string;
        let courseTextChanged = false;
        if (options.mode === "updateExisting" && updatePlan && planBasis !== null) {
          // #934 skive 4a: har kurset eller et av elementene endret seg siden planen ble laget (noen lagret
          // kurset, publiserte et element, eller la klar en ny versjon), bygger planen på noe som ikke finnes
          // lenger. Da skrives ingenting (409); forfatteren importerer på nytt.
          // #1140 etappe 4b: grunnlaget (utkastet eller kurset) leses på nytt under låsen, så et utkast som er lagret, publisert
          // eller forkastet i mellomtiden, også gir 409.
          const now = await courseUpdateBasis(tx, updatePlan, await readCourseUpdateGround(tx, options.targetCourseId!));
          if (now !== planBasis) {
            throw new ConflictError(
              "import_target_changed",
              "The course changed while the file was being prepared. Import the file again; nothing was changed.",
            );
          }
        }
        if (options.mode === "updateExisting") {
          const existing = await tx.course.findUnique({ where: { id: options.targetCourseId! }, select: { id: true, title: true, description: true } });
          if (!existing) throw new DomainRuleError("import_target_not_found", "Target course not found for updateExisting.");
          courseId = options.targetCourseId!;
          // #1140 etappe 4b: et PUBLISERT kurs får feltene inn i utkastet (under, sammen med lista). Kursraden røres ikke, og
          // kurset får ingen versjon her: den avgjøres én gang, ved «Publiser».
          if (!targetCourseIsPublished) {
            // #934 skive 3: navn eller beskrivelse endret er en mindre versjon, som i kursskjemaet. Økningen
            // gjøres etter innholdet under: endres også rekkefølgen, er det den som gir versjonen (én per import).
            const newTitle = serializeRequired(payload.course.title);
            const newDescription = serializeLocalized(payload.course.description);
            // En fil uten beskrivelse lar beskrivelsen stå (Prisma hopper over `undefined`) — ingen endring.
            courseTextChanged =
              !sameLocalizedText(newTitle, existing.title) ||
              (newDescription !== undefined && !sameLocalizedText(newDescription, existing.description));
            // Kursets egne felt følger fila; publiseringstilstanden rører vi ikke.
            await tx.course.update({
              where: { id: courseId },
              data: {
                title: newTitle,
                description: newDescription,
                // 2.215.0: en fil uten nivå lar nivået stå, som for et publisert kurs (der utkastet arver det). Før ble det tømt.
                ...(payload.course.certificationLevel ? { certificationLevel: serializeLocalized(payload.course.certificationLevel as LocalizedText) } : {}),
                ...(payload.course.sortOrder !== undefined ? { sortOrder: payload.course.sortOrder } : {}),
              },
            });
          }
        } else {
          const newCourse = await createCourse(
            {
              title: serializeRequired(payload.course.title),
              description: serializeLocalized(payload.course.description),
              certificationLevel: payload.course.certificationLevel
                ? serializeLocalized(payload.course.certificationLevel as LocalizedText)
                : null,
              sortOrder: payload.course.sortOrder ?? undefined,
              actorId: options.actorId,
              // #1153: et kurs eksportert fra denne installasjonen og importert som nytt, er en kopi av det.
              copiedFromId: payload.course.origin?.courseId ?? null,
            },
            tx,
          );
          courseId = newCourse.id;
        }

        // Each inlined module payload is imported via createNew (a course import never replaces existing
        // modules — that would conflate two different collision questions). Sections are recreated likewise.
        const importedModuleIds: string[] = [];
        let sectionCount = 0;
        // #896 S4: set when any module in this course could not be auto-published because it is
        // missing a locale. The course must then stay a draft too.
        let anyContentHeldBack = false;
        // #1095: en modul som landet upublisert holder kurset tilbake BARE når fila ber om at kurset
        // publiseres. Et kurs som var utkast ved kilden (skillets filer har ingen publiseringsdato
        // på modulene), er utkast fordi kilden var det — ikke «holdt tilbake» (#957 skiller de to).
        const courseWantsPublish = Boolean(payload.course.audit?.publishedAt);
        // #934 skive 3/4b: et nytt kurs (som aldri har vært ute) spør om versjonen, med forfatterens svar og — for en
        // hovedversjon som sender e-post til mange — tallet hen bekreftet.
        const newCourseVersionRequest: CourseVersionRequest = {
          kind: "question",
          answer: options.version,
          confirmEmailRecipients: options.confirmEmailRecipients,
        };

        const summary: CourseUpdateSummary = { updatedSections: 0, updatedModules: 0, createdSections: 0, createdModules: 0, removedSections: 0, removedModules: 0, clonedIds: [], keptUnownedIds, unchangedIds };
        let savedDraft: { id: string; revision: number } | null = null;
        if (orderedItems && updatePlan && ground) {
          // #1095: oppdatering. Ny versjon på det fila kjenner igjen, utkast av det nye, og den nye
          // rekkefølgen. Ingenting publiseres her. Hvert element får sitt eget revisjonsspor, som når
          // det importeres alene — kursraden alene sier ikke HVILKE elementer som fikk ny versjon.
          const courseItemInputs: CourseItemInput[] = [];
          // #1140 etappe 4b (planlesingen, MÅ 3): diskusjon av/på og «Ta i bruk» per element står i grunnlaget, ikke i fila. De
          // hentes derfra etter id, så en import ikke nullstiller dem. En klon arver diskusjonsbryteren fra elementet den
          // erstatter; «Ta i bruk» gjelder originalens hovedversjoner og følger ikke med. Et nytt element får standardene.
          const groundItems = new Map(ground.items.map((item) => [`${item.type}:${item.type === "MODULE" ? item.moduleId : item.sectionId}`, item]));
          const sectionItem = (sectionId: string, fromId = sectionId): CourseItemInput => {
            const known = groundItems.get(`SECTION:${fromId}`);
            // #1140 etappe 5c: «Ta i bruk» står i utkastet, som for moduler. En klon er et nytt element og arver den ikke.
            const shownMajor = fromId === sectionId && known?.type === "SECTION" ? known.shownMajor : undefined;
            return { type: "SECTION", sectionId, ...(known?.discussionsEnabled === false ? { discussionsEnabled: false } : {}), ...(shownMajor !== undefined ? { shownMajor } : {}) };
          };
          const moduleItem = (moduleId: string, fromId = moduleId): CourseItemInput => {
            const known = groundItems.get(`MODULE:${fromId}`);
            const shownMajor = fromId === moduleId && known?.type === "MODULE" ? known.shownMajor : undefined;
            return { type: "MODULE", moduleId, ...(known?.discussionsEnabled === false ? { discussionsEnabled: false } : {}), ...(shownMajor !== undefined ? { shownMajor } : {}) };
          };
          // Avgjørelse 4: klonen eies av kursets eiere slik de er nå (den som importerer, er en av dem, og er alt eier som
          // oppretter). Da gir en medeiers neste runde en ny versjon på klonen, ikke en klon av klonen.
          const courseOwnerIds = await listContentOwnerUserIds("COURSE", courseId, tx);
          const giveCloneToCourseOwners = async (contentType: "MODULE" | "SECTION", contentId: string) => {
            for (const ownerUserId of courseOwnerIds) {
              await addContentOwner({ contentType, contentId, ownerUserId, actorUserId: options.actorId }, tx);
            }
          };
          const elementAudit = async (entityType: AuditEntityType, entityId: string, action: AuditAction, metadata: Record<string, unknown>) => {
            await recordAuditEvent(
              { entityType, entityId, action, actorId: options.actorId, metadata: { mode: "updateExisting", courseId, ...metadata, ...agentAuthoringAuditMetadata(options.agent) } },
              tx,
            );
          };
          for (let i = 0; i < orderedItems.length; i += 1) {
            const entry = orderedItems[i];
            const target = updateTargets.get(i);
            if (target?.keep) {
              // Uendret i fila (eget eller fremmed): står som det er.
              courseItemInputs.push(entry.type === "SECTION" ? sectionItem(target.targetId) : moduleItem(target.targetId));
              if (entry.type === "SECTION") sectionCount += 1;
              continue;
            }
            if (target?.clone && entry.type === "SECTION") {
              // Ikke forfatterens, og endret i fila: klonen (se planen over). Upublisert, med filas tittel, tekst og bilder.
              // #1153 (avgjørelse 5): klonen kobles til originalen (`copiedFromId`).
              const staged = stagedSections.get(i);
              const cloneId = target.clone.newSectionId;
              if (!staged || !cloneId) throw new Error("Internal: section was not staged before the import transaction.");
              await persistStagedSection(tx, staged, options.actorId, { draft: true, copiedFromId: target.targetId });
              await giveCloneToCourseOwners("SECTION", cloneId);
              courseItemInputs.push(sectionItem(cloneId, target.targetId));
              sectionCount += 1;
              summary.clonedIds.push({ type: "SECTION", originalId: target.targetId, cloneId });
              await elementAudit(auditEntityTypes.courseSection, cloneId, auditActions.adminContent.sectionImported, {
                sectionId: cloneId,
                created: true,
                clonedFrom: target.targetId,
                assetCount: staged.stagedAssets.length,
              });
              continue;
            }
            if (target?.clone && entry.type === "MODULE") {
              const cloneId = (await importModulePayload(entry.module, { actorId: options.actorId, mode: "createNew", autoPublish: false, copiedFromId: target.targetId }, tx)).moduleId;
              await giveCloneToCourseOwners("MODULE", cloneId);
              courseItemInputs.push(moduleItem(cloneId, target.targetId));
              importedModuleIds.push(cloneId);
              summary.clonedIds.push({ type: "MODULE", originalId: target.targetId, cloneId });
              await elementAudit(auditEntityTypes.module, cloneId, auditActions.adminContent.moduleImported, {
                moduleId: cloneId,
                created: true,
                clonedFrom: target.targetId,
              });
              continue;
            }
            if (entry.type === "SECTION") {
              const staged = stagedSections.get(i);
              if (!staged) throw new Error("Internal: section was not staged before the import transaction.");
              if (target) {
                const version = await appendInactiveSectionVersion(tx, staged, target.targetId);
                courseItemInputs.push(sectionItem(target.targetId));
                summary.updatedSections += 1;
                await elementAudit(auditEntityTypes.courseSection, target.targetId, auditActions.adminContent.sectionImported, {
                  sectionId: target.targetId,
                  sectionVersionId: version.sectionVersionId,
                  versionNo: version.versionNo,
                  assetCount: staged.stagedAssets.length,
                });
              } else {
                await persistStagedSection(tx, staged, options.actorId, { draft: true });
                courseItemInputs.push({ type: "SECTION", sectionId: staged.sectionId });
                summary.createdSections += 1;
                await elementAudit(auditEntityTypes.courseSection, staged.sectionId, auditActions.adminContent.sectionImported, {
                  sectionId: staged.sectionId,
                  created: true,
                  assetCount: staged.stagedAssets.length,
                });
              }
              sectionCount += 1;
            } else if (target) {
              const imported = await importModulePayload(entry.module, { actorId: options.actorId, mode: "replaceExisting", targetModuleId: target.targetId, autoPublish: false }, tx);
              courseItemInputs.push(moduleItem(imported.moduleId));
              importedModuleIds.push(imported.moduleId);
              summary.updatedModules += 1;
              await elementAudit(auditEntityTypes.module, imported.moduleId, auditActions.adminContent.moduleImported, { moduleId: imported.moduleId, moduleVersionId: imported.moduleVersionId });
            } else {
              const imported = await importModulePayload(entry.module, { actorId: options.actorId, mode: "createNew", autoPublish: false }, tx);
              importedModuleIds.push(imported.moduleId);
              summary.createdModules += 1;
              // #1140 etappe 4b: en ny modul står i lista der fila har den, også for et publisert kurs: der er lista utkastets,
              // og modulen går ut som 1.0 med kursets «Publiser» (2.209.0). Før 4b ble den liggende utenfor kurset.
              courseItemInputs.push(moduleItem(imported.moduleId));
              await elementAudit(auditEntityTypes.module, imported.moduleId, auditActions.adminContent.moduleImported, {
                moduleId: imported.moduleId,
                moduleVersionId: imported.moduleVersionId,
                created: true,
              });
            }
          }
          summary.removedSections = updatePlan.removed.sectionIds.length;
          summary.removedModules = updatePlan.removed.moduleIds.length;
          if (targetCourseIsPublished) {
            // #1140 etappe 4b: feltene og lista skrives til kursets UTKAST, med den samme skriveren og de samme sjekkene som
            // kursskjemaet (`PUT …/draft`). Fila gir navn, beskrivelse, nivå, plassering og lista; synlighet, tema og diskusjon står
            // som i grunnlaget (utkastets, eller utelatt = som publisert). Kurset får ingen versjon her. Skriveren sjekker på nytt
            // at utkastet (id og teller) eller kursets teller er det planen ble laget fra.
            const { items: _groundItems, ...groundFields } = ground.draft?.payload ?? { items: [] };
            const draftPayload = courseDraftPayloadSchema.parse({
              ...groundFields,
              title: payload.course.title,
              // En fil uten beskrivelse eller nivå lar dem stå som i grunnlaget.
              ...(payload.course.description != null ? { description: payload.course.description } : {}),
              ...(payload.course.certificationLevel ? { certificationLevel: payload.course.certificationLevel } : {}),
              ...(payload.course.sortOrder !== undefined ? { sortOrder: payload.course.sortOrder } : {}),
              items: courseItemInputs,
            });
            const saved = await saveCourseDraftLocked(tx, {
              courseId,
              payload: draftPayload,
              loaded: ground.draft ? { draftId: ground.draft.id, revision: ground.draft.revision } : { expectedRevision: ground.course!.contentRevision },
              actorId: options.actorId,
              source: "import",
              agent: options.agent,
              checkUsable: async (client) => {
                await assertCourseItemsUsable(client, draftPayload.items);
                await assertCourseItemMajorsAllowed(client, courseId, draftPayload.items);
              },
            });
            savedDraft = { id: saved.id, revision: saved.revision };
          } else {
            // Et upublisert kurs: rett i kurset, som før. Mindre versjon; de nye versjonene får spørsmålet når kurset publiseres.
            const itemsBump = await setCourseItems(courseId, courseItemInputs, { actorId: options.actorId, agent: options.agent, versionRequest: { kind: "minor" } }, tx);
            if (courseTextChanged && !itemsBump) {
              await applyCourseVersionChange(tx, courseId, { kind: "minor" }, NO_SECTION_SNAPSHOT, options.actorId);
            }
          }
        } else if (orderedItems) {
          const courseItemInputs: CourseItemInput[] = [];
          for (let i = 0; i < orderedItems.length; i += 1) {
            const entry = orderedItems[i];
            if (entry.type === "SECTION") {
              const staged = stagedSections.get(i);
              if (!staged) throw new Error("Internal: section was not staged before the import transaction.");
              // #1153: et nytt kurs fra fil kobler elementene til originalene (`origin` per element) når de finnes her.
              const persisted = await persistStagedSection(tx, staged, options.actorId, { copiedFromId: entry.origin?.sectionId ?? null });
              // A held-back section has no active version, so publishing the course around it would
              // ship a blank page the participant can still mark as read. Same rule as modules.
              if (persisted.heldBackByTranslationGate) anyContentHeldBack = true;
              courseItemInputs.push({ type: "SECTION", sectionId: staged.sectionId });
              sectionCount += 1;
            } else {
              const imported = await importModulePayload(entry.module, { actorId: options.actorId, mode: "createNew", copiedFromId: entry.origin?.moduleId ?? null }, tx);
              if (imported.heldBackByTranslationGate || (courseWantsPublish && !imported.published)) anyContentHeldBack = true;
              courseItemInputs.push({ type: "MODULE", moduleId: imported.moduleId });
              importedModuleIds.push(imported.moduleId);
            }
          }
          await setCourseItems(courseId, courseItemInputs, { actorId: options.actorId, versionRequest: newCourseVersionRequest }, tx);
        } else {
          const importedModules: Array<{ moduleId: string; sortOrder: number }> = [];
          for (const item of payload.course.modules ?? []) {
            const imported = await importModulePayload(item.module, { actorId: options.actorId, mode: "createNew" }, tx);
            if (imported.heldBackByTranslationGate || (courseWantsPublish && !imported.published)) anyContentHeldBack = true;
            importedModules.push({ moduleId: imported.moduleId, sortOrder: item.sortOrder });
          }
          importedModules.sort((a, b) => a.sortOrder - b.sortOrder);
          importedModuleIds.push(...importedModules.map((m) => m.moduleId));
          await setCourseModules(
            courseId,
            importedModules.map((m) => ({ moduleId: m.moduleId, sortOrder: m.sortOrder })),
            tx,
            options.actorId,
            newCourseVersionRequest,
          );
        }

        // Same publish-state-preservation rule as for modules: if the source course was published, publish
        // the destination too — AFTER the items exist so the has-modules check passes.
        //
        // #896 S4: unless a module was held back by the translation gate. publishCourse only checks
        // that a module item EXISTS, not that it is publishable, so publishing here would commit a
        // live course whose module has no active version — the participant hits "module not
        // available". The course waits with its modules; the author publishes both once the gaps
        // are filled.
        // #1178 skive 2: kursets eget navn og beskrivelse gjennom samme port som «Publiser». Mangler et språk, holdes kurset
        // tilbake som når en modul mangler et (#896 S4), og importen meldes som holdt tilbake. `publishCourse` ville avvist og
        // stoppet hele importen. En oppdatering (`updatePlan`) rører ikke publiseringen og spørres ikke (kjent mangel, planen).
        if (!updatePlan && payload.course.audit?.publishedAt && !anyContentHeldBack) {
          const courseText = await tx.course.findUnique({ where: { id: courseId }, select: { title: true, description: true } });
          if (courseTextGateIssues({ title: courseText?.title ?? null, description: courseText?.description ?? null }).length > 0) anyContentHeldBack = true;
        }

        if (updatePlan) {
          // #1095: en oppdatering rører ikke publiseringstilstanden — verken kursets eller
          // elementenes. Produkteier: «det bør en bevisst handling til for å publisere dem».
        } else if (payload.course.audit?.publishedAt && !anyContentHeldBack) {
          await publishCourse(courseId, options.actorId, tx);
        } else if (anyContentHeldBack) {
          // ⚠️ #996: å HOPPE OVER publiseringen er ikke det samme som å sørge for at kurset er
          // upublisert. Regelen ble skrevet for `replaceExisting`, der målkurset kunne være publisert fra før; den veien er
          // fjernet for kurs (#1140 etappe 4b). Et nytt kurs starter upublisert, så dette er et sikkerhetsnett.
          // #1003: en livssyklusovergang skal ha sitt eget spor, i samme transaksjon (#961 for
          // seksjonssletting). Uten den kunne et kurs tas av lufta av en import og republiseres senere,
          // og revisjonshistorikken viste aldri at det var nede — og hvorfor. Bare når kurset faktisk
          // VAR publisert; en no-op skal ikke se ut som en overgang.
          const before = await tx.course.findUnique({ where: { id: courseId }, select: { publishedAt: true } });
          await tx.course.update({ where: { id: courseId }, data: { publishedAt: null } });
          if (before?.publishedAt) {
            await recordAuditEvent(
              {
                entityType: auditEntityTypes.course,
                entityId: courseId,
                action: auditActions.course.unpublished,
                actorId: options.actorId,
                metadata: {
                  courseId,
                  reason: "import_translation_gate_holdback",
                  previousPublishedAt: before.publishedAt.toISOString(),
                  mode: options.mode,
                },
              },
              tx,
            );
          }
        }

        await recordAuditEvent(
          {
            entityType: auditEntityTypes.course,
            entityId: courseId,
            action: auditActions.adminContent.courseImported,
            actorId: options.actorId,
            metadata: {
              courseId,
              mode: options.mode,
              ...(updatePlan ? { summary } : {}),
              // #1140 etappe 4b: utkastet importen skrev til (publisert kurs). Uten: skrevet rett i kurset.
              ...(savedDraft ? { draftId: savedDraft.id, draftRevision: savedDraft.revision } : {}),
              moduleCount: importedModuleIds.length,
              // #1033: modulene i et kursimport har ingen egen importrad — uten id-ene her kunne
              // ingen måling knytte et spørsmål til pakken det kom med.
              moduleIds: importedModuleIds,
              sectionCount,
              sourcePublishedAt: payload.course.audit.publishedAt ?? null,
              ...envelopeProvenanceAuditMetadata(envelope.provenance),
              // #1140 etappe 4c: et ekte token vinner over filas egen påstand (samme rekkefølge som modulimporten).
              ...agentAuthoringAuditMetadata(options.agent),
            },
          },
          tx,
        );

        // #957: uten flagget her får forfatteren `201 Created` og et kurs som ligger som utkast,
        // uten et ord om hvorfor. `anyContentHeldBack` er den ENESTE kilden til den forklaringen —
        // den utledes ikke av kursets tilstand alene (et kurs kan også være utkast fordi kilden
        // var det).
        return { courseId, moduleIds: importedModuleIds, heldBackByTranslationGate: anyContentHeldBack, ...(updatePlan ? { summary } : {}), ...(savedDraft ? { draft: savedDraft } : {}) };
      },
      { timeout: IMPORT_TX_TIMEOUT_MS },
    );
  } catch (error) {
    // #796: the transaction rolled back (or staging/DB failed) — reclaim every blob staged for this failed
    // import so a failure leaves no orphaned storage. Best-effort; a failed reclaim never masks the error.
    if (stagedBlobPaths.length > 0) {
      await reclaimAssetBlobs(stagedBlobPaths);
    }
    throw error;
  }
}
