import { expect, test } from "@playwright/test";
import { readAuth, stageBaseUrl } from "./stageAuth.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";
import { sendCourseUpdate } from "../../skills/a2-authoring-api/scripts/send-course-update.mjs";

// #1140 etappe 4c (2.215.0) mot stage, med ekte API:
//   - et agent-token (`aat_…`) utstedt av testkontoen sender en kursfil med `updateExisting` til et publisert kurs: fila havner i
//     kursets UTKAST, og kurset (navn, teller, versjon) er som før;
//   - med det samme tokenet er alt annet på ruta 403 `agent_token_scope` (`createNew`, `replaceExisting`, uten `targetId`), og
//     eksporten, utkastet og «Publiser» er fortsatt utenfor;
//   - et tilbaketrukket token gir 401.
// Sporet i revisjonsloggen (`agentTokenId`) dekkes av integrasjonstesten (test/m2-course-import-agent-token-1140-e4c.test.ts).
//
// Det testen skriver på stage: «Stage-test 2215 …»-seksjoner og -kurs og ett agent-token, som ryddes til slutt.
// ⚠️ Tokenene (kontoens og agent-tokenet) skal ALDRI logges eller skrives ut. Feilmeldingene under viser bare svaret fra tjeneren.

const { auth, reason } = readAuth();
const BASE = stageBaseUrl(auth);
const kontoHoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);

const tre = (nb: string) => ({ nb, nn: nb, "en-GB": nb });
const stempel = Date.now();

type Svar = { status: number; json: Record<string, any>; tekst: string };
async function kall(hoder: Record<string, string>, metode: string, sti: string, body?: unknown): Promise<Svar> {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { ...hoder, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const tekst = await svar.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(tekst) as Record<string, any>; } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst };
}
const api = (metode: string, sti: string, body?: unknown) => kall(kontoHoder(), metode, sti, body);

const kursIder: string[] = [];
const seksjonIder: string[] = [];
const tokenIder: string[] = [];

test.afterAll(async () => {
  for (const id of tokenIder) await api("POST", `/api/admin/content/agent-authoring/tokens/${id}/revoke`);
  for (const courseId of kursIder) {
    const draft = await api("GET", `/api/admin/content/courses/${courseId}/draft`);
    if (draft.status === 200) await api("DELETE", `/api/admin/content/courses/${courseId}/draft?draftId=${draft.json.draft.id}&revision=${draft.json.draft.revision}`);
    await api("POST", `/api/admin/content/courses/${courseId}/unpublish`);
    await arkiverKurs(api, courseId);
    const slettet = await api("DELETE", `/api/admin/content/courses/${courseId}`);
    if (slettet.status >= 300) console.log(`rydding: kurs ${courseId} ikke slettet (${slettet.status}) — slett manuelt`);
  }
  for (const id of seksjonIder) {
    await api("POST", `/api/admin/content/sections/${id}/archive`);
    const slettet = await api("DELETE", `/api/admin/content/sections/${id}`);
    if (slettet.status >= 300) console.log(`rydding: seksjon ${id} ikke slettet (${slettet.status}) — slett manuelt`);
  }
});

async function seksjon(navn: string) {
  const s = await api("POST", "/api/admin/content/sections", { title: tre(`Stage-test 2215 ${navn} ${stempel}`), bodyMarkdown: tre(`Tekst i ${navn}.`) });
  expect(s.status, s.tekst.slice(0, 300)).toBe(201);
  const id = s.json.section.id as string;
  seksjonIder.push(id);
  expect((await api("POST", `/api/admin/content/sections/${id}/publish`)).status).toBe(200);
  return id;
}

async function publisert(courseId: string) {
  const detalj = await api("GET", `/api/admin/content/courses/${courseId}`);
  expect(detalj.status, detalj.tekst.slice(0, 300)).toBe(200);
  const c = detalj.json.course;
  return { tittel: JSON.stringify(c.title), contentRevision: c.contentRevision, versjon: `${c.versionMajor}.${c.versionMinor}`, publishedAt: c.publishedAt !== null };
}

