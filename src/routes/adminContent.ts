import { Router, type Request, type Response } from "express";
import { mcqQuestionTypeFields, publishModuleVersionedBodySchema } from "../modules/adminContent/adminContentSchemas.js";
import { prisma } from "../db/prisma.js";
import { localizeContentText } from "../i18n/content.js";
import { findCopyDetail } from "../modules/content/copiedFrom.js";
import { findModuleCourseReach } from "../modules/course/courseVersioning.js";
import { countCurrentModulePasses, hasValidModulePass } from "../modules/course/moduleCredit.js";
import { publishModuleVersioned } from "../modules/course/versionedPublishService.js";
import { z } from "zod";
import {
  createModule,
  updateModuleTitle,
  discardModuleDraft,
  createBenchmarkExampleVersion,
  createMcqSetVersion,
  createModuleVersion,
  deleteModule,
  getModuleContentBundle,
  listAdminModules,
  listArchivedModules,
  listLibraryModules,
  createPromptTemplateVersion,
  createRubricVersion,
  ensureRubricVersion,
  syncActiveRubricBlueprintHash,
  publishModuleVersion,
  restoreModuleVersion,
  appendMcqQuestions,
  unpublishModule,
  archiveModule,
  restoreModule,
  adminContentRepository,
  buildModuleExportEnvelope,
  listUnpublishedPurgeCandidates,
  purgeUnpublishedModules,
} from "../modules/adminContent/index.js";
import { hasAnyRole, ADMIN_ONLY } from "../auth/roleSets.js";
import {
  moduleCreateBodySchema,
  moduleTitleUpdateBodySchema,
  moduleRevisionFrom,
  moduleDiscardDraftBodySchema,
  titleLocalizeBodySchema,
  rubricBodySchema,
  rubricEnsureBodySchema,
  rubricSyncBlueprintBodySchema,
  promptTemplateBodySchema,
  mcqSetBodySchema,
  moduleVersionBodySchema,
  composeModuleVersionBodySchema,
  appendMcqQuestionsBodySchema,
  benchmarkExampleVersionBodySchema,
  blueprintGenerationBodySchema,
  rubricGenerationBodySchema,
  rubricLocalizationBodySchema,
  moduleDraftGenerationBodySchema,
  moduleDraftLocalizationBodySchema,
  moduleDraftRevisionBodySchema,
  mcqGenerationBodySchema,
  mcqLocalizationBodySchema,
  mcqRevisionBodySchema,
  sourceMaterialUploadBodySchema,
  sourceMaterialUrlBodySchema,
  sourceMaterialCondenseBodySchema,
  importBodySchema,
  normalizeImportPayload,
  agentTokenCreateBodySchema,
  parseRequest,
  parseOptionalDate,
} from "../modules/adminContent/adminContentSchemas.js";
import {
  issueAgentAuthoringToken,
  listAgentAuthoringTokens,
  revokeAgentAuthoringToken,
} from "../auth/agentAuthoringTokenService.js";
import { importModuleFromEnvelope } from "../modules/adminContent/contentImportService.js";
import { composeModuleVersion } from "../modules/adminContent/moduleVersionComposer.js";
import { validateAuthoringPackage } from "../modules/adminContent/agentAuthoringValidationService.js";
import { agentAuthoringValidateRequestSchema } from "../modules/adminContent/agentAuthoringSchemas.js";
import { moduleAdminLinks } from "../modules/adminContent/adminUiLinks.js";
import {
  condenseSourceMaterial,
  generateAssessmentBlueprint,
  generateModuleDraft,
  generateModuleRubric,
  localizeModuleDraft,
  localizeRubricCriteria,
  localizeMcqQuestions,
  generateMcqQuestions,
  normalizeAssessmentBlueprint,
  reviseModuleDraft,
  reviseMcqQuestions,
  checkScenarioAnswerability,
  localizeTitle,
} from "../modules/adminContent/llmContentGenerationService.js";
import { validateMcqDistractors, validateScenarioDraft } from "../modules/adminContent/contentValidationService.js";
import { mcqCueWarnings, packageCueWarnings } from "../modules/adminContent/mcqCueWarnings.js";
import { packageRubricWarnings, rubricWarnings } from "../modules/adminContent/rubricWarnings.js";
import { localizedTextCodec } from "../codecs/localizedTextCodec.js";
import { isExtractionJobOwner, rememberExtractionJobOwner } from "../modules/adminContent/extractionJobOwners.js";
import { describeModuleDeleteBlock, findActiveUsesOfItems } from "../modules/course/contentLifecycle.js";
import { retentionRequested } from "../modules/content/archivedRetention.js";
import {
  submitParseJob,
  getParsedResult,
} from "../clients/parserWorkerClient.js";
import {
  toCreateModuleInput,
  toCreatePromptTemplateVersionInput,
  toCreateMcqSetVersionInput,
  toCreateModuleVersionInput,
} from "../modules/adminContent/adminContentMapper.js";
import { adminCoursesRouter } from "./adminCourses.js";
import { adminThemesRouter } from "./adminThemes.js";
import { idempotency } from "../middleware/idempotency.js";
import { adminClassesRouter } from "./adminClasses.js";
import { adminUsersRouter } from "./adminUsers.js";
import { adminSectionsRouter } from "./adminSections.js";
import { generateLimiter, extractLimiter, intentLogLimiter } from "../middleware/rateLimiting.js";
import { ForbiddenError, NotFoundError, AppError } from "../errors/AppError.js";
import { assertContentOwnership, listManageableContentIds } from "../modules/content/contentOwnershipService.js";
import { assertArchivedBeforeLock } from "../modules/content/archivedGuard.js";
import { respondWithAppError } from "./helpers/respondWithAppError.js";
import { requestLocale } from "../i18n/requestLocale.js";
import { normalizeLocale } from "../i18n/locale.js";
import { evaluateModulePublishGate } from "../modules/adminContent/modulePublishGate.js";
import { isTextOnlyChange } from "../modules/adminContent/moduleTextOnlyChange.js";

const adminContentRouter = Router();

// #787 slice 4b: migrate module authoring guard from the old single-creator (createdById) model to the
// polymorphic ContentOwner table (multi-owner, backfilled from createdById). Kept as a thin delegate so
// all ~8 call sites switch at once. Semantics: ADMIN bypasses, an owner is allowed, unowned → admin-only
// (error codes move from legacy_module/module_ownership → content_unowned/content_ownership).
async function assertModuleOwnership(moduleId: string, actorId: string, roles: string[]) {
  await assertContentOwnership({ contentType: "MODULE", contentId: moduleId, actorUserId: actorId, roles });
}

adminContentRouter.use("/courses", adminCoursesRouter);
// 2.102.0: tema i «Mine kurs». Lista er åpen for innholdsforvaltningen; endringer er administratorens.
adminContentRouter.use("/themes", adminThemesRouter);
adminContentRouter.use("/classes", adminClassesRouter);
adminContentRouter.use("/users", adminUsersRouter);
adminContentRouter.use("/sections", adminSectionsRouter);

// AA-1 (#649): dry-run validation of an agent-generated authoring package.
// Read-only — never writes to the DB. Returns 200 with a report even when the
// package is invalid (the report IS the result); 400 only when the request
// isn't a recognizable validate call at all.
adminContentRouter.post("/agent-authoring/validate", async (request, response) => {
  // #999: konvoluttsjekken er nå et Zod-skjema, så avslaget bærer `issues` som alle andre
  // formfeil. Den håndbygde setningen her gikk samme vei som en domeneregel gjennom
  // `api-error.js` og ble vist ordrett på serverens språk.
  const { data, error } = parseRequest(agentAuthoringValidateRequestSchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    const report = await validateAuthoringPackage(data.package);
    response.status(200).json(report);
  } catch {
    response.status(500).json({
      error: "agent_authoring_validate_failed",
      message: "Could not validate authoring package.",
    });
  }
});

