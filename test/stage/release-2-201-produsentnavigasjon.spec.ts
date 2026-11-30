import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.201.0 mot UTRULLET stage (#1170): produsentnavigasjonen i en ekte nettleser mot ekte data.
//   - «Åpne» i kursbyggeren åpner seksjon og modul i SAMME fane; «← Tilbake til kurset» er ett steg tilbake
//     (history.length uendret), og nettleserens fram åpner elementet igjen;
//   - «Åpne» etter en flytting lagrer kurset først, uten «forlate uten å lagre?»;
//   - fanen står i adressen og overlever en oppfriskning.
// Det testen skriver: én modul, én seksjon og ett kurs, merket «Stage-test 2.201.0 …», som arkiveres.
// ⚠️ Tokenet leses fra `.stage-service-auth.json` og logges ALDRI.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.201.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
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

let configCache: Record<string, unknown> | null = null;
async function forberedSide(page: Page, dialoger: string[]) {
  await page.route("**/api/**", async (r: Route) => {
    await vent();
    await r.continue({ headers: { ...r.request().headers(), ...hoder() } });
  });
  configCache ??= (await (await fetch(`${BASE}/participant/config`)).json()) as Record<string, unknown>;
  await page.route("**/participant/config", (r: Route) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...configCache, authMode: "mock" }) }),
  );
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
  page.on("dialog", (d) => { dialoger.push(d.message()); void d.dismiss(); });
}

const stempel = Date.now();
const L = (nb: string) => ({ "en-GB": `${nb} EN`, nb, nn: `${nb} NN` });
const tilstand: { moduleId?: string; sectionId?: string; kursId?: string } = {};

test.afterAll(async () => {
  if (tilstand.kursId) noter("arkiver testkurs", (await arkiverKurs(api, tilstand.kursId)).status);
  if (tilstand.moduleId) noter("arkiver testmodul", (await api("POST", `/api/admin/content/modules/${tilstand.moduleId}/archive`)).status);
  if (tilstand.sectionId) noter("arkiver testseksjon", (await api("POST", `/api/admin/content/sections/${tilstand.sectionId}/archive`)).status);
});

test("versjonen er minst 2.201.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.201.0"));
});

test("lag modul, seksjon og kurs", async () => {
  const modul = await api("POST", "/api/admin/content/modules", { title: L(`Stage-test 2.201.0 modul ${stempel}`), certificationLevel: "basic" });
  expect(modul.status, modul.tekst.slice(0, 300)).toBe(201);
  tilstand.moduleId = modul.json.module.id;
  const seksjon = await api("POST", "/api/admin/content/sections", { title: L(`Stage-test 2.201.0 seksjon ${stempel}`), bodyMarkdown: L("Tekst.") });
  expect(seksjon.status, seksjon.tekst.slice(0, 300)).toBe(201);
  tilstand.sectionId = seksjon.json.section.id;
  const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: L(`Stage-test 2.201.0 kurs ${stempel}`), certificationLevel: "basic" });
  expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
  tilstand.kursId = kurs.json.course.id;
  const items = await api("PUT", `/api/admin/content/courses/${tilstand.kursId}/items`, { items: [{ type: "MODULE", moduleId: tilstand.moduleId }, { type: "SECTION", sectionId: tilstand.sectionId }] });
  expect(items.status, items.tekst.slice(0, 300)).toBe(204);
});

const rad = (page: Page, id: string) => page.locator(`li.form-row[data-ref-id="${id}"]`);
const lengde = (page: Page) => page.evaluate(() => history.length);

