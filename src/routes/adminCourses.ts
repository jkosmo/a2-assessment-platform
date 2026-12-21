import { Router } from "express";
import { requireContentOwnership } from "./requireContentOwnership.js";
import { idempotency } from "../middleware/idempotency.js";
import { deriveContentLifecycle } from "../modules/content/lifecycle.js";
import { assertContentOwnership, listManageableContentIds } from "../modules/content/contentOwnershipService.js";
import { z } from "zod";
import {
  courseItemInputsFromRows,
  createCourse,
  duplicateCourse,
  updateCourse,
  unpublishCourse,
  undoCourseMajor,
  archiveCourse,
  restoreCourse,
  setCourseModules,
  setCourseItems,
  deleteCourse,
  courseRepository,
  createCourseRepository,
  assignEnrollments,
  revokeEnrollment,
  listCourseEnrollments,
  getCoursePublishPreview,
  publishCourseCascade,
  publishCourseChecked,
  courseFormOutdatedError,
  assertCourseItemsUsable,
  findCourseEditionVersions,
  countEditionOtherCourses,
  assertCourseItemMajorsAllowed,
  getCourseCascadeDeletePreview,
  cascadeDeleteCourse,
  findThemeIdsForCourse,
  findLocalizedThemesForCourses,
  assertCourseThemesExist,
  findExistingThemeIds,
} from "../modules/course/index.js";
import { generationLocaleSchema, importBodySchema, normalizeImportPayload, localizedTextPatchSchema, parseRequest, clientRefSchema, agentRunIdSchema } from "../modules/adminContent/adminContentSchemas.js";
import { publishCourseEdition } from "../modules/course/courseEditionPublish.js";
import { countModulesBehindPerCourse, findCourseModuleMajors } from "../modules/adminContent/moduleVersioning.js";
import { countSectionsBehindPerCourse, findCourseSectionMajors } from "../modules/course/sectionVersioning.js";
import { courseAdminLinks } from "../modules/adminContent/adminUiLinks.js";
import type { AppRole as AppRoleType } from "@prisma/client";
import { hasAnyRole, ADMIN_ONLY } from "../auth/roleSets.js";
import { buildCourseExportEnvelope } from "../modules/adminContent/index.js";
import { importCourseFromEnvelope } from "../modules/adminContent/contentImportService.js";
import { localizedTextCodec } from "../codecs/localizedTextCodec.js";
import { localizeContentText } from "../i18n/content.js";
import { copyLinksFor, findCopyDetail } from "../modules/content/copiedFrom.js";
import { localizeCourseCopy } from "../modules/adminContent/llmContentGenerationService.js";
import { NotFoundError, AppError, ConflictError } from "../errors/AppError.js";
import type { AdminCourseListItem, AdminCourseDetail } from "../modules/course/index.js";
import { countCourseInProgressParticipants } from "../modules/course/contentLifecycle.js";
import { countMajorVersionRecipients, findMajorUndoOffer } from "../modules/course/courseVersioning.js";
import {
  courseDraftPayloadSchema,
  discardCourseDraft,
  findCourseDraft,
  findCourseDraftTitles,
  findCourseIdsWithDraft,
  readCourseDraftPayload,
  renameCourse,
  saveCourseDraft,
  courseEditionFields,
  type CourseDraftPayload,
  type CourseDraftRow,
} from "../modules/course/courseDraft.js";
import { courseBodySchema, courseItemListSchema } from "../modules/course/courseSchemas.js";
import { getCoursePublishAudience } from "../modules/course/coursePublishAudience.js";
import { assertCourseTextComplete } from "../modules/course/courseTextGate.js";
import { analyzeCourseArchive, analyzeCourseRestore } from "../modules/course/courseArchivePreview.js";
import { prisma } from "../db/prisma.js";
import { generateLimiter } from "../middleware/rateLimiting.js";
import { respondWithAppError } from "./helpers/respondWithAppError.js";
import { requestLocale } from "../i18n/requestLocale.js";
import { packageCueWarnings } from "../modules/adminContent/mcqCueWarnings.js";
import { packageRubricWarnings } from "../modules/adminContent/rubricWarnings.js";
import { packageAltTextWarnings } from "../modules/adminContent/altTextWarnings.js";
import { assertNotArchivedBeforeLock } from "../modules/content/archivedGuard.js";
import { createRetentionContext, evaluateArchivedCourse, retentionRequested, type ArchivedRetention } from "../modules/content/archivedRetention.js";

const adminCoursesRouter = Router();

/** Den som spør, slik publiseringen og «nye versjoner» trenger den (eierskapet avgjør hvilke nye versjoner som er hens). */
function actorOf(request: { context?: { userId?: string; roles?: AppRoleType[] } }) {
  return { userId: request.context?.userId ?? "", roles: request.context?.roles ?? [] };
}

/**
 * #1140 etappe 3b: de nye versjonene som går ut med kursets «Publiser» (`findCourseEditionVersions`), slik skjemaet viser dem:
 * titlene på leserens språk. `versionIds` sendes tilbake ved publisering, og settet sammenlignes under låsen.
 * 2.209.0: `otherCourses` er hvor mange andre kurs de får som mindre versjon (`countEditionOtherCourses`), så dialogen kan si det.
 */
async function newVersionsView(
  courseId: string,
  items: ReadonlyArray<{ type: "MODULE"; moduleId: string; shownMajor?: number } | { type: "SECTION"; sectionId: string; shownMajor?: number }>,
  request: Parameters<typeof actorOf>[0] & Parameters<typeof requestLocale>[0],
) {
  // 2.210.1: titlene lokaliseres i tjenesten, med leserens språk. Før kom de hit alt flatet ut med engelsk først, og lokaliseringen
  // her hadde ingen JSON å velge fra.
  const versions = await findCourseEditionVersions(prisma, courseId, items, actorOf(request), { locale: requestLocale(request) });
  return {
    items: versions.items,
    leftOut: versions.leftOut,
    publishable: versions.publishable,
    otherCourses: await countEditionOtherCourses(prisma, courseId, versions.items),
  };
}

// #1150 skive 2a-1: kursets felt og elementliste står i modules/course/courseSchemas.ts, fordi utkastet til et kurs leses
// gjennom dem både her og i regelen «brukes andre steder» (courseDraft.ts). Uendret.

const setCourseModulesBodySchema = z.object({
  modules: z.array(
    z.object({
      moduleId: z.string().min(1),
      sortOrder: z.number().int().min(0),
    }),
  ),
  // #934 skive 4a: som `PUT …/items`.
  expectedRevision: z.number().int().min(0).optional(),
});

const setCourseItemsBodySchema = z.object({
  items: courseItemListSchema,
  // AA-5 (#653): stamped into the items-update's audit event (source: agent_authoring).
  agentRunId: agentRunIdSchema.optional(),
  // #934 skive 3: forfatterens svar når et publisert kurs endres.
  version: z.enum(["major", "minor"]).optional(),
  // #934 skive 4a: overgangen fra 2.129.0 er fjernet. Markøren godtas fortsatt (en klient som sender den, skal
  // ikke få 400), men betyr ingenting: uten svar avvises endringen når noen har kursbevis.
  versionAware: z.literal(true).optional(),
  // #934 skive 4a: telleren skjemaet lastet. Uten den godtas lagringen bare for et kurs som aldri har vært ute.
  expectedRevision: z.number().int().min(0).optional(),
  // #934 skive 4b: se `confirmEmailRecipientsSchema`.
  confirmEmailRecipients: z.number().int().min(0).optional(),
});

// #934 skive 4b: tallet dialogen viste da forfatteren sa ja til at en hovedversjon sender e-post til over 200
// deltakere. Serveren teller på nytt; over grensen og ikke bekreftet (eller bekreftet lavere): `409
// major_email_confirm_required`, og ingenting er skrevet. En gammel klient sender det aldri.
const confirmEmailRecipientsSchema = setCourseItemsBodySchema.shape.confirmEmailRecipients;

// #934 skive 4a: telleren kursskjemaet lastet (`contentRevision` i kursdetaljen). Kreves av `PUT /:courseId` og
// `PUT …/content`: uten den er det en fane fra før denne utgivelsen, og den avvises før noe skrives.
const expectedRevisionSchema = z.number().int().min(0).optional();

