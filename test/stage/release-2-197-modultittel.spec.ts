import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon, sammenlignVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.196.0–2.197.0 mot UTRULLET stage (#1177 skive 1 og 2): tittelen ligger i modulversjonen, og leserne tar den derfra. I 2.196–2.197
// speiler «Døp om» navnet i den aktive versjonen, så deltakerne ser det nye navnet straks. Fra 2.198.0 (skive 3) skriver «Døp om»
// utkastet, og deltakerne og eksporten (den aktive versjonen) har det GAMLE navnet til noen publiserer (release-2-198-modul-utkast).
//   - en modul publiseres i et åpent kurs; «Døp om» i lista; modulsida, kursdetaljen og eksporten har det nye navnet;
//   - rapportene som viser modulens navn, svarer (den nyeste publiserte versjonens tittel).
// Det testen skriver på stage: én modul og ett kurs, merket «Stage-test 2.197.0 …». Ryddingen avpubliserer og arkiverer begge.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.197.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
};

async function api(metode: string, sti: string, body?: unknown): Promise<{ status: number; json: any; tekst: string }> {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { ...hoder(), "x-locale": "nb", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst };
}

const stempel = Date.now();
const L = (nb: string) => ({ "en-GB": `${nb} EN`, nb, nn: `${nb} NN` });
const navn = `Stage-test 2.197.0 modul ${stempel}`;
const nyttNavn = `${navn} omdøpt`;
const tilstand: { moduleId?: string; kursId?: string; versjon?: string } = {};

test.afterAll(async () => {
  if (tilstand.kursId) {
    await api("POST", `/api/admin/content/courses/${tilstand.kursId}/unpublish`);
    noter("arkiver testkurs", (await arkiverKurs(api, tilstand.kursId)).status);
  }
  if (tilstand.moduleId) noter("arkiver testmodul", (await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/archive`)).status);
});

test("versjonen er minst 2.197.0", async () => {
  tilstand.versjon = await forventMinstVersjon(BASE, "2.197.0");
  noter("versjon", tilstand.versjon);
});

test("en publisert modul i et åpent kurs; «Døp om»; modulsida, kursdetaljen og eksporten har det nye navnet", async () => {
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
  const publisert = await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/module-versions/${versjon.json.moduleVersion.id}/publish`, {});
  expect(publisert.status, publisert.tekst.slice(0, 300)).toBe(200);

  const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: L(`Stage-test 2.197.0 kurs ${stempel}`), certificationLevel: "basic" });
  expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
  tilstand.kursId = kurs.json.course.id;
  expect((await api("PUT", `/api/admin/content/courses/${tilstand.kursId}/items`, { items: [{ type: "MODULE", moduleId: tilstand.moduleId }] })).status).toBe(204);
  expect((await api("POST", `/api/admin/content/courses/${tilstand.kursId}/publish`)).status).toBe(200);

  // Før omdøpingen: deltakeren ser navnet i versjonen (fylt fra modulen ved lagringen).
  const før = await api("GET", `/api/modules/${tilstand.moduleId}?courseId=${tilstand.kursId}`);
  noter("modulsida før", { status: før.status, title: før.json.module?.title });
  expect(før.json.module?.title).toBe(navn);

  const døpt = await api("PATCH", `/api/admin/content/modules/${tilstand.moduleId}/title`, { title: L(nyttNavn) });
  expect(døpt.status, døpt.tekst.slice(0, 300)).toBe(200);

  const side = await api("GET", `/api/modules/${tilstand.moduleId}?courseId=${tilstand.kursId}`);
  const detalj = await api("GET", `/api/courses/${tilstand.kursId}`);
  const ut = await api("GET", `/api/admin/content/modules/${tilstand.moduleId}/export-package`);
  const element = (detalj.json.course?.items ?? []).find((i: { moduleId?: string }) => i.moduleId === tilstand.moduleId);
  const fil = ut.json.envelope ?? ut.json;
  noter("etter «Døp om»", { side: side.json.module?.title, kursdetalj: element?.title, eksport: fil?.module?.module?.title?.nb, raaTekstISvaret: "title" in (side.json.module?.activeVersion ?? {}) });
  // Fra 2.198.0 er omdøpingen et utkast: det deltakerne ser og det som eksporteres (den aktive versjonen), er det gamle navnet.
  const vist = tilstand.versjon && sammenlignVersjon(tilstand.versjon, "2.198.0") >= 0 ? navn : nyttNavn;
  expect(side.json.module?.title).toBe(vist);
  expect(element?.title).toBe(vist);
  expect(fil?.module?.module?.title?.nb).toBe(vist);
  expect(side.json.module?.activeVersion ?? {}).not.toHaveProperty("title");
});

test("rapportene som viser modulens navn, svarer", async () => {
  test.skip(!tilstand.moduleId, "modulen ble ikke laget");
  const svar: Record<string, number> = {};
  for (const sti of [
    `/api/reports/completion?moduleId=${tilstand.moduleId}`,
    `/api/reports/pass-rates?moduleId=${tilstand.moduleId}`,
    `/api/reports/courses?courseId=${tilstand.kursId}`,
    "/api/appeals",
    "/api/reviews",
  ]) {
    svar[sti.split("?")[0]!] = (await api("GET", sti)).status;
  }
  noter("rapporter", svar);
  // Tjenestekontoen har ikke nødvendigvis tilgang til alle; det som måles, er at ingen svarer med 500.
  expect(Object.values(svar).filter((s) => s >= 500)).toEqual([]);
});
