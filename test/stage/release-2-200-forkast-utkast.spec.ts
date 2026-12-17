import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.200.0 mot UTRULLET stage (#1179): «Forkast utkast» for moduler og seksjoner.
//   - modul: publisert, et utkast med nytt navn, forkast; deltakeren ser det samme hele veien, og arbeidstittelen er den publiserte;
//   - seksjon: det samme; neste lagring får et nytt nummer;
//   - en gammel fane (det forkastede nummeret) får 409.
// Deltakeren er tjenestekontoen med `x-stage-test-role: PARTICIPANT`. Det testen skriver: én modul, én seksjon og ett kurs, merket
// «Stage-test 2.200.0 …», som avpubliseres og arkiveres. ⚠️ Tokenet leses fra `.stage-service-auth.json` og logges ALDRI.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.200.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
};

async function api(metode: string, sti: string, body?: unknown, ekstra: Record<string, string> = {}): Promise<{ status: number; json: any; tekst: string }> {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { ...hoder(), "x-locale": "nb", ...ekstra, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst };
}
const somDeltaker = { "x-stage-test-role": "PARTICIPANT" };

const stempel = Date.now();
const L = (nb: string) => ({ "en-GB": `${nb} EN`, nb, nn: `${nb} NN` });
const modulNavn = `Stage-test 2.200.0 modul ${stempel}`;
const seksjonNavn = `Stage-test 2.200.0 seksjon ${stempel}`;
const tilstand: { moduleId?: string; sectionId?: string; kursId?: string } = {};

