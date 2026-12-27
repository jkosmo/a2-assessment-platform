import { adminContentRepository } from "./adminContentRepository.js";
import { prisma } from "../../db/prisma.js";
import type { SupportedLocale } from "../../i18n/locale.js";
import { localizeContentText, localesPresent } from "../../i18n/content.js";
import { deriveContentLifecycle } from "../content/lifecycle.js";
import { findActiveCoursesForModules } from "../course/contentLifecycle.js";
import { sectionVersionTitle } from "../course/sectionTitle.js";
import { createRetentionContext, evaluateArchivedItems, type ArchivedRetention } from "../content/archivedRetention.js";
import { decodeLocalizedText, safeParseJson, mapMcqSetVersion } from "./adminContentProjections.js";
import { DomainRuleError, ValidationError } from "../../errors/AppError.js";
import { getAssessmentRules } from "../../config/assessmentRules.js";
import { copyLinksFor } from "../content/copiedFrom.js";
import { moduleVersionText } from "../content/moduleTitle.js";
import { discardableDraft, discardableForClient, discardableForList } from "../content/draftDiscard.js";

// v1.2.20 (#460): "published_with_draft" skiller mellom (a) modul som aldri har vært
// publisert (unpublished_draft) og (b) modul som er live med eldre publisert versjon
// pluss en nyere upublisert draft. Sistnevnte vises fortsatt til participants
// (activeVersion er publisert), så label må kommunisere det tydelig.

export type ModuleLibraryStatus =
  | "archived"
  | "unpublished_draft"
  | "published_with_draft"
  | "published"
  | "ready";

function deriveLibraryStatus(module: {
  archivedAt: Date | null;
  activeVersionId: string | null;
  versions: Array<{ id: string; versionNo: number; publishedAt: Date | null }>;
}): ModuleLibraryStatus {
  if (module.archivedAt) return "archived";
  const latestVersion = module.versions[0] ?? null;
  if (!latestVersion) return "ready";
  if (!module.activeVersionId) return "unpublished_draft";
  const latestIsActive = latestVersion.id === module.activeVersionId;
  if (!latestIsActive) return "published_with_draft";
  return "published";
}

export async function listLibraryModules(
  locale: SupportedLocale = "en-GB",
  viewerUserId?: string,
  viewerIsAdmin = false,
  // #1152 skive 4b-2: bare bibliotekssida med «Arkiverte» ber om svaret (`?includeRetention=1`). Modulvelgeren og Kvalitet gjør det ikke.
  options: { includeRetention?: boolean } = {},
) {
  const modules = await adminContentRepository.listLibraryModules();
  // #787/#836: annotate each module with whether the viewer owns it, so the quality/calibration picker
  // can default to "my modules". Only queried when a viewer id is supplied (unauthenticated → all false).
  const ownedIds = viewerUserId ? await adminContentRepository.listModuleIdsOwnedBy(viewerUserId) : new Set<string>();
  // #1149: «Brukt i kurs», kursfilteret og popoveren viser bare AKTIVE kurs. Samme spørsmål som seksjonslista stiller.
  const coursesByModule = await findActiveCoursesForModules(modules.map((module) => module.id), locale);
  // #1152 skive 4b: «slettes <dato>» eller «beholdes» med grunnen, bare for de arkiverte (content/archivedRetention.ts).
  const archivedIds = options.includeRetention ? modules.filter((module) => module.archivedAt).map((module) => module.id) : [];
  const retention = archivedIds.length > 0
    ? await evaluateArchivedItems(await createRetentionContext(), "MODULE", archivedIds)
    : new Map<string, ArchivedRetention>();

  // #1153: originalen og antallet kopier, fra radene over (også de arkiverte), uten nye spørringer.
  const copies = copyLinksFor(modules, (module) => localizeContentText(locale, module.title) ?? module.title);

  return modules.map((module) => ({
    id: module.id,
    title: localizeContentText(locale, module.title) ?? module.title,
    copiedFrom: copies.get(module.id)?.copiedFrom ?? null,
    copyCount: copies.get(module.id)?.copyCount ?? 0,
    // #894: hvilke språk tittelen finnes på. Lista viser «nn mangler» av dette — og en ren
    // streng gir [], altså «skrevet på ett språk, ikke oversatt».
    titleLocales: localesPresent(module.title),
    // #1177 skive 3: arbeidstittelen slik den er lagret (rå tekst), som «Døp om» sender med som `expectedTitle`.
    storedTitle: module.title,
    certificationLevel: localizeContentText(locale, module.certificationLevel) ?? module.certificationLevel ?? null,
    status: deriveLibraryStatus(module),
    // #1046 steg B: samme tilstandsord som kurs og seksjoner. `status` (fem verdier) står til
    // klientene har gått over; da fjernes den.
    lifecycle: deriveContentLifecycle({ archivedAt: module.archivedAt, activeVersionId: module.activeVersionId, latestVersionId: module.versions[0]?.id ?? null }),
    // #1179: hva «Forkast utkast» sletter (`null`: knappen vises ikke). Lista har bare den nyeste versjonen; forkastingen sjekker alle.
    discardable: discardableForList(discardableDraft(module.activeVersion, module.versions, module.archivedAt !== null)),
    archivedAt: module.archivedAt?.toISOString() ?? null,
    updatedAt: module.updatedAt.toISOString(),
    activeVersionId: module.activeVersionId,
    activeVersionNo: module.activeVersion?.versionNo ?? null,
    // #934 skive 5b: det lista viser, «v2.1».
    activeVersionMajor: module.activeVersion?.versionMajor ?? null,
    activeVersionMinor: module.activeVersion?.versionMinor ?? null,
    latestVersionNo: module.versions[0]?.versionNo ?? null,
    ownedByMe: ownedIds.has(module.id),
    // #787 slice 5: admin manages all; a non-admin manages only modules they own (unowned → admin-only).
    // Same rule as the ownership guard, so the library hides the edit/lifecycle actions that would 403.
    canManage: viewerIsAdmin || ownedIds.has(module.id),
    courseCount: coursesByModule.get(module.id)?.length ?? 0,
    courses: coursesByModule.get(module.id) ?? [],
    ...(options.includeRetention && module.archivedAt ? { retention: retention.get(module.id) ?? ({ unknown: true } as ArchivedRetention) } : {}),
  }));
}

