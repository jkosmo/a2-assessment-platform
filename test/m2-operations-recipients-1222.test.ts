import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { findQuestionRecipients } from "../src/modules/discussion/discussionNotificationService.js";
import { findOperationsRecipients, OPERATIONS_EMAILS_KEY } from "../src/modules/platformConfig/operationsRecipients.js";

// #1222: i prod er ingen administrator lagret i databasen. Mottakerne av driftsvarsler settes derfor i plattforminnstillingene, og begge
// varslene (stoppede vurderinger, spørsmål i kurs uten eier) bruker dem. Uten adresser gjelder de lagrede administratorene, som før.

const prefix = `ops-1222-${Date.now()}`;
const mail = (navn: string) => `${prefix}-${navn}@example.com`;
const admin = { "x-user-id": `${prefix}-admin`, "x-user-email": mail("admin"), "x-user-name": "Admin", "x-user-roles": "ADMINISTRATOR" };
const smo = { ...admin, "x-user-id": `${prefix}-smo`, "x-user-email": mail("smo"), "x-user-roles": "SUBJECT_MATTER_OWNER" };

let courseId = "";
let lagretAdminId = "";
let tokenAdminId = "";
let foer: { key: string; value: string; updatedBy: string | null } | null = null;

const lagre = (operationsEmails: unknown) => request(app).put("/api/admin/platform").set(admin).send({ operationsEmails });
const hent = async () => (await request(app).get("/api/admin/platform").set(admin)).body;
const adresser = (liste: Array<{ email: string }>) => liste.map((r) => r.email.toLowerCase()).sort();

describe("#1222 — mottakere av driftsvarsler", () => {
  beforeAll(async () => {
    foer = await prisma.platformConfig.findUnique({ where: { key: OPERATIONS_EMAILS_KEY }, select: { key: true, value: true, updatedBy: true } });
    lagretAdminId = (await prisma.user.create({ data: {
      externalId: `${prefix}-lagret`, name: "Lagret", email: mail("lagret"),
      roleAssignments: { create: { appRole: "ADMINISTRATOR", validFrom: new Date("2020-01-01") } },
    } })).id;
    // Som i prod: administrator bare i tokenet, ingen lagret rolle. Stor bokstav i den lagrede adressen, som Entra kan gi.
    tokenAdminId = (await prisma.user.create({ data: { externalId: `${prefix}-token`, name: "Token", email: mail("Token"), preferredLocale: "nn" } })).id;
    courseId = (await prisma.course.create({ data: { title: JSON.stringify({ "en-GB": "C", nb: "C", nn: "C" }), publishedAt: new Date() } })).id;
  });

  beforeEach(async () => {
    await prisma.platformConfig.deleteMany({ where: { key: OPERATIONS_EMAILS_KEY } });
  });

  afterAll(async () => {
    await prisma.platformConfig.deleteMany({ where: { key: OPERATIONS_EMAILS_KEY } });
    if (foer) await prisma.platformConfig.create({ data: foer });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.user.deleteMany({ where: { externalId: { startsWith: prefix } } });
    await prisma.$disconnect();
  });

  it("uten adresser: de lagrede administratorene, og siden får vite hvor mange", async () => {
    const mottakere = await findOperationsRecipients();
    expect(adresser(mottakere)).toContain(mail("lagret"));
    expect(adresser(mottakere)).not.toContain(mail("token"));
    const body = await hent();
    expect(body.operationsEmails).toEqual([]);
    expect(body.operationsRecipientCount).toBe(mottakere.length);
  });

  it("adressene fra innstillingene gjelder i stedet: den uten lagret rolle og en felles postboks, ikke den lagrede", async () => {
    const svar = await lagre([` ${mail("TOKEN")} `, mail("postboks"), mail("token")]);
    expect(svar.status, JSON.stringify(svar.body)).toBe(200);
    expect(await findOperationsRecipients()).toEqual([
      { id: tokenAdminId, email: mail("Token"), name: "Token", preferredLocale: "nn" },
      { id: null, email: mail("postboks"), name: null, preferredLocale: null },
    ]);
    const body = await hent();
    expect(body.operationsEmails).toEqual([mail("token"), mail("postboks")]);
    expect(body.operationsRecipientCount).toBe(2);
  });

  it("spørsmål i et kurs uten eier går til adressene, men ikke til den som spør", async () => {
    await lagre([mail("token"), mail("postboks")]);
    expect(adresser((await findQuestionRecipients(courseId, lagretAdminId)).recipients)).toEqual([mail("postboks"), mail("token")]);
    expect(adresser((await findQuestionRecipients(courseId, tokenAdminId)).recipients)).toEqual([mail("postboks")]);
  });

  it("en lagring uten feltet lar adressene stå, og en tom liste fjerner dem", async () => {
    await lagre([mail("postboks")]);
    expect((await request(app).put("/api/admin/platform").set(admin).send({ })).status).toBe(200);
    expect((await hent()).operationsEmails).toEqual([mail("postboks")]);
    expect((await lagre([])).status).toBe(200);
    expect((await hent()).operationsEmails).toEqual([]);
    expect(adresser(await findOperationsRecipients())).toContain(mail("lagret"));
  });

  it("en ugyldig adresse avvises, og det som sto der, blir stående", async () => {
    await lagre([mail("postboks")]);
    expect((await lagre([mail("token"), "ikke en adresse"])).status).toBe(400);
    expect((await hent()).operationsEmails).toEqual([mail("postboks")]);
  });

  it("bare administratorer kan endre dem", async () => {
    expect((await request(app).put("/api/admin/platform").set(smo).send({ operationsEmails: [mail("smo")] })).status).toBe(403);
    expect(await prisma.platformConfig.findUnique({ where: { key: OPERATIONS_EMAILS_KEY } })).toBeNull();
  });
});