// AA-3 (#651): utstede/liste/revokere kortlivede agent-authoring-tokens.
// Rutene er IKKE i agent-token-allowlisten (agentTokenScope.ts) — et token kan
// aldri utstede eller revokere tokens. Hemmeligheten returneres én gang og kan
// aldri hentes igjen (kun sha256-hash lagres).
adminContentRouter.post("/agent-authoring/tokens", async (request, response) => {
  const userId = request.context?.userId;
  if (!userId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  const { data, error } = parseRequest(agentTokenCreateBodySchema, request.body ?? {});
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  try {
    const { secret, record } = await issueAgentAuthoringToken({
      userId,
      label: data.label,
      ttlMinutes: data.ttlMinutes,
      // Freeze the issuer's effective roles (this request passed the admin_content
      // guard, so they include ADMINISTRATOR/SMO even when sourced from an Entra
      // claim that isn't persisted). #651 stage 403 fix.
      roles: request.context?.roles ?? [],
    });
    response.status(201).json({
      token: secret,
      id: record.id,
      label: record.label,
      expiresAt: record.expiresAt.toISOString(),
      note: "Store this token now — it is never shown again. It expires automatically and can be revoked.",
    });
  } catch {
    response.status(500).json({ error: "agent_token_issue_failed", message: "Could not issue agent token." });
  }
});

adminContentRouter.get("/agent-authoring/tokens", async (request, response) => {
  const userId = request.context?.userId;
  if (!userId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    response.json({ tokens: await listAgentAuthoringTokens(userId) });
  } catch {
    response.status(500).json({ error: "agent_token_list_failed", message: "Could not list agent tokens." });
  }
});

adminContentRouter.post("/agent-authoring/tokens/:tokenId/revoke", async (request, response) => {
  const userId = request.context?.userId;
  if (!userId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    const token = await revokeAgentAuthoringToken({
      tokenId: request.params.tokenId,
      actorUserId: userId,
      roles: request.context?.roles ?? [],
    });
    if (!token) {
      response.status(404).json({ error: "agent_token_not_found", message: "Token not found." });
      return;
    }
    response.json({ token: { id: token.id, revokedAt: token.revokedAt?.toISOString() ?? null } });
  } catch {
    response.status(500).json({ error: "agent_token_revoke_failed", message: "Could not revoke agent token." });
  }
});

adminContentRouter.post("/modules", async (request, response) => {
  const { data, error } = parseRequest(moduleCreateBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  // #999: gyldigheten avgjøres nå av `isoDateStringSchema` i skjemaet over, så `parseOptionalDate`
  // kan ikke lenger gi `null` for en ikke-tom verdi. Det som sto her var en andre kontroll som
  // svarte UTEN `issues` — og gikk derfor samme vei som en domeneregel gjennom `api-error.js`.
  const validFrom = parseOptionalDate(data.validFrom);
  const validTo = parseOptionalDate(data.validTo);

  try {
    const module = await createModule(
      toCreateModuleInput(data, validFrom ?? undefined, validTo ?? undefined, request.context?.userId),
    );
    // AA-2 (#650): links + clientRef echo make the response agent-orchestrable.
    response.status(201).json({
      module,
      links: moduleAdminLinks(module.id),
      ...(data.clientRef !== undefined ? { clientRef: data.clientRef } : {}),
    });
  } catch (error) {
    // #934 skive 4a: innholdslåsen ga opp (503 content_busy) — det skal klienten få, ikke en valideringsfeil.
    if (error instanceof AppError && error.code === "content_busy") {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "create_module_failed", message: "Could not create module." });
  }
});

adminContentRouter.get("/modules/library", async (request, response) => {
  // #1194: rå `?locale=nb-NO` ga 500 (oppslaget i tekstsamlingen ble undefined). Normaliser; ellers forespørselens språk.
  const locale = normalizeLocale(typeof request.query.locale === "string" ? request.query.locale : undefined) ?? requestLocale(request);
  try {
    const modules = await listLibraryModules(
      locale as Parameters<typeof listLibraryModules>[0],
      request.context?.userId,
      hasAnyRole(request.context?.roles, ADMIN_ONLY),
      // #1152 skive 4b-2: svaret om sletting bare når klienten ber om det (filteret «Arkiverte»).
      { includeRetention: retentionRequested(request.query.includeRetention) },
    );
    response.json({ modules });
  } catch {
    response.status(500).json({ error: "list_library_failed" });
  }
});

adminContentRouter.get("/modules", async (request, response) => {
  const modules = await listAdminModules(requestLocale(request));
  response.json({ modules });
});

adminContentRouter.patch("/modules/:moduleId/title", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  const { data, error } = parseRequest(moduleTitleUpdateBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    // #1177 skive 3: navnet skrives i utkastet (`draft`: "updated" | "created" | null); det publiserte er urørt til noen publiserer.
    const module = await updateModuleTitle(request.params.moduleId, data.title, actorId, undefined, {
      asDraft: true,
      revision: moduleRevisionFrom(data),
    });
    response.json({ module, draft: module.draft });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "update_title_failed", message: "Could not update module title." });
  }
});

// #1179: «Forkast utkast» (doc/design/PLAN_1179_FORKAST_UTKAST.md). Eier eller administrator; agent-tokenet slipper ikke til.
adminContentRouter.post("/modules/:moduleId/discard-draft", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  const { data, error } = parseRequest(moduleDiscardDraftBodySchema, request.body ?? {});
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const result = await discardModuleDraft({
      moduleId: request.params.moduleId,
      actorId,
      revision: { expectedVersionNo: data.expectedVersionNo, ...(data.expectedTitle === undefined ? {} : { expectedTitle: data.expectedTitle }) },
    });
    response.json(result);
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "discard_draft_failed", message: "Could not discard the draft." });
  }
});

/**
 * #894: oversett en tittel til språkene som mangler den.
 *
 * ⚠️ Svarer per språk, og et språk som feiler SLIPPES — det føres i `failedLocales` i stedet for å
 * fylles med kildeteksten. Å kopiere kilden inn ville gitt en tittel som ser oversatt ut og leser
 * som feil språk; det er #892, og det er nettopp det denne saken finnes for å hindre.
 */
adminContentRouter.post("/titles/localize", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(titleLocalizeBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  const title: Record<string, string> = {};
  const failedLocales: string[] = [];
  for (const target of data.targetLocales) {
    if (target === data.sourceLocale) continue;
    try {
      const translated = await localizeTitle({ title: data.title, sourceLocale: data.sourceLocale, targetLocale: target });
      if (translated && translated.trim()) title[target] = translated.trim();
      else failedLocales.push(target);
    } catch {
      failedLocales.push(target);
    }
  }
  response.json({ title, failedLocales });
});

adminContentRouter.delete("/modules/:moduleId", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }

  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    // #1151 (G4): «slett krever arkivert» kommer før «ligger i et kurs», som i `deleteModule` (som sjekker på nytt etter låsen).
    await assertArchivedBeforeLock({ type: "MODULE", id: request.params.moduleId });
    // #705: G2 use-lock — reuse the shared named-courses message (same as unpublish/archive) so the
    // three withdrawing actions read identically; keep the 409/`module_in_use`/`courseCount` shape.
    // #1149: sletting teller ALLE kurs, også arkiverte. Ligger modulen i et arkivert kurs, er koden
    // `content_in_archived_course` (400), og `details` sier hvilke kurs som er arkiverte. `deleteModule`
    // sjekker det samme på nytt etter innholdslåsen; denne forhåndssjekken finnes for `courseCount` øverst.
    const blocked = await describeModuleDeleteBlock(request.params.moduleId);
    if (blocked) {
      response.status(blocked.error.httpStatus).json({
        error: blocked.error.code,
        message: blocked.error.message,
        courseCount: blocked.courseCount,
        details: blocked.error.details,
      });
      return;
    }
    const deletedModule = await deleteModule(request.params.moduleId, actorId);
    response.json({ deletedModule });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "delete_module_failed", message: "Could not delete module." });
  }
});