export async function listArchivedModules(locale: SupportedLocale = "en-GB", search?: string) {
  const modules = await adminContentRepository.listArchivedModuleSummaries(search);

  return modules.map((module) => ({
    id: module.id,
    title: localizeContentText(locale, module.title) ?? module.title,
    description: localizeContentText(locale, module.description),
    certificationLevel: localizeContentText(locale, module.certificationLevel) ?? module.certificationLevel ?? null,
    archivedAt: module.archivedAt,
  }));
}

export async function listAdminModules(locale: SupportedLocale = "en-GB") {
  const modules = await adminContentRepository.listModuleSummaries();

  return modules.map((module) => ({
    id: module.id,
    title: localizeContentText(locale, module.title) ?? module.title,
    description: localizeContentText(locale, module.description),
    activeVersion: module.activeVersion
      ? {
          id: module.activeVersion.id,
          versionNo: module.activeVersion.versionNo,
        }
      : null,
  }));
}

export async function getModuleContentBundle(moduleId: string) {
  const module = await adminContentRepository.findModuleContentBundle(moduleId);

  if (!module) {
    throw new Error("Module not found.");
  }

  const moduleVersions = module.versions.map((version) => {
    // #1177 skive 2: teksten velges RÅ (`title === null` er merket på en rad gammel kode laget), og dekodes etterpå.
    const text = moduleVersionText(version, module);
    return {
    id: version.id,
    versionNo: version.versionNo,
    title: decodeLocalizedText(text.title) ?? text.title,
    description: text.description === null ? null : (decodeLocalizedText(text.description) ?? text.description),
    // #934 skive 5b: det forfatteren ser, «v2.1». `null` for en versjon som aldri er publisert.
    versionMajor: version.versionMajor,
    versionMinor: version.versionMinor,
    taskText: decodeLocalizedText(version.taskText) ?? version.taskText,
    assessorExpectedContent: decodeLocalizedText(version.assessorExpectedContent) ?? version.assessorExpectedContent,
    modelAnswer: version.modelAnswer ? (decodeLocalizedText(version.modelAnswer) ?? version.modelAnswer) : undefined,
    candidateTaskConstraints: version.candidateTaskConstraints
      ? (decodeLocalizedText(version.candidateTaskConstraints) ?? version.candidateTaskConstraints)
      : undefined,
    // #1211: planen, som den JSON-strengen den er lagret som. Uten den så ikke publiseringsporten planen, og modulsida lagret
    // neste versjon uten den.
    assessmentBlueprint: version.assessmentBlueprint,
    submissionSchema: version.submissionSchemaJson ? safeParseJson(version.submissionSchemaJson) : null,
    assessmentPolicy: version.assessmentPolicyJson ? safeParseJson(version.assessmentPolicyJson) : null,
    rubricVersionId: version.rubricVersionId,
    promptTemplateVersionId: version.promptTemplateVersionId,
    mcqSetVersionId: version.mcqSetVersionId,
    assessmentMode: version.assessmentMode,
    publishedBy: version.publishedBy,
    publishedAt: version.publishedAt,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
    };
  });

  const rubricVersions = module.rubricVersions.map((version) => ({
    id: version.id,
    versionNo: version.versionNo,
    criteria: safeParseJson(version.criteriaJson),
    scalingRule: safeParseJson(version.scalingRuleJson),
    active: version.active,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
  }));

  const promptTemplateVersions = module.promptTemplateVersions.map((version) => ({
    id: version.id,
    versionNo: version.versionNo,
    systemPrompt: decodeLocalizedText(version.systemPrompt) ?? version.systemPrompt,
    userPromptTemplate: decodeLocalizedText(version.userPromptTemplate) ?? version.userPromptTemplate,
    examples: safeParseJson(version.examplesJson),
    active: version.active,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
  }));

  const mcqSetVersions = module.mcqSetVersions.map((version) => mapMcqSetVersion(version));

  const selectedModuleVersion = moduleVersions[0] ?? null;
  const selectedConfigurationSource =
    !selectedModuleVersion
      ? rubricVersions.length > 0 || promptTemplateVersions.length > 0 || mcqSetVersions.length > 0
        ? "latestIndividualVersions"
        : "moduleShellOnly"
      : module.activeVersionId === selectedModuleVersion.id
        ? "activeModuleVersion"
        : "latestModuleVersion";

  const selectedRubricVersion = selectedModuleVersion
    ? rubricVersions.find((version) => version.id === selectedModuleVersion.rubricVersionId) ?? null
    : rubricVersions[0] ?? null;
  const selectedPromptTemplateVersion = selectedModuleVersion
    ? promptTemplateVersions.find((version) => version.id === selectedModuleVersion.promptTemplateVersionId) ?? null
    : promptTemplateVersions[0] ?? null;
  const selectedMcqSetVersion = selectedModuleVersion
    ? mcqSetVersions.find((version) => version.id === selectedModuleVersion.mcqSetVersionId) ?? null
    : mcqSetVersions[0] ?? null;

  return {
    module: {
      id: module.id,
      title: decodeLocalizedText(module.title) ?? module.title,
      // #1177 skive 3: arbeidstittelen slik den er lagret (rå tekst), som redigereren sender med som `expectedTitle`.
      storedTitle: module.title,
      // #1179: hva «Forkast utkast» sletter, og versjonen som står igjen (`null`: knappen vises ikke).
      discardable: discardableForClient(discardableDraft(
        module.versions.find((version) => version.id === module.activeVersionId) ?? null,
        module.versions,
        Boolean(module.archivedAt),
      )),
      description: decodeLocalizedText(module.description) ?? module.description,
      certificationLevel: decodeLocalizedText(module.certificationLevel) ?? module.certificationLevel,
      validFrom: module.validFrom,
      validTo: module.validTo,
      activeVersionId: module.activeVersionId,
      // #1049: forfatterens omfang, så klienten kan sende det med ved generering.
      scopeMinWords: module.scopeMinWords,
      scopeMaxWords: module.scopeMaxWords,
      // #955: bunten bar ikke arkivstatus videre, så publiseringsruta kunne ikke håndheve
      // invarianten «arkivert men publisert oppstår aldri» — fire andre steder gjorde det.
      archivedAt: module.archivedAt,
      createdAt: module.createdAt,
      updatedAt: module.updatedAt,
    },
    selectedConfiguration: {
      source: selectedConfigurationSource,
      moduleVersion: selectedModuleVersion,
      rubricVersion: selectedRubricVersion,
      promptTemplateVersion: selectedPromptTemplateVersion,
      mcqSetVersion: selectedMcqSetVersion,
    },
    versions: {
      moduleVersions,
      rubricVersions,
      promptTemplateVersions,
      mcqSetVersions,
    },
    // Stage-tilbakemelding 2026-08-17: Innstillinger viser fire poengregler der et tomt felt betyr
    // helt ulike ting — og forfatteren kan ikke se hvilke. `totalMin` faller tilbake på denne
    // plattformverdien; de tre andre er AV når de er tomme (decisionService.ts:101-132). Panelet
    // trenger tallet for å kunne vise "70 (plattformstandard)" som plassholder i stedet for å
    // lagre det, som ville frosset en kopi modulen aldri følger igjen.
    //
    // Bevisst IKKE med i eksportkonvolutten (a2-content-export/v1): den flyttes mellom miljøer
    // som kan ha andre regler, og dette er ikke modulinnhold.
    platformDefaults: {
      totalMin: getAssessmentRules().thresholds.totalMin,
      // #464-standard: hvor mange poeng UNDER terskelen som gaar til sensor naar modulen ikke har
      // sitt eget vindu. Sendes som selve baandet, ikke som et ferdig regnet vindu — forfatterflaten
      // kjenner modulens terskel og regner plassholderen selv.
      //
      // ⚠️ Foerste forsoek la et ferdig `effectiveBorderlineWindow` paa hver modulversjon. QA-porten
      // fant at INGEN klient leste det — samme feil som #967 — og at dette panelet allerede har
      // moensteret for nettopp dette (`platformDefaults.totalMin` → «70 (plattformstandard)»).
      borderlineBelowMin: getAssessmentRules().thresholds.borderlineBelowMin ?? null,
    },
  };
}

