import { Router, type Request, type RequestHandler } from "express";
import { requireContentOwnership } from "./requireContentOwnership.js";
import { assertContentOwnership, listManageableContentIds } from "../modules/content/contentOwnershipService.js";
import { deriveContentLifecycle } from "../modules/content/lifecycle.js";
import { discardableDraft, discardableForList } from "../modules/content/draftDiscard.js";
import multer from "multer";
import { z } from "zod";
import {
  createSection,
  createSectionWithAssets,
  updateSectionTitle,
  saveSection,
  getSection,
  listSections,
  publishSection,
  unpublishSection,
  discardSectionDraft,
  archiveSection,
  restoreSection,
  deleteSection,
  createSectionAsset,
  listSectionAssets,
  MAX_ASSET_BYTES,
} from "../modules/course/index.js";
import { findActiveCoursesForSections, findActiveUsesOfItems } from "../modules/course/contentLifecycle.js";
import { findCoursesOnOlderSectionLine } from "../modules/course/sectionVersioning.js";
import { prisma } from "../db/prisma.js";
import { requestLocale } from "../i18n/requestLocale.js";
import { sectionVersionTitle } from "../modules/course/sectionTitle.js";
import { createRetentionContext, evaluateArchivedItems, retentionRequested, type ArchivedRetention } from "../modules/content/archivedRetention.js";
import {
  localizedTextPatchSchema,
  generationLocaleSchema,
  clientRefSchema,
  agentRunIdSchema,
  importBodySchema,
  normalizeImportPayload,
  parseRequest,
} from "../modules/adminContent/adminContentSchemas.js";
import { authoringSectionAssetSchema } from "../modules/adminContent/agentAuthoringSchemas.js";
import { sectionAdminLinks } from "../modules/adminContent/adminUiLinks.js";
import { buildSectionExportEnvelope } from "../modules/adminContent/index.js";
import { importSectionFromEnvelope } from "../modules/adminContent/contentImportService.js";
import { localizedTextCodec } from "../codecs/localizedTextCodec.js";
import { AppError, NotFoundError } from "../errors/AppError.js";
import { renderSectionMarkdown } from "../modules/course/sectionContent.js";
import { localizeSectionContent } from "../modules/adminContent/llmContentGenerationService.js";
import { generateLimiter } from "../middleware/rateLimiting.js";
import { idempotency } from "../middleware/idempotency.js";
import { respondWithAppError } from "./helpers/respondWithAppError.js";
import { localesPresent } from "../i18n/content.js";
import { localizeContentText } from "../i18n/content.js";
import { copyLinksFor, findCopyDetail } from "../modules/content/copiedFrom.js";
import { altTextWarnings } from "../modules/adminContent/altTextWarnings.js";

const adminSectionsRouter = Router();

// In-memory upload (buffer streamed to blob). Multer errors (incl. file-too-large) → 400.
const uploadAssetMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ASSET_BYTES, files: 1 },
}).single("file");
const uploadAsset: RequestHandler = (request, response, next) => {
  uploadAssetMiddleware(request, response, (err: unknown) => {
    if (err) {
      response.status(400).json({ error: "upload_error", message: err instanceof Error ? err.message : "Upload failed." });
      return;
    }
    next();
  });
};

/**
 * #999: «Missing file» var det siste håndbygde `validation_error`-svaret uten `issues`.
 *
 * ⚠️ FILA LIGGER IKKE I KROPPEN. Multer henger den på `request.file`, så skjemaet parser
 * `{ file: request.file }` og ikke `request.body`. Formen på AVSLAGET er poenget: uten `issues`
 * leser `api-error.js` svaret som en domeneregel og viser serverens engelske setning ordrett.
 *
 * Feltene som kreves er nøyaktig de tre `createSectionAsset` leser. Tar man med flere, flytter man
 * en kontrakt hit som ikke hører hjemme her.
 */
const assetUploadSchema = z.object({
  file: z.object(
    {
      originalname: z.string().min(1),
      mimetype: z.string().min(1),
      buffer: z.instanceof(Buffer),
    },
    { required_error: "Missing file (field name 'file')." },
  ),
});

