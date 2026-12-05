import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";

// 2.194.0 mot UTRULLET stage (#1155): et svar som kommer etter at forfatteren har gått videre, rører ikke det som står på skjermen.
// Det ekte svaret holdes tilbake i nettleseren (to sekunder) før det slippes videre, så rekkefølgen er den samme hver gang.
//
//   A. Klasser: en lagring av klasse A som blir ferdig mens forfatteren skriver i klasse B, merker ikke B «Alt lagret».
//   B. Seksjoner: «Hopp til hovedinnhold» i et skjema med ulagret tekst spør ikke og henter ikke seksjonen på nytt.
//
// Det testen skriver på stage: to klasser og én seksjon, merket «Stage-test 2.194.0 …». Ryddingen arkiverer og sletter dem.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.194.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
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
const spørsmål: string[] = [];
async function forberedSide(page: Page) {
  await page.route("**/api/**", async (r: Route) => {
    await vent();
    await r.continue({ headers: { ...r.request().headers(), ...hoder() } });
  });
  configCache ??= (await (await fetch(`${BASE}/participant/config`)).json()) as Record<string, unknown>;
  await page.route("**/participant/config", (r: Route) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...configCache, authMode: "mock" }) }),
  );
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
  // Sidas spørsmål ved «← Tilbake» med ulagret tekst: OK (testen måler ikke spørsmålet, men det som skjer etterpå).
  page.on("dialog", (d) => { spørsmål.push(d.message()); void d.accept(); });
}

const stempel = Date.now();
const L = (nb: string) => ({ "en-GB": `${nb} EN`, nb, nn: `${nb} NN` });
const tilstand = { klasseA: "", klasseB: "", seksjon: "" };

test.afterAll(async () => {
  const mislyktes: string[] = [];
  for (const id of [tilstand.klasseA, tilstand.klasseB].filter(Boolean)) {
    await api("POST", `/api/admin/content/classes/${id}/archive`);
    const s = await api("DELETE", `/api/admin/content/classes/${id}`);
    noter("rydding: klasse", s.status);
    if (s.status >= 300 && s.status !== 404) mislyktes.push(`klasse ${id}`);
  }
  if (tilstand.seksjon) {
    await api("POST", `/api/admin/content/sections/${tilstand.seksjon}/archive`, {});
    const s = await api("DELETE", `/api/admin/content/sections/${tilstand.seksjon}`);
    noter("rydding: seksjon", s.status);
    if (s.status >= 300 && s.status !== 404) mislyktes.push("seksjon");
  }
  expect(mislyktes, "ryddingen på stage feilet; se funn.jsonl og rydd for hånd").toEqual([]);
});

test("versjonen er minst 2.194.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.194.0"));
});

test("A: en lagring av klasse A som blir ferdig mens forfatteren skriver i klasse B, merker ikke B «Alt lagret»", async ({ page }) => {
  test.setTimeout(240_000);
  const a = await api("POST", "/api/admin/content/classes", { name: `Stage-test 2.194.0 klasse A ${stempel}` });
  const b = await api("POST", "/api/admin/content/classes", { name: `Stage-test 2.194.0 klasse B ${stempel}` });
  expect([a.status, b.status], a.tekst.slice(0, 200)).toEqual([201, 201]);
  tilstand.klasseA = a.json.class.id;
  tilstand.klasseB = b.json.class.id;

  await forberedSide(page);
  // Lagringen av A holdes tilbake to sekunder før den slippes videre til tjeneren.
  let holdt = 0;
  await page.route(`**/api/admin/content/classes/${tilstand.klasseA}`, async (r: Route) => {
    if (r.request().method() !== "PATCH") return r.fallback();
    holdt += 1;
    await new Promise((ferdig) => setTimeout(ferdig, 2000));
    await r.fallback();
  });
  await page.goto(`${BASE}/deltakere/klasser?id=${tilstand.klasseA}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#className")).toHaveValue(`Stage-test 2.194.0 klasse A ${stempel}`, { timeout: 60_000 });
  await page.locator("#className").fill(`Stage-test 2.194.0 klasse A ${stempel} lagret`);
  await page.locator("#formSaveBtn").click();
  await expect.poll(() => holdt).toBe(1);
  await page.locator("#formBackLink").click();
  await page.locator(`[data-action="open"][data-id="${tilstand.klasseB}"]`).click({ timeout: 60_000 });
  await expect(page.locator("#className")).toHaveValue(`Stage-test 2.194.0 klasse B ${stempel}`, { timeout: 60_000 });
  await page.locator("#className").fill("Ulagret i B");

  // A er lagret på tjeneren; B står som ulagret.
  await expect.poll(async () => (await api("GET", `/api/admin/content/classes/${tilstand.klasseA}`)).json?.class?.name, { timeout: 30_000 })
    .toBe(`Stage-test 2.194.0 klasse A ${stempel} lagret`);
  await page.waitForTimeout(1000);
  await expect(page.locator("#className")).toHaveValue("Ulagret i B");
  await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
  await page.screenshot({ path: path.join(RAPPORT, "2194-klasse-b-ulagret.png") });
  noter("A: spørsmål", spørsmål);
});

test("B: «Hopp til hovedinnhold» i et seksjonsskjema med ulagret tekst spør ikke og henter ikke seksjonen på nytt", async ({ page }) => {
  test.setTimeout(180_000);
  const s = await api("POST", "/api/admin/content/sections", { title: L(`Stage-test 2.194.0 seksjon ${stempel}`), bodyMarkdown: L("Innhold.") });
  expect(s.status, s.tekst.slice(0, 200)).toBe(201);
  tilstand.seksjon = s.json.section.id;
  await forberedSide(page);
  let hentet = 0;
  await page.route(`**/api/admin/content/sections/${tilstand.seksjon}`, async (r: Route) => {
    if (r.request().method() === "GET") hentet += 1;
    return r.fallback();
  });
  await page.goto(`${BASE}/admin-content/sections?id=${tilstand.seksjon}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#titleInput")).toHaveValue(`Stage-test 2.194.0 seksjon ${stempel}`, { timeout: 60_000 });
  const før = hentet;
  const spørsmålFør = spørsmål.length;
  await page.locator("#titleInput").fill("Ulagret tittel");
  await page.locator(".skip-nav").focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  expect(spørsmål.length).toBe(spørsmålFør);
  expect(hentet).toBe(før);
  await expect(page.locator("#titleInput")).toHaveValue("Ulagret tittel");
});
