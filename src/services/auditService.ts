import { ForbiddenError } from "../errors/AppError.js";
import { auditRepository } from "../repositories/auditRepository.js";
import type { AppRole as AppRoleType } from "@prisma/client";
import { AppRole } from "../db/prismaRuntime.js";
import { hasAnyRole, SUBMISSION_AUDIT_READERS } from "../auth/roleSets.js";
import { auditActions, auditEntityTypes } from "../observability/auditEvents.js";
import { logOperationalEvent } from "../observability/operationalLog.js";
import { operationalEvents } from "../observability/operationalEvents.js";
import { prisma } from "../db/prisma.js";
import type { AuditAction, AuditEventInput } from "../observability/auditEvents.js";

// Kallerne snevrer inn klienten sin til `Pick<typeof prisma, "auditEvent" | …>`. Mer trengs ikke for å skrive en hendelse.
type AuditTxClient = Pick<typeof prisma, "auditEvent">;

/**
 * Skriver én hendelse i revisjonssporet. Dette er eneste vei inn.
 *
 * #803: med `tx` skrives hendelsen i kallerens transaksjon, og finnes bare hvis endringen ble lagret. Uten `tx` er det én
 * egen skriving.
 *
 * #1203: ingen lås og ingen hash. Hendelsen er en vanlig rad, og to transaksjoner som logger, venter ikke på hverandre.
 * Hash-kjeden fra #804 er fjernet: den hadde ingen nøkkel, og oppryddingen brøt den hver natt (doc/DECISIONS.md).
 */
export async function recordAuditEvent<TAction extends AuditAction>(
  input: AuditEventInput<TAction>,
  tx?: AuditTxClient,
) {
  const metadataJson = JSON.stringify(input.metadata ?? {});
  // Klokkeslettet settes her, uttrykkelig: sporet sorteres på det, og det skal være tidspunktet hendelsen ble skrevet.
  // (Uten feltet setter Prisma det også ved hver skriving. Kolonnens standardverdi i databasen er derimot tidspunktet
  // transaksjonen STARTET, og ville gitt alle hendelser i en transaksjon likt klokkeslett.)
  const timestamp = new Date();

  // #797: denormalize the related submission id so the audit-trail read is an indexed lookup. Derived
  // centrally here (not per call site): the entity id when this event is about a submission, else a
  // submissionId carried in metadata.
  const metadataSubmissionId = (input.metadata as { submissionId?: unknown } | undefined)?.submissionId;
  const submissionId =
    input.entityType === "submission"
      ? input.entityId
      : typeof metadataSubmissionId === "string"
        ? metadataSubmissionId
        : null;

  await (tx ?? prisma).auditEvent.create({
    data: {
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      actorId: input.actorId ?? null,
      timestamp,
      metadataJson,
      submissionId,
    },
  });
}

// ⚠️ #962: settet bor nå i `src/auth/roleSets.ts` som `SUBMISSION_AUDIT_READERS` — UENDRET, fem
// roller som før.
//
// Flyttingen er hele poenget: der står det rett over `REPORT_READERS`, som er TO roller for samme
// datakategori i aggregert form. En SMO leser altså enhver deltakers fulle revisjonsspor med navn
// og e-post, men får 403 på rapporten. Den uenigheten var usynlig så lenge settet lå her.
//
// Om den BØR innskrenkes er en produktbeslutning, ikke en opprydding. Den står åpen i #962.
function hasAuditReadAccess(roles: AppRoleType[]) {
  return hasAnyRole(roles, SUBMISSION_AUDIT_READERS);
}

type SubmissionAuditTrailInput = {
  submissionId: string;
  requestorUserId: string;
  roles: AppRoleType[];
};

export async function getSubmissionAuditTrail(input: SubmissionAuditTrailInput) {
  const submission = await auditRepository.findSubmissionAuditAccess(input.submissionId);

  if (!submission) {
    return null;
  }

  if (!hasAuditReadAccess(input.roles) && submission.userId !== input.requestorUserId) {
    throw new ForbiddenError("You do not have access to this submission audit trail.");
  }

  const events = await auditRepository.findSubmissionAuditEvents(input.submissionId);
  const includeActorEmail = hasAuditReadAccess(input.roles);

  // #1000: hvem leste dette sporet, og knyttet noe FORHOLD dem til innleveringen?
  //
  // ⚠️ Sporet bærer navn og e-post til både kandidaten og alle som har behandlet saken. At noen
  // leser det skal kunne etterprøves — og det kunne det ikke før nå.
  //
  // Fem roller kan lese ALT, men to av dem er begrunnet med et forhold («mine kandidater», «mine
  // mentees») som datamodellen ikke har. `roleOnly` teller nettopp de lesingene som hvilte på
  // rollen alene. Uten de tallene ville enhver innstramming vært en gjetning — og en innstramming
  // mot en relasjon som ikke finnes, gir null tilgang til alle.
  //
  // ⚠️ Loggingen får ALDRI velte lesingen. Den er et sidespor, ikke en del av svaret.
  const isOwnSubmission = submission.userId === input.requestorUserId;
  try {
    const relations = isOwnSubmission
      ? { isAssignedReviewer: false, isAssignedAppealHandler: false, ownsModuleContent: false }
      : await auditRepository.findReaderRelations({
          submissionId: submission.id,
          moduleId: submission.moduleId,
          readerUserId: input.requestorUserId,
        });

    await recordAuditEvent({
      entityType: auditEntityTypes.submissionAuditAccess,
      entityId: submission.id,
      action: auditActions.audit.submissionTrailRead,
      actorId: input.requestorUserId,
      metadata: {
        // ⚠️ `subjectSubmissionId`, ikke `submissionId` — den nøkkelen ville lagt denne hendelsen
        // inn i deltakerens eget spor, og skapt lesinger-av-lesinger.
        subjectSubmissionId: submission.id,
        readerRoles: input.roles,
        isOwnSubmission,
        ...relations,
        roleOnly:
          !isOwnSubmission
          && !relations.isAssignedReviewer
          && !relations.isAssignedAppealHandler
          && !relations.ownsModuleContent,
      },
    });
  } catch (error) {
    // Lesingen fortsetter. En manglende tilgangslogg er et hull i sporbarheten, ikke en grunn til
    // å nekte en lærer å se en sak.
    //
    // ⚠️ Men den skal ikke forsvinne i STILLHET. Uten denne linja ville tilgangsloggen fått hull ingen
    // visste om — og et hull i en tilgangslogg er nettopp det man ikke oppdager før noen spør hvem
    // som har lest hva. (#1203: skrivingen venter ikke lenger på noen lås, så feilen er sjelden.)
    logOperationalEvent(
      operationalEvents.audit.trailAccessLogFailed,
      {
        subjectSubmissionId: submission.id,
        readerUserId: input.requestorUserId,
        errorMessage: error instanceof Error ? error.message : String(error),
      },
      "error",
    );
  }

  return {
    submissionId: submission.id,
    events: events.map((event) => ({
      id: event.id,
      entityType: event.entityType,
      entityId: event.entityId,
      action: event.action,
      timestamp: event.timestamp,
      actor: event.actor
        ? {
            id: event.actor.id,
            name: event.actor.name,
            ...(includeActorEmail ? { email: event.actor.email } : {}),
          }
        : null,
      metadata: parseMetadata(event.metadataJson),
    })),
  };
}

function parseMetadata(input: string) {
  try {
    return JSON.parse(input) as Record<string, unknown>;
  } catch {
    return { parseError: "invalid_metadata_json", raw: input };
  }
}