const createSectionSchema = z.object({
  title: localizedTextPatchSchema,
  bodyMarkdown: localizedTextPatchSchema,
  // AA-2 (#650): agents create sections as drafts (activeVersionId stays null)
  // and get their plan-ref echoed back. Default keeps auto-publish-on-save.
  draft: z.boolean().optional(),
  clientRef: clientRefSchema.optional(),
  // AA-5 (#653): stamped into the create's audit event (source: agent_authoring).
  agentRunId: agentRunIdSchema.optional(),
  // #763 (Layer B): OPTIONAL inline figures/images. When present the section's assets are created
  // and its `asset:<sourceId>` markdown refs are remapped to the new asset ids.
  assets: z.array(authoringSectionAssetSchema).optional(),
});
// #1163: det fanen så (prinsipp 6). `expectedTitle` er arbeidstittelen slik tjeneren sendte den (rå tekst).
const revisionFields = {
  expectedVersionNo: z.number().int().min(0),
  expectedTitle: z.string(),
};
// «Døp om» og masseoversettingen sender det lista så. 2.168.0: versjonen er påkrevd (faner fra før #1163 er ute av bruk).
const titleSchema = z.object({
  title: localizedTextPatchSchema,
  expectedVersionNo: revisionFields.expectedVersionNo,
  expectedTitle: revisionFields.expectedTitle.optional(),
});
// #1163: redigererens ene lagring. Revisjonen er påkrevd: uten den kan tjeneren ikke vite om fanen er utdatert.
// Skive 2: `sourceLocale` er språket forfatteren skrev på. Med det oversettes figurene utkastet har lagt til (prinsipp 3); uten
// det (en fane fra 2.166.0, API-kallere) lagres teksten som før, uten figuroversetting.
const saveSchema = z.object({
  title: localizedTextPatchSchema,
  bodyMarkdown: localizedTextPatchSchema,
  ...revisionFields,
  sourceLocale: generationLocaleSchema.optional(),
});
const publishSchema = z.object({ expectedVersionNo: z.number().int().min(1).optional() }).optional();
// #1179: «Forkast utkast». Det fanen så er påkrevd: den skal ha sett det den forkaster.
const discardDraftSchema = z.object(revisionFields);
// `variant: "moduleText"` (modularbeidsflatens forhåndsvisning, #1051): modulens tekst tegnes uten øvelsene
// steg for steg, skriv selv og repetisjonskort, slik deltakeren får den (ContentBlockVariant).
const previewSchema = z.object({
  markdown: z.string(),
  locale: generationLocaleSchema.optional(),
  variant: z.enum(["section", "moduleText"]).optional(),
});
const localizeSchema = z.object({
  title: z.string().trim().min(1).optional(),
  bodyMarkdown: z.string().trim().min(1).optional(),
  sourceLocale: generationLocaleSchema,
  targetLocale: generationLocaleSchema,
}).refine((v) => Boolean(v.title || v.bodyMarkdown), { message: "At least one field is required." });

type SectionVersionRow = { id: string; bodyMarkdown: string; versionNo: number; title?: string | null; createdAt?: Date; publishedAt?: Date | null };
type SectionWithActiveVersion = {
  id: string;
  title: string;
  activeVersionId: string | null;
  archivedAt: Date | null;
  updatedAt: Date;
  activeVersion?: Partial<SectionVersionRow> & { versionNo: number } | null;
  // #916: the newest version, whether or not it is the active one. The editor must show what was
  // last SAVED — the translation gate can hold a save back from activation, and reading only the
  // active version would make the author's own text disappear on reload.
  // #1163: lagring publiserer ikke lenger, så den nyeste er utkastet forfatteren arbeider i.
  versions?: SectionVersionRow[];
};

/**
 * #1163: detaljen bærer BEGGE versjonene. `versionNo`/`bodyMarkdown`/`title` er det redigerbare (den nyeste versjonen og
 * arbeidstittelen); `publishedVersionNo`/`publishedTitle` er det deltakerne ser. Stripen «Deltakerne ser versjon X til utkastet
 * er publisert» leser de to; uten dem ville den kalt utkastet «det deltakerne ser». `title` er den rå teksten redigereren sender
 * tilbake som `expectedTitle`.
 */