// Helper: build only the inner module payload (without the envelope wrapper)
// for use by both the module-export endpoint and the course-export endpoint
// (which inlines each module's payload).
async function buildModuleExportPayload(
  moduleId: string,
  moduleVersionId?: string,
): Promise<import("./adminContentSchemas.js").ModuleExportPayload> {
  const envelope = await buildModuleExportEnvelope(moduleId, { userId: null, email: null }, moduleVersionId);
  if (!envelope.module) {
    throw new Error("Internal: module envelope did not include module payload.");
  }
  return envelope.module;
}

// Course export envelope (#433). Self-contained: inlines each module's full
// activeVersion payload so the destination environment does not need the
// source modules to exist already. Module order preserved via sortOrder.
export async function buildCourseExportEnvelope(
  courseId: string,
  // #1140 etappe 4a: rollene avgjør hvilke modulversjoner fila bærer (`findCourseModuleExportVersions`). Uten: som en forfatter
  // som ikke forvalter noe (bare publiserte versjoner).
  exportedBy: { userId?: string | null; email?: string | null; roles?: readonly import("@prisma/client").AppRole[] },
): Promise<import("./adminContentSchemas.js").ExportEnvelope> {
  const courseRepo = (await import("../course/courseRepository.js")).courseRepository;
  const course = await courseRepo.findCourseById(courseId);
  if (!course) {
    throw new Error("Course not found.");
  }

  // #1140 etappe 4a (planen, punkt 3): fila er kurset slik det står i UTKASTET når det finnes (lista, «Ta i bruk» og feltene,
  // flettet som i kursbyggeren), ellers kurset. Utkastets id og teller, og kursets teller, følger med i `origin`.
  const { findCourseDraft, readCourseDraftPayload, courseEditionFields } = await import("../course/courseDraft.js");
  const draft = await findCourseDraft(prisma, courseId);
  const draftPayload = draft ? readCourseDraftPayload(draft) : null;
  const fields = courseEditionFields(course, draftPayload);

  // Full mixed sequence — modules + learning sections in order (#512).
  // #958: eksporten må se ALT. En eksport som droppet det arkiverte ville stille endret kurset ved
  // import — filveien er hovedveien innhold flyttes på (doc/DECISIONS.md), så tap her er permanent.
  type ExportItem = { type: "MODULE"; moduleId: string; shownMajor?: number } | { type: "SECTION"; sectionId: string; shownMajor?: number };
  const editionItems: ExportItem[] = draftPayload
    ? draftPayload.items.map((item) => (item.type === "MODULE" ? { type: "MODULE" as const, moduleId: item.moduleId, shownMajor: item.shownMajor } : { type: "SECTION" as const, sectionId: item.sectionId, shownMajor: item.shownMajor }))
    : [...(await courseRepo.findAllCourseItems(courseId))]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((item): ExportItem => {
          if (item.itemType === "SECTION" && item.section) return { type: "SECTION", sectionId: item.section.id };
          const moduleId = item.moduleId ?? item.module?.id;
          if (!moduleId) throw new Error("Course item is missing its module reference.");
          return { type: "MODULE", moduleId };
        });
  if (editionItems.length === 0) {
    throw new Error("Course has no items to export.");
  }

  // #1140 etappe 4a: versjonen per modul, etter ÉN regel som importens sjekk av utdatert fil også bruker.
  const { findCourseModuleExportVersions } = await import("./courseModuleExportVersions.js");
  const moduleVersions = await findCourseModuleExportVersions(
    courseId,
    editionItems.flatMap((item) => (item.type === "MODULE" ? [item] : [])),
    { userId: exportedBy.userId, roles: exportedBy.roles ?? [] },
  );

  // #1140 etappe 5c: en seksjon kurset står på en ELDRE hovedversjon av, reiser med versjonen kurset viser (samme regel som
  // importens sjekk av utdatert fil). De andre som før.
  const { findCourseSectionExportVersions } = await import("./courseSectionExportVersions.js");
  const sectionVersions = await findCourseSectionExportVersions(courseId, editionItems.flatMap((item) => (item.type === "SECTION" ? [item] : [])));

  // #749 (Layer A): running budget for inlined section-asset bytes across the whole envelope.
  // Enforced inside buildSectionExportPayload; throws a ValidationError if the total exceeds the cap.
  const assetBudget = { total: 0 };

  const itemPayloads = await Promise.all(
    editionItems.map(async (item, sortOrder) => {
        if (item.type === "SECTION") {
          const sectionVersion = await buildSectionExportPayload(item.sectionId, assetBudget, sectionVersions.get(item.sectionId)?.versionId);
          // #1095: identiteten følger med, så fila kan komme tilbake som en oppdatering. `versionNo` er
          // nummeret på versjonen fila FAKTISK BÆRER (seksjon: nyeste; modul: se under). Er det en annen
          // når fila kommer tilbake — noen justerte elementet — er fila utdatert, og oppdateringen
          // avvises. Et høyere tall enn innholdet ville sagt «jeg har sett utkastet» uten å ha det.
          const sectionVersionNo = sectionVersion.audit?.sourceVersionNo ?? null;
          return { type: "SECTION" as const, sortOrder, origin: { sectionId: item.sectionId, ...(sectionVersionNo != null ? { versionNo: sectionVersionNo } : {}) }, section: sectionVersion };
        }
        const moduleId = item.moduleId;
        // #1140 etappe 4a: versjonen kurset viser eller sender ut (`findCourseModuleExportVersions`). Før bar fila modulens NYESTE
        // versjon (#916), også andres upubliserte utkast og en hovedversjon kurset ikke viser. Eget utkast på kursets linje reiser
        // fortsatt, så runde to av en justering ikke blir en blindvei. Et utkast reiser som utkast: importeres fila som nytt kurs et
        // annet sted, lander modulen upublisert og kurset holdes tilbake.
        const modulePayload = await buildModuleExportPayload(moduleId, moduleVersions.get(moduleId)?.versionId);
        const moduleVersionNo = modulePayload.activeVersion?.audit?.sourceVersionNo ?? null;
        return { type: "MODULE" as const, sortOrder, origin: { moduleId, ...(moduleVersionNo != null ? { versionNo: moduleVersionNo } : {}) }, module: modulePayload };
      }),
  );

  // Module-only subset for backward-compatible v1 importers.
  const modulePayloads = itemPayloads
    .filter((p): p is Extract<typeof p, { type: "MODULE" }> => p.type === "MODULE")
    .map((p) => ({ sortOrder: p.sortOrder, module: p.module }));

  return {
    exportFormat: "a2-content-export/v1",
    exportedAt: new Date().toISOString(),
    exportedBy: exportedBy.userId ?? null,
    exportedByEmail: exportedBy.email ?? null,
    scope: "course",
    course: {
      course: {
        title: decodeLocalizedText(fields.title) as never ?? fields.title as never,
        description: (fields.description ? decodeLocalizedText(fields.description) : null) as never,
        certificationLevel: (fields.certificationLevel ? decodeLocalizedText(fields.certificationLevel) : null) as never,
        sortOrder: fields.sortOrder,
        // #934 skive 5b: versjonen kurset hadde da fila ble laget, som opplysning. Importen leser dem ikke: versjonen hører til kurset
        // i det miljøet det står, og endres bare av `applyCourseVersionChange`.
        versionMajor: course.versionMajor,
        versionMinor: course.versionMinor,
        // #1140 etappe 4a: hva fila er laget fra: kursets teller, og utkastet (id og teller) når det fantes. Leses fra 4b, da
        // importen avviser en fil som ikke er laget fra kursets nåværende utkast (avgjørelse 2).
        origin: {
          courseId: course.id,
          exportedAt: new Date().toISOString(),
          contentRevision: course.contentRevision,
          draft: draft ? { id: draft.id, revision: draft.revision } : null,
        },
        audit: {
          publishedAt: course.publishedAt ? new Date(course.publishedAt).toISOString() : null,
          publishedBy: null,
          publishedByEmail: null,
          sourceVersionNo: null,
        },
        modules: modulePayloads,
        items: itemPayloads as never,
      },
    },
  };
}

