import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.195.0 mot UTRULLET stage (#1153): «Dupliser» kobler kopien til originalen, og listene og hodet viser det.
//   A. Seksjon: «Dupliser» i seksjonslista → kopien har «Kopi av «…»» i lista og i hodet; originalen har «1 kopi».
//   B. Kurs: «Dupliser kurs» → kurslista viser «Kopi av «…»»; originalens hode viser «Kopiert til: «…»».
// Det testen skriver på stage: to seksjoner og to kurs (begrensede, ikke tildelt noen), merket «Stage-test 2.195.0 …». Ryddingen
// arkiverer og sletter dem. ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.195.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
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
  page.on("dialog", (d) => void d.dismiss());
}

const stempel = Date.now();
const L = (nb: string) => ({ "en-GB": `${nb} EN`, nb, nn: `${nb} NN` });
const tilstand = { seksjon: "", seksjonKopi: "", kurs: "", kursKopi: "" };
const seksjonNavn = `Stage-test 2.195.0 seksjon ${stempel}`;
const kursNavn = `Stage-test 2.195.0 kurs ${stempel}`;

test.afterAll(async () => {
  const mislyktes: string[] = [];
  for (const id of [tilstand.kursKopi, tilstand.kurs].filter(Boolean)) {
    await arkiverKurs(api, id);
    const s = await api("DELETE", `/api/admin/content/courses/${id}`);
    noter("rydding: kurs", s.status);
    if (s.status >= 300 && s.status !== 404) mislyktes.push(`kurs ${id}`);
  }
  for (const id of [tilstand.seksjonKopi, tilstand.seksjon].filter(Boolean)) {
    await api("POST", `/api/admin/content/sections/${id}/archive`, {});
    const s = await api("DELETE", `/api/admin/content/sections/${id}`);
    noter("rydding: seksjon", s.status);
    if (s.status >= 300 && s.status !== 404) mislyktes.push(`seksjon ${id}`);
  }
  expect(mislyktes, "ryddingen på stage feilet; se funn.jsonl og rydd for hånd").toEqual([]);
});

test("versjonen er minst 2.195.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.195.0"));
});

test("A: «Dupliser» en seksjon i lista: kopien viser «Kopi av «…»» i lista og i hodet, originalen «1 kopi»", async ({ page }) => {
  test.setTimeout(240_000);
  const s = await api("POST", "/api/admin/content/sections", { title: L(seksjonNavn), bodyMarkdown: L("Innhold.") });
  expect(s.status, s.tekst.slice(0, 200)).toBe(201);
  tilstand.seksjon = s.json.section.id;
  await forberedSide(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/sections`, { waitUntil: "domcontentloaded" });
  const rad = page.locator(`#sectionsTableBody tr[data-row-id="${tilstand.seksjon}"]`);
  await expect(rad).toBeVisible({ timeout: 60_000 });
  const mer = rad.locator("details.row-more").first();
  await mer.locator("summary").click();
  await mer.locator('[data-action="duplicate"]').click();
  // Kopien finnes på tjeneren, koblet.
  await expect.poll(async () => {
    const liste = (await api("GET", "/api/admin/content/sections")).json.sections ?? [];
    const kopi = liste.find((x: { copiedFrom?: { id: string } | null }) => x.copiedFrom?.id === tilstand.seksjon);
    if (kopi) tilstand.seksjonKopi = kopi.id;
    return Boolean(kopi);
  }, { timeout: 90_000 }).toBe(true);
  await page.goto(`${BASE}/admin-content/sections`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(`tr[data-row-id="${tilstand.seksjonKopi}"] .copy-origin-note`)).toHaveText(`Kopi av «${seksjonNavn}»`, { timeout: 60_000 });
  await expect(page.locator(`tr[data-row-id="${tilstand.seksjon}"] .copy-origin-note`)).toHaveText("1 kopi");
  await page.screenshot({ path: path.join(RAPPORT, "2195-seksjonslista.png") });
  await page.goto(`${BASE}/admin-content/sections?id=${tilstand.seksjonKopi}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".form-page-copy-note")).toHaveText(`Kopi av «${seksjonNavn}»`, { timeout: 60_000 });
  await page.screenshot({ path: path.join(RAPPORT, "2195-seksjonshodet.png") });
});

test("B: «Dupliser kurs»: kurslista viser «Kopi av «…»», og originalens hode «Kopiert til: «…»»", async ({ page }) => {
  test.setTimeout(240_000);
  const k = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "RESTRICTED", title: L(kursNavn), certificationLevel: "basic" });
  expect(k.status, k.tekst.slice(0, 200)).toBe(201);
  tilstand.kurs = k.json.course.id;
  const kopi = await api("POST", `/api/admin/content/courses/${tilstand.kurs}/duplicate`);
  expect(kopi.status, kopi.tekst.slice(0, 200)).toBe(201);
  tilstand.kursKopi = kopi.json.course.id;
  await forberedSide(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(`tr[data-row-id="${tilstand.kursKopi}"] .copy-origin-note`)).toHaveText(`Kopi av «${kursNavn}»`, { timeout: 60_000 });
  await expect(page.locator(`tr[data-row-id="${tilstand.kurs}"] .copy-origin-note`)).toHaveText("1 kopi");
  await page.goto(`${BASE}/admin-content/courses/${tilstand.kurs}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".form-page-copy-note")).toHaveText(`Kopiert til: «${kursNavn} (kopi)»`, { timeout: 60_000 });
  await page.screenshot({ path: path.join(RAPPORT, "2195-kursets-hode.png") });
});