function toDetail(section: SectionWithActiveVersion) {
  const latest = section.versions?.[0] ?? null;
  const editable = latest ?? section.activeVersion ?? null;
  const hasUnpublishedChanges = Boolean(latest && section.activeVersionId && latest.id !== section.activeVersionId);
  return {
    id: section.id,
    title: section.title,
    activeVersionId: section.activeVersionId,
    versionNo: editable?.versionNo ?? null,
    bodyMarkdown: editable?.bodyMarkdown ?? null,
    // True when the newest version is not the published one — a saved draft waiting to be published.
    hasUnpublishedChanges,
    publishedVersionNo: section.activeVersionId ? section.activeVersion?.versionNo ?? null : null,
    publishedTitle: section.activeVersionId && section.activeVersion ? sectionVersionTitle(section.activeVersion, section.title) : null,
    // Når utkastet ble lagret (stripens tidspunkt). Bare når det finnes et utkast over den publiserte versjonen.
    draftSavedAt: hasUnpublishedChanges && latest?.createdAt ? latest.createdAt.toISOString() : null,
    // #1179: noe kan forkastes, og versjonen som står igjen (`null`: knappen vises ikke). Seksjonsversjoner over den aktive er aldri
    // publisert (publiseringen tar den nyeste), så den nyeste avgjør.
    discardable: discardableForList(discardableDraft(
      section.activeVersionId && section.activeVersion ? { versionNo: section.activeVersion.versionNo } : null,
      latest ? [{ id: latest.id, versionNo: latest.versionNo, publishedAt: latest.publishedAt ?? null }] : [],
      Boolean(section.archivedAt),
    )),
    updatedAt: section.updatedAt.toISOString(),
    archivedAt: section.archivedAt?.toISOString() ?? null,
  };
}

// #916: shape the gate's verdict for the API. `heldBack` means the write succeeded but the content
// was NOT activated; `issues` carry field + missingLocales so the client can name what to translate.
function translationGatePayload(result: {
  heldBackByTranslationGate?: boolean;
  translationGateIssues?: Array<{ code: string; message: string; field?: string; missingLocales?: string[] }>;
}) {
  if (!result.heldBackByTranslationGate) return {};
  return {
    translationGate: {
      heldBack: true,
      issues: result.translationGateIssues ?? [],
    },
  };
}

adminSectionsRouter.post("/", idempotency("sections.create"), async (request, response, next) => {
  const parsed = createSectionSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  // AA-3 (#651): agent-token-requests er create-draft-only — default-adferden
  // (auto-publiser ved lagring) er ikke tillatt for tokens.
  if (request.context?.agentToken && parsed.data.draft !== true) {
    response.status(403).json({
      error: "agent_token_scope",
      message: "Agent tokens must create sections with draft: true.",
    });
    return;
  }
  try {
    const title = localizedTextCodec.serialize(parsed.data.title);
    const bodyMarkdown = localizedTextCodec.serialize(parsed.data.bodyMarkdown);
    const agent = { clientRef: parsed.data.clientRef, agentRunId: parsed.data.agentRunId };

    // #763 (Layer B): with inline figures/images, create the section + its assets and remap the
    // `asset:<sourceId>` refs; echo the sourceId→assetId map back so the skill can map its refs.
    if (parsed.data.assets && parsed.data.assets.length > 0) {
      const { section, assetMap } = await createSectionWithAssets({
        title,
        bodyMarkdown,
        actorId: request.context?.userId,
        draft: parsed.data.draft,
        agent,
        assets: parsed.data.assets,
      });
      response.status(201).json({
        section: toDetail(section),
        links: sectionAdminLinks(section.id),
        assetMap,
        ...translationGatePayload(section),
        altWarnings: altTextWarnings(parsed.data.bodyMarkdown),
        ...(parsed.data.clientRef !== undefined ? { clientRef: parsed.data.clientRef } : {}),
      });
      return;
    }

    const section = await createSection({
      title,
      bodyMarkdown,
      actorId: request.context?.userId,
      draft: parsed.data.draft,
      agent,
    });
    response.status(201).json({
      section: toDetail(section),
      links: sectionAdminLinks(section.id),
      ...translationGatePayload(section),
      // #1128: bilder med en tittel som alt-tekst — varsel, ikke stopp.
      altWarnings: altTextWarnings(parsed.data.bodyMarkdown),
      ...(parsed.data.clientRef !== undefined ? { clientRef: parsed.data.clientRef } : {}),
    });
  } catch (error) {
    next(error);
  }
});

