import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.198.0 mot UTRULLET stage (#1177 skive 3): «Døp om» skriver utkastet, konfliktsjekken, og «bare tittelen endret» blir mindre.
//   - en publisert modul i et åpent kurs; «Døp om» med det lista så: et nytt utkast, og deltakeren ser fortsatt det gamle navnet;
//   - en «Døp om» med den gamle tittelen (en annen fane) gir 409 `module_changed`, og ingenting skrives;
//   - forhåndsvisningen sier `textOnly`, og hoved publiseres som mindre (1.1); deretter ser deltakeren det nye navnet.
// Deltakeren er tjenestekontoen med `x-stage-test-role: PARTICIPANT` (2.154.1). Det testen skriver på stage: én modul og ett kurs,
// merket «Stage-test 2.198.0 …», som avpubliseres og arkiveres. ⚠️ Tokenet leses fra `.stage-service-auth.json` og logges ALDRI.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.198.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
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
const navn = `Stage-test 2.198.0 modul ${stempel}`;
const nyttNavn = `${navn} omdøpt`;
const tilstand: { moduleId?: string; kursId?: string; utkast?: string } = {};

async function rad() {
  const lista = await api("GET", "/api/admin/content/modules/library");
  expect(lista.status, lista.tekst.slice(0, 200)).toBe(200);
  return (lista.json.modules as Array<{ id: string; latestVersionNo: number | null; storedTitle?: string }>).find((m) => m.id === tilstand.moduleId);
}

test.afterAll(async () => {
  if (tilstand.kursId) {
    await api("POST", `/api/admin/content/courses/${tilstand.kursId}/unpublish`);
    noter("arkiver testkurs", (await arkiverKurs(api, tilstand.kursId)).status);
  }
  if (tilstand.moduleId) noter("arkiver testmodul", (await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/archive`)).status);
});

test("versjonen er minst 2.198.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.198.0"));
});

test("«Døp om» på en publisert modul gir et utkast; deltakeren ser det gamle navnet; en gammel fane får 409", async () => {
  test.setTimeout(180_000);
  const modul = await api("POST", "/api/admin/content/modules", { title: L(navn), certificationLevel: "basic" });
  expect(modul.status, modul.tekst.slice(0, 300)).toBe(201);
  tilstand.moduleId = modul.json.module.id;
  const sett = await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/mcq-set-versions`, {
    title: L("Sett"),
    questions: [{ stem: L("Hva er riktig?"), options: [L("Riktig"), L("Galt")], correctAnswer: L("Riktig"), rationale: L("Fordi.") }],
  });
  expect(sett.status, sett.tekst.slice(0, 300)).toBe(201);
  const versjon = await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/module-versions`, {
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: sett.json.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(versjon.status, versjon.tekst.slice(0, 300)).toBe(201);
  expect((await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/module-versions/${versjon.json.moduleVersion.id}/publish`, {})).status).toBe(200);
  const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: L(`Stage-test 2.198.0 kurs ${stempel}`), certificationLevel: "basic" });
  expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
  tilstand.kursId = kurs.json.course.id;
  expect((await api("PUT", `/api/admin/content/courses/${tilstand.kursId}/items`, { items: [{ type: "MODULE", moduleId: tilstand.moduleId }] })).status).toBe(204);
  expect((await api("POST", `/api/admin/content/courses/${tilstand.kursId}/publish`)).status).toBe(200);

  const sett1 = await rad();
  noter("raden før", { latestVersionNo: sett1?.latestVersionNo, harLagretTittel: typeof sett1?.storedTitle === "string" });
  expect(typeof sett1?.storedTitle).toBe("string");

  const døpt = await api("PATCH", `/api/admin/content/modules/${tilstand.moduleId}/title`, {
    title: L(nyttNavn), expectedVersionNo: sett1!.latestVersionNo ?? 0, expectedTitle: sett1!.storedTitle,
  });
  noter("«Døp om»", { status: døpt.status, draft: døpt.json.draft });
  expect(døpt.status, døpt.tekst.slice(0, 300)).toBe(200);
  expect(døpt.json.draft).toBe("created");

  const deltaker = await api("GET", `/api/modules/${tilstand.moduleId}?courseId=${tilstand.kursId}`, undefined, somDeltaker);
  const detalj = await api("GET", `/api/courses/${tilstand.kursId}`, undefined, somDeltaker);
  const element = (detalj.json.course?.items ?? []).find((i: { moduleId?: string }) => i.moduleId === tilstand.moduleId);
  noter("deltakeren etter «Døp om»", { modulsida: deltaker.json.module?.title, kursdetalj: element?.title });
  expect(deltaker.json.module?.title).toBe(navn);
  expect(element?.title).toBe(navn);

  // En annen fane, som lastet raden før omdøpingen.
  const gammel = await api("PATCH", `/api/admin/content/modules/${tilstand.moduleId}/title`, {
    title: L(`${navn} fra gammel fane`), expectedVersionNo: sett1!.latestVersionNo ?? 0, expectedTitle: sett1!.storedTitle,
  });
  noter("gammel fane", { status: gammel.status, error: gammel.json.error ?? gammel.json.code });
  expect(gammel.status).toBe(409);
  const etter = await rad();
  expect(JSON.parse(etter!.storedTitle!).nb).toBe(nyttNavn);
  tilstand.utkast = (await api("GET", `/api/admin/content/modules/${tilstand.moduleId}/export`)).json.moduleExport?.versions?.moduleVersions?.[0]?.id;
});

test("bare navnet er endret: forhåndsvisningen sier textOnly, hoved blir 1.1, og deltakeren ser det nye navnet", async () => {
  test.skip(!tilstand.utkast, "utkastet ble ikke funnet");
  const forhånd = await api("GET", `/api/admin/content/modules/${tilstand.moduleId}/module-versions/${tilstand.utkast}/publish-preview-versioned`);
  noter("forhåndsvisning", { status: forhånd.status, textOnly: forhånd.json.textOnly });
  expect(forhånd.json.textOnly).toBe(true);
  // Bare valget for modulen. Svar per kurs (`expectedCourseIds`, `courseVersions`) ga 409 client_outdated fra 2.207.0, og 400 fra 2.212.0 (#1140 3e).
  const publisert = await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/module-versions/${tilstand.utkast}/publish-versioned`, { moduleVersion: "major" });
  noter("publisert", { status: publisert.status, nummer: `${publisert.json.moduleVersion?.versionMajor}.${publisert.json.moduleVersion?.versionMinor}` });
  expect(publisert.status, publisert.tekst.slice(0, 300)).toBe(200);
  expect(`${publisert.json.moduleVersion.versionMajor}.${publisert.json.moduleVersion.versionMinor}`).toBe("1.1");
  const deltaker = await api("GET", `/api/modules/${tilstand.moduleId}?courseId=${tilstand.kursId}`, undefined, somDeltaker);
  noter("deltakeren etter publisering", deltaker.json.module?.title);
  expect(deltaker.json.module?.title).toBe(nyttNavn);
});