// v1.2.11: bulk-purge for "Rydd stage"-knappen i modul-bibliotek-toolbaren. Lister og
// sletter alle uplubliserte moduler (activeVersionId=null, ikke arkivert, ingen kurs/
// submissions). ADMINISTRATOR-only fordi det er en destruktiv batch-operasjon.
adminContentRouter.get("/modules/purge-unpublished/preview", async (request, response) => {
  if (!hasAnyRole(request.context?.roles, ADMIN_ONLY)) {
    response.status(403).json({ error: "forbidden", message: "Only ADMINISTRATOR can preview the bulk purge list." });
    return;
  }
  try {
    const candidates = await listUnpublishedPurgeCandidates();
    response.json({ candidates });
  } catch (error) {
    response.status(500).json({ error: "purge_preview_failed", message: error instanceof Error ? error.message : "unknown" });
  }
});

adminContentRouter.post("/modules/purge-unpublished", async (request, response) => {
  if (!hasAnyRole(request.context?.roles, ADMIN_ONLY)) {
    response.status(403).json({ error: "forbidden", message: "Only ADMINISTRATOR can purge unpublished modules." });
    return;
  }
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  // Krev typed bekreftelse "SLETT" i bodyen — beskytter mot tilfeldig POST.
  const confirmation = typeof request.body?.confirmation === "string" ? request.body.confirmation.trim() : "";
  if (confirmation !== "SLETT") {
    response.status(400).json({ error: "confirmation_required", message: "Body must include { confirmation: 'SLETT' }." });
    return;
  }
  // #1152 (QA-porten 4a): modulene forhåndsvisningen viste. Bare de slettes, og bare hvis de fortsatt er kandidater. Uten en brukbar
  // liste (en fane fra før denne endringen) kunne en modul laget mens dialogen sto åpen, bli slettet uten at noen så den: 409,
  // ingenting slettet. En liste som ikke er id-er, svarer det samme: siden sendte ikke det den viste.
  const expectedModuleIds: unknown = request.body?.expectedModuleIds;
  if (
    !Array.isArray(expectedModuleIds)
    || expectedModuleIds.length > 5000
    || !expectedModuleIds.every((id: unknown) => typeof id === "string" && id.length > 0)
  ) {
    response.status(409).json({
      error: "purge_confirmation_outdated",
      message: "This page did not send the list of modules it showed (an older version?). Reload the page and try again; nothing was deleted.",
    });
    return;
  }
  try {
    const result = await purgeUnpublishedModules(actorId, expectedModuleIds as string[]);
    response.json(result);
  } catch (error) {
    response.status(500).json({ error: "purge_failed", message: error instanceof Error ? error.message : "unknown" });
  }
});

// v1.2.23 (#357 Phase A): instrumentering for intent-detection i Samtale-shell. Logger
// hver klassifisering med raw-input + decision så vi kan samle ekte pilot-bruker-ordbruk
// for å informere Phase B (hybrid LLM-fallback). Payload er fritt format — vi vil endre
// shape mens vi lærer hvilke felt som faktisk er nyttige.
adminContentRouter.post("/intent-log", intentLogLimiter, async (request, response) => {
  const actorId = request.context?.userId ?? "anonymous";
  const body = request.body && typeof request.body === "object" ? request.body : {};
  const truncate = (s: unknown) => (typeof s === "string" ? s.slice(0, 500) : s);
  const record = {
    ts: new Date().toISOString(),
    actorId,
    rawInput: truncate(body.rawInput),
    intentKind: body.intentKind ?? null,
    targets: body.targets ?? null,
    locale: body.locale ?? null,
    moduleId: body.moduleId ?? null,
    hasDraft: body.hasDraft ?? null,
    hasMcq: body.hasMcq ?? null,
  };
  // Bevisst console.log — ingen DB-tabell ennå. App Service log stream / Application
  // Insights fanger structured JSON. Prefiks gjør det lett å grep-e ut.
  console.log("[intent-log]", JSON.stringify(record));
  response.status(204).end();
});

adminContentRouter.get("/modules/:moduleId/export", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    // #1165 (produkteier 14.11.2026, «Produsenter bør kunne se hverandres innhold»): LESINGEN ER ÅPEN FOR ALLE FORFATTERE, som
    // kursdetaljen og seksjonene. Før krevde ruta eierskap, og en produsent kunne ikke åpne en annens modul for å lese. Modulsida
    // viser modulen skrivebeskyttet når `canManage` er usann; skriverutene er fortsatt vaktet. Se doc/DECISIONS.md, «Fagansvarlige
    // deler innsyn», og `test/content-read-open-by-decision.test.ts`.
    //
    // The export carries the MCQ answer key and rationale. #392 (v1.1.11) stripped them for non-ADMINISTRATOR callers; product
    // decision 2026-08-14: the key belongs in the export, and 2026-09-08 (#1031): the key is not protected from other authors
    // either («Vi skal ikke ta høyde for å sikre oss mot juks, det er umulig»).
    const bundle = await getModuleContentBundle(request.params.moduleId);
    const manageable = await listManageableContentIds({
      contentType: "MODULE",
      contentIds: [request.params.moduleId],
      actorUserId: actorId,
      roles: request.context?.roles ?? [],
    });
    // #1153: opphavet og kopiene, for modulens hode.
    const copyDetail = await findCopyDetail(prisma, "MODULE", request.params.moduleId, (stored) => localizeContentText(requestLocale(request), stored) ?? stored);
    response.json({ moduleExport: { ...bundle, canManage: manageable.has(request.params.moduleId), ...copyDetail } });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(404).json({ error: "module_export_failed", message: "Could not export module." });
  }
});

// Module import from a2-content-export/v1 envelope (#433). Counterpart to
// /modules/:id/export-package. mode=createNew creates a fresh module; mode=
// replaceExisting appends a new active version to the existing targetId
// (history preserved; never silently overwrites).
adminContentRouter.post("/modules/import", idempotency("modules.import"), async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  // #937: samme toleranse og samme lesbare feil som seksjonsimporten. Vår egen kurseksport skriver
  // `items[]` som `{ type: "MODULE", sortOrder, module }` — så et modulfragment løftet ut av en fil
  // VI laget traff nøyaktig den samme Zod-dumpen produkteier meldte inn for seksjoner.
  const rawBody = (request.body ?? {}) as Record<string, unknown>;
  const normalized = normalizeImportPayload(rawBody.payload, "module");
  if (!normalized.ok) {
    response.status(400).json({
      error: "not_an_export_envelope",
      message: "This does not look like a module package. Use Export on a module to produce a valid file.",
    });
    return;
  }
  const { data, error } = parseRequest(importBodySchema, { ...rawBody, payload: normalized.envelope });
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  if (data.payload.scope !== "module") {
    response.status(400).json({ error: "scope_mismatch", message: "Envelope scope must be 'module' for this endpoint." });
    return;
  }
  // AA-3 (#651): agent-token-requests er create-draft-only. autoPublish default
  // (true) ville publisert hvis kilde-audit har publishedAt — krev eksplisitt
  // false, og forby replaceExisting (endrer eksisterende innhold).
  if (request.context?.agentToken && (data.mode === "replaceExisting" || data.autoPublish !== false)) {
    response.status(403).json({
      error: "agent_token_scope",
      message: "Agent tokens must import with mode 'createNew' and autoPublish: false.",
    });
    return;
  }
  try {
    // #528 (security): replaceExisting legger en ny aktiv versjon på targetId. Uten eierskaps-sjekk
    // kunne en SMO importere (og auto-publisere) en versjon inn i en modul de ikke eier. Krev eierskap
    // (eller ADMIN) på targetId før import — speiler vakta på publish/unpublish/archive-rutene.
    if ((data.mode ?? "createNew") === "replaceExisting" && data.targetId) {
      await assertModuleOwnership(data.targetId, actorId, request.context?.roles ?? []);
    }
    // Cast through unknown: zod-inferred OUTPUT types from the import side and the
    // schema-builder side are structurally identical but nominally unrelated when
    // they cross module boundaries via different re-export chains. Runtime payload
    // is what the schema validated.
    const envelope = data.payload as unknown as Parameters<typeof importModuleFromEnvelope>[0];
    const result = await importModuleFromEnvelope(envelope, {
      actorId,
      mode: data.mode ?? "createNew",
      targetModuleId: data.targetId,
      autoPublish: data.autoPublish,
      agent: { clientRef: data.clientRef, agentRunId: data.agentRunId },
      viaAgentToken: Boolean(request.context?.agentToken),
    });
    // AA-2 (#650): links + clientRef echo make the response agent-orchestrable.
    response.status(201).json({
      moduleId: result.moduleId,
      moduleVersionId: result.moduleVersionId,
      // #995: kalleren (forfatter eller agent) skal vite at modulen ble holdt tilbake som utkast —
      // ellers tror den pakken gikk live. Kursimport har hatt dette siden #957.
      heldBackByTranslationGate: result.heldBackByTranslationGate,
      // #1119: spørsmål der svaret kan røpe seg — varsel, ikke stopp.
      cueWarnings: packageCueWarnings(data.payload).flatMap((set) => set.warnings),
      rubricWarnings: packageRubricWarnings(data.payload).flatMap((entry) => entry.warnings),
      links: moduleAdminLinks(result.moduleId),
      ...(data.clientRef !== undefined ? { clientRef: data.clientRef } : {}),
    });
  } catch (err) {
    if (err instanceof AppError) {
      respondWithAppError(response, err);
      return;
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    if (/not found/i.test(message)) {
      response.status(404).json({ error: "import_target_not_found", message });
      return;
    }
    response.status(400).json({ error: "module_import_failed", message });
  }
});