// Standalone section import from an a2-content-export/v1 envelope with scope "section" (#916).
// Counterpart to GET /:sectionId/export-package.
//
// Ownership: `createNew` has nothing to own yet — the section does not exist, and `createSection`
// makes the importer its sole owner. `replaceExisting` DOES touch existing content, so the target
// is ownership-checked here, exactly as module import does after #528. Skipping that is how #903
// happened; a route that writes into someone else's content must ask first.
//
// Registered before the `/:sectionId`-prefixed routes so "import" is never read as a section id.
adminSectionsRouter.post("/import", idempotency("sections.import"), async (request, response, next) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  // #937: godta det forfatteren faktisk har. En seksjon løftet ut av en kursfil er et kurselement,
  // ikke en konvolutt — men payloaden er byte-identisk, så vi pakker inn selv i stedet for å be
  // forfatteren skrive tre felt for hånd i en teksteditor.
  const rawBody = (request.body ?? {}) as Record<string, unknown>;
  const normalized = normalizeImportPayload(rawBody.payload, "section");
  if (!normalized.ok) {
    // Rå Zod-utdata er ubrukelig for den som skal handle på det: en forfatter med en fil som
    // INNEHOLDER en seksjon fikk en liste med stier og lærte ingenting om hva hen skulle gjøre.
    // ⚠️ KODEN er kontrakten, ikke teksten. Konsollet er trespråklig og defaulter til en-GB, så en
    // norsk setning herfra ville blitt vist ordrett til en engelsk forfatter. Samme regel som
    // publiseringsgaten allerede følger (FEATURE_SURFACE_MAP §24): meldinger rendres på klienten,
    // i forfatterens språk. `message` her er kun en engelsk reserve for API-konsumenter.
    response.status(400).json({
      error: "not_an_export_envelope",
      message: "This does not look like a section package. Use Export on a section to produce a valid file.",
    });
    return;
  }
  const { data, error } = parseRequest(importBodySchema, { ...rawBody, payload: normalized.envelope });
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  if (data.payload.scope !== "section") {
    response.status(400).json({ error: "scope_mismatch", message: "Envelope scope must be 'section' for this endpoint." });
    return;
  }
  // AA-3 (#651): agent tokens cannot reach this route at all — `enforceAgentTokenScope`'s allowlist
  // does not include it, and the allowlist is deliberately the ONE place that decides what a token
  // may call. A second, route-local token check here would be unreachable code that reads like a
  // guard, which is worse than no guard.
  try {
    const mode = data.mode ?? "createNew";
    if (mode === "replaceExisting" && data.targetId) {
      await assertContentOwnership({
        contentType: "SECTION",
        contentId: data.targetId,
        actorUserId: actorId,
        roles: request.context?.roles ?? [],
      });
    }
    const envelope = data.payload as unknown as Parameters<typeof importSectionFromEnvelope>[0];
    const result = await importSectionFromEnvelope(envelope, {
      actorId,
      mode,
      targetSectionId: data.targetId,
      agent: { clientRef: data.clientRef, agentRunId: data.agentRunId },
      viaAgentToken: Boolean(request.context?.agentToken),
      // #937: en innpakket fil har INGEN ekte `exportedAt` — vi satte importtidspunktet for å
      // tilfredsstille skjemaet. Uten dette flagget ville revisjonssporet vært bit for bit likt en
      // import av en ekte eksportpakke, og ingen kunne i ettertid sett at opphavsdataene var våre
      // egne. Å diktes opp er greit; å diktes opp i det stille er det ikke.
      envelopeSynthesized: normalized.wrapped,
    });
    response.status(201).json({
      sectionId: result.sectionId,
      sectionVersionId: result.sectionVersionId,
      assetCount: result.assetCount,
      // #896 §9 / #916: imported content is never live on arrival. Stated in the response so the
      // client does not have to infer it from a missing activeVersionId.
      published: false,
      links: sectionAdminLinks(result.sectionId),
      ...(data.clientRef !== undefined ? { clientRef: data.clientRef } : {}),
    });
  } catch (err) {
    if (err instanceof AppError) {
      response.status(err.httpStatus).json({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
      return;
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    if (/not found/i.test(message)) {
      response.status(404).json({ error: "import_target_not_found", message });
      return;
    }
    response.status(400).json({ error: "section_import_failed", message });
  }
});

// Live preview for the editor (U1) — renders markdown to sanitised HTML with the
// exact same F3/X1 policy the participant view will use, so authors see the truth.
adminSectionsRouter.post("/preview", async (request, response, next) => {
  const parsed = previewSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    response.json({ html: renderSectionMarkdown(parsed.data.markdown, parsed.data.locale, parsed.data.variant ?? "section") });
  } catch (error) {
    next(error);
  }
});

// Explicit LLM translation assist (#514) — translate title + bodyMarkdown from
// one locale to another; the author reviews/edits the result before saving.
adminSectionsRouter.post("/localize", generateLimiter, async (request, response, next) => {
  const parsed = localizeSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    if (parsed.data.sourceLocale === parsed.data.targetLocale) {
      response.json({ title: parsed.data.title, bodyMarkdown: parsed.data.bodyMarkdown });
      return;
    }
    const result = await localizeSectionContent(parsed.data);
    response.json(result);
  } catch (error) {
    next(error);
  }
});

