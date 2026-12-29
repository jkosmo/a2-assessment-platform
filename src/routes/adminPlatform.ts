import { Router, type RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import {
  getActiveConsentVersion,
  bumpConsentVersion,
  upsertConsentConfig,
} from "../modules/platformConfig/consentConfigService.js";
import { platformConfigRepository } from "../modules/platformConfig/platformConfigRepository.js";
import { findOperationsRecipients, getOperationsEmails, setOperationsEmails } from "../modules/platformConfig/operationsRecipients.js";
import {
  setCertificateBackground,
  clearCertificateBackground,
  hasCertificateBackground,
  CERTIFICATE_BACKGROUND_MAX_BYTES,
} from "../modules/platformConfig/certificateBackgroundService.js";
import { assessmentJobRepository } from "../modules/assessment/assessmentJobRepository.js";
import { enqueueAssessmentJob } from "../modules/assessment/AssessmentJobRunner.js";
import { prisma } from "../db/prisma.js";
import { recordAuditEvent } from "../services/auditService.js";
import { auditActions, auditEntityTypes } from "../observability/auditEvents.js";
import { AppError } from "../errors/AppError.js";
import { DEFAULT_CONSENT_BODY } from "../config/consent.js";
import { localizeContentText } from "../i18n/content.js";
import { publishedModuleTitle } from "../modules/content/moduleTitle.js";
import { requestLocale } from "../i18n/requestLocale.js";
import { respondWithAppError } from "./helpers/respondWithAppError.js";
import { registerExternalCompletions } from "../modules/course/externalCompletionService.js";
import { sendWeeklyDigestToSelf } from "../modules/weeklyDigest/weeklyDigestJob.js";
import { ARCHIVED_CONTENT_PURGE_ENABLED_KEY } from "../config/retention.js";
import { isPurgeEnabled } from "../modules/content/archivedRetentionJob.js";

const adminPlatformRouter = Router();

// In-memory upload for the platform-wide certificate background (#580). Multer errors
// (incl. file-too-large) → 400.
const uploadBackgroundMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: CERTIFICATE_BACKGROUND_MAX_BYTES, files: 1 },
}).single("file");
const uploadBackground: RequestHandler = (request, response, next) => {
  uploadBackgroundMiddleware(request, response, (err: unknown) => {
    if (err) {
      response.status(400).json({ error: "upload_error", message: err instanceof Error ? err.message : "Upload failed." });
      return;
    }
    next();
  });
};

// ── GET /api/admin/platform ──────────────────────────────────────────────────
// Returns current platform configuration for the admin settings page.
adminPlatformRouter.get("/", async (_request, response, next) => {
  try {
    const keys = ["platform.name", "dpo.name", "dpo.email", "consent.body.en-GB", "consent.body.nb", "consent.body.nn"];
    const [config, consentVersion, certificateBackground, operationsEmails, operationsRecipients] = await Promise.all([
      platformConfigRepository.getMany(keys),
      getActiveConsentVersion(),
      hasCertificateBackground(),
      getOperationsEmails(),
      findOperationsRecipients(),
    ]);

    response.json({
      platformName: config["platform.name"] ?? "",
      dpoName: config["dpo.name"] ?? "",
      dpoEmail: config["dpo.email"] ?? "",
      operationsEmails,
      // #1222: null betyr at ingen får driftsvarslene. Siden sier fra.
      operationsRecipientCount: operationsRecipients.length,
      certificateBackground,
      consentVersion,
      consentBody: {
        "en-GB": config["consent.body.en-GB"] ?? DEFAULT_CONSENT_BODY["en-GB"] ?? "",
        nb: config["consent.body.nb"] ?? DEFAULT_CONSENT_BODY["nb"] ?? "",
        nn: config["consent.body.nn"] ?? DEFAULT_CONSENT_BODY["nn"] ?? "",
      },
    });
  } catch (error) {
    next(error);
  }
});

// ── GET/PUT /api/admin/platform/archived-content-purge (#1152 4c) ─────────────
// Nødstoppen for slettejobben (content/archivedRetentionJob.ts): en rad i PlatformConfig, lest i hver runde. Virker fra neste runde
// (innen ti minutter), uten utrulling og uten omstart, og overlever en infra-utrulling (gjennomlesingen, punkt G).
adminPlatformRouter.get("/archived-content-purge", async (_request, response, next) => {
  try {
    response.json({ enabled: await isPurgeEnabled() });
  } catch (error) {
    next(error);
  }
});

adminPlatformRouter.put("/archived-content-purge", async (request, response, next) => {
  const parsed = z.object({ enabled: z.boolean() }).safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "invalid_request", details: parsed.error.flatten() });
    return;
  }
  const userId = request.context?.userId;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.platformConfig.upsert({
        where: { key: ARCHIVED_CONTENT_PURGE_ENABLED_KEY },
        create: { key: ARCHIVED_CONTENT_PURGE_ENABLED_KEY, value: String(parsed.data.enabled), updatedBy: userId },
        update: { value: String(parsed.data.enabled), updatedBy: userId },
      });
      await recordAuditEvent(
        {
          entityType: auditEntityTypes.platformConfig,
          entityId: ARCHIVED_CONTENT_PURGE_ENABLED_KEY,
          action: auditActions.retention.purgeToggled,
          actorId: userId,
          metadata: { enabled: parsed.data.enabled },
        },
        tx,
      );
    });
    response.json({ enabled: parsed.data.enabled });
  } catch (error) {
    next(error);
  }
});