// Versioned export envelope for cross-environment transfer / file backup (#433).
// Distinct from /export above which returns the bundle for live editing in the
// admin UI. This one returns the a2-content-export/v1 envelope: a self-contained
// portable file that the matching /import endpoint can re-hydrate elsewhere.
adminContentRouter.get("/modules/:moduleId/export-package", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    // #1165: åpen for alle forfattere, som kurseksporten (#1031) og seksjonens. «Eksporter» og «Dupliser» står på andres
    // moduler i lista (#1046: lese- og kopihandlinger), og ga 403 her. Importen av kopien gjør den som kopierer til eier.
    // #896 S6: ?moduleVersionId= lets the workspace export the version it is showing. Omitted, the
    // historical rule applies (live version, else latest) — what the module list and course export
    // want.
    const requestedVersion = typeof request.query.moduleVersionId === "string"
      ? request.query.moduleVersionId
      : undefined;
    const envelope = await buildModuleExportEnvelope(
      request.params.moduleId,
      { userId: actorId },
      requestedVersion,
    );
    response.json({ envelope });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    const message = error instanceof Error ? error.message : "Could not build module export envelope.";
    // Module exists but is missing content needed to build a portable envelope
    // (no active version, no rubric/prompt/MCQ). 422 surfaces an actionable
    // message to the UI; 404 is reserved for "module does not exist".
    if (/no (versions|rubric|prompt|MCQ)/i.test(message)) {
      response.status(422).json({ error: "module_not_exportable", message });
      return;
    }
    if (/Requested module version not found/i.test(message)) {
      response.status(404).json({ error: "module_version_not_found", message });
      return;
    }
    response.status(404).json({ error: "module_export_failed", message });
  }
});

adminContentRouter.post("/modules/:moduleId/rubric-versions", async (request, response) => {
  const { data, error } = parseRequest(rubricBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const rubricVersion = await createRubricVersion({
      moduleId: request.params.moduleId,
      criteria: data.criteria,
      scalingRule: data.scalingRule,
      active: data.active ?? true,
    });
    // #1122: kriterier med én linje for hele skalaen — varsel, ikke stopp.
    response.status(201).json({ rubricVersion, rubricWarnings: rubricWarnings(data.criteria) });
  } catch (error) {
    // #1151: en kjent feil (eierskap, `module_archived`, `503 content_busy`) går videre med koden sin.
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "create_rubric_version_failed", message: "Could not create rubric version." });
  }
});

// POST /modules/:moduleId/rubric-versions/ensure — idempotent auto-rubric (#447).
// Returns the module's latest RubricVersion if one exists. Otherwise generates a
// task-specific rubric via LLM (falling back to generic defaults on failure) and persists
// it as a new RubricVersion. Centralises the "auto-rubric when missing" logic that was
// previously shell-only — Avansert-save now gets the same behaviour as shell-save.
//
// Response: { rubricVersion, autoGenerated: boolean, reused: boolean }
//   - autoGenerated=true means LLM generation succeeded and produced this rubric
//   - autoGenerated=false + reused=false means LLM failed and fell back to generic defaults
//   - reused=true means an existing rubric was returned (no work done)
adminContentRouter.post("/modules/:moduleId/rubric-versions/ensure", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(rubricEnsureBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    const moduleId = String(request.params.moduleId);
    await assertModuleOwnership(moduleId, actorId, request.context?.roles ?? []);
    const result = await ensureRubricVersion({
      moduleId,
      taskText: data.taskText,
      assessorExpectedContent: data.assessorExpectedContent,
      candidateTaskConstraints: data.candidateTaskConstraints,
      certificationLevel: data.certificationLevel,
      locale: data.locale,
      blueprint: normalizeAssessmentBlueprint(data.blueprint),
      force: data.force,
    });
    // #1122: en gjenbrukt rubrikk er alt vurdert; en ny (fra KI eller standardrubrikken) får varselet.
    response.status(result.reused ? 200 : 201).json({ ...result, rubricWarnings: result.reused ? [] : rubricWarnings(result.criteria) });
  } catch (err) {
    // #1151: som over.
    if (err instanceof AppError) {
      respondWithAppError(response, err);
      return;
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "ensure_rubric_failed", message });
  }
});

// B3 (#450): POST /modules/:moduleId/rubric-versions/sync-blueprint — "Behold kriteriene".
// Updates the active rubric's stored blueprint-hash so drift-banner hides. Does NOT change
// criteria or bump versionNo. Returns { rubricVersionId, previousHash, nextHash } or 404
// when no rubric exists yet.
adminContentRouter.post("/modules/:moduleId/rubric-versions/sync-blueprint", async (request, response) => {
  const { data, error } = parseRequest(rubricSyncBlueprintBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    const moduleId = String(request.params.moduleId);
    await assertModuleOwnership(moduleId, actorId, request.context?.roles ?? []);
    const result = await syncActiveRubricBlueprintHash(moduleId, data.blueprintHash, { rubricVersionId: data.rubricVersionId ?? null });
    if (!result) {
      response.status(404).json({ error: "no_rubric_to_sync" });
      return;
    }
    response.json(result);
  } catch (err) {
    // #1151: som over.
    if (err instanceof AppError) {
      respondWithAppError(response, err);
      return;
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "sync_blueprint_failed", message });
  }
});

adminContentRouter.post("/modules/:moduleId/prompt-template-versions", async (request, response) => {
  const { data, error } = parseRequest(promptTemplateBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const promptTemplateVersion = await createPromptTemplateVersion(
      toCreatePromptTemplateVersionInput(data, request.params.moduleId),
    );
    response.status(201).json({ promptTemplateVersion });
  } catch (error) {
    // #1151: som over.
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "create_prompt_template_version_failed", message: "Could not create prompt template version." });
  }
});

adminContentRouter.post("/modules/:moduleId/mcq-set-versions", async (request, response) => {
  const { data, error } = parseRequest(mcqSetBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const mcqSetVersion = await createMcqSetVersion(
      toCreateMcqSetVersionInput(data, request.params.moduleId),
    );
    response.status(201).json({ mcqSetVersion });
  } catch (error) {
    // #1151: som over.
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "create_mcq_set_version_failed", message: "Could not create MCQ set version." });
  }
});

adminContentRouter.post("/modules/:moduleId/module-versions", async (request, response) => {
  const { data, error } = parseRequest(moduleVersionBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const moduleVersion = await createModuleVersion(
      toCreateModuleVersionInput(data, request.params.moduleId),
    );
    response.status(201).json({ moduleVersion });
  } catch (error) {
    // #934 skive 4a: innholdslåsen ga opp (503 content_busy) — det skal klienten få, ikke en valideringsfeil.
    // #1151: og alle andre kjente feil (eierskap, `module_archived`), med koden sin.
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "create_module_version_failed", message: "Could not create module version." });
  }
});