adminSectionsRouter.get("/", async (request, response, next) => {
  try {
    const sections = await listSections();
    // #705-UX(G): «Brukt i kurs»-kolonne med popover (likt modul-biblioteket). #1149: bare aktive kurs.
    const coursesBySection = await findActiveCoursesForSections(sections.map((s) => s.id));
    // #1140 etappe 5b: kursene som står på en eldre hovedversjon av seksjonen; en mindre versjon går ikke til dem.
    const olderLine = await findCoursesOnOlderSectionLine(prisma, sections.map((s) => s.id));
    // #1152 skive 4b: «slettes <dato>» eller «beholdes» med grunnen, bare for de arkiverte (content/archivedRetention.ts).
    // 4b-2: bare når klienten ber om det (`?includeRetention=1`, filteret «Arkiverte»).
    const includeRetention = retentionRequested(request.query.includeRetention);
    const archivedIds = includeRetention ? sections.filter((s) => s.archivedAt).map((s) => s.id) : [];
    const retention = archivedIds.length > 0
      ? await evaluateArchivedItems(await createRetentionContext(), "SECTION", archivedIds)
      : new Map<string, ArchivedRetention>();
    // #787 slice 5: annotate each row with whether the viewer may manage it, so the list can hide the
    // edit/lifecycle actions the ownership guard would 403 on (mirrors requireContentOwnership exactly).
    const manageable = await listManageableContentIds({
      contentType: "SECTION",
      contentIds: sections.map((s) => s.id),
      actorUserId: request.context?.userId ?? "",
      roles: request.context?.roles ?? [],
    });
    // #1153: originalen (navnet på visningsspråket) og antallet kopier, fra radene over.
    const listLocale = requestLocale(request);
    const copies = copyLinksFor(sections, (s) => localizeContentText(listLocale, s.title) ?? s.title);
    response.json({
      sections: sections.map((s) => {
        const courses = (coursesBySection.get(s.id) ?? []).map((course) => ({ ...course, olderMajor: olderLine.get(s.id)?.has(course.id) ?? false }));
        return {
          id: s.id,
          title: s.title,
          copiedFrom: copies.get(s.id)?.copiedFrom ?? null,
          copyCount: copies.get(s.id)?.copyCount ?? 0,
          // #894: hvilke språk tittelen finnes på — grunnlaget for «nn mangler» i lista. En ren
          // streng gir [], altså «skrevet på ett språk, ikke oversatt».
          titleLocales: localesPresent(s.title),
          // #705: status-merkelappen i lista trenger activeVersionId (Publisert vs Utkast).
          activeVersionId: s.activeVersionId,
          versionNo: s.activeVersion?.versionNo ?? null,
          // #1163: nummeret på den nyeste versjonen (utkastet). «Døp om», masseoversettingen og «Publiser» sender det med.
          latestVersionNo: s.versions[0]?.versionNo ?? null,
          // #1179: noe kan forkastes (`null`: knappen vises ikke), og versjonen som står igjen.
          discardable: discardableForList(discardableDraft(
            s.activeVersionId && s.activeVersion ? { versionNo: s.activeVersion.versionNo } : null,
            s.versions[0] ? [{ id: s.versions[0].id, versionNo: s.versions[0].versionNo, publishedAt: s.versions[0].publishedAt ?? null }] : [],
            Boolean(s.archivedAt),
          )),
          updatedAt: s.updatedAt.toISOString(),
          archivedAt: s.archivedAt?.toISOString() ?? null,
          // #1046 steg B: tilstanden regnet ut av tjeneren, samme ord for modul, kurs og seksjon.
          lifecycle: deriveContentLifecycle({ archivedAt: s.archivedAt, activeVersionId: s.activeVersionId, latestVersionId: s.versions[0]?.id ?? null }),
          courseCount: courses.length,
          courses,
          canManage: manageable.has(s.id),
          ...(includeRetention && s.archivedAt ? { retention: retention.get(s.id) ?? ({ unknown: true } as ArchivedRetention) } : {}),
        };
      }),
    });
  } catch (error) {
    next(error);
  }
});