// Inline a learning section's title + active-version markdown for export (#512).
// #749 (Layer A): also inline the section's figures/images (SectionAsset) as base64 so imported
// figures survive the round-trip. The markdown's `asset:<sourceId>` refs are left unchanged;
// import remaps them to the newly created asset ids. `assetBudget` accumulates decoded asset bytes
// across the whole envelope; the envelope-wide cap is enforced here so a figure is never dropped.
export async function buildSectionExportPayload(
  sectionId: string,
  assetBudget?: { total: number },
  // #1095: hvilken versjon pakken skal bære. Byttet av et element forfatteren ikke eier, kopierer
  // den LEVENDE versjonen (det deltakerne ser) som kopiens v1 — ikke den nyeste.
  versionId?: string,
): Promise<import("./adminContentSchemas.js").SectionExportPayload> {
  const { getSection } = await import("../course/sectionCommands.js");
  const { loadSectionAssetsForExport, MAX_EXPORT_ASSET_TOTAL_BYTES } = await import("../course/assetCommands.js");
  const section = await getSection(sectionId);
  if (!section) throw new Error("Section not found for export.");
  // #916: prefer the ACTIVE version, fall back to the newest one. Before the publish gate a section
  // was published the moment it was saved, so "active" was always present; now a section can
  // legitimately sit as a draft — in a course, or freshly imported — and reading only the active
  // version would export an empty body and silently lose the content the file is supposed to carry.
  // `audit.publishedAt` still reports the truth, so the destination knows it was not live.
  // #931 pkt 2: eksporten skal lese den NYESTE versjonen, ikke den aktive først — samme regel som
  // #896 S6 ga moduler. Live seksjon på v1, forfatter redigerer, gaten holder v2 tilbake: eksporten
  // ga v1, og en pakke fra «det jeg nettopp skrev» inneholdt det gamle. `versions` er sortert nyeste
  // først; den aktive er reserve for en seksjon uten versjoner i lista.
  const sourceVersion = versionId
    ? (section.versions.find((v) => v.id === versionId)
      ?? (section.activeVersion?.id === versionId ? section.activeVersion : null)
      // #1140 etappe 5c: en eldre hovedversjon et kurs står på, er verken den nyeste eller den levende.
      ?? (await prisma.courseSectionVersion.findFirst({ where: { id: versionId, sectionId } })))
    : (section.versions[0] ?? section.activeVersion ?? null);
  if (!sourceVersion) {
    throw new Error("Section has no versions to export.");
  }

  // 2.225.0: bilder som ikke finnes i lageret, utelates og føres i `missingAssets` (se `loadSectionAssetsForExport`).
  const { assets, totalBytes, missing } = await loadSectionAssetsForExport(sectionId);
  if (assetBudget) {
    assetBudget.total += totalBytes;
    if (assetBudget.total > MAX_EXPORT_ASSET_TOTAL_BYTES) {
      // ⚠️ #999: grensen og summen som FELT. Forfatteren skal få vite «figurene er 18 MB, taket
      // er 15 MB» på sitt eget språk — ikke lese to tall ut av en engelsk setning.
      throw new DomainRuleError(
        "export_asset_cap_exceeded",
        `Export exceeds the ${MAX_EXPORT_ASSET_TOTAL_BYTES}-byte total-asset cap ` +
          `(figures sum to ${assetBudget.total} bytes). Reduce or split the content before exporting.`,
        { bytes: assetBudget.total, maxBytes: MAX_EXPORT_ASSET_TOTAL_BYTES },
      );
    }
  }

  // #1163: tittelen hører til versjonen. Eksporten av en bestemt versjon (byttet av et fremmed element, #1095) tar den
  // versjonens tittel; reserven er arbeidstittelen, for en versjon gammel kode laget uten tittel.
  const versionPayload = (version: { title?: string | null; bodyMarkdown: string | null; publishedAt: Date | string | null; versionNo: number }) => {
    const title = sectionVersionTitle(version, section.title);
    return {
      title: (decodeLocalizedText(title) as never) ?? (title as never),
      bodyMarkdown: (version.bodyMarkdown ? decodeLocalizedText(version.bodyMarkdown) : "") as never,
      audit: {
        // The source's publish state travels with the payload but never decides the destination's:
        // a standalone section import always lands unpublished (#916), and a course import runs the
        // imported section through the same gate as any other publish.
        publishedAt: version.publishedAt ? new Date(version.publishedAt).toISOString() : null,
        publishedBy: null,
        publishedByEmail: null,
        sourceVersionNo: version.versionNo ?? null,
      },
    };
  };

  // #1163 («Etter gjennomlesingen» punkt 1): har seksjonen et utkast over den publiserte versjonen, bærer pakken BEGGE —
  // utkastet som hovedinnhold (det forfatteren arbeider i, som før) og det deltakerne ser i `publishedVersion`. Importen
  // «nytt kurs» gjenskaper det slik det var: den publiserte aktiv, utkastet upublisert over. Uten det ville et utkast gått
  // rett ut til deltakerne i det nye kurset. Bare når kalleren ikke ba om en bestemt versjon.
  const active = section.activeVersion;
  const publishedVersion = !versionId && active && active.id !== sourceVersion.id ? versionPayload(active) : null;

  return {
    ...versionPayload(sourceVersion),
    ...(publishedVersion ? { publishedVersion: publishedVersion as never } : {}),
    ...(assets.length > 0 ? { assets: assets as never } : {}),
    ...(missing.length > 0 ? { missingAssets: missing } : {}),
  };
}

