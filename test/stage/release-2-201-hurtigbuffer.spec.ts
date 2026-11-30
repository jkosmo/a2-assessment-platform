import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.201.0 mot UTRULLET stage (#1170), med nettleserens hurtigbuffer (bfcache) SLÅTT PÅ. Playwright slår den av som standard
// (`--disable-back-forward-cache`), så de vanlige testene ser aldri en side som vises fra hurtigbufferen. Denne fila tar flagget
// bort og sjekker de to tingene QA-porten ba om å se i en ekte nettleser:
//   - lista → «Nytt kurs» → lagre → «← Tilbake til alle kurs»: står det nye kurset i lista?
//   - søk i kurslista → åpne et kurs → tilbake: står søket der fortsatt?
// Testen noterer om sida faktisk kom fra hurtigbufferen (et merke på `window` overlever bare da).
// Det testen skriver: ett kurs, merket «Stage-test 2.201.0 hurtigbuffer …», som arkiveres.
// ⚠️ Tokenet leses fra `.stage-service-auth.json` og logges ALDRI.

test.use({ launchOptions: { ignoreDefaultArgs: ["--disable-back-forward-cache"] } });

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.201.0 hurtigbuffer", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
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

// Ingen `page.route` her: avlytting av nettverket (CDP) gjør sida uegnet for hurtigbufferen, og første kjøring viste at ingen
// side kom derfra. Tokenet går i stedet som fast hode, og konfigurasjonen skrives om i sidas egen `fetch`.
async function forberedSide(page: Page, dialoger: string[]) {
  await page.context().setExtraHTTPHeaders(hoder());
  await page.addInitScript(() => {
    try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ }
    const original = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const svar = await original(input, init);
      if (!url.endsWith("/participant/config")) return svar;
      const config = await svar.json();
      return new Response(JSON.stringify({ ...config, authMode: "mock" }), { status: 200, headers: { "content-type": "application/json" } });
    };
  });
  page.on("dialog", (d) => { dialoger.push(d.message()); void d.dismiss(); });
}

/** Merket overlever bare når sida vises fra hurtigbufferen; en vanlig lasting lager et nytt `window`. */
const merk = (page: Page) => page.evaluate(() => { (window as unknown as { __hb: number }).__hb = 1; });
const fraHurtigbuffer = (page: Page) => page.evaluate(() => (window as unknown as { __hb?: number }).__hb === 1);
/** Chromes egen forklaring når sida IKKE kom fra hurtigbufferen (Chrome 123+). */
const hvorforIkke = (page: Page) => page.evaluate(() => {
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming & { notRestoredReasons?: unknown };
  return JSON.stringify({ type: nav?.type, reasons: nav?.notRestoredReasons ?? null });
});

const stempel = Date.now();
const TITTEL = `Stage-test 2.201.0 hurtigbuffer ${stempel}`;
const tilstand: { kursId?: string } = {};

test.afterAll(async () => {
  if (tilstand.kursId) noter("arkiver testkurs", (await arkiverKurs(api, tilstand.kursId)).status);
});

test("versjonen er minst 2.201.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.201.0"));
});

test("lista → «Nytt kurs» → lagre → tilbake: det nye kurset står i lista", async ({ page }) => {
  test.setTimeout(240_000);
  const dialoger: string[] = [];
  await forberedSide(page, dialoger);
  await page.goto(`${BASE}/admin-content/courses`);
  await expect(page.locator("#newCourseBtn")).toBeVisible({ timeout: 30_000 });
  await merk(page);
  await page.locator("#newCourseBtn").click();
  await page.waitForURL(/\/admin-content\/courses\/new/);
  await page.locator("#title-nb").fill(TITTEL);
  await page.locator("#certLevel").selectOption("basic");
  await page.locator("#formSaveBtn").click();
  await page.waitForURL(/\/admin-content\/courses\/(?!new)[^/?#]+/, { timeout: 90_000 });
  tilstand.kursId = new URL(page.url()).pathname.split("/").pop();
  await expect(page.locator("#formBackLink")).toHaveText(/Tilbake til alle kurs/, { timeout: 30_000 });
  await page.locator("#formBackLink").click();
  await page.waitForURL(/\/admin-content\/courses(\?.*)?$/);
  const hb = await fraHurtigbuffer(page);
  noter("lista vist fra hurtigbufferen", hb);
  if (!hb) noter("hvorfor ikke (lista)", await hvorforIkke(page));
  await expect(page.getByText(TITTEL).first()).toBeVisible({ timeout: 30_000 });
  expect(dialoger, "ingen spørsmål underveis").toEqual([]);
});

test("søk i kurslista → åpne kurset → tilbake: søket står der", async ({ page }) => {
  test.setTimeout(240_000);
  test.skip(!tilstand.kursId, "kurset fra forrige test mangler");
  const dialoger: string[] = [];
  await forberedSide(page, dialoger);
  await page.goto(`${BASE}/admin-content/courses`);
  const søk = page.locator('input[type="search"]').first();
  await expect(søk).toBeVisible({ timeout: 30_000 });
  await søk.fill(String(stempel));
  const lenke = page.locator(`a[href$="/admin-content/courses/${tilstand.kursId}"]`).first();
  await expect(lenke).toBeVisible({ timeout: 30_000 });
  await merk(page);

  // Appens tilbake
  await lenke.click();
  await page.waitForURL(new RegExp(`/admin-content/courses/${tilstand.kursId}`));
  await expect(page.locator("#formBackLink")).toHaveText(/Tilbake til alle kurs/, { timeout: 30_000 });
  await page.locator("#formBackLink").click();
  await page.waitForURL(/\/admin-content\/courses(\?.*)?$/);
  noter("appens tilbake: fra hurtigbufferen", await fraHurtigbuffer(page));
  await expect(page.locator('input[type="search"]').first()).toHaveValue(String(stempel), { timeout: 30_000 });
  await expect(page.locator(`a[href$="/admin-content/courses/${tilstand.kursId}"]`).first()).toBeVisible();

  // Nettleserens tilbake
  await merk(page);
  await page.locator(`a[href$="/admin-content/courses/${tilstand.kursId}"]`).first().click();
  await page.waitForURL(new RegExp(`/admin-content/courses/${tilstand.kursId}`));
  await expect(page.locator("#formBackLink")).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await page.waitForURL(/\/admin-content\/courses(\?.*)?$/);
  noter("nettleserens tilbake: fra hurtigbufferen", await fraHurtigbuffer(page));
  await expect(page.locator('input[type="search"]').first()).toHaveValue(String(stempel), { timeout: 30_000 });
  expect(dialoger).toEqual([]);
});