// Standalone section export (#916). Counterpart to POST /import, and the same envelope the course
// export already inlines — so a section extracted from a course package imports here unchanged.
//
// Ownership is enforced: an export envelope is a full copy of the content, and #903 exists because
// course export shipped without this guard and handed out other authors' material. A section
// carries no MCQ answer key, but it is still someone else's work.
// ⚠️ #943-vakta er fjernet her 2026-09-08. Kommentaren over sa «det er fortsatt noen andres
// arbeid» — sant, men produkteier har avgjort at forfattere skal kunne se hverandres kursinnhold.
// En seksjon bærer ingen fasit; den ER lesestoffet vi vil at flest mulig skal lese.
adminSectionsRouter.get(
  "/:sectionId/export-package",
  async (request, response, next) => {
    const actorId = request.context?.userId;
    if (!actorId) {
      response.status(401).json({ error: "unauthorized" });
      return;
    }
    try {
      const envelope = await buildSectionExportEnvelope(request.params.sectionId, { userId: actorId });
      response.json({ envelope });
    } catch (error) {
      if (error instanceof AppError) {
        respondWithAppError(response, error);
        return;
      }
      const message = error instanceof Error ? error.message : "Could not build section export envelope.";
      // The section exists but has nothing portable in it yet. 422 mirrors the module/course
      // export routes: 404 is reserved for "does not exist".
      if (/no versions/i.test(message)) {
        response.status(422).json({ error: "section_not_exportable", message });
        return;
      }
      if (/not found/i.test(message)) {
        response.status(404).json({ error: "section_export_failed", message });
        return;
      }
      next(error);
    }
  },
);

// #916 QA: denne sto uten eierskapsvakt, alene blant elleve `/:sectionId`-ruter. Hullet er eldre
// enn denne leveransen — men leveransen utvidet det: `toDetail` foretrekker nå NYESTE versjon over
// den aktive, så en fremmed SMO fikk ikke lenger bare den publiserte teksten, men eierens
// tilbakeholdte utkast. Samme klasse som #903, og eksportruta rett over ble vaktet med nettopp den
// begrunnelsen; det hjelper lite når naboruta gir samme kaller samme innhold.
//
// (Teksten over er historikk: vakta ble tatt bort igjen, se beslutningen under. #1180: redigereren viser en annens seksjon
// skrivebeskyttet ut fra `canManage`, og lista viser bare handlingene en ikke-eier kan bruke.)
// ⚠️ LESING AV KURSINNHOLD ER ÅPEN FOR ALLE FORFATTERE — DET ER EN BESLUTNING, IKKE ET HULL.
//
// Produkteier 2026-09-08:
//
//   «Er man SMO skal man kunne se alt kursinnhold. Hvis de benytter dette til å jukse, så er det
//   til slutt deres eget problem. Dette er et verktøy for kompetansebygging, og å motivere for
//   kompetansebygging — hvis noen ønsker å omgå dette er det deres eget problem.»
//
// #943 la eierskapsvakt på disse leserutene. Begrunnelsen var ikke at kolleger ikke skal se
// hverandres arbeid, men REKOGNOSERING: lesetilgangen skulle gjøre et eierskapshull i
// kursimporten utnyttbart. Det hullet er tettet — `POST /import` krever eierskap for
// `replaceExisting` — så den begrunnelsen står ikke lenger.
//
// ⚠️ SKRIVING ER FORTSATT VAKTET. Beslutningen gjelder å SE, ikke å endre. De tolv skriverutene i
// denne fila er urørt.
//
// ⚠️ SEKSJONER ER DET TYDELIGSTE TILFELLET. Produkteier: «Når det gjelder seksjoner så er det i
// alle fall ingen grunn til å beskytte mot lesing, vi ønsker at så mange som mulig leser
// seksjoner.» Seksjoner er lesestoff; å skjule dem for kolleger motarbeider hele formålet.
adminSectionsRouter.get("/:sectionId", async (request, response, next) => {
  try {
    const section = await getSection(request.params.sectionId);
    if (!section) {
      throw new NotFoundError("CourseSection", "section_not_found", "Course section not found.");
    }
    // Redigereren skjuler handlingene en ikke-eier ville fått 403 på — samme merke som lista bruker.
    const manageable = await listManageableContentIds({
      contentType: "SECTION",
      contentIds: [section.id],
      actorUserId: request.context?.userId ?? "",
      roles: request.context?.roles ?? [],
    });
    // #1163: publiseringsdialogen sier hvilke kurs som får den nye teksten — de aktive kursene seksjonen står i (som lista).
    const olderLine = (await findCoursesOnOlderSectionLine(prisma, [section.id])).get(section.id);
    // #1140 etappe 5b: `olderMajor` på kurs som står på en eldre hovedversjon; en mindre versjon går ikke til dem.
    const courses = ((await findActiveCoursesForSections([section.id])).get(section.id) ?? []).map((course) => ({ ...course, olderMajor: olderLine?.has(course.id) ?? false }));
    // #1153: opphavet og kopiene, for seksjonens hode.
    const copyDetail = await findCopyDetail(prisma, "SECTION", section.id, (stored) => localizeContentText(requestLocale(request), stored) ?? stored);
    response.json({ section: { ...toDetail(section), canManage: manageable.has(section.id), courses, ...copyDetail } });
  } catch (error) {
    next(error);
  }
});