// #934 skive 3: `PUT /:courseId/content` — kursskjemaet lagrer navnet og innholdet i ÉN lagring: `items`
// (samme form som `PUT …/items`, påkrevd) og forfatterens svar `version` skrives i samme transaksjon som
// navnet, og serveren avgjør versjonen én gang. Et EGET endepunkt, ikke nye felt på `PUT /:courseId`: under
// rullering svarer en gammel server 404 på dette i stedet for å fjerne `items` stille og svare OK (QA-porten).
// #934 skive 4a: skjemaet lagrer ALLTID et eksisterende kurs her, også når elementene er uendret.
const saveCourseContentBodySchema = courseBodySchema.partial().extend({
  items: setCourseItemsBodySchema.shape.items,
  version: z.enum(["major", "minor"]).optional(),
  expectedRevision: expectedRevisionSchema,
  confirmEmailRecipients: confirmEmailRecipientsSchema,
});

const courseLocalizationBodySchema = z.object({
  title: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1).optional(),
  sourceLocale: generationLocaleSchema,
  targetLocale: generationLocaleSchema,
}).refine((value) => Boolean(value.title || value.description), {
  message: "At least one field is required.",
});

// AA-2 (#650): create accepts an optional clientRef (echoed back, never persisted)
// and returns admin links so agent orchestration can hand humans review URLs.
// AA-5 (#653): agentRunId is stamped into the create's audit event.
const courseCreateBodySchema = courseBodySchema.extend({
  clientRef: clientRefSchema.optional(),
  agentRunId: agentRunIdSchema.optional(),
});

adminCoursesRouter.post("/", idempotency("courses.create"), async (request, response, next) => {
  const parsed = courseCreateBodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }

  try {
    const course = await createCourse({
      title: localizedTextCodec.serialize(parsed.data.title),
      description: parsed.data.description ? localizedTextCodec.serialize(parsed.data.description) : null,
      certificationLevel: parsed.data.certificationLevel ? localizedTextCodec.serialize(parsed.data.certificationLevel) : null,
      enrollmentPolicy: parsed.data.enrollmentPolicy,
      discussionsEnabled: parsed.data.discussionsEnabled,
      discussionOwnerNotifications: parsed.data.discussionOwnerNotifications,
      sortOrder: parsed.data.sortOrder,
      themeIds: parsed.data.themeIds,
      actorId: request.context?.userId,
      agent: { clientRef: parsed.data.clientRef, agentRunId: parsed.data.agentRunId },
    });
    response.status(201).json({
      course,
      links: courseAdminLinks(course.id),
      ...(parsed.data.clientRef !== undefined ? { clientRef: parsed.data.clientRef } : {}),
    });
  } catch (error) {
    next(error);
  }
});