// #906: one call, one transaction, one version.
//
// The five-call sequence above (title PATCH → rubric → prompt → MCQ → module-version) commits
// each step separately: a failure on the last leaves a renamed module with orphaned component
// versions and no version referencing them, and a retry creates a second set. This route takes
// the whole bundle and either writes all of it or none of it.
//
// The old routes stay — the advanced editor still drives them one card at a time, and they are
// the granular API agents and imports use. This is the composed path the authoring UI wants.
// Typed params: with middleware in the chain Express widens `request.params` to string|string[],
// which the ownership check and composer both reject.
// #1062: legg spørsmål til banken. Ny MCQSetVersion (gamle + nye) og ny modulversjon som utkast —
// ingenting publiseres, ingenting annet endres. Eierskap som for versjoner; agent-token tillatt
// (det er additivt og utkast-bare, i motsetning til replaceExisting, #651).
adminContentRouter.post("/modules/:moduleId/mcq-questions", idempotency((req) => `modules.mcq-questions.append:${req.params.moduleId}`), async (request: Request<{ moduleId: string }>, response) => {
  const { data, error } = parseRequest(appendMcqQuestionsBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const result = await appendMcqQuestions({
      moduleId: request.params.moduleId,
      actorId,
      questions: data.questions.map((question) => {
        const typed = mcqQuestionTypeFields(question);
        return {
          stem: localizedTextCodec.serialize(question.stem),
          options: question.options.map((option) => localizedTextCodec.serialize(option)),
          correctAnswer: localizedTextCodec.serialize(typed.correctAnswer),
          rationale: question.rationale ? localizedTextCodec.serialize(question.rationale) : undefined,
          questionType: typed.questionType,
          answerKeyJson: typed.answerKeyJson,
        };
      }),
    });
    response.status(201).json({
      moduleVersion: result.moduleVersion,
      mcqSetVersionId: result.mcqSetVersion.id,
      existingCount: result.existingCount,
      addedCount: result.addedCount,
    });
  } catch (err) {
    if (err instanceof AppError) {
      respondWithAppError(response, err);
      return;
    }
    const message = err instanceof Error ? err.message : "Could not append questions.";
    response.status(400).json({ error: "append_mcq_questions_failed", message });
  }
});

adminContentRouter.post("/modules/:moduleId/versions", idempotency((req) => `modules.versions.compose:${req.params.moduleId}`), async (request: Request<{ moduleId: string }>, response) => {
  const { data, error } = parseRequest(composeModuleVersionBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }

  // An unparseable date is a client error, not a request to clear the field: `validTo: "not-a-date"`
  // must not return 201 while silently removing an existing bound.
  // #999: den regelen bor nå i `isoDateStringSchema` på skjemaet, så avslaget bærer `issues` som
  // enhver annen formfeil. Tom streng og `null` betyr fortsatt «nullstill», og slipper gjennom.
  const validFrom = data.validFrom ? parseOptionalDate(data.validFrom) : null;
  const validTo = data.validTo ? parseOptionalDate(data.validTo) : null;

  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const result = await composeModuleVersion({
      moduleId: request.params.moduleId,
      actorId,
      title: data.title,
      revision: moduleRevisionFrom(data),
      replaceText: data.replaceText === true,
      // null clears, undefined leaves alone.
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(data.certificationLevel !== undefined ? { certificationLevel: data.certificationLevel } : {}),
      // #1049: `null` er en EKTE verdi her — «tilbake til nivåets standard» — så testen må være mot
      // `undefined`, ikke mot falsy. En `?? undefined` her ville gjort det umulig å angre.
      ...(data.scopeMinWords !== undefined ? { scopeMinWords: data.scopeMinWords } : {}),
      ...(data.scopeMaxWords !== undefined ? { scopeMaxWords: data.scopeMaxWords } : {}),
      ...(data.validFrom !== undefined ? { validFrom: validFrom } : {}),
      ...(data.validTo !== undefined ? { validTo: validTo } : {}),
      assessmentMode: data.assessmentMode,
      taskText: data.taskText,
      assessorExpectedContent: data.assessorExpectedContent,
      modelAnswer: data.modelAnswer,
      candidateTaskConstraints: data.candidateTaskConstraints,
      assessmentBlueprint: data.assessmentBlueprint,
      rubric: data.rubric,
      promptTemplate: data.promptTemplate,
      mcqSet: data.mcqSet,
      rubricVersionId: data.rubricVersionId,
      promptTemplateVersionId: data.promptTemplateVersionId,
      mcqSetVersionId: data.mcqSetVersionId,
      submissionSchema: data.submissionSchema,
      assessmentPolicy: data.assessmentPolicy,
    });
    // #1119: lagring i redigeringsverktøyet — varsel om spørsmål der svaret kan røpe seg, ikke stopp.
    response.status(201).json({ ...result, cueWarnings: mcqCueWarnings(data.mcqSet?.questions), rubricWarnings: rubricWarnings(data.rubric?.criteria) });
  } catch (err) {
    if (err instanceof AppError) {
      respondWithAppError(response, err);
      return;
    }
    // The transaction rolled back, so the module is exactly as it was. Say what failed rather
    // than a generic message: the author has to decide whether to retry or fix the content.
    const message = err instanceof Error ? err.message : "Could not create module version.";
    response.status(400).json({ error: "compose_module_version_failed", message });
  }
});

adminContentRouter.post("/modules/:moduleId/benchmark-example-versions", async (request, response) => {
  const { data, error } = parseRequest(benchmarkExampleVersionBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }

  try {
    // #1151 (sidefunn): eksempelsvarene lager en ny ledetekstversjon på modulen, og var den ene skriveruta for en modul uten
    // eierskapsvakt. Samme vakt som søstrene over.
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const benchmarkExampleVersion = await createBenchmarkExampleVersion({
      moduleId: request.params.moduleId,
      basePromptTemplateVersionId: data.basePromptTemplateVersionId,
      linkedModuleVersionId: data.linkedModuleVersionId,
      examples: data.examples,
      active: data.active ?? true,
      actorId,
    });
    response.status(201).json({ benchmarkExampleVersion });
  } catch (error) {
    // #1151: kjente feil (eierskap, `module_archived`, `503 content_busy`) med koden sin.
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "create_benchmark_example_version_failed", message: "Could not create benchmark example version." });
  }
});

// #896 S5: restore an earlier saved version as a new DRAFT. Append-only — the versions created
// after the one being restored stay in the history, so restoring the wrong one is itself undoable.
// Publishing remains separate and still has to clear the translation gate.
adminContentRouter.post(
  "/modules/:moduleId/module-versions/:moduleVersionId/restore",
  idempotency((request) => `modules.versions.restore:${request.params.moduleId}:${request.params.moduleVersionId}`),
  async (request: Request<{ moduleId: string; moduleVersionId: string }>, response) => {
    const actorId = request.context?.userId;
    if (!actorId) {
      response.status(401).json({ error: "unauthorized" });
      return;
    }

    try {
      await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
      const moduleVersion = await restoreModuleVersion({
        moduleId: request.params.moduleId,
        sourceModuleVersionId: request.params.moduleVersionId,
        actorId,
      });
      response.status(201).json({ moduleVersion });
    } catch (error) {
      if (error instanceof AppError) {
        respondWithAppError(response, error);
        return;
      }
      response.status(400).json({
        error: "restore_module_version_failed",
        message: "Could not restore module version.",
      });
    }
  },
);

// #997: hvor mange har bestått modulen akkurat nå? Publiseringsdialogen viser tallet FØR
// forfatteren krysser av for «erstatter tidligere bestått», fordi avkryssingen sender ett varsel
// per person — en modul 200 har bestått gir 200 e-poster på ett klikk. Et informert valg krever
// tallet før handlingen, ikke etterpå.
adminContentRouter.get("/modules/:moduleId/passed-count", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    // Samme vakt som publiseringen den er forspillet til (#943): hvor mange som har bestått en
    // annens modul, er ikke allmenn lesning.
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    // #1192 punkt 1: de som har bestått modulen nå (gjeldende pass på modulnivå), ikke `CertificationStatus`.
    response.json({ passedCount: await countCurrentModulePasses(prisma, request.params.moduleId) });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "passed_count_failed", message: "Could not count passed certifications." });
  }
});