test.afterAll(async () => {
  if (tilstand.kursId) {
    await api("POST", `/api/admin/content/courses/${tilstand.kursId}/unpublish`);
    noter("arkiver testkurs", (await arkiverKurs(api, tilstand.kursId)).status);
  }
  if (tilstand.moduleId) noter("arkiver testmodul", (await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/archive`)).status);
  if (tilstand.sectionId) noter("arkiver testseksjon", (await api("POST", `/api/admin/content/sections/${tilstand.sectionId}/archive`)).status);
});

test("versjonen er minst 2.200.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.200.0"));
});

test("modul og seksjon: forkast utkastet; deltakeren ser det samme hele veien; en gammel fane får 409", async () => {
  test.setTimeout(240_000);
  // Modulen: publisert v1, så et utkast med nytt navn.
  const modul = await api("POST", "/api/admin/content/modules", { title: L(modulNavn), certificationLevel: "basic" });
  expect(modul.status, modul.tekst.slice(0, 300)).toBe(201);
  tilstand.moduleId = modul.json.module.id;
  const sett = { title: L("Sett"), questions: [{ stem: L("Hva er riktig?"), options: [L("Riktig"), L("Galt")], correctAnswer: L("Riktig"), rationale: L("Fordi.") }] };
  const lagre = (body: Record<string, unknown> = {}) => api("POST", `/api/admin/content/modules/${tilstand.moduleId}/versions`, {
    assessmentMode: "MCQ_ONLY", mcqSet: sett, assessmentPolicy: { passRules: { mcqMinPercent: 50 } }, ...body,
  });
  const v1 = await lagre();
  expect(v1.status, v1.tekst.slice(0, 300)).toBe(201);
  expect((await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/module-versions/${v1.json.moduleVersion.id}/publish`, {})).status).toBe(200);

  // Seksjonen: publisert ved oppretting, så et utkast.
  const seksjon = await api("POST", "/api/admin/content/sections", { title: L(seksjonNavn), bodyMarkdown: L("Publisert tekst.") });
  expect(seksjon.status, seksjon.tekst.slice(0, 300)).toBe(201);
  tilstand.sectionId = seksjon.json.section.id;

  const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: L(`Stage-test 2.200.0 kurs ${stempel}`), certificationLevel: "basic" });
  expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
  tilstand.kursId = kurs.json.course.id;
  const items = await api("PUT", `/api/admin/content/courses/${tilstand.kursId}/items`, { items: [{ type: "MODULE", moduleId: tilstand.moduleId }, { type: "SECTION", sectionId: tilstand.sectionId }] });
  expect(items.status, items.tekst.slice(0, 300)).toBe(204);
  expect((await api("POST", `/api/admin/content/courses/${tilstand.kursId}/publish`)).status).toBe(200);

  const sett2 = await lagre({ title: L(`${modulNavn} utkast`) });
  expect(sett2.status).toBe(201);
  const fane = (await api("GET", `/api/admin/content/sections/${tilstand.sectionId}`)).json.section;
  const seksjonUtkast = await api("PUT", `/api/admin/content/sections/${tilstand.sectionId}`, {
    title: L(`${seksjonNavn} utkast`), bodyMarkdown: L("Utkast."), expectedVersionNo: fane.versionNo, expectedTitle: fane.title,
  });
  expect(seksjonUtkast.status, seksjonUtkast.tekst.slice(0, 300)).toBe(200);

  const deltakerFør = (await api("GET", `/api/courses/${tilstand.kursId}`, undefined, somDeltaker)).json.course?.items?.map((i: { title: string }) => i.title);
  noter("deltakeren før", deltakerFør);

  // Forkast modulens utkast med det lista så.
  const rad = (await api("GET", "/api/admin/content/modules/library")).json.modules.find((m: { id: string }) => m.id === tilstand.moduleId);
  noter("modulraden", { discardable: rad?.discardable, latestVersionNo: rad?.latestVersionNo });
  expect(rad?.discardable).toEqual({ keepsVersionNo: 1 });
  const forkastModul = await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/discard-draft`, { expectedVersionNo: rad.latestVersionNo, expectedTitle: rad.storedTitle });
  noter("modulen forkastet", { status: forkastModul.status, body: forkastModul.json });
  expect(forkastModul.status, forkastModul.tekst.slice(0, 300)).toBe(200);
  const gammelFane = await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/discard-draft`, { expectedVersionNo: rad.latestVersionNo, expectedTitle: rad.storedTitle });
  noter("gammel fane", gammelFane.status);
  expect(gammelFane.status).toBe(409);
  const radEtter = (await api("GET", "/api/admin/content/modules/library")).json.modules.find((m: { id: string }) => m.id === tilstand.moduleId);
  expect(JSON.parse(radEtter.storedTitle).nb).toBe(modulNavn);
  expect(radEtter.discardable).toBeNull();

  // Forkast seksjonens utkast.
  const seksjonFane = (await api("GET", `/api/admin/content/sections/${tilstand.sectionId}`)).json.section;
  expect(seksjonFane.discardable).toEqual({ keepsVersionNo: 1 });
  const forkastSeksjon = await api("POST", `/api/admin/content/sections/${tilstand.sectionId}/discard-draft`, { expectedVersionNo: seksjonFane.versionNo, expectedTitle: seksjonFane.title });
  noter("seksjonen forkastet", { status: forkastSeksjon.status, discardable: forkastSeksjon.json.section?.discardable });
  expect(forkastSeksjon.status, forkastSeksjon.tekst.slice(0, 300)).toBe(200);
  expect(JSON.parse(forkastSeksjon.json.section.title).nb).toBe(seksjonNavn);

  const deltakerEtter = (await api("GET", `/api/courses/${tilstand.kursId}`, undefined, somDeltaker)).json.course?.items?.map((i: { title: string }) => i.title);
  noter("deltakeren etter", deltakerEtter);
  expect(deltakerEtter).toEqual(deltakerFør);

  // Neste lagring av seksjonen får et nytt nummer (ikke det forkastede).
  const etter = (await api("GET", `/api/admin/content/sections/${tilstand.sectionId}`)).json.section;
  const nyLagring = await api("PUT", `/api/admin/content/sections/${tilstand.sectionId}`, {
    title: L(`${seksjonNavn} ny`), bodyMarkdown: L("Ny."), expectedVersionNo: etter.versionNo, expectedTitle: etter.title,
  });
  noter("ny lagring", { status: nyLagring.status, versionNo: nyLagring.json.section?.versionNo });
  expect(nyLagring.json.section?.versionNo).toBe(3);
});