// #1169 skive 4b (doc/design/PLAN_1169_4B_DUPLISER_KURS.md): «Dupliser kurs». Et nytt kurs med de samme modulene og seksjonene, eid
// av den som kopierer. Ingen eierskapsvakt: å lese kilden er åpent for alle produsenter (#1165), og kopien er et nytt element — som
// «Dupliser» for modul og seksjon. Idempotensnøkkelen har kildens id: kroppen er tom, så samme nøkkel for to kilder ville ellers gitt
// den første kopien igjen (#906). Feil: 404 course_not_found, 400 course_archived (kilden) og course_item_archived /
// course_duplicate_item (et element); da er ingenting laget.
adminCoursesRouter.post("/:courseId/duplicate", idempotency((req) => `courses.duplicate:${req.params.courseId}`), async (request, response, next) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    const course = await duplicateCourse(String(request.params.courseId), actorId);
    response.status(201).json({ course, links: courseAdminLinks(course.id) });
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.post("/localize-copy", generateLimiter, async (request, response, next) => {
  const parsed = courseLocalizationBodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }

  try {
    if (parsed.data.sourceLocale === parsed.data.targetLocale) {
      response.json({
        title: parsed.data.title,
        description: parsed.data.description,
      });
      return;
    }

    const result = await localizeCourseCopy(parsed.data);
    response.json(result);
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.get("/", async (request, response, next) => {
  try {
    const courses = await courseRepository.listCourses();
    // #705-UX(F): vis antall påbegynte-ufullførte deltakere per kurs (samme signal som G3-vakta).
    // #1150 skive 2a-1: tellingen er nå den «Mine kurs» bruker, 5–9 spørringer per kurs mot 3 før. Alle kursene samtidig ga
    // et støt av hundrevis av spørringer mot én database-pool (prod er én B1-maskin). Fire kurs om gangen holder støtet lite.
    const inProgressCounts: number[] = [];
    // #1152 skive 4b: et arkivert kurs får i stedet svaret på «slettes når, eller hvorfor beholdes det» (archivedRetention.ts), i
    // samme løkke og med samme fire om gangen. Overgangstidspunktet leses én gang, og bare når lista har et arkivert kurs.
    // 4b-2: bare når klienten ber om det (`?includeRetention=1`, filteret «Arkiverte»). Ellers koster lista det den gjorde før.
    const includeRetention = retentionRequested(request.query.includeRetention);
    const retentionContext = includeRetention && courses.some((c) => c.archivedAt) ? await createRetentionContext() : null;
    const retentionByCourse = new Map<string, ArchivedRetention>();
    for (let i = 0; i < courses.length; i += 4) {
      // Et arkivert kurs telles ikke: det er allerede arkivert, og tallet er bare et varsel før arkivering (QA-porten 2a-1).
      inProgressCounts.push(...(await Promise.all(courses.slice(i, i + 4).map(async (c) => {
        if (!c.archivedAt) return countCourseInProgressParticipants(c.id);
        if (retentionContext) retentionByCourse.set(c.id, await evaluateArchivedCourse(retentionContext, c.id));
        return 0;
      }))));
    }
    // #787 slice 5: hvilke kurs kan innlogget bruker forvalte (admin eller eier)? Styrer om lista viser
    // rediger/livssyklus-handlingene — speiler eierskaps-vakta så vi ikke rendrer knapper som gir 403.
    const manageable = await listManageableContentIds({
      contentType: "COURSE",
      contentIds: courses.map((c) => c.id),
      actorUserId: request.context?.userId ?? "",
      roles: request.context?.roles ?? [],
    });
    const locale = requestLocale(request);
    // 2.102.0: temaene står i lista, så oversikten kan filtreres på dem.
    const themesByCourse = await findLocalizedThemesForCourses(courses.map((c) => c.id), locale);
    // #1140 etappe 2: et publisert kurs med et lagret utkast står som «Publisert» med «Nyere utkast», som en modul.
    const withDraft = await findCourseIdsWithDraft(prisma, courses.map((c) => c.id));
    // #1169 skive 4c: «Døp om» i lista starter fra navnet som blir publisert (utkastets tittel når et utkast har en).
    const draftTitles = withDraft.size > 0 ? await findCourseDraftTitles(prisma, [...withDraft]) : new Map<string, string>();
    // #1153: originalen og antallet kopier, fra radene over (også de arkiverte).
    const copies = copyLinksFor(courses, (c) => localizeContentText(locale, c.title) ?? c.title);
    // #1140 etappe 3c (punkt 5): merket «Ny hovedversjon» for kurs der en modul har en nyere hovedversjon enn kurset står på.
    // Bare for kurs forfatteren forvalter og som ikke er arkivert: det er de som kan ta den i bruk (raden i kursbyggeren har samme regel).
    const behindCourseIds = courses.filter((c) => !c.archivedAt && manageable.has(c.id)).map((c) => c.id);
    const behind = await countModulesBehindPerCourse(prisma, behindCourseIds);
    // #1140 etappe 5b: det samme for seksjoner.
    const sectionsBehind = await countSectionsBehindPerCourse(prisma, behindCourseIds);
    const items: AdminCourseListItem[] = courses.map((c, i) => ({
      id: c.id,
      title: c.title,
      copiedFrom: copies.get(c.id)?.copiedFrom ?? null,
      copyCount: copies.get(c.id)?.copyCount ?? 0,
      ...(draftTitles.has(c.id) ? { draftTitle: draftTitles.get(c.id) } : {}),
      displayTitle: localizeContentText(locale, c.title) ?? c.title,
      description: c.description,
      certificationLevel: c.certificationLevel,
      moduleCount: c._count.modules,
      sortOrder: c.sortOrder ?? null,
      updatedAt: c.updatedAt.toISOString(),
      publishedAt: c.publishedAt?.toISOString() ?? null,
      archivedAt: c.archivedAt?.toISOString() ?? null,
      lifecycle: deriveContentLifecycle({ archivedAt: c.archivedAt, publishedAt: c.publishedAt, hasDraft: withDraft.has(c.id) }),
      inProgressCount: inProgressCounts[i],
      canManage: manageable.has(c.id),
      themes: themesByCourse.get(c.id) ?? [],
      versionMajor: c.versionMajor,
      versionMinor: c.versionMinor,
      // #1140 etappe 3c: antall moduler med en nyere hovedversjon enn kurset står på (0: ingen, eller kurset er ikke ditt/arkivert).
      newerModuleMajors: behind.get(c.id) ?? 0,
      // #1140 etappe 5b: antall seksjoner med en nyere hovedversjon enn kurset står på.
      newerSectionMajors: sectionsBehind.get(c.id) ?? 0,
      // #1152 skive 4b: bare på arkiverte kurs, og bare når klienten ba om det.
      ...(includeRetention && c.archivedAt ? { retention: retentionByCourse.get(c.id) ?? { unknown: true as const } } : {}),
    }));
    response.json({ courses: items });
  } catch (error) {
    next(error);
  }
});

// Course import from a2-content-export/v1 envelope (#433). Counterpart to
// /:courseId/export-package. Inlined modules are always imported as fresh
// modules (createNew); course-level mode controls whether the course itself
// is new or whether the imported modules attach to an existing target course.
const AGENT_COURSE_IMPORT_SCOPE_ERROR = {
  error: "agent_token_scope",
  message: "Agent tokens may only import a course file with mode 'updateExisting' and a targetId.",
};

adminCoursesRouter.post("/import", async (request, response, next) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  // #937: en kurspakke kan ikke løftes ut av noe større, så her er det bare den bare payloaden som
  // pakkes inn. Den lesbare feilmeldingen er derimot like nødvendig som på de to andre flatene.
  const rawBody = (request.body ?? {}) as Record<string, unknown>;
  // #1140 etappe 4c (QA-porten): et token får 403 for alt annet enn `updateExisting` med `targetId`, også når fila er ugyldig.
  if (request.context?.agentToken && !(rawBody.mode === "updateExisting" && typeof rawBody.targetId === "string" && rawBody.targetId.length > 0)) {
    response.status(403).json(AGENT_COURSE_IMPORT_SCOPE_ERROR);
    return;
  }
  const normalized = normalizeImportPayload(rawBody.payload, "course");
  if (!normalized.ok) {
    response.status(400).json({
      error: "not_an_export_envelope",
      message: "This does not look like a course package. Use Export on a course to produce a valid file.",
    });
    return;
  }
  const { data, error } = parseRequest(importBodySchema, { ...rawBody, payload: normalized.envelope });
  if (error) {
    response.status(400).json({ error: "validation_error", issues: error });
    return;
  }
  if (data.payload.scope !== "course") {
    response.status(400).json({ error: "scope_mismatch", message: "Envelope scope must be 'course' for this endpoint." });
    return;
  }
  try {
    // #942 (security): `replaceExisting` skriver nye seksjoner, moduler og item-sekvens inn i
    // targetId. Uten denne vakta kunne en SMO hente en vilkårlig kurs-ID og overskrive et kurs de
    // ikke eier — også et publisert kurs deltakere står midt i.
    //
    // ⚠️ Dette er NØYAKTIG angrepet #528 tettet for modulimport (adminContent.ts:453) og som
    // seksjonsimport har vakt mot (adminSections.ts:236). Kursruta var den ene av tre som manglet
    // den. Tjenestelaget hjelper ikke: `importCourseFromEnvelope` gjør kun en eksistenssjekk på
    // targetCourseId og har ingen referanse til eierskap i det hele tatt.
    const mode = data.mode ?? "createNew";
    // #1140 etappe 4c: et agent-token når denne ruta (`agentTokenScope.ts`), men bare for å oppdatere et kurs som finnes:
    // `updateExisting` med `targetId`. Et nytt kurs fra fil (`createNew`) publiserer når kilden var publisert, og det skal et
    // token aldri kunne. Hvitliste: alt annet enn akkurat den ene formen avvises, også en modus som kommer til senere.
    // (Den samme sjekken står øverst i ruta, på den rå forespørselen, så en ugyldig fil ikke gir 400 før 403. Denne gjelder det
    // skjemaet faktisk leste.)
    const agentTokenId = request.context?.agentToken?.tokenId;
    if (request.context?.agentToken && !(mode === "updateExisting" && data.targetId)) {
      response.status(403).json(AGENT_COURSE_IMPORT_SCOPE_ERROR);
      return;
    }
    // #1140 etappe 4b: `replaceExisting` finnes ikke lenger for kurs (planen, punkt 2): tjenesten avviser den med
    // `400 import_mode_unsupported` før noe leses eller skrives. Modul- og seksjonsimporten har den fortsatt.
    // #1095: `updateExisting` skriver nye versjoner inn i targetId, og fra #1140 etappe 4b kursets utkast. Vakta #942 la på
    // `replaceExisting`, gjelder den. (Uten targetId stopper tjenesten selv med en valideringsfeil.)
    if (mode === "updateExisting" && data.targetId) {
      await assertContentOwnership({
        contentType: "COURSE",
        contentId: data.targetId,
        actorUserId: actorId,
        roles: request.context?.roles ?? [],
      });
    }
    const envelope = data.payload as unknown as Parameters<typeof importCourseFromEnvelope>[0];
    const result = await importCourseFromEnvelope(envelope, {
      actorId,
      mode,
      targetCourseId: data.targetId,
      // #1095: eierskapet sjekkes per element i tjenesten (seksjoner og moduler kan ha andre eiere enn kurset).
      actorRoles: request.context?.roles ?? [],
      // #934 skive 3: kreves for `replaceExisting` når kurset har kursbevis.
      version: data.version,
      // #934 skive 4b: kreves når hovedversjonen sender e-post til over 200.
      confirmEmailRecipients: data.confirmEmailRecipients,
      // #1140 etappe 4c: tokenet (når forespørselen kom med ett) og kjøringssporet kalleren sendte.
      agent: { clientRef: data.clientRef, agentRunId: data.agentRunId, ...(agentTokenId ? { tokenId: agentTokenId } : {}) },
    });
    // AA-2 (#650): links + clientRef echo make the response agent-orchestrable.
    response.status(201).json({
      courseId: result.courseId,
      moduleIds: result.moduleIds,
      // #957: forfatteren skal vite HVORFOR kurset ligger som utkast. Flagget er den eneste kilden
      // til den forklaringen — et kurs kan også være utkast fordi KILDEN var det, og de to sier
      // helt ulike ting om hva forfatteren må gjøre videre.
      //
      // ⚠️ `importCourseFromEnvelope` regnet ut flagget, brukte det til å holde kurset tilbake, og
      // slapp det så på gulvet i sin egen retur — mens modul- og seksjonsimporten rapporterte det.
      // Kommentaren i `contentImportService.ts` lovet at det ble rapportert. Nå gjør det det.
      heldBackByTranslationGate: result.heldBackByTranslationGate,
      ...(result.summary ? { summary: result.summary } : {}),
      // #1140 etappe 4b: utkastet «Oppdater dette kurset» skrev til, når kurset er publisert. Uten: skrevet rett i kurset.
      ...(result.draft ? { draft: result.draft } : {}),
      // #1119: tester der svaret kan røpe seg — varsel, ikke stopp. Regnet på fila, med seksjonene før hver test.
      cueWarnings: packageCueWarnings(data.payload),
      // #1122: kriterier med én linje for hele skalaen, per modul.
      rubricWarnings: packageRubricWarnings(data.payload),
      // #1128: seksjoner der et bilde har en tittel som alt-tekst.
      altWarnings: packageAltTextWarnings(data.payload),
      links: courseAdminLinks(result.courseId),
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
    next(err);
  }
});

// Versioned export envelope for cross-environment transfer / file backup (#433).
// Self-contained: inlines each referenced module's full active-version payload
// so the file can recreate the course in another environment without external
// lookups. Counterpart to /api/admin/content/modules/:id/export-package.
// #903: this route had no ownership guard while every sibling on :courseId has one, and the
// envelope inlines each module's full payload - MCQ correctAnswer and rationale included. Any
// SUBJECT_MATTER_OWNER could therefore download another owner's answer keys by exporting their
// course. Guarded like the siblings.
//
// Deliberate scope (product decision 2026-08-14, #903): course ownership is NOT module
// ownership, and this route does not check the latter. A course owner who has assembled
// another author's module into their course receives that module's answer key in the export.
// Accepted: the course is theirs, the content is what they put in it, and an answer key is
// not a state secret. What this guard stops is reading a course you have nothing to do with.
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
// ⚠️ OG `/enrollments` ER FORTSATT VAKTET. Den lister navn, e-post og avdeling på deltakere —
// personopplysninger, ikke kursinnhold. «Juks er deres eget problem» dekker ikke andres data, så
// den er holdt utenfor med vilje. Skal den også åpnes, er det en egen beslutning.
adminCoursesRouter.get("/:courseId/export-package", async (request, response, next) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    // #1140 etappe 4a: rollene avgjør hvilke modulversjoner fila bærer (en administrator forvalter alt).
    const envelope = await buildCourseExportEnvelope(request.params.courseId, { userId: actorId, roles: actorOf(request).roles });
    response.json({ envelope });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    const message = error instanceof Error ? error.message : "Unknown error";
    if (/not found/i.test(message)) {
      response.status(404).json({ error: "course_export_failed", message });
      return;
    }
    // Course exists but is not exportable yet — e.g. has no modules, or one of
    // its modules has no rubric/prompt/MCQ/active-version content. 422 is
    // semantically correct (the resource is there but cannot be processed in
    // its current state) and gives the UI a clear actionable message.
    // "items" included: an empty course threw "Course has no items to export", which the
    // pattern missed - so clicking Eksporter on a fresh course gave a generic 500 instead of
    // the actionable 422 this branch exists for.
    if (/no (items|modules|versions|rubric|prompt|MCQ)/i.test(message)) {
      response.status(422).json({ error: "course_not_exportable", message });
      return;
    }
    next(error);
  }
});

// #943: tolv skriveruter på `/:courseId` var vaktet, denne lesingen var det ikke. Den gir hele
// oppsettet til et fremmed kurs — moduler, seksjoner, publiseringsstatus, `enrollmentPolicy`. Det
// er rekognoseringen som gjør resten utnyttbart, og eksportruta rett over ble vaktet med nettopp
// den begrunnelsen (#903).
//
// Trygt å stramme: ruta brukes kun av kursredigeringen (`renderDetailView`), og lista merker
// allerede hver rad med `canManage` — «Rediger» rendres ikke for den som ville fått 403.
// Samme grep som seksjonene fikk i #916, og linja går der: LISTA er åpen (du må kunne finne dine
// egne), DETALJEN er ikke.
// ⚠️ Ingen eierskapsvakt, med vilje: produkteier ønsker størst mulig deling mellom fagansvarlige i
// organisasjonen (2026-09-07, bekreftet 2026-11-02). Også `certificateHolders` (#934) er åpent for dem.
// Blir det flere organisasjoner, må lesevaktene på plass. Se doc/DECISIONS.md.
adminCoursesRouter.get("/:courseId", async (request, response, next) => {
  try {
    const course = await courseRepository.findCourseById(request.params.courseId);
    if (!course) {
      throw new NotFoundError("Course", "course_not_found", "Course not found.");
    }
    const hasDraft = (await findCourseDraft(prisma, course.id)) != null;
    // #1165: lesingen er åpen for alle forfattere; skjemaet viser kurset skrivebeskyttet for den som ikke kan endre det.
    const manageable = await listManageableContentIds({
      contentType: "COURSE",
      contentIds: [course.id],
      actorUserId: request.context?.userId ?? "",
      roles: request.context?.roles ?? [],
    });
    const detail: AdminCourseDetail = {
      id: course.id,
      title: course.title,
      description: course.description,
      certificationLevel: course.certificationLevel,
      enrollmentPolicy: course.enrollmentPolicy,
      discussionsEnabled: course.discussionsEnabled,
      discussionOwnerNotifications: course.discussionOwnerNotifications,
      slug: course.slug ?? null,
      sortOrder: course.sortOrder ?? null,
      themeIds: await findThemeIdsForCourse(course.id),
      updatedAt: course.updatedAt.toISOString(),
      publishedAt: course.publishedAt?.toISOString() ?? null,
      archivedAt: course.archivedAt?.toISOString() ?? null,
      versionMajor: course.versionMajor,
      versionMinor: course.versionMinor,
      certificateHolders: await courseRepository.countCertificateHolders(course.id, course.versionMajor),
      majorEmailRecipients: await countMajorVersionRecipients(prisma, course.id),
      majorUndo: await findMajorUndoOffer(prisma, course.id),
      contentRevision: course.contentRevision,
      hasDraft,
      canManage: manageable.has(course.id),
      lifecycle: deriveContentLifecycle({ archivedAt: course.archivedAt, publishedAt: course.publishedAt, hasDraft }),
      modules: course.modules.map((cm) => ({
        moduleId: cm.moduleId,
        sortOrder: cm.sortOrder,
        moduleTitle: cm.module.title,
        moduleArchivedAt: cm.module.archivedAt?.toISOString() ?? null,
      })),
      // #1153: opphavet og kopiene, for kursets hode.
      ...(await findCopyDetail(prisma, "COURSE", course.id, (stored) => localizeContentText(requestLocale(request), stored) ?? stored)),
    };
    // #1140 etappe 3b: nye versjoner av eget innhold som går ut med «Publiser» (fra kursets liste; med utkast gir `GET …/draft` dem
    // fra utkastets). Bare for den som kan publisere kurset.
    const newVersions = manageable.has(course.id)
      ? await newVersionsView(course.id, courseItemInputsFromRows(await courseRepository.findAllCourseItems(course.id)), request)
      : null;
    response.json({ course: { ...detail, newVersions } });
  } catch (error) {
    next(error);
  }
});

/**
 * Kursets felt fra en validert kropp, slik `updateCourse` tar dem imot (lokaliserte tekster lagres som JSON-tekst). Utelatt
 * felt = urørt. Brukt av `PUT /:courseId`, `PUT …/content` og publiseringen av utkastet, så de tre ikke kan drive fra hverandre.
 */
function courseFieldsFromBody(body: Partial<z.infer<typeof courseBodySchema>>) {
  return {
    title: body.title ? localizedTextCodec.serialize(body.title) : undefined,
    description: body.description ? localizedTextCodec.serialize(body.description) : undefined,
    certificationLevel: body.certificationLevel ? localizedTextCodec.serialize(body.certificationLevel) : undefined,
    enrollmentPolicy: body.enrollmentPolicy,
    discussionsEnabled: body.discussionsEnabled,
    discussionOwnerNotifications: body.discussionOwnerNotifications,
    sortOrder: body.sortOrder,
    themeIds: body.themeIds,
  };
}

// #934 skive 4a: kursskjemaet bruker ikke lenger denne for et eksisterende kurs (alt går til `…/content`). En fane
// fra før utrullingen gjør det, og den sender ikke telleren: `409 course_form_outdated` før noe skrives — ellers
// ville navnet stått lagret mens elementene ble avvist i neste kall, eller skrevet over en annens endring.
// #1169 skive 4c (doc/design/PLAN_1169_4B_DUPLISER_KURS.md, § 6): «Døp om» i kurslista. `title` er HELE språkkartet (lista slår
// sammen); `expectedTitle` er den lagrede teksten raden viste (utkastets tittel når et utkast har en). Et publisert kurs får navnet
// i utkastet, et upublisert rett i kurset (`renameCourse`, courseDraft.ts).
const renameCourseBodySchema = z.object({ title: localizedTextPatchSchema, expectedTitle: z.string() }).strict();

adminCoursesRouter.patch("/:courseId/title", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = renameCourseBodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  const courseId = request.params.courseId;
  const actorId = request.context?.userId;
  try {
    const result = await renameCourse({
      courseId,
      title: parsed.data.title,
      expectedTitle: parsed.data.expectedTitle,
      actorId,
      readItems: async (tx) => courseItemInputsFromRows(await createCourseRepository(tx).findAllCourseItems(courseId)),
      writeCourse: (tx, title, expectedRevision) => updateCourse(courseId, { title }, actorId, { expectedRevision }, tx),
    });
    response.json(result);
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.put("/:courseId", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = courseBodySchema.partial().extend({ expectedRevision: expectedRevisionSchema }).safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }

  try {
    if (parsed.data.expectedRevision === undefined) throw courseFormOutdatedError();
    const course = await updateCourse(request.params.courseId, courseFieldsFromBody(parsed.data), request.context?.userId, { expectedRevision: parsed.data.expectedRevision });
    response.json({ course });
  } catch (error) {
    next(error);
  }
});

// #934 skive 3: navn og innhold i ÉN lagring, i én transaksjon (se skjemaet over).
// #934 skive 4a: med telleren skjemaet lastet. Har noen andre lagret kurset siden, `409 course_changed`, og
// ingenting er skrevet. Uten telleren: en gammel fane, `409 course_form_outdated`.
adminCoursesRouter.put("/:courseId/content", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = saveCourseContentBodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    if (parsed.data.expectedRevision === undefined) throw courseFormOutdatedError();
    const course = await updateCourse(request.params.courseId, courseFieldsFromBody(parsed.data), request.context?.userId, {
      items: parsed.data.items,
      version: parsed.data.version,
      expectedRevision: parsed.data.expectedRevision,
      confirmEmailRecipients: parsed.data.confirmEmailRecipients,
    });
    response.json({ course });
  } catch (error) {
    next(error);
  }
});