// #997: forfatteren kan merke publiseringen som en REVISJON som erstatter tidligere bestått.
// Av som standard — utelatt felt betyr «nei», så alle eksisterende kallere er uendret.
const publishModuleVersionBodySchema = z.object({
  supersedesEarlierPasses: z.boolean().optional(),
});

/**
 * #372: blueprint-aware pre-publish gate for one version. Blocks if any blocking issue surfaces; warnings are returned but do not
 * block (the author can choose to publish anyway via the existing UI flow). `null`: the version is not on this module.
 * #934 skive 5a-3: felles for den gamle ruta og `publish-versioned`, så de to ikke kan svare ulikt.
 */
async function evaluateModuleVersionGate(moduleId: string, moduleVersionId: string) {
  const bundle = await getModuleContentBundle(moduleId);
  const moduleVersionData = bundle.versions.moduleVersions.find((v) => v.id === moduleVersionId);
  if (!moduleVersionData) return null;
  const mcqSetVersion = bundle.versions.mcqSetVersions.find(
    (v) => v.id === moduleVersionData.mcqSetVersionId,
  );
  const rubricVersion = bundle.versions.rubricVersions.find((v) => v.id === moduleVersionData.rubricVersionId);
  // #896 S4 / #955 / #956: ÉN gate, felles med kaskaden og importen (`evaluateModulePublishGate`).
  // Denne døra har DEKODEDE verdier fra bundelen (LocalizedText-objekter, `options` ikke
  // `optionsJson`), så de serialiseres tilbake til lagringsformatet gaten leser. Å sende de dekodede
  // objektene rett inn kompilerte til `[object Object]` i et tidligere utkast av dette.
  const serialize = (value: unknown): string | null =>
    value === null || value === undefined ? null : localizedTextCodec.serialize(value as never);
  return evaluateModulePublishGate({
    module: {
      // #1177 skive 2: porten sjekker tittelen og beskrivelsen i versjonen som publiseres, ikke arbeidstittelen.
      title: serialize(moduleVersionData.title),
      description: serialize(moduleVersionData.description),
      archivedAt: bundle.module.archivedAt ?? null,
    },
    version: {
      taskText: serialize(moduleVersionData.taskText),
      candidateTaskConstraints: serialize(moduleVersionData.candidateTaskConstraints),
      assessorExpectedContent: serialize(moduleVersionData.assessorExpectedContent),
      modelAnswer: serialize(moduleVersionData.modelAnswer),
      assessmentBlueprint: moduleVersionData.assessmentBlueprint,
      assessmentMode: moduleVersionData.assessmentMode,
      rubricCriteria: rubricVersion ? JSON.stringify(rubricVersion.criteria) : null,
    },
    mcqQuestions: (mcqSetVersion?.questions ?? []).map((question) => ({
      stem: serialize(question.stem),
      optionsJson: JSON.stringify((question.options ?? []).map((option) => serialize(option))),
      correctAnswer: serialize(question.correctAnswer ?? null),
      rationale: serialize(question.rationale),
    })),
  });
}

/** Svarer 404 eller 422 når versjonen ikke kan publiseres. `true`: den kan det. */
function respondUnlessPublishable(
  response: Response,
  validation: Awaited<ReturnType<typeof evaluateModuleVersionGate>>,
): validation is NonNullable<Awaited<ReturnType<typeof evaluateModuleVersionGate>>> {
  // #705: G1 must be single-source — no unguarded fallthrough. A version that isn't present on the
  // module can't be validated, so it can't be published; reject instead of publishing blind.
  if (!validation) {
    response.status(404).json({
      error: "module_version_not_found",
      message: "The module version to publish was not found on this module.",
    });
    return false;
  }
  if (!validation.valid) {
    response.status(422).json({
      error: "publish_blocked_by_validation",
      message: "Pre-publish validation found blocking issues. See `issues` for details.",
      issues: validation.issues,
    });
    return false;
  }
  return true;
}

adminContentRouter.post("/modules/:moduleId/module-versions/:moduleVersionId/publish", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }

  const parsedBody = publishModuleVersionBodySchema.safeParse(request.body ?? {});
  if (!parsedBody.success) {
    response.status(400).json({ error: "validation_error", issues: parsedBody.error.issues });
    return;
  }

  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);

    const validation = await evaluateModuleVersionGate(request.params.moduleId, request.params.moduleVersionId);
    if (!respondUnlessPublishable(response, validation)) return;
    // Warnings still go through; surfaced in response so the UI can display them.
    const moduleVersion = await publishModuleVersion(
      request.params.moduleId,
      request.params.moduleVersionId,
      actorId,
      undefined,
      { supersedesEarlierPasses: parsedBody.data.supersedesEarlierPasses === true },
    );
    response.json({ moduleVersion, validationWarnings: validation.issues });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "publish_module_version_failed", message: "Could not publish module version." });
  }
});

// #934 skive 5a-3: tallene dialogen viser før publiseringen. #1140 etappe 3a: hvor mange kurs en mindre versjon går til, og hvor
// mange kurs som har modulen (en hovedversjon endrer ingen av dem). De samme funksjonene som publiseringen bruker.
adminContentRouter.get("/modules/:moduleId/module-versions/:moduleVersionId/publish-preview-versioned", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const version = await prisma.moduleVersion.findFirst({
      where: { id: request.params.moduleVersionId, moduleId: request.params.moduleId },
      select: { id: true, versionNo: true, versionMajor: true, versionMinor: true },
    });
    if (!version) {
      response.status(404).json({ error: "module_version_not_found", message: "The module version to publish was not found on this module." });
      return;
    }
    const highest = await prisma.moduleVersion.aggregate({ where: { moduleId: request.params.moduleId }, _max: { versionMajor: true } });
    // #1140 etappe 3a: modulsida spør ikke per kurs. En mindre versjon går til kursene på modulens nyeste hovedversjon (første
    // publisering blir 1.0, og kursene står på 1); en hovedversjon endrer ingen kurs.
    const reach = await findModuleCourseReach(prisma, request.params.moduleId, highest._max.versionMajor ?? 1);
    response.json({
      moduleId: request.params.moduleId,
      moduleVersion: version,
      currentMajor: highest._max.versionMajor,
      anyonePassed: await hasValidModulePass(prisma, request.params.moduleId),
      // #1177 skive 3 (spørsmål 2): bare tittelen eller beskrivelsen er endret. Publiseringen blir mindre uansett; dialogen spør ikke.
      textOnly: await isTextOnlyChange(prisma, request.params.moduleId, request.params.moduleVersionId),
      coursesWithModule: reach.withModule.length,
      coursesOnLine: reach.onLine.length,
    });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "publish_preview_failed", message: "Could not preview publishing." });
  }
});

// #934 skive 5a-3: publisering med svar per kurs (doc/DESIGN_934.md, «5a-3»). #1140 etappe 3a: bare mindre eller hoved for
// modulen. 2.212.0 (#1140 3e): feltene per kurs fra før 3a er ute av skjemaet, og skjemaet er strengt, så en fane som sender dem,
// får `400 validation_error` og ingenting skrives. Rollen settes av monteringen av /api/admin/content,
// eierskapet her. Agent-tokenet slipper ikke til (`agentTokenScope.ts`). En gammel server svarer 404, så ingenting lagres med feil regel.
adminContentRouter.post("/modules/:moduleId/module-versions/:moduleVersionId/publish-versioned", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  const parsedBody = publishModuleVersionedBodySchema.safeParse(request.body ?? {});
  if (!parsedBody.success) {
    response.status(400).json({ error: "validation_error", issues: parsedBody.error.issues });
    return;
  }
  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const validation = await evaluateModuleVersionGate(request.params.moduleId, request.params.moduleVersionId);
    if (!respondUnlessPublishable(response, validation)) return;
    const result = await publishModuleVersioned(
      request.params.moduleId,
      request.params.moduleVersionId,
      { userId: actorId, roles: request.context?.roles ?? [] },
      parsedBody.data,
    );
    response.json({ ...result, validationWarnings: validation.issues });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "publish_module_version_failed", message: "Could not publish module version." });
  }
});

