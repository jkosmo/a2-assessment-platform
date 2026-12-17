// #787 slice 2: the ownership guard. Generalizes the old single-owner assertModuleOwnership to the
// multi-owner ContentOwner set, across Course/CourseSection/Class/Module. Read-only here — nothing
// calls it yet; slice 4 wires it onto the write/delete paths. The decision is a pure function so the
// access matrix is unit-testable without a database.

import type { AppRole as AppRoleType, ContentOwnerType } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { hasAnyRole, ADMIN_ONLY } from "../../auth/roleSets.js";
import { runInTransaction, type DbTransactionClient } from "../../db/transaction.js";
import { ForbiddenError, NotFoundError } from "../../errors/AppError.js";
import { recordAuditEvent } from "../../services/auditService.js";
import { auditActions, auditEntityTypes } from "../../observability/auditEvents.js";

export type OwnershipDecision = "allow" | "unowned" | "not_owner";

/**
 * Pure ownership decision. ADMINISTRATOR always allowed (universal access). Otherwise the actor must be
 * one of the object's owners. An object with no owners is `unowned` → admin-only until an owner is
 * assigned (the deliberate "no frozen limbo" for backfilled Course/Section that had no createdById).
 */
export function decideOwnershipAccess(input: {
  isAdmin: boolean;
  ownerUserIds: string[];
  actorUserId: string;
}): OwnershipDecision {
  if (input.isAdmin) return "allow";
  if (input.ownerUserIds.length === 0) return "unowned";
  return input.ownerUserIds.includes(input.actorUserId) ? "allow" : "not_owner";
}

export function listContentOwnerUserIds(
  contentType: ContentOwnerType,
  contentId: string,
  // #1140 etappe 4b: transaksjonen når kalleren holder innholdslåsen (kursimporten gir klonene kursets eiere).
  reader: Pick<DbTransactionClient, "contentOwner"> | typeof prisma = prisma,
): Promise<string[]> {
  return reader.contentOwner
    .findMany({ where: { contentType, contentId }, select: { userId: true } })
    .then((rows) => rows.map((row) => row.userId));
}

/**
 * #787 slice 5 (list UX): batch version of the ownership decision for list views. Returns the subset of
 * `contentIds` the actor may manage (edit / publish / archive / delete) — exactly the ids where
 * assertContentOwnership would NOT throw. Same rule as decideOwnershipAccess: an ADMINISTRATOR manages
 * all; a non-admin manages only the ids they own (unowned → not manageable). Lets a list endpoint annotate
 * each row with `canManage`, so the UI can hide the action buttons the server would otherwise 403 on save.
 *
 * #934: `reader` er transaksjonen når kalleren holder innholdslåsen. Et oppslag utenfor den trenger en egen tilkobling,
 * og den får det ikke hvis resten står i kø bak låsen (QA-porten 2.131.0, runde 3).
 */
export async function listManageableContentIds(input: {
  contentType: ContentOwnerType;
  contentIds: string[];
  actorUserId: string;
  roles: string[];
  reader?: DbTransactionClient | typeof prisma;
}): Promise<Set<string>> {
  if (hasAnyRole(input.roles, ADMIN_ONLY)) return new Set(input.contentIds);
  if (input.contentIds.length === 0 || !input.actorUserId) return new Set();
  const rows = await (input.reader ?? prisma).contentOwner.findMany({
    where: { contentType: input.contentType, contentId: { in: input.contentIds }, userId: input.actorUserId },
    select: { contentId: true },
  });
  return new Set(rows.map((r) => r.contentId));
}

/**
 * Throws ForbiddenError unless the actor may modify the given content object (admin, or an owner).
 * Gates AUTHORING only — participant read/visibility is governed elsewhere (enrollmentPolicy, #785/#786).
 */
export async function assertContentOwnership(input: {
  contentType: ContentOwnerType;
  contentId: string;
  actorUserId: string;
  // Only checked for "ADMINISTRATOR"; typed as string[] so both AppRole[] callers and the string[]
  // module-guard delegate pass without a cast.
  roles: string[];
}): Promise<void> {
  const isAdmin = hasAnyRole(input.roles, ADMIN_ONLY);
  // Admin short-circuits before any DB read.
  const ownerUserIds = isAdmin ? [] : await listContentOwnerUserIds(input.contentType, input.contentId);
  const decision = decideOwnershipAccess({ isAdmin, ownerUserIds, actorUserId: input.actorUserId });
  if (decision === "allow") return;
  if (decision === "unowned") {
    // ⚠️ #1030: MELDINGEN MÅ VÆRE NØYTRAL, fordi denne grenen ikke kan skille to tilstander.
    //
    // Vakta kjører som middleware, altså FØR handleren rekker å slå opp om innholdet finnes.
    // `listContentOwnerUserIds` gir tom liste både for innhold som finnes uten eier OG for
    // innhold som ikke finnes. En ikke-admin som ba om et slettet kurs fikk derfor beskjed om å
    // be en administrator legge hen til som eier av noe som ikke er der.
    //
    // ⚠️ REKKEFØLGEN ER IKKE ENDRET, MED VILJE. Å sjekke eksistens først ville gitt en presis
    // melding, men også gratis rekognosering: hvem som helst kunne kartlagt hvilke ID-er som
    // finnes ved å skille 403 fra 404. Det er nettopp den kartleggingen #943 stengte.
    //
    // Meldingen dekker derfor begge tilstander sannferdig, og beholder det brukeren kan gjøre:
    // finnes innholdet, er svaret at en administrator må sette en eier.
    throw new ForbiddenError(
      "You do not have access to this content, or it does not exist.",
      "content_unowned",
    );
  }
  // ⚠️ #1029: «modify» var feil etter #943. Da ble LESING av kursdetalj og klassemedlemmer
  // eierskapsvaktet også, så den som avvises her har ofte bare forsøkt å se på noe. En setning
  // som sier «du kan ikke endre» sender hen for å lete etter en redigeringsknapp som ikke er
  // problemet.
  //
  // Dette er fallbacken en API-konsument uten oversettelsestabell får; brukeren ser den
  // kodebaserte teksten (`errors.api.content_ownership`), som er endret på samme måte.
  throw new ForbiddenError("Only an owner or an administrator has access to this item.", "content_ownership");
}