// ── #1140 etappe 2: utkastet til et publisert kurs (doc/design/PLAN_1140_E2.md) ──────────────────────────────────────────────
//
// «Lagre» i kursbyggeren skriver hit når kurset er publisert. Ingenting deltakerne ser, endres
// før utkastet publiseres. Alt om `CourseDraft` bor i modules/course/courseDraft.ts; rutene her eier skjemaet, og leser den
// lagrede teksten gjennom det, både ved henting og ved publisering. Agent-tokenet når ingen av rutene (ikke i hvitelista).

// Skjemaet for innholdet i utkastet (`courseDraftPayloadSchema`) og lesingen av den lagrede teksten (`readCourseDraftPayload`)
// står i courseDraft.ts (#1150 skive 2a-1): regelen «brukes andre steder» leser elementlista i utkastene, og den skal lese
// teksten på samme måte som rutene her.

/** Utkastet fana lastet (`LoadedCourseDraft` i courseDraft.ts). Kreves for å lagre videre, forkaste og publisere. */
const loadedCourseDraftSchema = z.object({ draftId: z.string().min(1), revision: z.number().int().min(1) }).strict();

/** Det skjemaet lastet: et utkast, eller den publiserte utgaven uten utkast (`LoadedCourseEdition`). */
const loadedCourseEditionSchema = z.union([loadedCourseDraftSchema, z.object({ expectedRevision: z.number().int().min(0) }).strict()]);

