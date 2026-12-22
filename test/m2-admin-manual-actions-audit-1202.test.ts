import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { applyOrgDeltaSync } from "../src/modules/orgSync/index.js";
import { OPERATIONAL_ACTION_TYPES, runAuditRetentionScan } from "../src/modules/retention/auditRetentionService.js";

// #1202: oppryddingen sletter fire hendelsestyper etter sju dager, fordi de er ren drift. To av dem var også det eneste sporet
// av at en administrator gjorde noe for hånd: startet en feilet vurdering på nytt (`assessment_job_enqueued`), og startet en
// synkronisering av brukere (`org_sync_completed`). Etter sju dager kunne ingen se hvem som gjorde det.
//
// Nå har de to handlingene hver sin hendelse, som ikke slettes. Gjennom rutene administratoren bruker.

const stamp = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const adminHeaders = {
  "x-user-id": `v1202-admin-${stamp}`,
  "x-user-email": `v1202.admin.${stamp}@company.com`,
  "x-user-name": "Admin 1202",
  "x-user-roles": "ADMINISTRATOR",
};
const L = (text: string) => JSON.stringify({ "en-GB": text, nb: text, nn: text });

afterAll(async () => {
  await prisma.$disconnect();
});

const adminUserId = async () => (await prisma.user.findFirstOrThrow({ where: { externalId: adminHeaders["x-user-id"] }, select: { id: true } })).id;
const eventsBy = (action: string, actorId: string) => prisma.auditEvent.findMany({ where: { action, actorId }, orderBy: { timestamp: "asc" } });

/** En innlevering uten vedtak, slik en feilet vurdering står. */
async function failedSubmission() {
  const user = await prisma.user.create({ data: { externalId: `v1202-deltaker-${stamp}-${Math.random()}`, email: `v1202.deltaker.${stamp}.${Math.round(Math.random() * 1e9)}@company.com`, name: "Deltaker 1202" }, select: { id: true } });
  const published = await prisma.moduleVersion.findFirstOrThrow({ where: { publishedAt: { not: null } }, select: { id: true, moduleId: true } });
  const submission = await prisma.submission.create({
    data: { userId: user.id, moduleId: published.moduleId, moduleVersionId: published.id, deliveryType: "text", submissionStatus: "PROCESSING", submittedAt: new Date() },
    select: { id: true },
  });
  return submission.id;
}

describe("#1202: sporet beholder hvem som startet noe for hånd", () => {
  it("feilet vurdering startet på nytt: sporet viser hvem, hvilken innlevering og når — og driftssporet er som før", async () => {
    const submissionId = await failedSubmission();
    const svar = await request(app).post(`/api/admin/platform/failed-assessments/${submissionId}/retry`).set(adminHeaders);
    expect(svar.status, JSON.stringify(svar.body).slice(0, 300)).toBe(202);
    const actor = await adminUserId();

    const [hendelse, ...flere] = await eventsBy("failed_assessment_retried", actor);
    expect(flere).toHaveLength(0);
    expect(hendelse).toMatchObject({ entityType: "assessment_job", entityId: svar.body.jobId, actorId: actor });
    expect(JSON.parse(hendelse.metadataJson ?? "{}")).toEqual({ submissionId, jobId: svar.body.jobId });
    expect(Date.now() - hendelse.timestamp.getTime()).toBeLessThan(60_000);

    // Driftssporet: jobben ble lagt i kø, logget av køen selv, uten administratoren som aktør. Den gamle doble hendelsen med
    // administratoren som aktør finnes ikke lenger.
    const iKo = await prisma.auditEvent.findMany({ where: { action: "assessment_job_enqueued", entityId: svar.body.jobId } });
    expect(iKo).toHaveLength(1);
    expect(iKo[0].actorId).toBeNull();
  });

  it("synkronisering startet for hånd (fil og Entra): sporet viser hvem, hvilken type og når, uten navn eller e-post", async () => {
    const epost = `v1202.importert.${stamp}@company.com`;
    const fil = await request(app)
      .post("/api/admin/sync/org/delta")
      .set(adminHeaders)
      .send({ source: "v1202-fil", users: [{ externalId: `v1202-importert-${stamp}`, email: epost, name: "Importert Person" }] });
    expect(fil.status, JSON.stringify(fil.body).slice(0, 300)).toBe(200);
    // Entra er ikke satt opp i testene; ruta kan svare med en feil. Hendelsen sier at administratoren STARTET den.
    await request(app).post("/api/admin/sync/org/entra").set(adminHeaders);
    const actor = await adminUserId();

    const hendelser = await eventsBy("org_sync_started_by_admin", actor);
    expect(hendelser.map((h) => [h.entityType, h.entityId, JSON.parse(h.metadataJson ?? "{}")])).toEqual([
      ["org_sync", "manual_delta", { kind: "delta", userCount: 1 }],
      ["org_sync", "manual_entra", { kind: "entra" }],
    ]);
    for (const h of hendelser) {
      expect(h.metadataJson).not.toContain(epost);
      expect(h.metadataJson).not.toContain("Importert Person");
    }
  });

  it("den automatiske synkroniseringen logger ikke hendelsen — kontrollcase: den logger at den ble ferdig", async () => {
    const systemActor = await adminUserId();
    const for_ = await prisma.auditEvent.count({ where: { action: "org_sync_started_by_admin" } });
    // Slik `EntraUserSyncMonitor` gjør det: tjenesten kalles rett, ikke gjennom ruta.
    const run = await applyOrgDeltaSync({ source: "entra_group_sync", users: [], actorId: systemActor });
    expect(await prisma.auditEvent.count({ where: { action: "org_sync_started_by_admin" } })).toBe(for_);
    expect(await prisma.auditEvent.count({ where: { action: "org_sync_completed", entityId: run.runId } })).toBe(1);
  });

  it("oppryddingen lar de to nye hendelsene stå, og sletter fortsatt de to gamle etter sju dager", async () => {
    const gammel = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const tag = `v1202-opprydding-${stamp}`;
    const typer = ["failed_assessment_retried", "org_sync_started_by_admin", "assessment_job_enqueued", "org_sync_completed"];
    await prisma.auditEvent.createMany({
      data: typer.map((action) => ({ entityType: "test", entityId: `${tag}-${action}`, action, timestamp: gammel, payloadHash: "x", metadataJson: "{}" })),
    });

    await runAuditRetentionScan();

    const igjen = await prisma.auditEvent.findMany({ where: { entityId: { startsWith: tag } }, select: { action: true }, orderBy: { action: "asc" } });
    expect(igjen.map((e) => e.action)).toEqual(["failed_assessment_retried", "org_sync_started_by_admin"]);
    // Lista selv: de to nye står ikke i den, og de fire gamle gjør det.
    expect([...OPERATIONAL_ACTION_TYPES].sort()).toEqual(["assessment_job_enqueued", "org_sync_completed", "org_sync_record_failed", "recertification_status_upserted"]);
  });
});
