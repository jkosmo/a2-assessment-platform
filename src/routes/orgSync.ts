import { Router } from "express";
import { z } from "zod";
import { applyOrgDeltaSync, syncEntraUsersFromGroup } from "../modules/orgSync/index.js";
import { AppError } from "../errors/AppError.js";
import { respondWithAppError } from "./helpers/respondWithAppError.js";
import { recordAuditEvent } from "../services/auditService.js";
import { auditActions, auditEntityTypes } from "../observability/auditEvents.js";

/**
 * #1202: en administrator startet synkroniseringen for hånd. `org_sync_completed` (som bærer resultatet) er drift og slettes etter
 * sju dager; denne hendelsen står, så sporet viser hvem og når. Logges her i rutene, før synkroniseringen kjører, så den står også
 * når synkroniseringen feiler. Den automatiske synkroniseringen (`EntraUserSyncMonitor`) går ikke gjennom rutene og logger den ikke.
 * Bare tall og typen: ingen navn eller e-postadresser (#806, #1114).
 */
function recordSyncStartedByAdmin(actorId: string, kind: "delta" | "entra", userCount?: number) {
  return recordAuditEvent({
    entityType: auditEntityTypes.orgSync,
    entityId: `manual_${kind}`,
    action: auditActions.orgSync.startedByAdmin,
    actorId,
    metadata: { kind, ...(userCount === undefined ? {} : { userCount }) },
  });
}

const orgSyncRouter = Router();

const orgSyncDeltaSchema = z.object({
  source: z.string().trim().min(1),
  users: z.array(
    z.object({
      externalId: z.string().trim().min(1),
      email: z.string().trim().email(),
      name: z.string().trim().min(1),
      department: z.string().trim().optional().nullable(),
      manager: z.string().trim().optional().nullable(),
      activeStatus: z.boolean().optional(),
    }),
  ),
});

orgSyncRouter.post("/delta", async (request, response, next) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }

  const parsed = orgSyncDeltaSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }

  try {
    await recordSyncStartedByAdmin(actorId, "delta", parsed.data.users.length);
    const result = await applyOrgDeltaSync({
      source: parsed.data.source,
      users: parsed.data.users,
      actorId,
    });
    response.json({ run: result });
  } catch (error) {
    next(error);
  }
});

// #690: import the configured Entra group's members (Graph-backed) as platform users.
orgSyncRouter.post("/entra", async (request, response, next) => {
  const actorId = request.context?.userId;
  if (!actorId) {
    response.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    await recordSyncStartedByAdmin(actorId, "entra");
    const result = await syncEntraUsersFromGroup(actorId);
    response.json(result);
  } catch (error) {
    if (error instanceof AppError) {
      respondWithAppError(response, error);
      return;
    }
    next(error);
  }
});

export { orgSyncRouter };