const saveCourseDraftBodySchema = courseDraftPayloadSchema.extend({ loaded: loadedCourseEditionSchema });

// #1140 etappe 3b: kursets ene «Publiser». `loaded` er utkastet fana lastet, eller (uten utkast) kursets teller. `versionIds` er de nye
// versjonene skjemaet viste (`newVersions`); uten utkast kreves de. En fane fra før 3b sender dem ikke, og publiserer bare utkastet.
const publishCourseDraftBodySchema = z
  .object({
    loaded: loadedCourseEditionSchema,
    versionIds: z.array(z.string().min(1)).max(1000).optional(),
    // Forfatterens svar når innholdet er endret og noen har kursbevis, som i `PUT …/content`.
    version: z.enum(["major", "minor"]).optional(),
    confirmEmailRecipients: confirmEmailRecipientsSchema,
  })
  .strict()
  .refine((body) => "draftId" in body.loaded || body.versionIds !== undefined, { message: "Without a draft, send the new versions (versionIds).", path: ["versionIds"] });

type DraftItemReader = Pick<typeof prisma, "module" | "courseSection">;

/**
 * Elementene i utkastet slik de står NÅ: tittel, og om noe hindrer at de publiseres ut i kurset (arkivert, slettet, eller
 * nytt i utkastet uten å være publisert). `liveItems` er kursets publiserte liste, hentet av kalleren gjennom den navngitte
 * døra (`findAllCourseItems`, #958).
 */
async function describeCourseDraftItems(
  client: DraftItemReader,
  items: CourseDraftPayload["items"],
  liveItems: ReadonlyArray<{ moduleId: string | null; sectionId: string | null }>,
  // #1140 etappe 3b: hovedversjonen kurset står på av hver modul nå (publisert), og den nyeste. Utelatt: ikke med i svaret.
  majors?: Map<string, { shownMajor: number | null; newestMajor: number | null }>,
  // #1140 etappe 5b: det samme for seksjonene.
  sectionMajors?: Map<string, { shownMajor: number | null; newestMajor: number | null }>,
) {
  const moduleIds = items.flatMap((item) => (item.type === "MODULE" ? [item.moduleId] : []));
  const sectionIds = items.flatMap((item) => (item.type === "SECTION" ? [item.sectionId] : []));
  const select = { id: true, title: true, archivedAt: true, activeVersionId: true } as const;
  const modules = moduleIds.length > 0 ? await client.module.findMany({ where: { id: { in: moduleIds } }, select }) : [];
  const sections = sectionIds.length > 0 ? await client.courseSection.findMany({ where: { id: { in: sectionIds } }, select }) : [];
  const known = new Map([...modules, ...sections].map((row) => [row.id, row]));
  // Det som alt står i det publiserte kurset. Et slikt element stopper ikke publiseringen selv om det ikke er publisert:
  // det er tilstanden kurset alt har (kursimporten kan legge en ny seksjon inn som utkast), og utkastet gjør den ikke verre.
  const alreadyInCourse = new Set(liveItems.map((row) => row.moduleId ?? row.sectionId));
  return items.map((item, index) => {
    const refId = item.type === "MODULE" ? item.moduleId : item.sectionId;
    const row = known.get(refId);
    return {
      type: item.type,
      sortOrder: index,
      moduleId: item.type === "MODULE" ? item.moduleId : null,
      sectionId: item.type === "SECTION" ? item.sectionId : null,
      title: row?.title ?? null,
      discussionsEnabled: item.discussionsEnabled !== false,
      archivedAt: row?.archivedAt?.toISOString() ?? null,
      // NYTT i utkastet og uten publisert versjon. Et element som bare står i utkastet, ses ikke av bruk-låsen (den leser
      // kursets liste), så det kan avpubliseres etter at utkastet ble lagret; og velgeren i kursbyggeren tilbyr seksjoner
      // som aldri har vært publisert. I et levende kurs ville deltakerne da møtt noe NYTT som ikke kan åpnes. Bare en modul
      // stopper publiseringen; en seksjon merkes, men er skjult for deltakerne til den er publisert (`draftItemProblem`).
      unpublished: row != null && row.activeVersionId == null && !alreadyInCourse.has(refId),
      missing: !row,
      ...(majors && item.type === "MODULE" ? moduleMajorsView(majors.get(item.moduleId), item.shownMajor) : {}),
      ...(sectionMajors && item.type === "SECTION" ? moduleMajorsView(sectionMajors.get(item.sectionId), item.shownMajor) : {}),
    };
  });
}

/**
 * #1140 etappe 3b: hovedversjonene kursbyggerens rad trenger. `liveShownMajor`: det kurset står på nå (publisert). `shownMajor`: det
 * lista står på («Ta i bruk» i utkastet, ellers som nå). `newestMajor`: den nyeste publiserte. `null`: ingen kravrad (modulen er
 * bare i utkastet, og følger nyeste), eller en modul som aldri har vært ute. Et tomt felt finnes ikke fra 2.212.0 (#1140 3e).
 */
function moduleMajorsView(known: { shownMajor: number | null; newestMajor: number | null } | undefined, asked?: number) {
  const live = known?.shownMajor ?? null;
  return { liveShownMajor: live, shownMajor: asked ?? live, newestMajor: known?.newestMajor ?? null };
}

/**
 * Hvorfor et element i utkastet ikke kan publiseres ut i kurset, eller `null` når det kan.
 *
 * En upublisert SEKSJON stopper ikke publiseringen (produkteier 2026-11-24, #1192 punkt 4): den er skjult for deltakerne til den
 * er publisert (`isSectionAvailableToParticipant`, DECISIONS 2026-08-23), som når den legges inn i kurset på andre måter. En
 * upublisert MODUL stopper den fortsatt: en modul vises for deltakerne som en rad, også uten publisert versjon.
 */