adminContentRouter.post("/modules/:moduleId/unpublish", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }

  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const result = await unpublishModule(request.params.moduleId, actorId);
    response.json({ moduleId: result.moduleId, previousActiveVersionId: result.previousActiveVersionId });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    const message = error instanceof Error ? error.message : "Could not unpublish module.";
    response.status(400).json({ error: "unpublish_module_failed", message });
  }
});

// ---------------------------------------------------------------------------
// Module archive / restore
// ---------------------------------------------------------------------------

adminContentRouter.get("/modules/archive", async (request, response) => {
  // #1194: som over.
  const locale = normalizeLocale(typeof request.query.locale === "string" ? request.query.locale : undefined) ?? requestLocale(request);
  const search = request.query.search as string | undefined;

  try {
    const modules = await listArchivedModules(locale as Parameters<typeof listArchivedModules>[0], search);
    response.json({ modules });
  } catch {
    response.status(500).json({ error: "list_archive_failed" });
  }
});

// #1168: hva en arkivering av modulen ville møtt, så dialogen kan sjekke først (kursets mønster, #1150). Kursene som holder
// modulen igjen kommer fra den SAMME utregningen som sperren i `archiveModule` (`findActiveUsesOfItems`, «brukes andre steder»):
// klienten etterligner ikke regelen. Bare lesing; arkiveringen sjekker på nytt under innholdslåsen. Samme vakt som
// `POST …/archive`, så den står blant de vaktede lesingene i test/m2-content-read-by-producers-1165.test.ts.
adminContentRouter.get("/modules/:moduleId/archive-preview", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }

  try {
    const moduleId = request.params.moduleId;
    await assertModuleOwnership(moduleId, actorId, request.context?.roles ?? []);
    const module = await prisma.module.findUnique({ where: { id: moduleId }, select: { archivedAt: true, activeVersionId: true } });
    if (!module) throw new NotFoundError("Module", "module_not_found", "Module not found.");
    const uses = (await findActiveUsesOfItems({ moduleIds: [moduleId], sectionIds: [] }, { locale: requestLocale(request) }))
      .modules.get(moduleId) ?? [];
    response.json({ moduleId, archived: module.archivedAt !== null, published: module.activeVersionId !== null, uses });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    response.status(400).json({ error: "archive_preview_failed", message: "Could not check the module." });
  }
});

adminContentRouter.post("/modules/:moduleId/archive", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }

  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const result = await archiveModule(request.params.moduleId, actorId);
    response.json({ moduleId: result.id, archivedAt: result.archivedAt });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    const message = error instanceof Error ? error.message : "Could not archive module.";
    response.status(400).json({ error: "archive_module_failed", message });
  }
});

adminContentRouter.post("/modules/:moduleId/restore", async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }

  try {
    await assertModuleOwnership(request.params.moduleId, actorId, request.context?.roles ?? []);
    const result = await restoreModule(request.params.moduleId, actorId);
    response.json({ moduleId: result.id });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    const message = error instanceof Error ? error.message : "Could not restore module.";
    response.status(400).json({ error: "restore_module_failed", message });
  }
});

// ---------------------------------------------------------------------------
// LLM content generation
// ---------------------------------------------------------------------------

// v1.2.5: bruker extractLimiter (60/min) i stedet for generateLimiter (10/min). Multi-fil-
// flyten (Phase 2+) submitter flere filer i én batch — 10/min ble blåst gjennom raskt.
adminContentRouter.post("/source-material/extract", extractLimiter, async (request, response) => {
  const { data, error } = parseRequest(sourceMaterialUploadBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    const jobId = await submitParseJob(data);
    // #1031: bare den som startet jobben får lese resultatet.
    rememberExtractionJobOwner(jobId, actorId);
    response.status(202).json({ jobId });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "source_material_extract_failed", message });
  }
});

// v1.2.5: GET-poll-endepunkt har ingen dedikert rate-limit. Poll er bare in-memory job-status-
// lookup uten ekstern cost. Tidligere generateLimiter delte budsjett med LLM-generation —
// multi-fil-flyt med 30 polls/fil × 5 filer blåste gjennom 10/min på sekunder.
adminContentRouter.get("/source-material/extract/:jobId", async (request, response) => {
  const actorId = request.context?.userId;
  // #1031: en annens jobb svarer som om den ikke finnes — ikke 403, som ville bekreftet at id-en
  // er ekte. Kildemateriale er ofte det mest følsomme en forfatter laster opp.
  if (!actorId || !isExtractionJobOwner(request.params.jobId as string, actorId)) {
    response.status(404).json({ error: "job_not_found" });
    return;
  }
  try {
    const result = await getParsedResult(request.params.jobId as string);
    if (!result) {
      response.status(404).json({ error: "job_not_found" });
      return;
    }
    response.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "source_material_extract_failed", message });
  }
});

// #454 Phase 1: server-side URL fetcher. Fetches the URL, extracts main text via Mozilla
// Readability (HTML) or plain UTF-8 (text/plain), and returns it as source material.
// Synchronous since URL fetch + parse is typically <2s. SSRF-protected via DNS lookup
// against private IP ranges. Rate-limited per user (in-memory, 10/min).
adminContentRouter.post("/source-material/fetch-url", generateLimiter, async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  // #999: formkravet bor i skjemaet, så avslaget bærer `issues`.
  const { data, error } = parseRequest(sourceMaterialUrlBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  const url = data.url;
  // Lazy-imported so the module's deps (jsdom + readability) don't load unless used
  const { fetchUrlAsSourceMaterial, UrlFetchError, checkAndConsumeRateLimit } = await import(
    "../modules/adminContent/urlFetchService.js"
  );
  const rateCheck = checkAndConsumeRateLimit(actorId);
  if (!rateCheck.allowed) {
    const retryAfterSec = Math.ceil((rateCheck.retryAfterMs ?? 60_000) / 1000);
    response.setHeader("Retry-After", String(retryAfterSec));
    response.status(429).json({
      error: "rate_limited",
      message: `Too many URL fetches. Retry in ~${retryAfterSec}s.`,
      // #983: tallet MAA foelge med. Oversettelsen for `rate_limited` er delt med resten av
      // plattformen og navngir sekundene, saa et svar uten `details` viser plassholderen ordrett.
      details: { retryAfterSeconds: retryAfterSec },
    });
    return;
  }
  try {
    const result = await fetchUrlAsSourceMaterial(url);
    response.json(result);
  } catch (err) {
    if (err instanceof UrlFetchError) {
      // Map known error codes to appropriate HTTP statuses
      const status =
        err.code === "private_address" || err.code === "unsupported_protocol" || err.code === "invalid_url"
          ? 400
          : err.code === "timeout" || err.code === "dns_failed"
            ? 504
            : err.code === "too_large" || err.code === "unsupported_content_type"
              ? 415
              : err.code === "http_error"
                ? 502
                : 500;
      respondWithAppError(response, err, status);
      return;
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "url_fetch_failed", message });
  }
});