test("kurs → seksjon og modul i samme fane; tilbake er ett steg, fram åpner igjen", async ({ page, context }) => {
  test.setTimeout(240_000);
  const dialoger: string[] = [];
  await forberedSide(page, dialoger);
  const kursUrl = `${BASE}/admin-content/courses/${tilstand.kursId}`;
  await page.goto(kursUrl);
  await expect(rad(page, tilstand.sectionId!)).toBeVisible({ timeout: 30_000 });
  const åpne = rad(page, tilstand.sectionId!).getByRole("link", { name: "Åpne" });
  await expect(åpne).not.toHaveAttribute("target", /.+/);
  const før = await lengde(page);

  // Seksjonen
  await åpne.click();
  await page.waitForURL(/\/admin-content\/sections\?id=/);
  expect(context.pages()).toHaveLength(1);
  await expect(page.locator("#formBackLink")).toHaveText(/Tilbake til kurset/, { timeout: 30_000 });
  await page.locator("#formBackLink").click();
  await page.waitForURL(kursUrl);
  expect(await lengde(page), "tilbake fra seksjonen la ikke til en oppføring").toBe(før + 1);
  await page.goForward();
  await page.waitForURL(/\/admin-content\/sections\?id=/);
  await page.goBack();
  await page.waitForURL(kursUrl);

  // Modulen
  await expect(rad(page, tilstand.moduleId!)).toBeVisible({ timeout: 30_000 });
  await rad(page, tilstand.moduleId!).getByRole("link", { name: "Åpne" }).click();
  await page.waitForURL(/\/admin-content\/module\/.+\/conversation/);
  await expect(page.locator("#formBackLink")).toHaveText(/Tilbake til kurset/, { timeout: 30_000 });
  await page.locator("#formBackLink").click();
  await page.waitForURL(kursUrl);
  expect(await lengde(page), "tilbake fra modulen la ikke til en oppføring").toBe(før + 1);
  expect(dialoger, "ingen spørsmål underveis").toEqual([]);
  noter("samme fane og tilbake", { før, etter: await lengde(page) });
});

test("«Åpne» etter en flytting lagrer kurset først, uten spørsmål", async ({ page }) => {
  test.setTimeout(180_000);
  const dialoger: string[] = [];
  await forberedSide(page, dialoger);
  const kursUrl = `${BASE}/admin-content/courses/${tilstand.kursId}`;
  await page.goto(kursUrl);
  await expect(rad(page, tilstand.sectionId!)).toBeVisible({ timeout: 30_000 });
  // Seksjonen opp (den står sist).
  await rad(page, tilstand.sectionId!).locator('[data-move="up"]').click();
  const lagring = page.waitForRequest((r) => r.url().includes(`/api/admin/content/courses/${tilstand.kursId}`) && ["PUT", "POST", "PATCH"].includes(r.method()));
  await rad(page, tilstand.sectionId!).getByRole("link", { name: "Åpne" }).click();
  await lagring;
  await page.waitForURL(/\/admin-content\/sections\?id=/, { timeout: 60_000 });
  expect(dialoger, "ingen «forlate uten å lagre?»").toEqual([]);
  await page.locator("#formBackLink").click();
  await page.waitForURL(kursUrl);
  await expect(page.locator("li.form-row").first()).toHaveAttribute("data-ref-id", tilstand.sectionId!, { timeout: 30_000 });
  noter("lagret før åpning", "seksjonen står først");
});

test("fanen står i adressen og overlever en oppfriskning (kurs og seksjon)", async ({ page }) => {
  test.setTimeout(180_000);
  const dialoger: string[] = [];
  await forberedSide(page, dialoger);
  for (const url of [`${BASE}/admin-content/courses/${tilstand.kursId}`, `${BASE}/admin-content/sections?id=${tilstand.sectionId}`]) {
    await page.goto(url);
    const fane = page.locator('[data-form-tab-btn="innstillinger"]');
    await expect(fane).toBeVisible({ timeout: 30_000 });
    const før = await lengde(page);
    await fane.click();
    await expect(page).toHaveURL(/[?&]tab=settings/);
    expect(await lengde(page), "fanebytte la ikke til en oppføring").toBe(før);
    await page.reload();
    await expect(page.locator('[data-form-tab-btn="innstillinger"]')).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  }
  expect(dialoger).toEqual([]);
  noter("fanen i adressen", "kurs og seksjon");
});
