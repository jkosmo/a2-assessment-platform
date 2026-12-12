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
import { courseRepository, createCourseRepository } from "../course/courseRepository.js";
import { findSectionReadCredit } from "../course/sectionReadCredit.js";
import { createCourse, setCourseModules, setCourseItems, publishCourse, type CourseItemInput } from "../course/courseCommands.js";
import { courseTextGateIssues } from "../course/courseTextGate.js";
import { findActiveUsesOfItems } from "../course/contentLifecycle.js";
import { applyCourseVersionChange, NO_SECTION_SNAPSHOT, renameSectionInVersionSnapshots, sameLocalizedText, type CourseVersionChoice, type CourseVersionRequest } from "../course/courseVersioning.js";
import { randomUUID } from "node:crypto";
import { createSection, evaluateSectionTranslationGate, nextSectionVersionNo } from "../course/sectionCommands.js";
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
import { assertCourseHasNoDraftBeforeImport } from "../course/courseDraft.js";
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
  /** #1095: nye moduler som ble opprettet som utkast men IKKE lagt inn, fordi kurset er publisert. */
  unplacedModuleIds: string[];
  /**
   * #1095 (produkteier 2026-10-12): elementer fila oppdaterte som forfatteren ikke eide, er BYTTET UT
   * med forfatterens egne kopier. `oldArchived`: det gamle ble arkivert (ingen andre kurs brukte det).
   */
  replacedUnownedIds: Array<{ type: "SECTION" | "MODULE"; oldId: string; newId: string; oldArchived: boolean }>;
  /**
   * #1095: elementer forfatteren ikke eier som står som de er: fila endret dem ikke (`unchanged` —
   * et bytte ville nullstilt deltakernes fullføring for ingenting), eller den levende versjonen
   * passerer ikke dagens publiseringsport, så en kopi kunne ikke tatt plassen (`not_publishable`).
   */
  keptUnownedIds: Array<{ type: "SECTION" | "MODULE"; id: string; reason: "unchanged" | "not_publishable" }>;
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
  return {
    activeVersion: payload.activeVersion,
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
      assessmentBlueprint: payload.activeVersion.assessmentBlueprint
        ? JSON.stringify(payload.activeVersion.assessmentBlueprint)
        : null,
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
    assessmentBlueprint: payload.activeVersion.assessmentBlueprint ?? undefined,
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
 * #934 skive 4a: det en «Oppdater dette kurset»-plan bygger på, som én tekst: kursets elementer i rekkefølge, om
 * kurset er publisert, kursets teller (`contentRevision`), og for hvert element planen oppdaterer, den aktive og den nyeste versjonen. Planen regnes
 * ut før innholdslåsen; inne i transaksjonen regnes dette ut på nytt, og er det endret, avvises importen (409).
 * Ellers kunne planen for eksempel lagt en ny versjon oppå en versjon noen publiserte i mellomtiden, eller tatt ut
 * et element som nettopp ble lagt inn.
 */
async function courseUpdateBasis(
  reader: DbTransactionClient | typeof prisma,
  courseId: string,
  plan: CourseUpdatePlan,
  // Det planen faktisk er regnet ut fra (QA-porten 2.131.0, runde 3). Leses grunnlaget på nytt etter planen, kan det
  // vise en lagring planen ikke så, og sammenligningen etter låsen slipper den utdaterte planen gjennom.
  seen?: {
    course: { publishedAt: Date | null; contentRevision: number } | null;
    items: Array<{ itemType: string; moduleId: string | null; sectionId: string | null }>;
  },
): Promise<string> {
  // Telleren er med (QA-porten 2.131.0, runde 2): en lagring fra kursskjemaet som bare endret navn, innstillinger
  // eller diskusjonsbryteren per element, endrer verken elementene eller versjonene — men importen ville skrevet
  // over den. Telleren øker ved hver lagring, så den fanger alle.
  const course = seen ? seen.course : await reader.course.findUnique({ where: { id: courseId }, select: { publishedAt: true, contentRevision: true } });
  const items = seen ? seen.items : await createCourseRepository(reader).findAllCourseItems(courseId);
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
    items: items.map((item) => `${item.itemType}:${item.moduleId ?? item.sectionId}`),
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
  },
  // #957: samme form som søsterfunksjonene — `importModulePayload` (:336) og `persistStagedSection`
  // (:169) rapporterer begge `heldBackByTranslationGate` oppover. Kursimporten regnet ut flagget,
  // brukte det til å holde kurset som utkast, og kastet det så. Kommentaren over `anyContentHeldBack`
  // lovet at flagget «is reported to the caller, not just acted on locally» — nå gjør det det.
): Promise<{ courseId: string; moduleIds: string[]; heldBackByTranslationGate: boolean; summary?: CourseUpdateSummary }> {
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
  // `replace`: elementet er ikke forfatterens (#903) — det byttes ut med en egen kopi: `liveSection` /
  // `liveModule` er det deltakerne ser i dag (kopiens v1, publisert), fila blir v2 lagt klar.
  type Replacement =
    | { type: "SECTION"; newId: string; liveSection: SectionExportPayload | null }
    | { type: "MODULE"; liveModule: ModuleExportPayload | null };
  const updateTargets = new Map<number, { targetId: string; replace?: Replacement; keep?: boolean }>();
  const stagedCopies = new Map<number, StagedImportSection>();
  const keptUnownedIds: CourseUpdateSummary["keptUnownedIds"] = [];
  const unchangedIds: string[] = [];
  // Er kurset publisert, kan en NY modul ikke legges inn som utkast: deltakeren må da fullføre
  // en modul som ikke kan åpnes (I1). Den opprettes, men legges ikke inn i kurset før forfatteren
  // publiserer den og legger den inn selv — slik kursbyggeren krever (#440).
  let targetCourseIsPublished = false;
  let planBasis: string | null = null;
  if (options.mode === "updateExisting") {
    // #999: domeneregler bærer koder, så klienten kan si det på brukerens språk.
    if (!options.targetCourseId) throw new DomainRuleError("import_target_required", "targetCourseId is required when mode is updateExisting.");
    if (!orderedItems) throw new DomainRuleError("import_items_required", "The file has no items; an update needs the full item sequence.");
    const originCourseId = payload.course.origin?.courseId;
    if (originCourseId && originCourseId !== options.targetCourseId) {
      throw new DomainRuleError("origin_mismatch", "The file was exported from a different course; it cannot update this one.", { originCourseId, targetCourseId: options.targetCourseId });
    }
    // #1140 etappe 4a: et kurs med utkast eksporteres fra utkastet, og en slik fil ville møtt planen under (mot kursets publiserte
    // liste) med `origin_mismatch` eller `origin_stale`. Svaret er det låsen ville gitt; låsen sjekker det samme på nytt.
    await assertCourseHasNoDraftBeforeImport(prisma, options.targetCourseId);
    const courseRepo = (await import("../course/courseRepository.js")).courseRepository;
    // Kurset leses FØR elementene: kommer en lagring mellom de to, er telleren den gamle, og importen avvises etter låsen.
    const targetCourse = await prisma.course.findUnique({ where: { id: options.targetCourseId }, select: { publishedAt: true, contentRevision: true } });
    const existingItems = await courseRepo.findAllCourseItems(options.targetCourseId);
    const existingSectionIds = existingItems.filter((i) => i.itemType === "SECTION" && i.section).map((i) => i.section!.id);
    const existingModuleIds = existingItems.filter((i) => i.itemType === "MODULE").map((i) => (i.moduleId ?? i.module?.id) as string).filter(Boolean);
    updatePlan = planCourseUpdate(orderedItems, { sectionIds: existingSectionIds, moduleIds: existingModuleIds });
    if (updatePlan.problems.length > 0) {
      throw new DomainRuleError("origin_mismatch", `The file does not match this course: ${updatePlan.problems.join("; ")}.`, { problems: updatePlan.problems });
    }
    if (!targetCourse) throw new DomainRuleError("import_target_not_found", "Target course not found for updateExisting.");
    targetCourseIsPublished = targetCourse.publishedAt != null;
    // #934 skive 4a: planen over er regnet ut FØR innholdslåsen (fila må leses og bildene lastes opp utenfor
    // transaksjonen). Det den bygger på, sjekkes på nytt etter låsen; se `courseUpdateBasis`.
    planBasis = await courseUpdateBasis(prisma, options.targetCourseId, updatePlan, { course: targetCourse, items: existingItems });
    // #1140 etappe 4a: versjonen eksporten NÅ ville gitt av hver modul, for den som importerer (samme regel som eksporten).
    const exportVersions = await findCourseModuleExportVersions(
      options.targetCourseId,
      existingModuleIds.map((moduleId) => ({ moduleId })),
      { userId: options.actorId, roles: options.actorRoles ?? [] },
    );
    for (const entry of updatePlan.entries) {
      if (entry.action !== "update") continue;
      let currentVersionNo: number | null = null;
      let newestVersionId: string | null = null;
      let activeVersionId: string | null = null;
      let discardedUpTo: number | null = null;
      if (entry.type === "SECTION") {
        const section = await prisma.courseSection.findUnique({ where: { id: entry.targetId }, select: { activeVersionId: true, discardedUpToVersionNo: true } });
        activeVersionId = section?.activeVersionId ?? null;
        discardedUpTo = section?.discardedUpToVersionNo ?? null;
        const newest = await prisma.courseSectionVersion.findFirst({ where: { sectionId: entry.targetId }, orderBy: { versionNo: "desc" }, select: { id: true, versionNo: true } });
        currentVersionNo = newest?.versionNo ?? null;
        newestVersionId = newest?.id ?? null;
      } else {
        const module = await prisma.module.findUnique({ where: { id: entry.targetId }, select: { activeVersionId: true, discardedUpToVersionNo: true } });
        activeVersionId = module?.activeVersionId ?? null;
        discardedUpTo = module?.discardedUpToVersionNo ?? null;
        const newest = await prisma.moduleVersion.findFirst({ where: { moduleId: entry.targetId }, orderBy: { versionNo: "desc" }, select: { id: true, versionNo: true } });
        currentVersionNo = newest?.versionNo ?? null;
        newestVersionId = newest?.id ?? null;
      }
      // #1140 etappe 4a: versjonen eksporten nå ville gitt (moduler), og den «uendret» sammenlignes mot. Seksjoner: den nyeste, som før.
      const exportVersion = entry.type === "MODULE" ? exportVersions.get(entry.targetId) ?? null : null;
      const compareVersionId = exportVersion?.versionId ?? newestVersionId;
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
          : currentVersionNo !== null && currentVersionNo > entry.exportedVersionNo
      );
      if (stale) {
        const nowVersionNo = exportVersion?.versionNo ?? currentVersionNo;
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
      // Produkteier 2026-10-12: et element forfatteren ikke eier, BYTTES UT med en egen kopi.
      // Kopiens v1 er det deltakerne ser i dag (publisert — kurset endrer seg ikke før forfatteren
      // publiserer), v2 er fila, lagt klar. Det gamle tas ut av kurset og arkiveres når ingen andre
      // kurs bruker det. «Lest» følger med for seksjoner; innleveringer hører til den gamle modulen.
      // Men bare når fila faktisk ENDRET elementet: skillet leverer hele kurset ordrett, og et bytte
      // av et uendret element ville nullstilt deltakernes fullføring for ingenting. Og bare når den
      // levende versjonen passerer dagens port — ellers kunne kopien ikke tatt plassen, og elementet
      // står som det er (meldt), i stedet for at hele importen stopper.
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
          const newest = newestVersionId ? await queries.buildSectionExportPayload(entry.targetId, undefined, newestVersionId) : null;
          // Fila er lest gjennom skjemaet (standardverdier, ukjente nøkler); den ferske pakken må samme vei.
          // Bare det byttet faktisk BRUKER teller: tittel, brødtekst og bilder. #1163: tittelen er en del av versjonen (kopiens
          // v2 får filas tittel, deltakerne ser v1s til den er publisert), så en ren tittelendring er en endring som andre.
          const brukt = sectionUpdateComparable;
          if (newest && samePayload(brukt(sectionExportPayloadSchema.parse(newest)), brukt(fileItem.section))) {
            keptUnownedIds.push({ type: "SECTION", id: entry.targetId, reason: "unchanged" });
            updateTargets.set(entry.index, { targetId: entry.targetId, keep: true });
            continue;
          }
          const liveSection = activeVersionId ? await queries.buildSectionExportPayload(entry.targetId, undefined, activeVersionId) : null;
          if (liveSection && !evaluateSectionTranslationGate({ title: serializeRequired(liveSection.title), bodyMarkdown: serializeRequired(liveSection.bodyMarkdown) }).ok) {
            keptUnownedIds.push({ type: "SECTION", id: entry.targetId, reason: "not_publishable" });
            updateTargets.set(entry.index, { targetId: entry.targetId, keep: true });
            continue;
          }
          updateTargets.set(entry.index, { targetId: entry.targetId, replace: { type: "SECTION", newId: randomUUID(), liveSection } });
        } else if (entry.type === "MODULE" && fileItem.type === "MODULE") {
          // #1140 etappe 4a: mot versjonen eksporten gir (`compareVersionId`), ikke den nyeste: eierens utkast reiser ikke med fila.
          const newest = compareVersionId ? (await queries.buildModuleExportEnvelope(entry.targetId, { userId: null, email: null }, compareVersionId)).module ?? null : null;
          // Samme for moduler: byttet bruker versjonen (oppgave, rubrikk, prompt, flervalg), ikke
          // tittel, beskrivelse eller nivå.
          if (newest && samePayload(moduleExportPayloadSchema.parse(newest).activeVersion, fileItem.module.activeVersion)) {
            keptUnownedIds.push({ type: "MODULE", id: entry.targetId, reason: "unchanged" });
            updateTargets.set(entry.index, { targetId: entry.targetId, keep: true });
            continue;
          }
          const liveModule = activeVersionId ? (await queries.buildModuleExportEnvelope(entry.targetId, { userId: null, email: null })).module ?? null : null;
          if (liveModule && !moduleImportGate(liveModule).valid) {
            keptUnownedIds.push({ type: "MODULE", id: entry.targetId, reason: "not_publishable" });
            updateTargets.set(entry.index, { targetId: entry.targetId, keep: true });
            continue;
          }
          updateTargets.set(entry.index, { targetId: entry.targetId, replace: { type: "MODULE", liveModule } });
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
        if (target?.replace?.type === "SECTION") {
          // #1095: byttes seksjonen ut, får kopien sin egen id; den levende teksten (med bildene)
          // staged som v1, fila som v2 — begge under den nye id-en.
          if (target.replace.liveSection) {
            const copy = await stageSectionForImport(target.replace.liveSection, target.replace.newId);
            stagedCopies.set(i, copy);
            stagedBlobPaths.push(...copy.blobPaths);
          }
          const staged = await stageSectionForImport(entry.section, target.replace.newId);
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
          const now = await courseUpdateBasis(tx, options.targetCourseId!, updatePlan);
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
              certificationLevel: payload.course.certificationLevel ? serializeLocalized(payload.course.certificationLevel as LocalizedText) : null,
              ...(payload.course.sortOrder !== undefined ? { sortOrder: payload.course.sortOrder } : {}),
            },
          });
        } else if (options.mode === "replaceExisting") {
          if (!options.targetCourseId) {
            throw new Error("targetCourseId is required when mode is replaceExisting.");
          }
          const existing = await tx.course.findUnique({ where: { id: options.targetCourseId }, select: { id: true } });
          if (!existing) {
            throw new Error("Target course not found for replaceExisting.");
          }
          // #934 skive 3 (produkteier 2026-11-02): å bytte ut alt innholdet i et kurs noen har kursbevis for,
          // krever forfatterens svar. Regelen bor i `applyCourseVersionChange` (spørsmålet sendes med
          // innholdet under); uten svar avvises importen, og transaksjonen ruller alt tilbake.
          courseId = options.targetCourseId;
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
        // Ved `replaceExisting` kan målkurset alt være publisert. Lander en modul upublisert (fila var et
        // utkast), må kurset ned — ellers står et levende kurs med en modul deltakeren ikke kan åpne (I1).
        // Holdes adskilt fra `anyContentHeldBack`, som er det som MELDES tilbake (#957): et utkast fra
        // kilden er ikke «holdt tilbake».
        let anyModuleUnpublished = false;
        // #934 skive 3/4b: `replaceExisting` (og et nytt kurs, som aldri har vært ute) spør om versjonen, med
        // forfatterens svar og — for en hovedversjon som sender e-post til mange — tallet hen bekreftet.
        const replaceVersionRequest: CourseVersionRequest = {
          kind: "question",
          answer: options.version,
          confirmEmailRecipients: options.confirmEmailRecipients,
        };

        const summary: CourseUpdateSummary = { updatedSections: 0, updatedModules: 0, createdSections: 0, createdModules: 0, removedSections: 0, removedModules: 0, unplacedModuleIds: [], replacedUnownedIds: [], keptUnownedIds, unchangedIds };
        if (orderedItems && updatePlan) {
          // #1095: oppdatering. Ny versjon på det fila kjenner igjen, utkast av det nye, og den nye
          // rekkefølgen. Ingenting publiseres her. Hvert element får sitt eget revisjonsspor, som når
          // det importeres alene — kursraden alene sier ikke HVILKE elementer som fikk ny versjon.
          const courseItemInputs: CourseItemInput[] = [];
          const elementAudit = async (entityType: AuditEntityType, entityId: string, action: AuditAction, metadata: Record<string, unknown>) => {
            await recordAuditEvent(
              { entityType, entityId, action, actorId: options.actorId, metadata: { mode: "updateExisting", courseId, ...metadata } },
              tx,
            );
          };
          for (let i = 0; i < orderedItems.length; i += 1) {
            const entry = orderedItems[i];
            const target = updateTargets.get(i);
            if (target?.keep) {
              // Uendret i fila (eget eller fremmed), eller fremmed og ikke publiserbart på nytt: står som det er.
              courseItemInputs.push(entry.type === "SECTION" ? { type: "SECTION", sectionId: target.targetId } : { type: "MODULE", moduleId: target.targetId });
              if (entry.type === "SECTION") sectionCount += 1;
              continue;
            }
            if (target?.replace?.type === "SECTION" && entry.type === "SECTION") {
              // Ikke forfatterens: byttes ut med en egen kopi (se planen over).
              const staged = stagedSections.get(i);
              if (!staged) throw new Error("Internal: section was not staged before the import transaction.");
              const copy = stagedCopies.get(i);
              const newId = target.replace.newId;
              if (copy) {
                // #1153 (avgjørelse 5): kopien som erstatter en annens seksjon, kobles til originalen.
                const persisted = await persistStagedSection(tx, copy, options.actorId, { draft: false, copiedFromId: target.targetId });
                if (persisted.heldBackByTranslationGate) {
                  throw new DomainRuleError("replacement_not_publishable", `The live version of section ${target.targetId} cannot be republished as your copy (publish gate).`, { type: "SECTION", id: target.targetId });
                }
                await appendInactiveSectionVersion(tx, staged, newId);
              } else {
                await persistStagedSection(tx, staged, options.actorId, { draft: true, copiedFromId: target.targetId });
              }
              // «Lest» følger med til kopien, i dette kurset.
              // #1156: den seneste lesingen per deltaker fra ALLE kurs, slik dette kurset teller den (`findSectionReadCredit`: en
              // lesing gjort et annet sted bare for den som ser kurset). Kopien beholder kurset lesingen ble gjort i og tidspunktet:
              // den er den samme lesingen, teller etter de samme reglene, og aktivitetsrapporten kjenner den igjen (`distinctReads`).
              const reads = (await findSectionReadCredit(tx, { courseIds: [courseId], items: "all", onlySectionIds: [target.targetId] })).rows;
              if (reads.length > 0) {
                await tx.courseSectionRead.createMany({ data: reads.map((r) => ({ userId: r.userId, courseId: r.readInCourseId, sectionId: newId, readAt: r.readAt })), skipDuplicates: true });
              }
              // #934 skive 3: øyeblikksbildet følger med til kopien, så de kopierte lesingene teller som før.
              await renameSectionInVersionSnapshots(tx, courseId, target.targetId, newId);
              courseItemInputs.push({ type: "SECTION", sectionId: newId });
              sectionCount += 1;
              summary.replacedUnownedIds.push({ type: "SECTION", oldId: target.targetId, newId, oldArchived: false });
              await elementAudit(auditEntityTypes.courseSection, newId, auditActions.adminContent.sectionImported, {
                sectionId: newId,
                created: true,
                replacedUnowned: target.targetId,
                liveCopied: Boolean(copy),
                readsCopied: reads.length,
                assetCount: staged.stagedAssets.length,
              });
              continue;
            }
            if (target?.replace?.type === "MODULE" && entry.type === "MODULE") {
              const live = target.replace.liveModule;
              let newModuleId: string;
              if (live) {
                // #1153 (avgjørelse 5): kopien som erstatter en annens modul, kobles til originalen.
                const copy = await importModulePayload(live, { actorId: options.actorId, mode: "createNew", autoPublish: true, copiedFromId: target.targetId }, tx);
                if (!copy.published) {
                  throw new DomainRuleError("replacement_not_publishable", `The live version of module ${target.targetId} cannot be republished as your copy (publish gate).`, { type: "MODULE", id: target.targetId });
                }
                const next = await importModulePayload(entry.module, { actorId: options.actorId, mode: "replaceExisting", targetModuleId: copy.moduleId, autoPublish: false }, tx);
                newModuleId = next.moduleId;
              } else {
                newModuleId = (await importModulePayload(entry.module, { actorId: options.actorId, mode: "createNew", autoPublish: false, copiedFromId: target.targetId }, tx)).moduleId;
              }
              courseItemInputs.push({ type: "MODULE", moduleId: newModuleId });
              importedModuleIds.push(newModuleId);
              summary.replacedUnownedIds.push({ type: "MODULE", oldId: target.targetId, newId: newModuleId, oldArchived: false });
              await elementAudit(auditEntityTypes.module, newModuleId, auditActions.adminContent.moduleImported, {
                moduleId: newModuleId,
                created: true,
                replacedUnowned: target.targetId,
                liveCopied: Boolean(live),
              });
              continue;
            }
            if (entry.type === "SECTION") {
              const staged = stagedSections.get(i);
              if (!staged) throw new Error("Internal: section was not staged before the import transaction.");
              if (target) {
                const version = await appendInactiveSectionVersion(tx, staged, target.targetId);
                courseItemInputs.push({ type: "SECTION", sectionId: target.targetId });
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
              courseItemInputs.push({ type: "MODULE", moduleId: imported.moduleId });
              importedModuleIds.push(imported.moduleId);
              summary.updatedModules += 1;
              await elementAudit(auditEntityTypes.module, imported.moduleId, auditActions.adminContent.moduleImported, { moduleId: imported.moduleId, moduleVersionId: imported.moduleVersionId });
            } else {
              const imported = await importModulePayload(entry.module, { actorId: options.actorId, mode: "createNew", autoPublish: false }, tx);
              importedModuleIds.push(imported.moduleId);
              summary.createdModules += 1;
              if (targetCourseIsPublished) {
                // Utkastet ligger i Moduler; forfatteren publiserer det og legger det inn i kurset.
                summary.unplacedModuleIds.push(imported.moduleId);
              } else {
                courseItemInputs.push({ type: "MODULE", moduleId: imported.moduleId });
              }
              await elementAudit(auditEntityTypes.module, imported.moduleId, auditActions.adminContent.moduleImported, {
                moduleId: imported.moduleId,
                moduleVersionId: imported.moduleVersionId,
                created: true,
                ...(targetCourseIsPublished ? { notPlacedInCourse: true } : {}),
              });
            }
          }
          summary.removedSections = updatePlan.removed.sectionIds.length;
          summary.removedModules = updatePlan.removed.moduleIds.length;
          // #934 skive 3: en oppdatering legger aldri nytt innhold inn i et publisert kurs (nye moduler blir
          // utkast utenfor kurset, nye versjoner legges klar). Den kan ta ut, flytte og bytte ut elementer
          // med en kopi av den levende versjonen — ingenting deltakerne må ta på nytt. Derfor mindre versjon
          // her; de nye versjonene får spørsmålet når de publiseres («Publiser nye versjoner»).
          const itemsBump = await setCourseItems(courseId, courseItemInputs, { actorId: options.actorId, versionRequest: { kind: "minor" } }, tx);
          if (courseTextChanged && !itemsBump) {
            await applyCourseVersionChange(tx, courseId, { kind: "minor" }, NO_SECTION_SNAPSHOT, options.actorId);
          }
          // Det som ble byttet ut, er nå ute av dette kurset. Bruker ingen andre kurs det, arkiveres
          // det (som «Arkiver» i biblioteket: avpublisert + arkivert, I3) — det er bevart, ikke slettet.
          // Brukes det et annet sted, blir det liggende hos eieren sin.
          // #1149: «andre kurs» er AKTIVE kurs, samme regel som «Arkiver» i biblioteket. Elementet arkiveres,
          // det slettes ikke, så et arkivert kurs som også har det, stopper ikke.
          // #1150: samme regel som «Arkiver» også for utkastene: står det i et lagret utkast til et annet aktivt kurs,
          // blir det stående (`findActiveUsesOfItems`). Dette kurset har ikke noe utkast: låsen stopper importen da.
          const now = new Date();
          const usedElsewhere = await findActiveUsesOfItems(
            {
              moduleIds: summary.replacedUnownedIds.filter((r) => r.type === "MODULE").map((r) => r.oldId),
              sectionIds: summary.replacedUnownedIds.filter((r) => r.type === "SECTION").map((r) => r.oldId),
            },
            {},
            tx,
          );
          for (const replaced of summary.replacedUnownedIds) {
            // #1151: et element som alt er arkivert (et gjenopprettet kurs kan ha et), røres ikke: en ny arkivering ville flyttet
            // `archivedAt`, og dermed slettefristen (#1152).
            const alreadyArchived = replaced.type === "SECTION"
              ? (await tx.courseSection.findUnique({ where: { id: replaced.oldId }, select: { archivedAt: true } }))?.archivedAt
              : (await tx.module.findUnique({ where: { id: replaced.oldId }, select: { archivedAt: true } }))?.archivedAt;
            if (alreadyArchived) {
              replaced.oldArchived = true;
              continue;
            }
            if (replaced.type === "SECTION") {
              if (usedElsewhere.sections.has(replaced.oldId)) continue;
              // #1150 skive 2a-2: importens arkivering setter ikke merket fra kursarkiveringen (nullstiller et som er blitt stående).
              await tx.courseSection.update({ where: { id: replaced.oldId }, data: { archivedAt: now, activeVersionId: null, archivedWithCourseId: null, activeVersionIdBeforeArchive: null } });
              await recordAuditEvent({ entityType: auditEntityTypes.courseSection, entityId: replaced.oldId, action: auditActions.section.archived, actorId: options.actorId, metadata: { sectionId: replaced.oldId } }, tx);
            } else {
              if (usedElsewhere.modules.has(replaced.oldId)) continue;
              await createAdminContentWriter(tx).archiveModule(replaced.oldId, now);
              await recordAuditEvent({ entityType: auditEntityTypes.module, entityId: replaced.oldId, action: auditActions.adminContent.moduleArchived, actorId: options.actorId, metadata: { moduleId: replaced.oldId } }, tx);
            }
            replaced.oldArchived = true;
          }
        } else if (orderedItems) {
          const courseItemInputs: CourseItemInput[] = [];
          for (let i = 0; i < orderedItems.length; i += 1) {
            const entry = orderedItems[i];
            if (entry.type === "SECTION") {
              const staged = stagedSections.get(i);
              if (!staged) throw new Error("Internal: section was not staged before the import transaction.");
              // #1153: et nytt kurs fra fil kobler elementene til originalene (`origin` per element) når de finnes her. «Erstatt fra
              // fil» (`replaceExisting`) lager erstatninger av kursets eget innhold, ikke kopier: ingen kobling.
              const persisted = await persistStagedSection(tx, staged, options.actorId, { copiedFromId: options.mode === "createNew" ? entry.origin?.sectionId ?? null : null });
              // A held-back section has no active version, so publishing the course around it would
              // ship a blank page the participant can still mark as read. Same rule as modules.
              if (persisted.heldBackByTranslationGate) anyContentHeldBack = true;
              courseItemInputs.push({ type: "SECTION", sectionId: staged.sectionId });
              sectionCount += 1;
            } else {
              const imported = await importModulePayload(entry.module, { actorId: options.actorId, mode: "createNew", copiedFromId: options.mode === "createNew" ? entry.origin?.moduleId ?? null : null }, tx);
              if (imported.heldBackByTranslationGate || (courseWantsPublish && !imported.published)) anyContentHeldBack = true;
              if (!imported.published) anyModuleUnpublished = true;
              courseItemInputs.push({ type: "MODULE", moduleId: imported.moduleId });
              importedModuleIds.push(imported.moduleId);
            }
          }
          await setCourseItems(courseId, courseItemInputs, { actorId: options.actorId, versionRequest: replaceVersionRequest }, tx);
        } else {
          const importedModules: Array<{ moduleId: string; sortOrder: number }> = [];
          for (const item of payload.course.modules ?? []) {
            const imported = await importModulePayload(item.module, { actorId: options.actorId, mode: "createNew" }, tx);
            if (imported.heldBackByTranslationGate || (courseWantsPublish && !imported.published)) anyContentHeldBack = true;
            if (!imported.published) anyModuleUnpublished = true;
            importedModules.push({ moduleId: imported.moduleId, sortOrder: item.sortOrder });
          }
          importedModules.sort((a, b) => a.sortOrder - b.sortOrder);
          importedModuleIds.push(...importedModules.map((m) => m.moduleId));
          await setCourseModules(
            courseId,
            importedModules.map((m) => ({ moduleId: m.moduleId, sortOrder: m.sortOrder })),
            tx,
            options.actorId,
            replaceVersionRequest,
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
        } else if (anyContentHeldBack || (options.mode === "replaceExisting" && anyModuleUnpublished)) {
          // ⚠️ #996: å HOPPE OVER publiseringen er ikke det samme som å sørge for at kurset er
          // upublisert.
          //
          // Ved `mode: "replaceExisting"` finnes målkurset fra før, og kan allerede være publisert.
          // Da lot vi det stå levende med en modul som mangler aktiv versjon — deltakeren møter
          // «modul ikke tilgjengelig», og publiseringsinvarianten er brutt. Betingelsen over var
          // skrevet med `createNew` i tankene, der et nytt kurs starter upublisert uansett.
          //
          // Vi avpubliserer i stedet for å nekte importen: forfatteren skal kunne oppdatere et kurs
          // med ufullstendig oversettelse og fylle hullene etterpå. Det er samme valg som for
          // moduler (#896 S4) — hold tilbake, ikke avvis.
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
                  reason: anyContentHeldBack ? "import_translation_gate_holdback" : "import_unpublished_module",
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
              moduleCount: importedModuleIds.length,
              // #1033: modulene i et kursimport har ingen egen importrad — uten id-ene her kunne
              // ingen måling knytte et spørsmål til pakken det kom med.
              moduleIds: importedModuleIds,
              sectionCount,
              sourcePublishedAt: payload.course.audit.publishedAt ?? null,
              ...envelopeProvenanceAuditMetadata(envelope.provenance),
            },
          },
          tx,
        );

        // #957: uten flagget her får forfatteren `201 Created` og et kurs som ligger som utkast,
        // uten et ord om hvorfor. `anyContentHeldBack` er den ENESTE kilden til den forklaringen —
        // den utledes ikke av kursets tilstand alene (et kurs kan også være utkast fordi kilden
        // var det).
        return { courseId, moduleIds: importedModuleIds, heldBackByTranslationGate: anyContentHeldBack, ...(updatePlan ? { summary } : {}) };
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