// #479 Slice B: same-domain crawl. Given a start URL, fetches up to 20 pages within 2 hops on
// the same hostname, honouring robots.txt, and returns the combined main text per page. Heavier
// than a single fetch, so it has its own stricter per-user rate-limit (3/min). SSRF-protected:
// every page is re-validated against private IP ranges before fetching (same as fetch-url).
adminContentRouter.post("/source-material/crawl-url", generateLimiter, async (request, response) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  // #999: samme skjema som hent-URL — én kilde, ikke to kopier som kan drive fra hverandre.
  const { data, error } = parseRequest(sourceMaterialUrlBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  const url = data.url;
  const { crawlUrlAsSourceMaterial, UrlFetchError, checkAndConsumeCrawlRateLimit } = await import(
    "../modules/adminContent/urlFetchService.js"
  );
  const rateCheck = checkAndConsumeCrawlRateLimit(actorId);
  if (!rateCheck.allowed) {
    const retryAfterSec = Math.ceil((rateCheck.retryAfterMs ?? 60_000) / 1000);
    response.setHeader("Retry-After", String(retryAfterSec));
    response.status(429).json({
      error: "rate_limited",
      message: `Too many crawls. Retry in ~${retryAfterSec}s.`,
      // #983: tallet MAA foelge med. Oversettelsen for `rate_limited` er delt med resten av
      // plattformen og navngir sekundene, saa et svar uten `details` viser plassholderen ordrett.
      details: { retryAfterSeconds: retryAfterSec },
    });
    return;
  }
  try {
    const result = await crawlUrlAsSourceMaterial(url);
    response.json(result);
  } catch (err) {
    if (err instanceof UrlFetchError) {
      const status =
        err.code === "private_address" || err.code === "unsupported_protocol" || err.code === "invalid_url"
          ? 400
          : err.code === "timeout" || err.code === "dns_failed"
            ? 504
            : err.code === "crawl_empty"
              ? 422
              : err.code === "too_large" || err.code === "unsupported_content_type"
                ? 415
                : err.code === "http_error"
                  ? 502
                  : 500;
      respondWithAppError(response, err, status);
      return;
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "url_crawl_failed", message });
  }
});

// #454 Phase 4 (v1.2.4): condensation step before blueprint/draft/MCQ pipeline. Frontend
// calls this automatically when combined source material exceeds 50K chars. Trades one
// LLM call (~10-30s) for significantly reduced context cost in the 4 downstream LLM calls.
adminContentRouter.post("/source-material/condense", generateLimiter, async (request, response) => {
  // #999: tre håndbygde avslag på rad er nå ett skjema. Sidegevinst: de tre `as`-castene under
  // forsvant — de fantes bare fordi kontrollen var en `includes()` TypeScript ikke kunne lese.
  //
  // ⚠️ `safeParse` direkte, ikke `parseRequest`: hjelperen er typet `z.ZodType<T>` (inn = ut), og
  // med `.default()` er inn- og uttypen FORSKJELLIGE. Da velger TypeScript inntypen, og
  // standardverdiene blir `undefined` i typen selv om de aldri er det i kjøring.
  const parsed = sourceMaterialCondenseBodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const result = await condenseSourceMaterial({
      sourceMaterial: parsed.data.sourceMaterial,
      certificationLevel: parsed.data.certificationLevel,
      locale: parsed.data.locale,
    });
    response.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "condensation_failed", message });
  }
});

adminContentRouter.post("/generate/blueprint", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(blueprintGenerationBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    const blueprint = await generateAssessmentBlueprint(data);
    response.json({ blueprint });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "generation_failed", message });
  }
});

adminContentRouter.post("/generate/rubric", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(rubricGenerationBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    const rubric = await generateModuleRubric({
      ...data,
      blueprint: normalizeAssessmentBlueprint(data.blueprint),
    });
    response.json({ rubric, rubricWarnings: rubricWarnings(rubric.criteria) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "generation_failed", message });
  }
});

adminContentRouter.post("/generate/module-draft", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(moduleDraftGenerationBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    const draft = await generateModuleDraft({
      ...data,
      generationMode: data.generationMode ?? "ordinary",
      blueprint: normalizeAssessmentBlueprint(data.blueprint),
    });
    const scenarioValidation = validateScenarioDraft(
      draft.taskText,
      draft.candidateTaskConstraints,
      draft.assessorExpectedContent,
    );
    const answerability = await checkScenarioAnswerability({
      taskText: draft.taskText,
      candidateTaskConstraints: draft.candidateTaskConstraints,
      assessorExpectedContent: draft.assessorExpectedContent,
      certificationLevel: data.certificationLevel,
    });
    const answerabilityIssues = answerability.warnings.map((w) => ({ severity: "warning" as const, code: "ANSWERABILITY_WARNING", message: w }));
    if (!answerability.answerableWithoutHiddenInfo) {
      answerabilityIssues.push({ severity: "warning" as const, code: "SCENARIO_NOT_SELF_CONTAINED", message: "Scenario may not be answerable from visible task alone. Review candidateTaskConstraints and taskText." });
    }
    if (answerability.hiddenExpectationFlags.length > 1) {
      answerabilityIssues.push({ severity: "warning" as const, code: "HIDDEN_EXPECTATIONS", message: `${answerability.hiddenExpectationFlags.length} expectations in assessorExpectedContent may not be derivable from visible task: ${answerability.hiddenExpectationFlags.join("; ")}` });
    }
    response.json({
      draft,
      validation: {
        valid: scenarioValidation.valid,
        issues: [...scenarioValidation.issues, ...answerabilityIssues],
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "generation_failed", message });
  }
});

adminContentRouter.post("/generate/module-draft/revise", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(moduleDraftRevisionBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    const draft = await reviseModuleDraft(data);
    response.json({ draft });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "generation_failed", message });
  }
});

adminContentRouter.post("/generate/module-draft/localize", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(moduleDraftLocalizationBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    const draft = await localizeModuleDraft(data);
    response.json({ draft });
  } catch (err) {
    // #1109: en oversettelse som endret rammene er ikke en tjenerfeil — 422 med kode og detaljer, så
    // klienten kan si hvorfor språket ikke ble oversatt.
    if (err instanceof AppError) {
      respondWithAppError(response, err);
      return;
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "generation_failed", message });
  }
});

adminContentRouter.post("/generate/mcq", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(mcqGenerationBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    const result = await generateMcqQuestions({
      ...data,
      generationMode: data.generationMode ?? "ordinary",
      questionCount: data.questionCount ?? 10,
      optionCount: data.optionCount ?? 4,
      blueprint: normalizeAssessmentBlueprint(data.blueprint),
    });
    const validation = validateMcqDistractors(result.questions);
    response.json({
      questions: result.questions,
      // #1077 leveranse 2: hvorfor KI ikke laget noe «sett i riktig rekkefølge» — klienten sier det.
      ...(result.noOrderReason ? { noOrderReason: result.noOrderReason } : {}),
      // Leveranse 3b: det samme for «fyll inn ordet som mangler».
      ...(result.noFillReason ? { noFillReason: result.noFillReason } : {}),
      validation: {
        valid: validation.valid,
        // #551: include the deterministic length-cue warning alongside distractor-quality issues.
        issues: [...validation.issues, ...(result.validationWarnings ?? [])],
      },
      // #1119: samme kontroll som skillet og importen. Lengden for hele settet meldes alt av #551.
      cueWarnings: mcqCueWarnings(result.questions, { omit: ["length_bias"] }),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "generation_failed", message });
  }
});

adminContentRouter.post("/generate/mcq/revise", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(mcqRevisionBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    // #1077 leveranse 1b: typen og de riktige følger med inn; modellen beholder dem med mindre
    // forfatteren ber om annet. `correctAnswer` er det første riktige for et «velg alle».
    const result = await reviseMcqQuestions({
      ...data,
      questions: data.questions.map((question) => ({ ...question, correctAnswer: mcqQuestionTypeFields(question).correctAnswer })),
      questionCount: data.questionCount ?? data.questions.length,
      optionCount: data.optionCount ?? Math.max(...data.questions.map((question) => question.options.length)),
    });
    response.json({ questions: result.questions });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "generation_failed", message });
  }
});

// #1217: navn og beskrivelse av kriteriene, fra ett språk til ett annet. Et kriterium med endret skala eller trinn er ikke med i svaret,
// men står i `rejected`; klienten regner språket som ikke oversatt.
adminContentRouter.post("/generate/rubric/localize", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(rubricLocalizationBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    response.json(await localizeRubricCriteria(data));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "generation_failed", message });
  }
});

adminContentRouter.post("/generate/mcq/localize", generateLimiter, async (request, response) => {
  const { data, error } = parseRequest(mcqLocalizationBodySchema, request.body);
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }

  try {
    const result = await localizeMcqQuestions(data);
    response.json({ questions: result.questions });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    response.status(500).json({ error: "generation_failed", message });
  }
});

export { adminContentRouter };
