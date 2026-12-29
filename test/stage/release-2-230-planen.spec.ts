import { expect, test } from "@playwright/test";
import { arkiverKurs } from "./arkiver.js";
import { vent } from "./pace.js";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";

// 2.230.0 mot UTRULLET stage:
//
//   A. #1211: en ren fritekstmodul med plan (planen foreslår 8 spørsmål) er ikke sperret i kursets «Publiser», og planen står etter
//      en lagring uten den. Ingenting publiseres.
//   B. #1214: menyspråket byttes i et nytt, ulagret kurs i en ekte nettleser. Navnet står, og ingen spørsmål stilles.
//   C. #1213: et bilde lastes opp i en ekte seksjon, og «Lagre» er slått på.
//
// Testen lager en modul, en seksjon og et kurs med «Stage-test 2.230.0» i navnet, og sletter dem til slutt.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial", retries: 0 });

const HODER = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}`, "x-stage-test-role": "ADMINISTRATOR" });
async function api(metode: string, sti: string, kropp?: unknown) {
  await vent();
  const svar = await fetch(`${BASE}/api/admin/content${sti}`, {
    method: metode,
    headers: { ...HODER(), "x-locale": "nb", ...(kropp === undefined ? {} : { "content-type": "application/json" }) },
    ...(kropp === undefined ? {} : { body: JSON.stringify(kropp) }),
    signal: AbortSignal.timeout(60_000),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* tomt svar */ }
  return { status: svar.status, json, vis: `${svar.status} ${tekst.slice(0, 300)}` };
}

const L = (nb: string) => ({ "en-GB": `${nb} EN`, nb, nn: `${nb} NN` });
const NAVN = `Stage-test 2.230.0 ${Date.now()}`;
const PLAN = JSON.stringify({ learningObjectives: ["Forklare planen"], mcqProfile: { suggestedCount: 8 } });
const laget = { kurs: "", modul: "", seksjon: "" };

test.afterAll(async () => {
  // Et kurs må arkiveres før det kan slettes; innholdet følger det inn i arkivet og slettes deretter.
  if (!auth) return;
  const rester: string[] = [];
  for (const [sti, id] of [["courses", laget.kurs], ["modules", laget.modul], ["sections", laget.seksjon]] as const) {
    if (!id) continue;
    let svar = await api("DELETE", `/${sti}/${id}`);
    if (svar.status >= 400) {
      if (sti === "courses") {
        await arkiverKurs(async (metode, full, kropp) => {
          const s = await api(metode, full.replace("/api/admin/content", ""), kropp);
          return { ...s, tekst: s.vis };
        }, id);
      } else {
        await api("POST", `/${sti}/${id}/archive`, {});
      }
      svar = await api("DELETE", `/${sti}/${id}`);
    }
    if (svar.status >= 400) rester.push(`${sti}: ${svar.vis}`);
  }
  expect(rester, "står igjen på stage").toEqual([]);
});

test("versjonen er minst 2.230.0", async () => {
  await forventMinstVersjon(BASE, "2.230.0");
});

test("A: en ren fritekstmodul med plan stopper ikke kurset, og planen overlever en lagring", async () => {
  const modul = await api("POST", "/modules", { title: L(NAVN), certificationLevel: "foundation" });
  expect(modul.status, modul.vis).toBe(201);
  laget.modul = modul.json.module.id;
  const versjon = {
    assessmentMode: "FREETEXT_ONLY",
    taskText: L("Forklare planen med egne ord."),
    assessorExpectedContent: L("Et svar som forklarer planen."),
    rubric: { criteria: { klarhet: { label: { "en-GB": "Clarity", nb: "Klarhet", nn: "Klarleik" }, maxScore: 5, weight: 1, candidateVisible: true } }, scalingRule: { max_total: 5 } },
    promptTemplate: { systemPrompt: "Vurder.", userPromptTemplate: "Vurder: {{answer}}" },
  };
  const forste = await api("POST", `/modules/${laget.modul}/versions`, { ...versjon, assessmentBlueprint: PLAN });
  expect(forste.status, forste.vis).toBe(201);
  const andre = await api("POST", `/modules/${laget.modul}/versions`, versjon);
  expect(andre.status, andre.vis).toBe(201);

  const bunt = await api("GET", `/modules/${laget.modul}/export`);
  expect(bunt.json.moduleExport.versions.moduleVersions.map((v: { assessmentBlueprint: string | null }) => v.assessmentBlueprint)).toEqual([PLAN, PLAN]);

  const kurs = await api("POST", "/courses", { title: L(NAVN), description: L("Beskrivelse"), certificationLevel: "basic" });
  expect(kurs.status, kurs.vis).toBe(201);
  laget.kurs = kurs.json.course.id;
  const elementer = await api("PUT", `/courses/${laget.kurs}/items`, { items: [{ type: "MODULE", moduleId: laget.modul }] });
  expect(elementer.status, elementer.vis).toBeLessThan(300);
  const forhand = await api("GET", `/courses/${laget.kurs}/publish-preview`);
  expect(forhand.json.unpublishedItems, forhand.vis).toEqual([expect.objectContaining({ id: laget.modul, publishable: true, blockers: [] })]);
});

test("B og C: språkbytte beholder et ulagret kurs, og et opplastet bilde slår på «Lagre»", async ({ page }) => {
  await page.route("**/api/**", async (route) => {
    await vent();
    await route.continue({ headers: { ...route.request().headers(), ...HODER() } });
  });
  // Siden skal ikke sende forfatteren til innlogging; tokenet settes på kallene over.
  const config = (await (await fetch(`${BASE}/participant/config`)).json()) as Record<string, unknown>;
  await page.route("**/participant/config", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...config, authMode: "mock" }) }),
  );
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ } });
  const dialoger: string[] = [];
  page.on("dialog", (dialog) => {
    dialoger.push(dialog.type());
    return dialog.type() === "prompt" ? dialog.accept("Et bilde") : dialog.accept();
  });

  await page.goto(`${BASE}/admin-content/courses/new`);
  await page.locator("#title-nb").fill(`${NAVN} ulagret`);
  await page.locator("#localeSelect").selectOption("en-GB");
  await expect(page.locator("#formPageDirty")).toHaveText("Unsaved changes");
  await expect(page.locator("#title-nb")).toHaveValue(`${NAVN} ulagret`);
  expect(dialoger).toEqual([]);

  const seksjon = await api("POST", "/sections", { title: L(NAVN), bodyMarkdown: L("Tekst") });
  expect(seksjon.status, seksjon.vis).toBe(201);
  laget.seksjon = seksjon.json.section.id;
  await page.goto(`${BASE}/admin-content/sections?id=${laget.seksjon}`);
  await expect(page.locator("#titleInput")).toHaveValue(new RegExp(NAVN));
  await expect(page.locator("#formSaveBtn")).toBeDisabled();
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await page.locator("#imageFileInput").setInputFiles({ name: "stage.png", mimeType: "image/png", buffer: Buffer.from(PNG, "base64") });
  await expect(page.locator("#markdownInput")).toHaveValue(/!\[Et bilde\]\(/);
  await expect(page.locator("#formSaveBtn")).toBeEnabled();
});
