import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";

// 2.202.0 mot UTRULLET stage: kursvelgerne på Resultater og Status viser bare aktive kurs (publisert, ikke arkivert) til
// avkrysningen er satt. Testen sammenligner velgeren med det API-et sender for stage-testkontoen, og ser at sida ikke ruller
// sideveis på 390 px. Den skriver ingenting.
// ⚠️ Tokenet leses fra `.stage-service-auth.json` og logges ALDRI.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.202.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
};

type Kurs = { id: string; published?: boolean; archived?: boolean };
async function kursFra(sti: string): Promise<Kurs[]> {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, { headers: { ...hoder(), "x-locale": "nb" }, signal: AbortSignal.timeout(60_000) });
  expect(svar.status, sti).toBe(200);
  return ((await svar.json()) as { courses: Kurs[] }).courses;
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
}

const valgene = (page: Page, select: string) =>
  page.locator(`${select} option`).evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value).filter((v) => v !== ""));

const SIDER = [
  { navn: "Resultater", url: "/results", api: "/api/reports/courses/options", select: "#filterCourseId", boks: "#filterCourseShowAll" },
  { navn: "Status", url: "/deltakere/status", api: "/api/cohort-status/courses", select: "#courseSelect", boks: "#courseShowAll" },
];

test("versjonen er minst 2.202.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.202.0"));
});

for (const side of SIDER) {
  test(`${side.navn}: velgeren viser aktive kurs, avkrysningen alle`, async ({ page }) => {
    test.setTimeout(180_000);
    const alle = await kursFra(side.api);
    const aktive = alle.filter((k) => k.published !== false && k.archived !== true).map((k) => k.id);
    noter(`${side.navn}: kurs fra API-et`, { alle: alle.length, aktive: aktive.length });
    expect(alle.length, "testkontoen ser ingen kurs; testen måler da ingenting").toBeGreaterThan(aktive.length);

    await forberedSide(page);
    const lista = page.waitForResponse((r) => r.url().includes(side.api) && r.status() === 200, { timeout: 60_000 });
    await page.goto(`${BASE}${side.url}`);
    await lista;
    await expect(page.locator(side.boks)).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => valgene(page, side.select), { timeout: 30_000 }).toEqual(aktive);
    await page.locator(side.boks).check();
    await expect.poll(() => valgene(page, side.select), { timeout: 30_000 }).toEqual(alle.map((k) => k.id));

    await page.setViewportSize({ width: 390, height: 844 });
    const bredde = await page.evaluate(() => document.documentElement.scrollWidth);
    noter(`${side.navn}: bredde på 390 px`, bredde);
    expect(bredde, "ingen sideveis rulling på 390 px").toBeLessThanOrEqual(390);
    await page.locator(side.boks).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(RAPPORT, `2-202-${side.navn}-390.png`) });
  });
}