function draftItemProblem(item: { type: "MODULE" | "SECTION"; missing: boolean; archivedAt: string | null; unpublished: boolean }): "missing" | "archived" | "unpublished" | null {
  if (item.missing) return "missing";
  if (item.archivedAt != null) return "archived";
  return item.unpublished && item.type === "MODULE" ? "unpublished" : null;
}

/**
 * Utkastet slik kursbyggeren skal vise det: det lagrede, flettet med den publiserte utgaven der et felt er utelatt («som
 * publisert»), og med titlene på elementene. Et element som er arkivert eller borte, merkes: det stopper publiseringen.
 */
async function courseDraftView(courseId: string, draft: CourseDraftRow, request: Parameters<typeof newVersionsView>[2]) {
  const course = await courseRepository.findCourseById(courseId);
  if (!course) throw new NotFoundError("Course", "course_not_found", "Course not found.");
  const payload = readCourseDraftPayload(draft);
  // Navnet på den som lagret sist, til linja «Utkast lagret av …» i kursbyggeren. Forfatternavn, ikke deltakerdata.
  const savedBy = draft.updatedById ? await prisma.user.findUnique({ where: { id: draft.updatedById }, select: { name: true } }) : null;
  // #1140 etappe 3b: nye versjoner av eget innhold i utkastets liste, som går ut med «Publiser». Bare for den som kan publisere.
  const newVersions = (await listManageableContentIds({ contentType: "COURSE", contentIds: [courseId], actorUserId: actorOf(request).userId, roles: actorOf(request).roles })).has(courseId)
    ? await newVersionsView(courseId, payload.items, request)
    : null;
  // 2.209.0: et element uten publisert versjon som står i settet, publiseres (1.0) med kurset. Raden sier det, i stedet for at det
  // stopper publiseringen (en modul) eller er skjult for deltakerne (en seksjon). Er det ikke ferdig (`notReady`), stopper det hele
  // publiseringen, og raden sier det også.
  const goesOutNew = new Map((newVersions?.items ?? []).filter((item) => item.isNew).map((item) => [`${item.type}:${item.id}`, item.publishable]));
  const described = await describeCourseDraftItems(
    prisma,
    payload.items,
    await courseRepository.findAllCourseItems(courseId),
    await findCourseModuleMajors(prisma, courseId, payload.items.flatMap((item) => (item.type === "MODULE" ? [item.moduleId] : []))),
    await findCourseSectionMajors(prisma, courseId, payload.items.flatMap((item) => (item.type === "SECTION" ? [item.sectionId] : []))),
  );
  return {
    id: draft.id,
    revision: draft.revision,
    source: draft.source,
    updatedById: draft.updatedById,
    updatedByName: savedBy?.name ?? null,
    updatedAt: draft.updatedAt.toISOString(),
    course: {
      // #1140 etappe 4a: flettingen bor i courseDraft.ts, så eksporten gir det samme kurset som dette.
      ...courseEditionFields(course, payload),
      themeIds: payload.themeIds ?? (await findThemeIdsForCourse(courseId)),
    },
    items: described.map((item) => {
      const ready = goesOutNew.get(`${item.type}:${item.moduleId ?? item.sectionId}`);
      return { ...item, publishesWithCourse: ready !== undefined, notReady: ready === false };
    }),
    newVersions,
  };
}

