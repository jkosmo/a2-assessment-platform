import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/prisma.js";

// #1204, utrulling 2 (2.228.0): tabellen `ModuleMajorNotice` er fjernet, og en hendelse `module_major_notice` som måtte ligge i køen,
// merkes som levert av migreringen, siden koden ikke lenger kjenner typen. Migreringen kan kjøres på nytt, så testen kjører den på nytt.

const MIGRATION = "20261226130000_module_major_notice_drop_1204";
const RUN = `drop1204-${Date.now()}-${Math.round(Math.random() * 1e6)}`;

afterAll(async () => {
  await prisma.$disconnect();
});

/** Setningene i migreringen, slik `prisma migrate` kjører dem (kommentarene ute). */
function statements() {
  return readFileSync(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
}

describe("#1204 utrulling 2 — tabellen er borte", () => {
  it("databasen har ikke `ModuleMajorNotice`; KONTROLL: søstertabellen `CourseVersionNotice` står", async () => {
    const rows = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name IN ('ModuleMajorNotice', 'CourseVersionNotice')
    `;
    expect(rows.map((row) => row.table_name)).toEqual(["CourseVersionNotice"]);
  });

  it("migreringen merker en ventende `module_major_notice` som levert, og rører ingen andre hendelser", async () => {
    const lagetFor = new Date("2026-12-20T10:00:00.000Z");
    // Langt fram i tid, så ingen annen test henter hendelsene fra køen.
    const availableAt = new Date(Date.now() + 24 * 60 * 60_000);
    const lag = (navn: string, data: { type: string; status: string; lastError?: string; lockedBy?: string; deliveredAt?: Date }) =>
      prisma.outboxEvent.create({ data: { id: `${RUN}-${navn}`, payloadJson: "{}", availableAt, ...data } });
    await lag("venter", { type: "module_major_notice", status: "pending", lastError: "forrige forsøk", lockedBy: "gammel-worker" });
    await lag("levert", { type: "module_major_notice", status: "delivered", deliveredAt: lagetFor });
    await lag("feilet", { type: "module_major_notice", status: "failed", lastError: "avvist" });
    await lag("annen", { type: "course_major_version_notification", status: "pending" });

    const foer = Date.now();
    const setninger = statements();
    expect(setninger).toHaveLength(2);
    for (const setning of setninger) await prisma.$executeRawUnsafe(setning);

    const rader = await prisma.outboxEvent.findMany({ where: { id: { startsWith: RUN } } });
    const rad = (navn: string) => rader.find((r) => r.id === `${RUN}-${navn}`)!;
    expect(rad("venter")).toMatchObject({ status: "delivered", lastError: null, lockedBy: null, lockedAt: null });
    // UTC, som resten av kolonnen: et klokkeslett i databasens tidssone ville vært timer unna.
    expect(Math.abs(rad("venter").deliveredAt!.getTime() - foer)).toBeLessThan(5 * 60_000);
    expect(rad("levert")).toMatchObject({ status: "delivered", deliveredAt: lagetFor });
    expect(rad("feilet")).toMatchObject({ status: "failed", lastError: "avvist" });
    expect(rad("annen")).toMatchObject({ status: "pending", deliveredAt: null });
    await prisma.outboxEvent.deleteMany({ where: { id: { startsWith: RUN } } });
  });
});
