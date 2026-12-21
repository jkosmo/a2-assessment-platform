import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import { withRevision } from "./support/courseRevision.js";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sendCourseUpdate } from "../skills/a2-authoring-api/scripts/send-course-update.mjs";

// #1140 etappe 4c (doc/design/PLAN_1140_E4.md, punkt 4): agent-tokenet får sende en kursfil til «Oppdater dette kurset»
// (`POST /api/admin/content/courses/import` med `updateExisting` og `targetId`), og bare det. På et publisert kurs havner alt i
// kursets utkast (4b), så et token når aldri det deltakerne ser. Alt annet på ruta (nytt kurs fra fil, `replaceExisting`, uten
// `targetId`) er 403, og eksporten er fortsatt utenfor. Revisjonsradene bærer tokenets id.

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const T = (text: string) => ({ "en-GB": text, nb: text, nn: text });
type Headers = Record<string, string>;
function author(name: string): Headers {
  return { "x-user-id": `e4c-${name}-${RUN}`, "x-user-email": `e4c.${name}.${RUN}@x.test`, "x-user-name": name, "x-user-roles": "SUBJECT_MATTER_OWNER", "x-locale": "nb" };
}
let seq = 0;
const tag = (name: string) => `1140e4c ${name} ${RUN}-${seq++}`;
const C = "/api/admin/content/courses";
const show = (body: unknown) => JSON.stringify(body).slice(0, 500);

