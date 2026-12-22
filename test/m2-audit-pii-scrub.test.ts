import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/prisma.js";
import { scrubHistoricalAuditPii } from "../src/services/auditPiiScrub.js";

// #843 (#806 follow-up): historical audit-PII scrub. Verifies a legacy row with an embedded email is cleaned, an auditable
// scrub event is recorded, non-PII rows are untouched, and the pass is idempotent.
//
// #1203: hash-kjeden er fjernet. Skrubbingen forsegler ikke lenger hele tabellen, så testen trenger ikke en tom tabell og
// går i den vanlige integrasjonsrunden. Den måler bare sine egne rader.

const tag = `scrub-${Date.now()}`;

function seedAudit(entityType: string, entityId: string, action: string, metadata: Record<string, unknown>) {
  return prisma.auditEvent.create({
    data: { entityType, entityId, action, metadataJson: JSON.stringify(metadata) },
    select: { id: true },
  });
}

describe("historical audit-PII scrub (#843)", () => {
  afterAll(async () => {
    await prisma.auditEvent.deleteMany({ where: { entityId: { startsWith: tag } } });
    await prisma.$disconnect();
  });

  it("removes email, records a scrub event, leaves other rows alone, and is idempotent", async () => {
    // Two legacy rows carrying person-PII, plus one clean row that must be left untouched.
    const recert = await seedAudit("certification_status", `${tag}-cert`, "recertification_reminder_sent", {
      certificationId: `${tag}-cert`, userId: `${tag}-u`, recipientEmail: "leak@x.test",
    });
    const orgFail = await seedAudit("org_sync", `${tag}-run`, "org_sync_record_failed", {
      source: "entra", externalId: `${tag}-ext`, email: "leak2@x.test", reason: "conflict",
    });
    const clean = await seedAudit("certification_status", `${tag}-clean`, "recertification_reminder_sent", {
      certificationId: `${tag}-clean`, userId: `${tag}-u2`,
    });
    const cleanBefore = await prisma.auditEvent.findUniqueOrThrow({ where: { id: clean.id } });
    const startedAt = new Date();

    const result = await scrubHistoricalAuditPii();
    expect(result.scrubbed).toBeGreaterThanOrEqual(2);

    const recertAfter = await prisma.auditEvent.findUniqueOrThrow({ where: { id: recert.id } });
    expect(recertAfter.metadataJson).not.toContain("recipientEmail");
    expect(recertAfter.metadataJson).not.toContain("leak@x.test");
    expect(recertAfter.metadataJson).toContain("userId");

    const orgAfter = await prisma.auditEvent.findUniqueOrThrow({ where: { id: orgFail.id } });
    expect(orgAfter.metadataJson).not.toContain("leak2@x.test");
    expect(orgAfter.metadataJson).toContain("externalId");

    // #1203: raden uten persondata er helt urørt, hvert felt. (Med kjeden ble alle rader skrevet på nytt.)
    const cleanAfter = await prisma.auditEvent.findUniqueOrThrow({ where: { id: clean.id } });
    expect(cleanAfter).toEqual(cleanBefore);

    // An auditable scrub event was recorded (no PII).
    const scrubEvent = await prisma.auditEvent.findFirst({
      where: { action: "audit_metadata_scrubbed", timestamp: { gte: startedAt } },
      orderBy: { timestamp: "desc" },
    });
    expect(scrubEvent).toBeTruthy();
    const scrubMeta = JSON.parse(scrubEvent!.metadataJson) as { scrubbedCount: number };
    expect(scrubMeta.scrubbedCount).toBeGreaterThanOrEqual(2);
    expect(scrubEvent!.metadataJson).not.toContain("leak");

    // Idempotent: a second pass leaves this test's rows alone. (Andre testfiler kan ha lagt inn nye rader i mellomtiden, så
    // tallet for hele tabellen sier ikke noe; radene våre gjør.)
    await scrubHistoricalAuditPii();
    expect(await prisma.auditEvent.findUniqueOrThrow({ where: { id: recert.id } })).toEqual(recertAfter);
    expect(await prisma.auditEvent.findUniqueOrThrow({ where: { id: orgFail.id } })).toEqual(orgAfter);
  });
});
