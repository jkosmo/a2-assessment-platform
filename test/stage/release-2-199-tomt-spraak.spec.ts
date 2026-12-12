import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";

// 2.199.0 mot UTRULLET stage (#1177 skive 4, spørsmål 5): et språk som ikke ble oversatt, står tomt.
//   - lagringen med `replaceText: true` og tittel og beskrivelse uten nynorsk: versjonen har ikke nynorsk, heller ikke den gamle;
//   - publiseringsporten stopper og sier at nynorsk mangler; KONTROLL: med alle tre språk publiseres den.
// Redigererens oversetting (bare det som er endret) er prøvd i e2e med mock; her måles tjenerens kontrakt mot ekte database.
// Det testen skriver på stage: én modul, merket «Stage-test 2.199.0 …», som arkiveres. ⚠️ Tokenet logges ALDRI.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.199.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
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
const UtenNn = (nb: string) => ({ "en-GB": `${nb} EN`, nb });
const navn = `Stage-test 2.199.0 modul ${stempel}`;
const tilstand: { moduleId?: string } = {};
const mcq = { title: L("Sett"), questions: [{ stem: L("Hva er riktig?"), options: [L("Riktig"), L("Galt")], correctAnswer: L("Riktig"), rationale: L("Fordi.") }] };
const lagre = (body: Record<string, unknown>) => api("POST", `/api/admin/content/modules/${tilstand.moduleId}/versions`, {
  assessmentMode: "MCQ_ONLY", mcqSet: mcq, assessmentPolicy: { passRules: { mcqMinPercent: 50 } }, ...body,
});

test.afterAll(async () => {
  if (tilstand.moduleId) noter("arkiver testmodul", (await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/archive`)).status);
});

test("versjonen er minst 2.199.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.199.0"));
});

test("replaceText: nynorsk mangler i versjonen (heller ikke den gamle), og porten stopper; KONTROLL: med alle tre publiseres den", async () => {
  test.setTimeout(180_000);
  const modul = await api("POST", "/api/admin/content/modules", { title: L(navn), description: L("Beskrivelse"), certificationLevel: "basic" });
  expect(modul.status, modul.tekst.slice(0, 300)).toBe(201);
  tilstand.moduleId = modul.json.module.id;
  expect((await lagre({})).status).toBe(201);

  const uten = await lagre({ replaceText: true, title: UtenNn(`${navn} ny`), description: UtenNn("Ny beskrivelse") });
  expect(uten.status, uten.tekst.slice(0, 300)).toBe(201);
  const ut = await api("GET", `/api/admin/content/modules/${tilstand.moduleId}/export`);
  const nyeste = ut.json.moduleExport?.versions?.moduleVersions?.[0];
  noter("versjonen uten nynorsk", { tittel: nyeste?.title, beskrivelse: nyeste?.description });
  expect(nyeste?.title).toEqual(UtenNn(`${navn} ny`));
  expect(nyeste?.description).toEqual(UtenNn("Ny beskrivelse"));

  const stoppet = await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/module-versions/${uten.json.moduleVersion.id}/publish`, {});
  noter("porten", { status: stoppet.status, mangler: JSON.stringify(stoppet.json).includes("nn") });
  expect(stoppet.status).toBe(422);
  expect(JSON.stringify(stoppet.json)).toContain("nn");

  const med = await lagre({ replaceText: true, title: L(`${navn} ny`), description: L("Ny beskrivelse") });
  expect(med.status, med.tekst.slice(0, 300)).toBe(201);
  const publisert = await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/module-versions/${med.json.moduleVersion.id}/publish`, {});
  noter("kontroll publisert", publisert.status);
  expect(publisert.status, publisert.tekst.slice(0, 300)).toBe(200);
});