adminSectionsRouter.patch("/:sectionId/title", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  const parsed = titleSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    // #1163: et nytt navn er et utkast, med det lista så. 409 `section_changed` hvis noen har lagret siden.
    const section = await updateSectionTitle(
      request.params.sectionId,
      localizedTextCodec.serialize(parsed.data.title),
      { expectedVersionNo: parsed.data.expectedVersionNo, expectedTitle: parsed.data.expectedTitle },
    );
    response.json({ section: toDetail(section) });
  } catch (error) {
    next(error);
  }
});

// #1163: redigererens ENE lagring — tittel og tekst i én transaksjon under innholdslåsen, med det fanen lastet. Lager en ny,
// upublisert versjon; deltakerne ser den publiserte til noen publiserer. 409 `section_changed`: noen har lagret siden, og
// ingenting er skrevet.
adminSectionsRouter.put("/:sectionId", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  const parsed = saveSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const { section, figureTranslation } = await saveSection(
      request.params.sectionId,
      {
        title: localizedTextCodec.serialize(parsed.data.title),
        bodyMarkdown: localizedTextCodec.serialize(parsed.data.bodyMarkdown),
      },
      { expectedVersionNo: parsed.data.expectedVersionNo, expectedTitle: parsed.data.expectedTitle },
      { sourceLocale: parsed.data.sourceLocale },
    );
    response.json({
      section: toDetail(section),
      altWarnings: altTextWarnings(parsed.data.bodyMarkdown),
      // Skive 2: hvor mange figurer lagringen oversatte, og hvor mange som feilet (de står urørt og prøves ved neste lagring).
      ...(figureTranslation ? { figureTranslation } : {}),
    });
  } catch (error) {
    next(error);
  }
});

// Asset upload (#483/F4) — multipart image upload to a section's blob storage.
adminSectionsRouter.post("/:sectionId/assets", requireContentOwnership("SECTION", "sectionId"), uploadAsset, async (request: Request<{ sectionId: string }>, response, next) => {
  const parsed = assetUploadSchema.safeParse({ file: request.file });
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  const file = parsed.data.file;
  try {
    const asset = await createSectionAsset({
      sectionId: request.params.sectionId,
      filename: file.originalname,
      mimeType: file.mimetype,
      buffer: file.buffer,
    });
    // The author references the asset in markdown as ![alt](asset:<id>).
    response.status(201).json({ asset: { ...asset, ref: `asset:${asset.id}` } });
  } catch (error) {
    next(error);
  }
});

// Samme hull, samme rettelse: figurlista hører til seksjonen, og opplastingen på samme sti er
// allerede vaktet. En uvoktet GET ved siden av voktede skriveruter er en glipp, ikke en policy.
// Vedleggene ER seksjonens innhold — bildene som vises i lesestoffet. Samme beslutning som over.
adminSectionsRouter.get("/:sectionId/assets", async (request, response, next) => {
  try {
    response.json({ assets: await listSectionAssets(request.params.sectionId) });
  } catch (error) {
    next(error);
  }
});

