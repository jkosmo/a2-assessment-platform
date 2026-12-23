import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";

// 2.225.0 mot UTRULLET stage, med ekte data: et bilde som mangler i bildelageret, stopper ikke eksporten.
//
// Stage har kurs kopiert fra prod, og bildene deres finnes bare i prod. 23.12.2026, før 2.225.0: 8 av 16 kurs svarte 500 på
// eksporten. Dette er det eneste stedet rettingen møter et EKTE bildelager: integrasjonstestene bruker en mappe, og
// enhetstesten bytter ut SDK-en. Spørsmålet her er om Azure faktisk svarer med det koden tåler (404 med `BlobNotFound`).
//
//   A. Hvert kurs som ikke er arkivert, lar seg eksportere (200). Fila sier hvilke bilder som mangler.
//   B. I nettleseren: «Eksporter» på et kurs med manglende bilder laster ned fila og viser advarselen med filnavn.
//
// Testen skriver ingenting på stage. Når stage får en kopi MED bildene, finnes det ingen kurs med mangler: A måles fortsatt,
// B hoppes over og sier det.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}`, "x-stage-test-role": "ADMINISTRATOR" });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.225.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
};

type Seksjon = { assets?: unknown[]; missingAssets?: Array<{ sourceId: string; filename: string; whole: boolean }> };
type Kursfil = { course?: { course?: { items?: Array<{ type: string; section?: Seksjon }> } } };

const tilstand: { medMangler: { id: string; tittel: string; filnavn: string[] } | null } = { medMangler: null };

test("A: hvert kurs som ikke er arkivert, lar seg eksportere, og fila sier hvilke bilder som mangler", async () => {
  test.setTimeout(600_000);
  const versjon = await forventMinstVersjon(BASE, "2.225.0");
  await vent();
  const liste = await fetch(`${BASE}/api/admin/content/courses`, { headers: { ...hoder(), "x-locale": "nb" }, signal: AbortSignal.timeout(60_000) });
  expect(liste.status, "kurslista svarte ikke 200").toBe(200);
  const kurs = (((await liste.json()) as { courses?: Array<Record<string, unknown>> }).courses ?? []).filter((k) => k.lifecycle !== "archived" && !k.archivedAt);
  expect(kurs.length, "ingen kurs å måle på").toBeGreaterThan(0);

  const rader: Array<{ id: string; status: number; bilder: number; mangler: number; hele: number }> = [];
  for (const k of kurs) {
    await vent();
    const id = String(k.id);
    const svar = await fetch(`${BASE}/api/admin/content/courses/${encodeURIComponent(id)}/export-package`, { headers: { ...hoder(), "x-locale": "nb" }, signal: AbortSignal.timeout(120_000) });
    if (svar.status !== 200) {
      rader.push({ id, status: svar.status, bilder: 0, mangler: 0, hele: 0 });
      await svar.arrayBuffer();
      continue;
    }
    const fil = ((await svar.json()) as { envelope?: Kursfil }).envelope ?? {};
    const seksjoner = (fil.course?.course?.items ?? []).filter((item) => item.type === "SECTION" && item.section).map((item) => item.section!);
    const mangler = seksjoner.flatMap((s) => s.missingAssets ?? []);
    rader.push({ id, status: 200, bilder: seksjoner.reduce((sum, s) => sum + (s.assets?.length ?? 0), 0), mangler: mangler.length, hele: mangler.filter((m) => m.whole).length });
    // Formen tjeneren lover: id, filnavn og om hele bildet mangler.
    for (const m of mangler) {
      expect(typeof m.sourceId).toBe("string");
      expect(typeof m.filename).toBe("string");
      expect(typeof m.whole).toBe("boolean");
    }
    if (mangler.length > 0 && (!tilstand.medMangler || mangler.length < tilstand.medMangler.filnavn.length)) {
      const tittel = k.displayTitle ?? k.title;
      tilstand.medMangler = { id, tittel: typeof tittel === "string" ? tittel : JSON.stringify(tittel), filnavn: mangler.map((m) => m.filename) };
    }
  }
  noter("A", { versjon, kurs: rader.length, eksportert: rader.filter((r) => r.status === 200).length, medMangler: rader.filter((r) => r.mangler > 0).length, bilderMed: rader.reduce((s, r) => s + r.bilder, 0), bilderSomMangler: rader.reduce((s, r) => s + r.mangler, 0), heltBorte: rader.reduce((s, r) => s + r.hele, 0) });
  noter("A per kurs", rader);
  expect(rader.filter((r) => r.status !== 200), "kurs som fortsatt ikke lar seg eksportere").toEqual([]);
});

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

test("B: «Eksporter» på et kurs med manglende bilder laster ned fila og viser advarselen med filnavn", async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(!tilstand.medMangler, "ingen kurs på stage mangler bilder (stage har fått en kopi med bildene): advarselen er ikke målt mot ekte data");
  const kurs = tilstand.medMangler!;
  await forberedSide(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses/${encodeURIComponent(kurs.id)}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#formPageDirty")).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);

  const eksportknapp = page.locator('.form-page-actions [data-action="export"]');
  const meny = eksportknapp.locator("xpath=ancestor::details[contains(@class, 'row-more')]");
  if ((await meny.count()) > 0) await meny.first().locator("summary").click();
  const nedlasting = page.waitForEvent("download", { timeout: 120_000 });
  await eksportknapp.click();
  const fil = await nedlasting;
  expect(fil.suggestedFilename()).toMatch(/^course-.*\.json$/);

  const varsel = page.locator("#toastRegion .toast--warning");
  await expect(varsel).toHaveCount(1, { timeout: 30_000 });
  const antall = kurs.filnavn.length;
  await expect(varsel.locator(".toast__detail")).toContainText(antall === 1 ? "1 bilde manglet helt eller delvis i bildelageret og er utelatt:" : `${antall} bilder manglet helt eller delvis i bildelageret og er utelatt:`);
  // Det første filnavnet står alltid i meldingen (de fem første vises).
  await expect(varsel.locator(".toast__detail")).toContainText(kurs.filnavn[0]!);
  // 2.224.1: eksporten merker ikke kurset som ulagret.
  await expect(page.locator("#formPageDirty")).toHaveText("Alt lagret");
  fs.mkdirSync(RAPPORT, { recursive: true });
  await page.screenshot({ path: path.join(RAPPORT, "2225-eksport-med-manglende-bilder.png") });
  noter("B", { kursId: kurs.id, mangler: antall, varsel: await varsel.locator(".toast__detail").innerText() });
});