test.describe("#1140 etappe 4c — agent-tokenet oppdaterer et kurs med en kursfil, mot stage", () => {
  test("tokenet legger fila i kursets utkast og når ingenting annet; tilbaketrukket token gir 401", async () => {
    test.setTimeout(240_000);
    const a = await seksjon("del A");
    const b = await seksjon("del B");
    const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: tre(`Stage-test 2215 kurs ${stempel}`) });
    expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
    const courseId = kurs.json.course.id as string;
    kursIder.push(courseId);
    expect((await api("PUT", `/api/admin/content/courses/${courseId}/items`, { items: [{ type: "SECTION", sectionId: a }, { type: "SECTION", sectionId: b }] })).status).toBe(204);
    expect((await api("POST", `/api/admin/content/courses/${courseId}/publish`)).status).toBe(200);
    const før = await publisert(courseId);

    // Forfatteren eksporterer (tokenet kan ikke), og agenten justerer fila.
    const ut = await api("GET", `/api/admin/content/courses/${courseId}/export-package`);
    expect(ut.status, ut.tekst.slice(0, 300)).toBe(200);
    const fil = JSON.parse(JSON.stringify(ut.json.envelope)) as any;
    const nyttNavn = `Stage-test 2215 navn fra agenten ${stempel}`;
    fil.course.course.title = tre(nyttNavn);
    fil.course.course.items[0].section.bodyMarkdown = tre("Del A, justert av agenten.");

    const utstedt = await api("POST", "/api/admin/content/agent-authoring/tokens", { label: `Stage-test 2215 ${stempel}`, ttlMinutes: 5 });
    expect(utstedt.status, `utstedelse: ${utstedt.status}`).toBe(201);
    tokenIder.push(utstedt.json.id as string);
    const agentHoder = { authorization: `Bearer ${utstedt.json.token as string}` };
    const agent = (metode: string, sti: string, body?: unknown) => kall(agentHoder, metode, sti, body);

    // Alt annet enn `updateExisting` med `targetId` er stengt for tokenet.
    for (const body of [
      { payload: fil },
      { payload: fil, mode: "createNew" },
      { payload: fil, mode: "replaceExisting", targetId: courseId },
      { payload: fil, mode: "updateExisting" },
    ]) {
      const svar = await agent("POST", "/api/admin/content/courses/import", body);
      expect([svar.status, svar.json.error], `${(body as any).mode ?? "uten modus"}: ${svar.tekst.slice(0, 200)}`).toEqual([403, "agent_token_scope"]);
    }
    for (const [metode, sti] of [
      ["GET", `/api/admin/content/courses/${courseId}/export-package`],
      ["GET", `/api/admin/content/courses/${courseId}/draft`],
      ["POST", `/api/admin/content/courses/${courseId}/draft/publish`],
      ["POST", `/api/admin/content/courses/${courseId}/publish`],
    ] as const) {
      const svar = await agent(metode, sti, metode === "POST" ? {} : undefined);
      expect([svar.status, svar.json.error], `${metode} ${sti}`).toEqual([403, "agent_token_scope"]);
    }
    expect((await api("GET", `/api/admin/content/courses/${courseId}/draft`)).status).toBe(404);

    // Den ene veien som er åpen: fila går til utkastet, og kurset er som før.
    // 2.216.0 (4d): sendt med skillets eget skript, slik skillet gjør det.
    await vent();
    const inn = await sendCourseUpdate({ baseUrl: BASE, headers: agentHoder, envelope: fil, runId: `stage-2215-${stempel}` });
    expect(inn.outcome, JSON.stringify({ ...inn }).slice(0, 400)).toBe("sent");
    if (inn.outcome !== "sent") return;
    expect(inn.draft).toMatchObject({ revision: 1 });
    expect(inn.summary).toMatchObject({ updatedSections: 1, clonedIds: [] });
    // Samme fil en gang til: avvist med årsak, ingenting skrevet dobbelt.
    await vent();
    const igjen = await sendCourseUpdate({ baseUrl: BASE, headers: agentHoder, envelope: fil });
    expect(igjen).toMatchObject({ outcome: "refused", code: "import_course_changed" });
    expect(await publisert(courseId)).toEqual(før);
    const utkast = await api("GET", `/api/admin/content/courses/${courseId}/draft`);
    expect(utkast.status, utkast.tekst.slice(0, 300)).toBe(200);
    expect(utkast.json.draft.source).toBe("import");
    expect(JSON.stringify(utkast.json.draft.course.title)).toContain(nyttNavn);

    // Trukket tilbake: tokenet virker ikke lenger.
    expect((await api("POST", `/api/admin/content/agent-authoring/tokens/${utstedt.json.id}/revoke`)).status).toBe(200);
    await vent();
    const etter = await sendCourseUpdate({ baseUrl: BASE, headers: agentHoder, envelope: fil });
    expect(etter).toMatchObject({ outcome: "deliver_file", status: 401 });
  });
});