// Lesingen er åpen for alle forfattere, som kursdetaljen og `GET …/items` (produkteier 2026-09-07: størst mulig deling).
adminCoursesRouter.get("/:courseId/draft", async (request, response, next) => {
  try {
    const draft = await findCourseDraft(prisma, request.params.courseId);
    if (!draft) throw new NotFoundError("CourseDraft", "course_draft_not_found", "This course has no draft.");
    response.json({ draft: await courseDraftView(request.params.courseId, draft, request) });
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.put("/:courseId/draft", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = saveCourseDraftBodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const { loaded, ...payload } = parsed.data;
    const draft = await saveCourseDraft({
      courseId: request.params.courseId,
      payload,
      loaded,
      actorId: request.context?.userId,
      // Samme sjekker som lagringen av et kurs gjør: ingen dobbel, ingenting arkivert eller borte, og temaene finnes. En feil
      // kommer da ved lagring av utkastet, og ikke først når det publiseres.
      checkUsable: async (tx) => {
        await assertCourseItemsUsable(tx, payload.items);
        // #1140 etappe 3b: «Ta i bruk» bare opp, og ikke høyere enn den nyeste publiserte (`400 course_item_major_invalid`).
        await assertCourseItemMajorsAllowed(tx, request.params.courseId, payload.items);
        if (payload.themeIds) await assertCourseThemesExist(tx, payload.themeIds);
      },
    });
    response.json({ draft: await courseDraftView(request.params.courseId, draft, request) });
  } catch (error) {
    next(error);
  }
});

// Forkast: utkastet fana lastet, som `?draftId=…&revision=…` (en DELETE har ingen kropp). Har noen andre lagret siden,
// `409 course_draft_changed`, og ingenting er forkastet.
adminCoursesRouter.delete("/:courseId/draft", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const loaded = loadedCourseDraftSchema.safeParse({ draftId: request.query.draftId, revision: Number(request.query.revision) });
  if (!loaded.success) {
    response.status(400).json({ error: "validation_error", issues: loaded.error.issues });
    return;
  }
  try {
    await discardCourseDraft(request.params.courseId, loaded.data, request.context?.userId);
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

// #1140 etappe 3b: kursets ene «Publiser» (`publishCourseEdition`): utkastet og forfatterens nye versjoner i kurset, i ÉN transaksjon,
// med ett svar og én økning. Feiler noe, står kurset, utkastet og versjonene som før.
//   - Innholdet endret og noen har kursbevis: forfatterens svar kreves (`400 course_version_required`).
//   - Et element som er arkivert eller borte siden utkastet ble lagret, eller en ny modul uten publisert versjon som andre eier:
//     `400 course_draft_item_unusable`, med navnene. En ny modul forfatteren eier (alt, for en administrator), publiseres (1.0) med
//     kurset når den står i settet (2.209.0, planen punkt 4).
//   - De nye versjonene er ikke de skjemaet viste: `409 pending_versions_changed`. En kan ikke publiseres: `422 course_pending_blocked`,
//     med elementene og det som mangler (`details.items[].blockers`).
//   - Et tema som er slettet siden utkastet ble lagret, tas bort (det stopper ikke publiseringen).
adminCoursesRouter.post("/:courseId/draft/publish", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = publishCourseDraftBodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const courseId = request.params.courseId;
    const result = await publishCourseEdition({
      courseId,
      actor: actorOf(request),
      loaded: parsed.data.loaded,
      versionIds: parsed.data.versionIds,
      version: parsed.data.version,
      confirmEmailRecipients: parsed.data.confirmEmailRecipients,
      locale: requestLocale(request),
      // Hvilke av problemene som stopper, avgjør `publishCourseEdition`: en ny modul i settet som går ut med kurset, gjør det ikke (2.209.0).
      prepareDraft: async (tx, draft) => {
        const payload = readCourseDraftPayload(draft);
        const liveItems = await createCourseRepository(tx).findAllCourseItems(courseId);
        const unusable = (await describeCourseDraftItems(tx, payload.items, liveItems)).flatMap((item) => {
          const reason = draftItemProblem(item);
          return reason ? [{ type: item.type, id: (item.moduleId ?? item.sectionId) as string, title: item.title, reason }] : [];
        });
        const themeIds = payload.themeIds ? await findExistingThemeIds(tx, payload.themeIds) : undefined;
        return { fields: { ...courseFieldsFromBody(payload), themeIds }, items: payload.items, unusable };
      },
    });
    response.json(result);
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.put("/:courseId/modules", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = setCourseModulesBodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }

  try {
    // #934 skive 4a: uten telleren bare på et kurs som aldri har vært ute (sjekkes etter innholdslåsen).
    await setCourseModules(request.params.courseId, parsed.data.modules, undefined, request.context?.userId, undefined, {
      expected: parsed.data.expectedRevision,
      requireUnlessDraft: true,
    });
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

// Mixed item ordering — modules and learning sections interleaved (#486/B2).
// #943: samme vakt som søsteren `PUT /items` og som detaljruta over — kursbyggeren er det eneste
// kallstedet, og den åpnes bare for en eier.
adminCoursesRouter.get("/:courseId/items", async (request, response, next) => {
  try {
    // #958: forfatterlista skal se ALT — den er verktøyet man rydder opp arkivert innhold MED.
    // ⚠️ `archivedAt` sendes videre og regelen overlates til klienten. Det er fortsatt en åpen
    // flate (#992: kursbyggeren tilbyr arkiverte seksjoner backend avviser), men det er en
    // klientside-regel og hører ikke i denne aksessoren.
    const items = await courseRepository.findAllCourseItems(request.params.courseId);
    // #1140 etappe 3b: for hver modul hovedversjonen kurset står på, og den nyeste (raden viser «Ta i bruk»).
    const majors = await findCourseModuleMajors(prisma, request.params.courseId, items.flatMap((item) => (item.moduleId ? [item.moduleId] : [])));
    // #1140 etappe 5b: det samme for hver seksjon.
    const sectionMajors = await findCourseSectionMajors(prisma, request.params.courseId, items.flatMap((item) => (item.sectionId ? [item.sectionId] : [])));
    response.json({
      items: items.map((item) => ({
        id: item.id,
        type: item.itemType,
        sortOrder: item.sortOrder,
        moduleId: item.moduleId,
        sectionId: item.sectionId,
        title: item.module?.title ?? item.section?.title ?? null,
        discussionsEnabled: item.discussionsEnabled,
        archivedAt:
          (item.module?.archivedAt ?? item.section?.archivedAt)?.toISOString() ?? null,
        ...(item.itemType === "MODULE" && item.moduleId ? moduleMajorsView(majors.get(item.moduleId)) : {}),
        ...(item.itemType === "SECTION" && item.sectionId ? moduleMajorsView(sectionMajors.get(item.sectionId)) : {}),
      })),
    });
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.put("/:courseId/items", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = setCourseItemsBodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    // AA-3 (#651): agent-token-requests kan kun endre item-sekvensen på UPUBLISERTE
    // kurs — å endre et publisert kurs er en live-endring utenfor draft-scopet.
    if (request.context?.agentToken) {
      const course = await courseRepository.findCourseById(request.params.courseId);
      if (course?.publishedAt) {
        response.status(403).json({
          error: "agent_token_scope",
          message: "Agent tokens may only set items on unpublished (draft) courses.",
        });
        return;
      }
    }
    await setCourseItems(request.params.courseId, parsed.data.items, {
      actorId: request.context?.userId,
      agent: { agentRunId: parsed.data.agentRunId },
      // #934 skive 4a: overgangen fra 2.129.0 er borte. Uten svar avvises endringen når noen har kursbevis.
      versionRequest: { kind: "question", answer: parsed.data.version, confirmEmailRecipients: parsed.data.confirmEmailRecipients },
      // #934 skive 4a: uten telleren bare på et kurs som aldri har vært ute — agent-tokenet, og et nytt kurs fra
      // skjemaet. En gammel fane på et kurs som har vært ute, avvises før noe skrives.
      revision: { expected: parsed.data.expectedRevision, requireUnlessDraft: true },
    });
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

// #734: preview the unpublished modules/sections in a course before publishing, and whether each is
// currently publishable. The UI calls this before opening the cascade-publish confirm dialog. Read-
// only; agent tokens cannot reach it (not in the agent-token allowlist — enforceAgentTokenScope).
// #943: vaktet som `POST /publish` den er forspillet til. Uten vakta kunne enhver SMO lese hvilke
// elementer i et fremmed kurs som ennå er UPUBLISERTE — altså hva eieren holder tilbake.
adminCoursesRouter.get("/:courseId/publish-preview", async (request, response, next) => {
  try {
    // #1140 etappe 3b: med forfatterens nye versjoner av levende innhold, som går ut med kurset (`newVersion: true`).
    const preview = await getCoursePublishPreview(request.params.courseId, prisma, actorOf(request), requestLocale(request));
    response.json(preview);
  } catch (error) {
    next(error);
  }
});

// #1164: hvem som ser kurset etter publiseringen — teksten i dialogen før «Publiser» og «Publiser utkastet». `?draft=1`: med
// synligheten i kursets lagrede utkast. Vaktet som publiseringen den er forspillet til (#943-mønsteret): den lister klassene
// kurset er tildelt.
adminCoursesRouter.get("/:courseId/publish-audience", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  try {
    // `?draft=1`: synligheten i kursets lagrede utkast, det som gjelder etter «Publiser utkastet». Et utkast som ikke kan leses,
    // kan bare forkastes, aldri publiseres; da står kursets egen.
    let policy: "OPEN" | "RESTRICTED" | undefined;
    if (request.query.draft === "1" || request.query.draft === "true") {
      const draft = await findCourseDraft(prisma, request.params.courseId);
      if (draft) {
        try {
          policy = readCourseDraftPayload(draft).enrollmentPolicy;
        } catch {
          policy = undefined;
        }
      }
    }
    response.json({ audience: await getCoursePublishAudience(request.params.courseId, { policy }) });
  } catch (error) {
    next(error);
  }
});

// #734: publishing a course must not leave it containing unavailable content (invariant I1). If the
// course has unpublished modules/sections the caller must opt in to cascade-publishing them via
// `{ publishItems: true }`; otherwise we return 409 with the unpublished-item preview so the UI can
// ask the author to confirm. If any unpublished item cannot be published we return 422 with the
// blockers and publish nothing. Agent tokens cannot publish (publish endpoints are outside the
// agent-token allowlist — this route is unchanged in that respect).
const publishCourseBodySchema = z.object({
  publishItems: z.boolean().optional(),
  // #934 skive 3: mindre eller hovedversjon når nytt innhold går live i et kurs som har vært ute og har kursbevis.
  courseVersion: z.enum(["major", "minor"]).optional(),
  confirmEmailRecipients: confirmEmailRecipientsSchema,
});

adminCoursesRouter.post("/:courseId/publish",requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = publishCourseBodySchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  const publishItems = parsed.data.publishItems === true;

  try {
    // #1151: forhåndssjekk, så et arkivert kurs svarer «arkivert» og ikke med elementene sine. Sjekken som gjelder, står etter
    // låsen (`publishCourse`, `publishCourseCascade`).
    await assertNotArchivedBeforeLock({ type: "COURSE", id: request.params.courseId });
    // 2.210.1: titlene i dialogene på leserens språk (forhåndsvisningen, 409 og 422).
    const locale = requestLocale(request);
    const preview = await getCoursePublishPreview(request.params.courseId, prisma, actorOf(request), locale);

    const askForCascade = (unpublishedItems: unknown, publishable: boolean) => {
      response.status(409).json({
        error: "course_has_unpublished_items",
        message: "The course has unpublished items. Confirm cascade publish with { publishItems: true }.",
        unpublishedItems,
        publishable,
      });
    };

    // No unpublished items — plain publish (unchanged happy path; still enforces G1: ≥1 module).
    // #934 skive 4a: forhåndsvisningen over er regnet ut før innholdslåsen. `publishCourseChecked` ser på nytt etter
    // den; har noen lagt et upublisert element inn i mellomtiden, får forfatteren samme spørsmål som her under.
    if (preview.allPublished) {
      try {
        const course = await publishCourseChecked(request.params.courseId, actorOf(request), locale);
        response.json({ course, publishedItems: [] });
      } catch (error) {
        if (error instanceof AppError && error.code === "course_has_unpublished_items") {
          const details = error.details as { unpublishedItems?: unknown; publishable?: boolean } | undefined;
          askForCascade(details?.unpublishedItems ?? [], details?.publishable ?? false);
          return;
        }
        throw error;
      }
      return;
    }

    // Unpublished items exist but the caller has not opted into cascade — ask for confirmation.
    if (!publishItems) {
      askForCascade(preview.unpublishedItems, preview.publishable);
      return;
    }

    // Cascade requested: publish items then the course. publishCourseCascade throws a 422 AppError if
    // any item is un-publishable, and never publishes the course unless every item succeeded.
    const result = await publishCourseCascade(request.params.courseId, actorOf(request), parsed.data.courseVersion, {
      confirmEmailRecipients: parsed.data.confirmEmailRecipients,
      locale,
    });
    response.json(result);
  } catch (error) {
    next(error);
  }
});

// 2.211.0 (#1140 3d): `GET …/pending-versions`, `POST …/publish-pending` og `POST …/publish-pending-versioned` er fjernet. Nye
// versjoner går ut med kursets «Publiser» (`POST …/draft/publish`) eller «Publiser kurs»; lista over dem står i kursdetaljen
// (`newVersions`) og i `GET …/draft`.

// #705: avpubliser et kurs (motstykke til publish). G3-vakt (påbegynt deltaker) i kommandolaget.
// #1201 (doc/design/PLAN_1201.md): angre kursets nåværende hovedversjon. Bare innen fristen (én time, den samme som e-posten
// venter), og bare så lenge ingen e-post er lagt i kø: ellers `409 major_undo_window_closed` eller `409 major_undo_email_sent`.
// Hovedversjonen gjøres om til en mindre versjon; innholdet blir stående. Samme tilgang som å velge hovedversjon: kursets eier
// og administrator. Agent-tokenet når den ikke (ikke i hvitelista).
adminCoursesRouter.post("/:courseId/undo-major-version", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  try {
    const undone = await undoCourseMajor(request.params.courseId, request.context?.userId);
    response.json({ undone });
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.post("/:courseId/unpublish", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  try {
    const course = await unpublishCourse(request.params.courseId, request.context?.userId);
    response.json({ course });
  } catch (error) {
    next(error);
  }
});

// #1150 skive 2a-1: hva en arkivering av kurset ville gjort — deltakere midt i, besvarelser som venter på vurdering, kursets
// utkast, og hvilke moduler og seksjoner som følger med eller blir stående. Bare lesing, på den globale klienten: et forslag.
// Arkiveringen (2a-2) regner analysen på nytt under låsen og sammenligner med `expected`. Samme tilgang som `POST …/archive`.
// Agent-tokenet når den ikke (ikke i hvitelista).
adminCoursesRouter.get("/:courseId/archive-preview", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  try {
    const preview = await analyzeCourseArchive(
      request.params.courseId,
      { userId: request.context?.userId ?? "", roles: request.context?.roles ?? [] },
      requestLocale(request),
    );
    response.json(preview);
  } catch (error) {
    next(error);
  }
});

// #1150 skive 2a-2: arkiveringen tar med seg modulene og seksjonene som ikke brukes andre steder (courseArchive.ts). `expected` er
// det forfatteren så i forhåndsvisningen; uten det arkiveres bare et kurs der ingen er midt i og ingenting følger med.
const archiveCourseBodySchema = z.object({
  expected: z
    .object({
      follows: z.object({
        moduleIds: z.array(z.string().min(1)).max(1000),
        sectionIds: z.array(z.string().min(1)).max(1000),
      }),
      inProgressCount: z.number().int().min(0),
    })
    .optional(),
});

adminCoursesRouter.post("/:courseId/archive", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = archiveCourseBodySchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const result = await archiveCourse(
      request.params.courseId,
      { userId: request.context?.userId ?? "", roles: request.context?.roles ?? [] },
      { expected: parsed.data.expected, locale: requestLocale(request) },
    );
    response.json(result);
  } catch (error) {
    next(error);
  }
});

// #1150 skive 2a-2: hva en gjenoppretting av kurset setter tilbake (`returns`), og hva som blir arkivert (`staysArchived`). Bare
// lesing. Samme tilgang som `POST …/restore`.
adminCoursesRouter.get("/:courseId/restore-preview", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  try {
    response.json(await analyzeCourseRestore(request.params.courseId, requestLocale(request)));
  } catch (error) {
    next(error);
  }
});

// #673: gjenopprett et arkivert kurs. #1150 skive 2a-2: med innholdet som fulgte det inn i arkivet.
adminCoursesRouter.post("/:courseId/restore", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  try {
    const result = await restoreCourse(request.params.courseId, request.context?.userId ?? "", { locale: requestLocale(request) });
    response.json(result);
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.delete("/:courseId", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  try {
    await deleteCourse(request.params.courseId, request.context?.userId);
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

// #762: ADMINISTRATOR-only destructive cleanup — delete a course together with the modules/sections
// it exclusively owns. The admin_content mount already lets SMO+ADMIN in; this per-route
// ADMINISTRATOR gate is the extra guard because the action can destroy content, not just a course.
// #962: bruker det delte settet i stedet for sin egen streng. Uendret betydning.
function isAdministrator(roles: AppRoleType[] | undefined): boolean {
  return hasAnyRole(roles, ADMIN_ONLY);
}

// Read-only preview of what would be deleted, spared (shared with other courses), or block the
// operation (course completions, or an exclusive module with submissions/certifications).
adminCoursesRouter.get("/:courseId/cascade-delete-preview", async (request, response, next) => {
  if (!isAdministrator(request.context?.roles)) {
    response.status(403).json({ error: "forbidden", message: "Only ADMINISTRATOR can preview a course cascade delete." });
    return;
  }
  try {
    const preview = await getCourseCascadeDeletePreview(request.params.courseId);
    response.json(preview);
  } catch (error) {
    next(error);
  }
});

// Run the cascade. All-or-nothing: if any blocker exists the service throws a ValidationError (400)
// carrying the blockers in `details` and deletes nothing; otherwise 200 with the delete summary.
adminCoursesRouter.post("/:courseId/cascade-delete", async (request, response, next) => {
  // #787 slice 4b: NOT ownership-guarded — cascade-delete is deliberately ADMINISTRATOR-only (it can
  // destroy modules/sections beyond the course itself), enforced by the isAdministrator check below.
  if (!isAdministrator(request.context?.roles)) {
    response.status(403).json({ error: "forbidden", message: "Only ADMINISTRATOR can cascade-delete a course." });
    return;
  }
  // #934 skive 4a: det forhåndsvisningen sa ville bli slettet. Stemmer det ikke etter innholdslåsen, 409 og
  // ingenting slettet. KREVES: uten det kunne en delt seksjon som nettopp ble eksklusiv, slettes uten at
  // administratoren så det — en eldre fane (som ikke sender det) får `409 course_form_outdated` før noe skjer.
  const expected = z
    .object({
      expectedDeletedModuleIds: z.array(z.string().min(1)).max(1000).optional(),
      expectedDeletedSectionIds: z.array(z.string().min(1)).max(1000).optional(),
    })
    .safeParse(request.body ?? {});
  if (!expected.success) {
    response.status(400).json({ error: "validation_error", issues: expected.error.issues });
    return;
  }
  try {
    if (expected.data.expectedDeletedModuleIds === undefined || expected.data.expectedDeletedSectionIds === undefined) {
      throw courseFormOutdatedError();
    }
    const summary = await cascadeDeleteCourse(request.params.courseId, request.context?.userId, {
      deletedModuleIds: expected.data.expectedDeletedModuleIds,
      deletedSectionIds: expected.data.expectedDeletedSectionIds,
    });
    response.json(summary);
  } catch (error) {
    next(error);
  }
});

// #496/EN-2: enrollment management (SMO/ADMINISTRATOR — gated by the /api/admin/content mount).
const assignEnrollmentsSchema = z
  .object({
    userIds: z.array(z.string().min(1)).optional(),
    department: z.string().trim().min(1).optional(),
    dueAt: z.string().datetime().nullish(),
  })
  .refine((v) => (v.userIds?.length ?? 0) > 0 || !!v.department, {
    message: "Provide userIds or a department.",
  });

// #903 follow-up: POST and DELETE on this path were guarded, GET was not - and it returns
// participant names, e-mail, department, deadline and progress. Any SMO could read another
// owner's participant list by taking the course ID from the shared course list.
adminCoursesRouter.get("/:courseId/enrollments", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  try {
    const enrollments = await listCourseEnrollments(request.params.courseId);
    response.json({ enrollments });
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.post("/:courseId/enrollments", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  const parsed = assignEnrollmentsSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const result = await assignEnrollments(
      request.params.courseId,
      {
        userIds: parsed.data.userIds,
        department: parsed.data.department ?? null,
        dueAt: parsed.data.dueAt ? new Date(parsed.data.dueAt) : null,
      },
      request.context?.userId ?? null,
    );
    response.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

adminCoursesRouter.delete("/:courseId/enrollments/:userId", requireContentOwnership("COURSE", "courseId"), async (request, response, next) => {
  try {
    await revokeEnrollment(request.params.courseId, request.params.userId, request.context?.userId ?? null);
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

export { adminCoursesRouter };