beforeEach(async () => {
  for (const ip of ["::ffff:127.0.0.1", "127.0.0.1", "::1"]) preBodyApiLimiter.resetKey(ip);
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function newVersion(headers: Headers, moduleId: string) {
  const set = await request(app).post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`).set(headers).send({
    title: T("Sett"),
    questions: [{ stem: T("Hva er riktig?"), options: [T("Riktig"), T("Galt")], correctAnswer: T("Riktig"), rationale: T("Fordi.") }],
  });
  expect(set.status, show(set.body)).toBe(201);
  const version = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions`).set(headers).send({
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: set.body.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(version.status, show(version.body)).toBe(201);
  return version.body.moduleVersion.id as string;
}

async function publishedModule(headers: Headers) {
  const created = await request(app).post("/api/admin/content/modules").set(headers).send({ title: T(tag("modul")), certificationLevel: "basic" });
  expect(created.status, show(created.body)).toBe(201);
  const moduleId = created.body.module.id as string;
  const v1 = await newVersion(headers, moduleId);
  const published = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${v1}/publish`).set(headers).send({});
  expect(published.status, show(published.body)).toBe(200);
  return { moduleId, v1 };
}

/** Et kurs med én modul, laget og eid av `headers`. Publisert når `publish` er sann. */
async function courseWith(headers: Headers, moduleId: string, publish: boolean) {
  const created = await request(app).post(C).set(headers).send({ title: T(tag("kurs")), certificationLevel: "basic", sortOrder: 2, enrollmentPolicy: "OPEN" });
  expect(created.status, show(created.body)).toBe(201);
  const courseId = created.body.course.id as string;
  const set = await request(app).put(`${C}/${courseId}/items`).set(headers).send(await withRevision(courseId, { items: [{ type: "MODULE", moduleId }], version: "minor" }));
  expect(set.status, show(set.body)).toBe(204);
  if (publish) {
    const published = await request(app).post(`${C}/${courseId}/publish`).set(headers);
    expect(published.status, show(published.body)).toBe(200);
  }
  return courseId;
}

async function exportOf(headers: Headers, courseId: string) {
  const response = await request(app).get(`${C}/${courseId}/export-package`).set(headers);
  expect(response.status, show(response.body)).toBe(200);
  return response.body.envelope as any;
}

/** Et agent-token utstedt av `headers`; kallene med det gjøres som den brukeren. */
async function tokenFor(headers: Headers) {
  const response = await request(app).post("/api/admin/content/agent-authoring/tokens").set(headers).send({ label: "e4c" });
  expect(response.status, show(response.body)).toBe(201);
  return { id: response.body.id as string, bearer: { authorization: `Bearer ${response.body.token as string}` } };
}

const setStem = (envelope: any, moduleId: string, stem: string) => {
  envelope.course.course.items.find((item: any) => item.origin?.moduleId === moduleId).module.activeVersion.mcqSet.questions[0].stem = T(stem);
};
const courseState = (courseId: string) =>
  prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { publishedAt: true, contentRevision: true, versionMajor: true, versionMinor: true, title: true } });
const activeVersionOf = async (moduleId: string) => (await prisma.module.findUniqueOrThrow({ where: { id: moduleId }, select: { activeVersionId: true } })).activeVersionId;
const auditMeta = async (entityId: string, action: string) => {
  const rows = await prisma.auditEvent.findMany({ where: { entityId, action }, orderBy: { chainSeq: "desc" }, select: { metadataJson: true } });
  return rows.map((row) => JSON.parse(row.metadataJson) as Record<string, unknown>);
};

describe("#1140 etappe 4c: agent-tokenet oppdaterer et kurs med en kursfil", () => {
  it("publisert kurs: fila havner i kursets utkast, ingenting publiseres, og revisjonsradene bærer tokenets id", async () => {
    const owner = author("utkast");
    const m = await publishedModule(owner);
    const courseId = await courseWith(owner, m.moduleId, true);
    const before = await courseState(courseId);
    const file = await exportOf(owner, courseId);
    setStem(file, m.moduleId, "Endret av agenten");
    file.course.course.title = T("Navnet agenten ga");
    const token = await tokenFor(owner);

    const response = await request(app).post(`${C}/import`).set(token.bearer)
      .send({ payload: file, mode: "updateExisting", targetId: courseId, agentRunId: "run-e4c-1", clientRef: "kurs-1" });
    expect(response.status, show(response.body)).toBe(201);
    expect(response.body.draft).toMatchObject({ id: expect.any(String), revision: expect.any(Number) });
    expect(response.body.summary.updatedModules).toBe(1);
    expect(response.body.clientRef).toBe("kurs-1");

    // Det deltakerne ser, er urørt: kurset har samme navn, teller og versjon, og modulen samme publiserte versjon.
    expect(await courseState(courseId)).toEqual(before);
    expect(await activeVersionOf(m.moduleId)).toBe(m.v1);
    expect(await prisma.moduleVersion.count({ where: { moduleId: m.moduleId } })).toBe(2);
    const draft = await prisma.courseDraft.findUniqueOrThrow({ where: { courseId }, select: { id: true, source: true } });
    expect(draft).toEqual({ id: response.body.draft.id, source: "import" });

    // Sporet: hvem (brukeren som utstedte tokenet), og at det var et token og hvilket.
    const trace = { agentTokenId: token.id, agentRunId: "run-e4c-1", clientRef: "kurs-1" };
    expect((await auditMeta(courseId, "course_imported"))[0]).toMatchObject({ mode: "updateExisting", source: "agent_authoring", ...trace });
    expect((await auditMeta(m.moduleId, "module_imported"))[0]).toMatchObject({ mode: "updateExisting", courseId, source: "agent_authoring", ...trace });
    // Lagringen av utkastet: `source` sier hvem som skrev utkastet (importen); tokenet står ved siden av.
    expect((await auditMeta(courseId, "course_draft_saved"))[0]).toMatchObject({ draftId: draft.id, source: "import", ...trace });
    const user = await prisma.user.findUniqueOrThrow({ where: { externalId: owner["x-user-id"] }, select: { id: true } });
    const imported = await prisma.auditEvent.findFirstOrThrow({ where: { entityId: courseId, action: "course_imported" }, select: { actorId: true } });
    expect(imported.actorId).toBe(user.id);
  });

  it("kontroll: samme import uten token gir ingen `agentTokenId` i sporet", async () => {
    const owner = author("kontroll");
    const m = await publishedModule(owner);
    const courseId = await courseWith(owner, m.moduleId, true);
    const file = await exportOf(owner, courseId);
    setStem(file, m.moduleId, "Endret i portalen");
    const response = await request(app).post(`${C}/import`).set(owner).send({ payload: file, mode: "updateExisting", targetId: courseId });
    expect(response.status, show(response.body)).toBe(201);
    for (const [entityId, action] of [[courseId, "course_imported"], [m.moduleId, "module_imported"], [courseId, "course_draft_saved"]] as const) {
      const meta = (await auditMeta(entityId, action))[0];
      expect(meta, action).toBeDefined();
      expect(meta, action).not.toHaveProperty("agentTokenId");
    }
  });

  it("alt annet enn `updateExisting` med `targetId` er 403 for et token, og ingenting opprettes", async () => {
    const owner = author("modus");
    const m = await publishedModule(owner);
    const courseId = await courseWith(owner, m.moduleId, true);
    const file = await exportOf(owner, courseId);
    const token = await tokenFor(owner);
    const coursesBefore = await prisma.course.count();
    const modulesBefore = await prisma.module.count();

    const attempts = [
      { payload: file },
      { payload: file, mode: "createNew" },
      { payload: file, mode: "createNew", targetId: courseId },
      { payload: file, mode: "replaceExisting", targetId: courseId },
      { payload: file, mode: "updateExisting" },
      // QA-porten: en ugyldig fil gir også 403 for en form tokenet ikke har lov til, ikke 400.
      { payload: {}, mode: "createNew" },
      { payload: {}, mode: "updateExisting", targetId: "" },
    ];
    for (const body of attempts) {
      const response = await request(app).post(`${C}/import`).set(token.bearer).send(body);
      expect(response.status, `${JSON.stringify({ mode: (body as any).mode, targetId: (body as any).targetId })} ${show(response.body)}`).toBe(403);
      expect(response.body.error).toBe("agent_token_scope");
    }
    expect(await prisma.course.count()).toBe(coursesBefore);
    expect(await prisma.module.count()).toBe(modulesBefore);
    expect(await prisma.courseDraft.findUnique({ where: { courseId } })).toBeNull();

    // Kontroll: uten token er `createNew` fortsatt lov for forfatteren (det er tokenet som stoppes, ikke ruta).
    const asAuthor = await request(app).post(`${C}/import`).set(owner).send({ payload: file, mode: "createNew" });
    expect(asAuthor.status, show(asAuthor.body)).toBe(201);
  });

  it("et kurs tokenets bruker ikke eier: 403, ingenting skrevet", async () => {
    const owner = author("eier");
    const other = author("annen");
    const m = await publishedModule(owner);
    const courseId = await courseWith(owner, m.moduleId, true);
    const file = await exportOf(owner, courseId);
    setStem(file, m.moduleId, "Endret av en annen");
    const token = await tokenFor(other);

    const response = await request(app).post(`${C}/import`).set(token.bearer).send({ payload: file, mode: "updateExisting", targetId: courseId });
    expect(response.status, show(response.body)).toBe(403);
    expect(await prisma.courseDraft.findUnique({ where: { courseId } })).toBeNull();
    expect(await prisma.moduleVersion.count({ where: { moduleId: m.moduleId } })).toBe(1);
  });

  it("eksporten og utkastet er fortsatt utenfor det et token når", async () => {
    const owner = author("lese");
    const m = await publishedModule(owner);
    const courseId = await courseWith(owner, m.moduleId, true);
    const token = await tokenFor(owner);
    for (const call of [
      request(app).get(`${C}/${courseId}/export-package`).set(token.bearer),
      request(app).get(`${C}/${courseId}/draft`).set(token.bearer),
      request(app).post(`${C}/${courseId}/draft/publish`).set(token.bearer).send({}),
    ]) {
      const response = await call;
      expect(response.status).toBe(403);
      expect(response.body.error).toBe("agent_token_scope");
    }
  });

  it("et kurs som IKKE er publisert: skrives rett i kurset, og verken kurset eller modulen publiseres", async () => {
    const owner = author("upublisert");
    const m = await publishedModule(owner);
    const courseId = await courseWith(owner, m.moduleId, false);
    const file = await exportOf(owner, courseId);
    setStem(file, m.moduleId, "Endret av agenten");
    // Fila ber om publisering (kilden «var publisert»): en oppdatering skal likevel aldri publisere.
    file.course.course.audit = { ...(file.course.course.audit ?? {}), publishedAt: new Date().toISOString() };
    const token = await tokenFor(owner);

    const response = await request(app).post(`${C}/import`).set(token.bearer).send({ payload: file, mode: "updateExisting", targetId: courseId, agentRunId: "run-e4c-2" });
    expect(response.status, show(response.body)).toBe(201);
    expect(response.body.draft).toBeUndefined();
    expect((await courseState(courseId)).publishedAt).toBeNull();
    expect(await activeVersionOf(m.moduleId)).toBe(m.v1);
    expect(await prisma.moduleVersion.count({ where: { moduleId: m.moduleId } })).toBe(2);
    expect((await auditMeta(courseId, "course_imported"))[0]).toMatchObject({ agentTokenId: token.id, agentRunId: "run-e4c-2", source: "agent_authoring" });
  });

  it("upublisert kurs, fil uten nivå: nivået står (kjent mangel fra 2.214.0); en fil med nivå setter det", async () => {
    const owner = author("nivaa");
    const m = await publishedModule(owner);
    const courseId = await courseWith(owner, m.moduleId, false);
    const levelOf = async () => (await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { certificationLevel: true } })).certificationLevel;
    const before = await levelOf();
    expect(before).toBeTruthy();

    const without = await exportOf(owner, courseId);
    delete without.course.course.certificationLevel;
    const first = await request(app).post(`${C}/import`).set(owner).send({ payload: without, mode: "updateExisting", targetId: courseId });
    expect(first.status, show(first.body)).toBe(201);
    expect(await levelOf()).toBe(before);

    // Kontroll: en fil MED nivå endrer det.
    const withLevel = await exportOf(owner, courseId);
    withLevel.course.course.certificationLevel = T("advanced");
    const second = await request(app).post(`${C}/import`).set(owner).send({ payload: withLevel, mode: "updateExisting", targetId: courseId });
    expect(second.status, show(second.body)).toBe(201);
    expect(await levelOf()).not.toBe(before);
    expect(String(await levelOf())).toContain("advanced");
  });

  it("en fil fra et eldre skill (uten kursets teller) avvises også for et token: 409 import_skill_outdated", async () => {
    const owner = author("gammel");
    const m = await publishedModule(owner);
    const courseId = await courseWith(owner, m.moduleId, true);
    const file = await exportOf(owner, courseId);
    file.course.course.origin = { courseId };
    file.provenance = { producer: "agent_authoring", tool: "a2-authoring-api", toolVersion: "2.212.0" };
    const token = await tokenFor(owner);

    const response = await request(app).post(`${C}/import`).set(token.bearer).send({ payload: file, mode: "updateExisting", targetId: courseId });
    expect(response.status, show(response.body)).toBe(409);
    expect(response.body.error).toBe("import_skill_outdated");
    expect(await prisma.courseDraft.findUnique({ where: { courseId } })).toBeNull();
    expect(await prisma.moduleVersion.count({ where: { moduleId: m.moduleId } })).toBe(1);
  });
});

// #1140 etappe 4d: skillets skript (`send-course-update.mjs`) sender fila selv, mot den ekte ruta. Det ene kallet det gjør, er
// `updateExisting` med kursets id fra fila; alt annet enn 201 blir enten «gi forfatteren fila» eller en avvisning med årsak.
describe("#1140 etappe 4d: skillet sender kursfila selv", () => {
  let server: Server;
  let baseUrl: string;
  beforeAll(async () => {
    server = await new Promise<Server>((resolve) => {
      const instance = app.listen(0, () => resolve(instance));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  async function adjusted(name: string, publish = true) {
    const owner = author(name);
    const m = await publishedModule(owner);
    const courseId = await courseWith(owner, m.moduleId, publish);
    const file = await exportOf(owner, courseId);
    setStem(file, m.moduleId, "Endret av skillet");
    const token = await tokenFor(owner);
    return { owner, m, courseId, file, token };
  }

  it("publisert kurs: SENT med utkastet, lenke og sum; kurset er urørt; sporet har tokenet og kjøringens id", async () => {
    const { m, courseId, file, token } = await adjusted("skill-sendt");
    const before = await courseState(courseId);
    // Skillets stempel på fila, med kjøringens id: skriptet bruker den samme id-en i kallet.
    file.provenance = { producer: "agent_authoring", tool: "a2-authoring-api", toolVersion: "9.9.9", agentRunId: "aar-skill-1" };

    const result = await sendCourseUpdate({ baseUrl: `${baseUrl}/`, headers: token.bearer, envelope: file });
    expect(result.outcome, show(result)).toBe("sent");
    if (result.outcome !== "sent") return;
    expect(result.runId).toBe("aar-skill-1");
    expect(result.courseId).toBe(courseId);
    expect(result.draft).toMatchObject({ id: expect.any(String), revision: 1 });
    expect(result.summary).toMatchObject({ updatedModules: 1 });
    expect(result.links?.course).toContain(courseId);
    expect(await courseState(courseId)).toEqual(before);
    expect(await activeVersionOf(m.moduleId)).toBe(m.v1);
    expect((await auditMeta(courseId, "course_imported"))[0]).toMatchObject({ agentTokenId: token.id, agentRunId: "aar-skill-1", source: "agent_authoring" });

    // Samme fil en gang til: avvist med årsak og råd, ingenting skrevet dobbelt.
    const again = await sendCourseUpdate({ baseUrl, headers: token.bearer, envelope: file });
    expect(again, show(again)).toMatchObject({ outcome: "refused", status: 409, code: "import_course_changed", advice: expect.stringContaining("fresh export") });
    expect((await prisma.courseDraft.findUniqueOrThrow({ where: { courseId }, select: { revision: true } })).revision).toBe(1);
    expect(await prisma.moduleVersion.count({ where: { moduleId: m.moduleId } })).toBe(2);
  });

  it("upublisert kurs: SENT uten utkast, og ingenting publiseres", async () => {
    const { courseId, file, token } = await adjusted("skill-upublisert", false);
    const result = await sendCourseUpdate({ baseUrl, headers: token.bearer, envelope: file });
    expect(result, show(result)).toMatchObject({ outcome: "sent", draft: null });
    expect((await courseState(courseId)).publishedAt).toBeNull();
  });

  it("gi forfatteren fila: tilbaketrukket token (401), andres kurs (403), eldre plattform (403 agent_token_scope) og ingen forbindelse", async () => {
    const { courseId, file, token } = await adjusted("skill-fil");
    const stranger = await tokenFor(author("skill-fremmed"));
    const notOwner = await sendCourseUpdate({ baseUrl, headers: stranger.bearer, envelope: file });
    expect(notOwner, show(notOwner)).toMatchObject({ outcome: "deliver_file", status: 403, reason: expect.stringContaining("not an owner") });

    const older = await sendCourseUpdate({
      baseUrl, headers: token.bearer, envelope: file,
      fetchImpl: (async () => new Response(JSON.stringify({ error: "agent_token_scope", message: "no" }), { status: 403 })) as typeof fetch,
    });
    expect(older).toMatchObject({ outcome: "deliver_file", status: 403, code: "agent_token_scope", reason: expect.stringContaining("older platform") });

    const offline = await sendCourseUpdate({ baseUrl, headers: token.bearer, envelope: file, fetchImpl: (async () => { throw new Error("getaddrinfo ENOTFOUND"); }) as typeof fetch });
    expect(offline).toMatchObject({ outcome: "deliver_file", reason: expect.stringContaining("could not reach") });

    // QA-porten: brutt forbindelse ETTER at kallet kan ha gått, eller en 5xx, er «vet ikke» — ikke «ingenting er endret».
    const broken = await sendCourseUpdate({ baseUrl, headers: token.bearer, envelope: file, fetchImpl: (async () => { throw new Error("socket hang up"); }) as typeof fetch });
    expect(broken).toMatchObject({ outcome: "unknown" });
    const serverError = await sendCourseUpdate({ baseUrl, headers: token.bearer, envelope: file, fetchImpl: (async () => new Response("oops", { status: 502 })) as typeof fetch });
    expect(serverError).toMatchObject({ outcome: "unknown", status: 502 });

    const revoked = await request(app).post(`/api/admin/content/agent-authoring/tokens/${token.id}/revoke`).set(author("skill-fil"));
    expect(revoked.status, show(revoked.body)).toBe(200);
    const expired = await sendCourseUpdate({ baseUrl, headers: token.bearer, envelope: file });
    expect(expired).toMatchObject({ outcome: "deliver_file", status: 401 });
    expect(await prisma.courseDraft.findUnique({ where: { courseId } })).toBeNull();
  });

  it("kallet er alltid `updateExisting` med kursets id fra fila, og aldri en publish-adresse; en fil uten kurs-id sendes ikke", async () => {
    const { courseId, file, token } = await adjusted("skill-kall");
    const calls: Array<{ url: string; method: string; body: any }> = [];
    const spy = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), method: String(init.method), body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ courseId, draft: { id: "d", revision: 1 } }), { status: 201 });
    }) as unknown as typeof fetch;
    await sendCourseUpdate({ baseUrl: "https://example.invalid", headers: token.bearer, envelope: file, runId: "run-x", fetchImpl: spy });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://example.invalid/api/admin/content/courses/import");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toMatchObject({ mode: "updateExisting", targetId: courseId, agentRunId: "run-x" });
    expect(calls[0].url).not.toContain("publish");

    const fresh = JSON.parse(JSON.stringify(file));
    delete fresh.course.course.origin;
    await expect(sendCourseUpdate({ baseUrl, headers: token.bearer, envelope: fresh, fetchImpl: spy })).rejects.toThrow(/not an update file/);
    expect(calls).toHaveLength(1);
  });
});