// ── PUT /api/admin/platform ──────────────────────────────────────────────────
// Updates platform configuration. All fields are optional.
adminPlatformRouter.put("/", async (request, response, next) => {
  const userId = request.context?.userId;

  const bodySchema = z.object({
    platformName: z.string().optional(),
    dpoName: z.string().optional(),
    dpoEmail: z.string().email().or(z.literal("")).optional(),
    operationsEmails: z.array(z.string().trim().email()).optional(),
    consentBody: z
      .object({
        "en-GB": z.string().optional(),
        nb: z.string().optional(),
        nn: z.string().optional(),
      })
      .optional(),
    bumpVersion: z.boolean().optional(),
  });

  const parsed = bodySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "invalid_request", details: parsed.error.flatten() });
    return;
  }

  const { platformName, dpoName, dpoEmail, operationsEmails, consentBody, bumpVersion } = parsed.data;

  try {
    await upsertConsentConfig(
      {
        platformName,
        dpoName,
        dpoEmail,
        bodyEnGb: consentBody?.["en-GB"],
        bodyNb: consentBody?.nb,
        bodyNn: consentBody?.nn,
      },
      userId ?? "system",
    );

    if (operationsEmails !== undefined) await setOperationsEmails(operationsEmails, userId ?? "system");

    let newConsentVersion: string | undefined;
    if (bumpVersion) {
      newConsentVersion = await bumpConsentVersion(userId ?? "system");
    }

    response.json({ saved: true, ...(newConsentVersion !== undefined ? { consentVersion: newConsentVersion } : {}) });
  } catch (error) {
    next(error);
  }
});

// ── GET /api/admin/platform/failed-assessments (#953) ─────────────────────────
// #953: vurderinger som ga opp etter alle gjenforsøk. Lista er et LESEVINDU inn i jobber som
// allerede er `FAILED` — den oppfinner ingen tilstand og eier ingen kø. Eneste handling er å kjøre
// vurderingen på nytt, og den går gjennom `POST /api/assessments/:submissionId/run`, som fantes fra
// før. Derfor ingen skriveendepunkt her.
adminPlatformRouter.get("/failed-assessments", async (request, response, next) => {
  try {
    // #953: lista er begrenset, telleren er ikke. Uten `total` ville en administrator sett «140» i
    // merket og 100 rader på siden, og trodd tallene var i utakt igjen.
    // #1022: tittelen er en lokalisert JSON-streng i databasen. Sendes den rått, må hver klient
    // tolke den selv — og da får vi to implementasjoner av «hvilket språk viser vi».
    const locale = requestLocale(request);
    const LIST_LIMIT = 100;
    const [stuck, total] = await Promise.all([
      assessmentJobRepository.findStuckFailedAssessments(LIST_LIMIT),
      assessmentJobRepository.countStuckFailedAssessments(),
    ]);
    response.json({
      total,
      shown: stuck.length,
      failedAssessments: stuck.map((submission) => {
        // Nyeste feilede forsøk. Lista er per INNLEVERING, så flere feilede kjøringer er én sak
        // for administratoren — ikke én rad per forsøk.
        const lastFailure = submission.assessmentJobs[0] ?? null;
        return {
          jobId: lastFailure?.id ?? null,
          submissionId: submission.id,
          attempts: lastFailure?.attempts ?? null,
          maxAttempts: lastFailure?.maxAttempts ?? null,
          errorMessage: lastFailure?.errorMessage ?? null,
          failedAt: lastFailure?.updatedAt.toISOString() ?? null,
          submissionStatus: submission.submissionStatus,
          submittedAt: submission.submittedAt.toISOString(),
          participantName: submission.user.name,
          participantEmail: submission.user.email,
          moduleId: submission.module.id,
          // ⚠️ Klienten HADDE en egen parser her, med en annen reservekjede enn serverens: den
          // falt tilbake på `nb`, og fantes ikke nb, viste den den rå JSON-strengen. En tittel som
          // bare er oversatt til nynorsk — en helt lovlig tilstand etter #892 — traff nøyaktig det.
          // #1177 skive 2: den nyeste publiserte versjonens tittel, som rapportene.
          moduleTitle: localizeContentText(locale, publishedModuleTitle(submission.module)),
        };
      }),
    });
  } catch (error) {
    next(error);
  }
});