// --- #787 slice 3: owner-set management (used by the owners API). Managing owners is itself an
// owner-or-admin action (the route calls assertContentOwnership first). ---

export interface ContentOwnerView {
  userId: string;
  name: string;
  email: string;
  addedAt: string;
}

export async function listContentOwners(
  contentType: ContentOwnerType,
  contentId: string,
): Promise<ContentOwnerView[]> {
  const rows = await prisma.contentOwner.findMany({
    where: { contentType, contentId },
    select: { userId: true, addedAt: true, user: { select: { name: true, email: true } } },
    orderBy: { addedAt: "asc" },
  });
  return rows.map((r) => ({ userId: r.userId, name: r.user.name, email: r.user.email, addedAt: r.addedAt.toISOString() }));
}

// Idempotent: adding an existing owner is a no-op (unique constraint). Audited.
// #796: accepts an optional external transaction client so a content import can create the owner row as
// part of the same atomic graph build. When omitted it opens its own transaction (unchanged behaviour).
export async function addContentOwner(
  input: {
    contentType: ContentOwnerType;
    contentId: string;
    ownerUserId: string;
    actorUserId: string;
  },
  tx?: DbTransactionClient,
): Promise<void> {
  const reader = tx ?? prisma;
  const user = await reader.user.findUnique({ where: { id: input.ownerUserId }, select: { id: true } });
  if (!user) {
    throw new NotFoundError("User", "user_not_found", "That user does not exist.");
  }
  const existing = await reader.contentOwner.findUnique({
    where: {
      contentType_contentId_userId: {
        contentType: input.contentType,
        contentId: input.contentId,
        userId: input.ownerUserId,
      },
    },
    select: { id: true },
  });
  if (existing) return; // already an owner
  const run = async (client: DbTransactionClient) => {
    const owner = await client.contentOwner.create({
      data: {
        contentType: input.contentType,
        contentId: input.contentId,
        userId: input.ownerUserId,
        addedById: input.actorUserId,
      },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.contentOwner,
        entityId: owner.id,
        action: auditActions.contentOwner.added,
        actorId: input.actorUserId,
        metadata: { contentType: input.contentType, contentId: input.contentId, ownerUserId: input.ownerUserId },
      },
      client,
    );
  };
  await (tx ? run(tx) : runInTransaction(run));
}

/**
 * #1152: eierradene til innhold som slettes. `ContentOwner` peker på innholdet uten fremmednøkkel (fire typer i én tabell), så
 * databasen rydder dem ikke; før ble de liggende etter hver sletting av kurs, modul og seksjon. Kalles i slettingens egen
 * transaksjon, etter at innholdet er slettet, så radene forsvinner sammen med det eller ikke i det hele tatt. Ingen egen hendelse i
 * revisjonsloggen: slettingen av innholdet er hendelsen. Vakt: test/unit/content-owner-cleanup-1152-guard.test.js.
 */
export async function deleteContentOwnersOf(
  tx: Pick<DbTransactionClient, "contentOwner">,
  contentType: ContentOwnerType,
  contentIds: readonly string[],
): Promise<number> {
  if (contentIds.length === 0) return 0;
  const { count } = await tx.contentOwner.deleteMany({ where: { contentType, contentId: { in: [...contentIds] } } });
  return count;
}

// Last-owner protection: a non-admin cannot remove the final owner (would orphan the content). An
// administrator may (it becomes unowned → admin-managed until reassigned). Audited.
export async function removeContentOwner(input: {
  contentType: ContentOwnerType;
  contentId: string;
  ownerUserId: string;
  actorUserId: string;
  isAdmin: boolean;
}): Promise<void> {
  const ownerIds = await listContentOwnerUserIds(input.contentType, input.contentId);
  if (!ownerIds.includes(input.ownerUserId)) {
    throw new NotFoundError("ContentOwner", "owner_not_found", "That user is not an owner of this content.");
  }
  if (ownerIds.length === 1 && !input.isAdmin) {
    throw new ForbiddenError(
      "You cannot remove the last owner. Add another owner first, or ask an administrator.",
      "last_owner",
    );
  }
  await runInTransaction(async (tx) => {
    await tx.contentOwner.deleteMany({
      where: { contentType: input.contentType, contentId: input.contentId, userId: input.ownerUserId },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.contentOwner,
        entityId: `${input.contentType}:${input.contentId}:${input.ownerUserId}`,
        action: auditActions.contentOwner.removed,
        actorId: input.actorUserId,
        metadata: { contentType: input.contentType, contentId: input.contentId, ownerUserId: input.ownerUserId },
      },
      tx,
    );
  });
}
