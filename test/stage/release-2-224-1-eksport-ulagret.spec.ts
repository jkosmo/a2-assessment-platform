import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";

// 2.224.1 mot UTRULLET stage, med et ekte kurs:
//
//   A. «Eksporter» i et åpnet kurs laster ned fila, og kurset står fortsatt som «Alt lagret» med Lagre og Avbryt av.
//   B. Å komme tilbake til fanen (focus og visibilitychange) tegner lista om uten å merke kurset som ulagret.
//   KONTROLL: å flytte et element merker kurset. Ingenting lagres.
//
// Testen skriver ingenting på stage. Den åpner et ekte kurs som administrator, og forlater det uten å lagre.
// ⚠️ En hodeløs nettleser mister ikke fokus under en nedlasting, så testen sender hendelsene selv.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
// Som ADMINISTRATOR (2.181.1): testkontoens egne kurs er testkurs som er arkivert etter bruk, og andres kurs åpner
// skrivebeskyttet for en fagansvarlig. Administratoren får et ekte kurs med Lagre og Avbryt.
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}`, "x-stage-test-role": "ADMINISTRATOR" });

test.skip(!auth, `hopper over: ${reason}`);

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.224.1", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
};

async function forberedSide(page: Page) {
  await page.route("**/api/**", async (r: Route) => {
    await vent();
    await r.continue({ headers: { ...r.request().headers(), ...hoder() } });
  });
  const config = (await (await fetch(`${BASE}/participant/config`)).json()) as Record<string, unknown>;
  await page.route("**/participant/config", (r: Route) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...config, authMode: "mock" }) }),
  );
  await page.addInitScript(() => {
    try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ }
  });
}

/** Spør sida før man lukker fanen? Målt uten å forlate sida. */
const sporVedLukking = (page: Page) =>
  page.evaluate(() => {
    const hendelse = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(hendelse);
    return hendelse.defaultPrevented;
  });

async function forventLagret(page: Page, hva: string) {
  await expect(page.locator("#formPageDirty"), `${hva}: kurset står som ulagret`).toHaveText("Alt lagret");
  await expect(page.locator("#formSaveBtn"), `${hva}: Lagre er slått på`).toBeDisabled();
  await expect(page.locator("#formCancelLink"), `${hva}: Avbryt er slått på`).toBeDisabled();
  expect(await sporVedLukking(page), `${hva}: sida spør før fanen lukkes`).toBe(false);
}

test("«Eksporter» og tilbake til fanen merker ikke kurset som ulagret; å flytte et element gjør det", async ({ page }) => {
  test.setTimeout(300_000);
  const versjon = await forventMinstVersjon(BASE, "2.224.1");

  await vent();
  const svar = await fetch(`${BASE}/api/admin/content/courses`, { headers: { ...hoder(), "x-locale": "nb" }, signal: AbortSignal.timeout(60_000) });
  expect(svar.status, "kurslista svarte ikke 200").toBe(200);
  const kurs = ((await svar.json()) as { courses?: Array<Record<string, unknown>> }).courses ?? [];
  // Et kurs testkontoen kan endre, med innhold, som ikke er arkivert. Helst med minst to elementer (kontrollen flytter ett).
  const kandidater = kurs
    .filter((k) => k.canManage !== false && Number(k.moduleCount ?? 0) > 0 && k.lifecycle !== "archived" && !k.archivedAt)
    .sort((a, b) => Number(b.moduleCount ?? 0) - Number(a.moduleCount ?? 0));
  // ⚠️ Stage har kurs kopiert fra prod, og bildene deres finnes bare i prod: eksporten av et slikt kurs svarer 500 her
  // (målt 23.12.2026: 8 av 16). Det er stage-dataene, ikke det denne testen måler. Velg det første kurset som lar seg eksportere.
  let valgt: Record<string, unknown> | null = null;
  const utenBilder: string[] = [];
  for (const kandidat of kandidater) {
    await vent();
    const id = String(kandidat.courseId ?? kandidat.id);
    const eksport = await fetch(`${BASE}/api/admin/content/courses/${encodeURIComponent(id)}/export-package`, { headers: { ...hoder(), "x-locale": "nb" }, signal: AbortSignal.timeout(120_000) });
    await eksport.arrayBuffer();
    if (eksport.status === 200) { valgt = kandidat; break; }
    utenBilder.push(`${id}: ${eksport.status}`);
  }
  noter("kurs som ikke lar seg eksportere på stage", utenBilder);
  test.skip(valgt === null, `ingen av ${kandidater.length} kurs med innhold lar seg eksportere på stage (av ${kurs.length} kurs)`);
  const kursId = String(valgt!.courseId ?? valgt!.id);
  noter("kurs", { versjon, kursId, lifecycle: valgt!.lifecycle ?? null, moduleCount: valgt!.moduleCount ?? null, kandidater: kandidater.length });

  await forberedSide(page);
  const dialoger: string[] = [];
  page.on("dialog", (d) => { dialoger.push(`${d.type()}: ${d.message()}`); void d.dismiss(); });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses/${encodeURIComponent(kursId)}`, { waitUntil: "domcontentloaded" });
  const rader = page.locator("#moduleList .form-row");
  await expect(rader.first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);
  const antall = await rader.count();
  await forventLagret(page, "rett etter åpning");

  // A: «Eksporter» fra kursets hode (synlig eller under «Mer»).
  const eksportknapp = page.locator('.form-page-actions [data-action="export"]');
  const meny = eksportknapp.locator("xpath=ancestor::details[contains(@class, 'row-more')]");
  if ((await meny.count()) > 0) await meny.first().locator("summary").click();
  const nedlasting = page.waitForEvent("download", { timeout: 120_000 });
  await eksportknapp.click();
  const fil = await nedlasting;
  expect(fil.suggestedFilename()).toMatch(/^course-.*\.json$/);
  await forventLagret(page, "A: etter «Eksporter»");
  noter("A", { lastetNed: true, hode: await page.locator("#formPageDirty").innerText() });

  // B: forfatteren kommer tilbake til fanen. Lista hentes og tegnes på nytt; det er ingen endring.
  for (const hendelse of ["focus", "visibilitychange"] as const) {
    const hentet = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/admin/content/sections" && r.request().method() === "GET", { timeout: 60_000 });
    await page.evaluate((navn) => {
      if (navn === "focus") window.dispatchEvent(new Event("focus"));
      else document.dispatchEvent(new Event("visibilitychange"));
    }, hendelse);
    await hentet;
    // Omtegningen skjer rett etter at svaret er lest. Vent litt, så en merking som kommer med den, rekker å vises.
    await page.waitForTimeout(1500);
    await expect(rader, `B (${hendelse}): lista endret seg`).toHaveCount(antall);
    await forventLagret(page, `B: tilbake til fanen (${hendelse})`);
  }
  expect(dialoger, "sida stilte et spørsmål underveis").toEqual([]);
  fs.mkdirSync(RAPPORT, { recursive: true });
  await page.screenshot({ path: path.join(RAPPORT, "22241-etter-eksport-og-tilbake.png") });
  noter("B", { focus: "Alt lagret", visibilitychange: "Alt lagret", rader: antall });

  // KONTROLL: en ekte endring merker kurset. Ingenting lagres; testen forlater sida her.
  if (antall >= 2) {
    await page.locator('#moduleList [data-move="down"][data-index="0"]').click();
    await expect(page.locator("#formPageDirty"), "KONTROLL: en flytting merket ikke kurset").toHaveText("Ulagrede endringer");
    await expect(page.locator("#formSaveBtn")).toBeEnabled();
    noter("kontroll", { flyttingMerker: true });
  } else {
    noter("kontroll", "ikke målt: kurset har bare ett element");
  }
});