// ── POST /api/admin/platform/failed-assessments/:submissionId/retry (#953) ────
//
// ⚠️ Hvorfor en EGEN rute og ikke deltakerens `POST /api/assessments/:id/run`:
// den ruten henter innleveringen med `getOwnedSubmission(submissionId, userId)`, som filtrerer på
// `where: { id, userId }` UTEN administrator-unntak. En administrator eier ikke deltakerens
// innlevering, så knappen fikk 404 hver eneste gang — hele handlingsflaten var død ved levering.
//
// Å myke opp eierskapssjekken der ville løst symptomet og svekket en invariant som gjelder alle de
// andre kallerne. Administratorhandlingen hører hjemme på administratorflaten, bak dens egen
// rollegate, og gjør nøyaktig én ting: legger jobben i kø igjen.
adminPlatformRouter.post("/failed-assessments/:submissionId/retry", async (request, response, next) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    const submission = await prisma.submission.findUnique({
      where: { id: request.params.submissionId },
      select: { id: true, decisions: { select: { id: true }, take: 1 } },
    });
    if (!submission) {
      response.status(404).json({ error: "not_found", message: "Submission not found." });
      return;
    }
    // Spesifikasjonens krav 2: en innlevering som ALLEREDE har et vedtak skal ikke reprosesseres.
    // Statusen alene duger ikke som predikat — vedtaket er det som avgjør at noen har dømt.
    if (submission.decisions.length > 0) {
      response.status(409).json({
        error: "conflict",
        message: "This submission already has a decision and will not be re-assessed.",
      });
      return;
    }

    const job = await enqueueAssessmentJob(submission.id);
    // #1202: hvem som startet vurderingen på nytt, i en hendelse som ikke slettes. `enqueueAssessmentJob` logger selv
    // `assessment_job_enqueued` når jobben legges i kø (drift, sju dager), så driftssporet er som før.
    await recordAuditEvent({
      entityType: auditEntityTypes.assessmentJob,
      entityId: job.id,
      action: auditActions.assessment.failedAssessmentRetried,
      actorId,
      metadata: { submissionId: submission.id, jobId: job.id },
    });
    response.status(202).json({ queued: true, jobId: job.id });
  } catch (error) {
    next(error);
  }
});

// ── POST /api/admin/platform/course-completions/external (#1145) ─────────────────
//
// Kursbevis for et kurs tatt utenfor plattformen (doc/design/PLAN_1145.md). Bare administrator (`admin_platform`); agent-token
// slipper ikke inn her (hvitelista i agentTokenScope.ts). Prøvekjøring er standard: uten `dryRun: false` skrives ingenting.
// `reference` lagres på beviset og i revisjonen, og skal ikke inneholde personopplysninger: bare bokstaver, tall og enkle tegn.
const externalCompletionSchema = z.object({
  courseId: z.string().min(1).max(64),
  userIds: z.array(z.string().min(1).max(64)).min(1).max(200),
  relatedCourseIds: z.array(z.string().min(1).max(64)).max(5).optional(),
  reference: z.string().trim().min(3).max(120).regex(/^[\p{L}\p{N} .,:()_-]+$/u),
  dryRun: z.boolean().default(true),
});

adminPlatformRouter.post("/course-completions/external", async (request, response, next) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  const parsed = externalCompletionSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }
  try {
    const result = await registerExternalCompletions({
      actorId,
      courseId: parsed.data.courseId,
      userIds: [...new Set(parsed.data.userIds)],
      relatedCourseIds: parsed.data.relatedCourseIds,
      reference: parsed.data.reference,
      dryRun: parsed.data.dryRun,
    });
    response.json({ dryRun: parsed.data.dryRun, ...result });
  } catch (error) {
    next(error);
  }
});

// ── POST /api/admin/platform/weekly-email/send-to-me (#1139) ─────────────────────
// Ukens e-post fra båten til den innloggede administratoren, med en gang (produkteier 2026-11-11). Ingen bruker-id fra
// forespørselen: alltid til egen adresse. Skriver ingen `WeeklyDigest`-rad, så mandagens utsending går som før.
adminPlatformRouter.post("/weekly-email/send-to-me", async (request, response, next) => {
  const userId = request.context?.userId;
  if (!userId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    response.json(await sendWeeklyDigestToSelf(userId));
  } catch (error) {
    next(error);
  }
});

// ── POST /api/admin/platform/certificate-background (#580) ────────────────────
// Upload/replace the platform-wide diploma background shown behind every course certificate.
adminPlatformRouter.post("/certificate-background", uploadBackground, async (request, response, next) => {
  const userId = request.context?.userId;
  if (!request.file) {
    response.status(400).json({ error: "no_file", message: "No image uploaded (field 'file')." });
    return;
  }
  try {
    await setCertificateBackground(
      { filename: request.file.originalname, mimeType: request.file.mimetype, buffer: request.file.buffer },
      userId ?? "system",
    );
    response.status(201).json({ saved: true });
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    next(error);
  }
});

// ── DELETE /api/admin/platform/certificate-background (#580) ───────────────────
adminPlatformRouter.delete("/certificate-background", async (request, response, next) => {
  try {
    await clearCertificateBackground(request.context?.userId ?? "system");
    response.json({ removed: true });
  } catch (error) {
    next(error);
  }
});

export { adminPlatformRouter };