// Standalone section export envelope (#916). Same inner payload the course envelope already
// inlines — a section lifted out of a course file and one exported on its own are the same bytes —
// wrapped in the versioned envelope with `scope: "section"`. Assets travel inline as base64 under
// the same 25 MB cap as a course export.
export async function buildSectionExportEnvelope(
  sectionId: string,
  exportedBy: { userId?: string | null; email?: string | null },
): Promise<import("./adminContentSchemas.js").ExportEnvelope> {
  const assetBudget = { total: 0 };
  const section = await buildSectionExportPayload(sectionId, assetBudget);

  return {
    exportFormat: "a2-content-export/v1",
    exportedAt: new Date().toISOString(),
    exportedBy: exportedBy.userId ?? null,
    exportedByEmail: exportedBy.email ?? null,
    // #1153: opphavet, så en import på denne installasjonen (også «Dupliser») kobler kopien til seksjonen.
    origin: { sectionId },
    scope: "section",
    section,
  };
}

// Build the versioned export envelope for a single module (#433). Picks the
// currently-active ModuleVersion (or, if none is active, the latest one) and
// inlines the referenced rubric, prompt template, and MCQ set so the resulting
// file can recreate the module in another environment without external lookups.
// publishedBy/publishedAt are preserved as opaque source-env strings — display
// only, NEVER resolved against destination user IDs.
export async function buildModuleExportEnvelope(
  moduleId: string,
  exportedBy: { userId?: string | null; email?: string | null },
  // #896 S6: which version to package. Default (undefined) keeps the historical rule — the live
  // version, falling back to the latest — which is what the module list wants: a package of what
  // participants actually get. (#1095: the COURSE export passes the newest version, like sections.)
  //
  // The module WORKSPACE passes the version it is displaying. An author standing in Rediger
  // looking at an unpublished v2 and clicking "Export" got a file containing the published v1,
  // and their newest work silently did not travel.
  moduleVersionId?: string,
): Promise<import("./adminContentSchemas.js").ExportEnvelope> {
  const bundle = await getModuleContentBundle(moduleId);

  const requested = moduleVersionId
    ? bundle.versions.moduleVersions.find((v) => v.id === moduleVersionId)
    : undefined;
  if (moduleVersionId && !requested) {
    throw new Error("Requested module version not found on this module.");
  }

  const moduleVersion =
    requested
    ?? bundle.versions.moduleVersions.find((v) => v.id === bundle.module.activeVersionId)
    ?? bundle.versions.moduleVersions[0]
    ?? null;
  if (!moduleVersion) {
    throw new Error("Module has no versions to export.");
  }

  // #525/#547/#578: MCQ_ONLY modules have no rubric/prompt; FREETEXT_ONLY modules have no MCQ set.
  const isMcqOnly = moduleVersion.assessmentMode === "MCQ_ONLY";
  const isFreetextOnly = moduleVersion.assessmentMode === "FREETEXT_ONLY";

  const rubricVersion =
    bundle.versions.rubricVersions.find((v) => v.id === moduleVersion.rubricVersionId)
    ?? bundle.versions.rubricVersions[0]
    ?? null;
  if (!rubricVersion && !isMcqOnly) {
    throw new Error("Module has no rubric versions to export.");
  }

  const promptTemplateVersion =
    bundle.versions.promptTemplateVersions.find((v) => v.id === moduleVersion.promptTemplateVersionId)
    ?? bundle.versions.promptTemplateVersions[0]
    ?? null;
  if (!promptTemplateVersion && !isMcqOnly) {
    throw new Error("Module has no prompt-template versions to export.");
  }

  const mcqSetVersion =
    bundle.versions.mcqSetVersions.find((v) => v.id === moduleVersion.mcqSetVersionId)
    ?? bundle.versions.mcqSetVersions[0]
    ?? null;
  if (!mcqSetVersion && !isFreetextOnly) {
    throw new Error("Module has no MCQ-set versions to export.");
  }

  return {
    exportFormat: "a2-content-export/v1",
    exportedAt: new Date().toISOString(),
    exportedBy: exportedBy.userId ?? null,
    exportedByEmail: exportedBy.email ?? null,
    // #1153: opphavet, så en import på denne installasjonen (også «Dupliser») kobler kopien til modulen.
    origin: { moduleId },
    scope: "module",
    module: {
      module: {
        // #1177 skive 2: tittelen og beskrivelsen i den EKSPORTERTE versjonen (før: arbeidstittelen over versjonens innhold).
        title: moduleVersion.title as never,
        description: (moduleVersion.description ?? null) as never,
        certificationLevel: bundle.module.certificationLevel as never,
      },
      activeVersion: {
        assessmentMode: moduleVersion.assessmentMode as never,
        taskText: (moduleVersion.taskText ?? null) as never,
        assessorExpectedContent: (moduleVersion.assessorExpectedContent ?? null) as never,
        modelAnswer: (moduleVersion.modelAnswer ?? null) as never,
        candidateTaskConstraints: (moduleVersion.candidateTaskConstraints ?? null) as never,
        // #1211: planen følger med til kopien («Dupliser») og i fila. Før sto det alltid `null` her.
        assessmentBlueprint: moduleVersion.assessmentBlueprint,
        submissionSchema: (moduleVersion.submissionSchema ?? null) as never,
        assessmentPolicy: (moduleVersion.assessmentPolicy ?? null) as never,
        rubric: rubricVersion
          ? {
              criteria: rubricVersion.criteria as Record<string, unknown>,
              scalingRule: rubricVersion.scalingRule as Record<string, unknown>,
              active: true,
            }
          : (null as never),
        promptTemplate: promptTemplateVersion
          ? {
              systemPrompt: promptTemplateVersion.systemPrompt as never,
              userPromptTemplate: promptTemplateVersion.userPromptTemplate as never,
              examples: (promptTemplateVersion.examples ?? []) as Array<Record<string, unknown>>,
              active: true,
            }
          : (null as never),
        // #578: FREETEXT_ONLY modules have no MCQ set — emit null.
        mcqSet: mcqSetVersion
          ? {
              title: mcqSetVersion.title as never,
              // #557: omit rationale entirely when absent instead of emitting `rationale: null`
              // (which the import schema rejected).
              questions: (mcqSetVersion.questions as Array<Record<string, unknown>>).map((q) => {
                if (q.rationale == null) {
                  const { rationale: _drop, ...rest } = q;
                  return rest;
                }
                return q;
              }) as never,
              active: true,
            }
          : (null as never),
        audit: {
          publishedAt: moduleVersion.publishedAt ? new Date(moduleVersion.publishedAt).toISOString() : null,
          publishedBy: moduleVersion.publishedBy ?? null,
          publishedByEmail: null,
          sourceVersionNo: moduleVersion.versionNo,
        },
      },
    },
  };
}