// #705: enhetlig livssyklus — seksjoner får samme Publiser/Avpubliser/Arkiver/Gjenopprett som
// moduler/kurs. Bruk-lås (G2) håndheves i kommandolaget og gir 400 med navngitte kurs.
adminSectionsRouter.post("/:sectionId/publish", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  // #1163: versjonen forfatteren så i dialogen. Valgfri: lista i en fane fra før, og API-kallere uten den, publiserer den nyeste.
  const parsed = publishSchema.safeParse(request.body && Object.keys(request.body).length > 0 ? request.body : undefined);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const section = await publishSection(request.params.sectionId, request.context?.userId, undefined, {
      expectedVersionNo: parsed.data?.expectedVersionNo,
    });
    response.json({ section: toDetail(section) });
  } catch (error) {
    // #916: the translation gate blocks with the SAME body shape as the module publish route
    // (`error` + top-level `issues` carrying field + missingLocales), so a client that already
    // renders a module's gate message renders a section's without a second code path.
    if (error instanceof AppError && error.code === "publish_blocked_by_validation") {
      const details = error.details as { issues?: unknown } | undefined;
      response.status(error.httpStatus).json({
        error: error.code,
        message: error.message,
        issues: details?.issues ?? [],
      });
      return;
    }
    next(error);
  }
});

// #1140 etappe 5b: publiser som mindre eller hovedversjon. Egen rute, ikke et felt på den gamle: en ny fane mot en container fra
// før 5b får 404 her, i stedet for at valget «hovedversjon» stille blir en mindre versjon til alle kurs.
const publishVersionedSchema = z.object({
  versionKind: z.enum(["minor", "major"]),
  expectedVersionNo: z.number().int().min(1).optional(),
});
adminSectionsRouter.post("/:sectionId/publish-versioned", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  const parsed = publishVersionedSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const section = await publishSection(request.params.sectionId, request.context?.userId, undefined, {
      expectedVersionNo: parsed.data.expectedVersionNo,
      versionKind: parsed.data.versionKind,
    });
    response.json({ section: toDetail(section) });
  } catch (error) {
    // Samme form som `POST …/publish` når oversettelsesporten stopper.
    if (error instanceof AppError && error.code === "publish_blocked_by_validation") {
      const details = error.details as { issues?: unknown } | undefined;
      response.status(error.httpStatus).json({ error: error.code, message: error.message, issues: details?.issues ?? [] });
      return;
    }
    next(error);
  }
});

adminSectionsRouter.post("/:sectionId/discard-draft", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  const parsed = discardDraftSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const section = await discardSectionDraft(request.params.sectionId, request.context?.userId, parsed.data);
    response.json({ section: toDetail(section) });
  } catch (error) {
    next(error);
  }
});

adminSectionsRouter.post("/:sectionId/unpublish", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  try {
    const section = await unpublishSection(request.params.sectionId, request.context?.userId);
    response.json({ section: toDetail(section) });
  } catch (error) {
    next(error);
  }
});

// #1168: hva en arkivering av seksjonen ville møtt, så dialogen kan sjekke FØR forfatteren svarer (før: spørreboks, så avslag
// etterpå). Kursene kommer fra den SAMME utregningen som sperren i `archiveSection` (`findActiveUsesOfItems`, «brukes andre
// steder»), som modulens forhåndsvisning. Bare lesing; arkiveringen sjekker på nytt under innholdslåsen. Samme vakt som
// `POST …/archive`.
adminSectionsRouter.get("/:sectionId/archive-preview", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  try {
    const sectionId = request.params.sectionId;
    const section = await prisma.courseSection.findUnique({ where: { id: sectionId }, select: { archivedAt: true, activeVersionId: true } });
    if (!section) throw new NotFoundError("CourseSection", "section_not_found", "Course section not found.");
    const uses = (await findActiveUsesOfItems({ moduleIds: [], sectionIds: [sectionId] }, { locale: requestLocale(request) }))
      .sections.get(sectionId) ?? [];
    response.json({ sectionId, archived: section.archivedAt !== null, published: section.activeVersionId !== null, uses });
  } catch (error) {
    next(error);
  }
});

adminSectionsRouter.post("/:sectionId/archive", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  try {
    const section = await archiveSection(request.params.sectionId, request.context?.userId);
    response.json({ section: toDetail(section) });
  } catch (error) {
    next(error);
  }
});

adminSectionsRouter.post("/:sectionId/restore", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  try {
    const section = await restoreSection(request.params.sectionId, request.context?.userId);
    response.json({ section: toDetail(section) });
  } catch (error) {
    next(error);
  }
});

adminSectionsRouter.delete("/:sectionId", requireContentOwnership("SECTION", "sectionId"), async (request, response, next) => {
  try {
    // #961: aktøren må følge med, ellers står slettingen i revisjonssporet uten hvem.
    await deleteSection(request.params.sectionId, request.context?.userId);
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

export { adminSectionsRouter };
