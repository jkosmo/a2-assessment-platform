import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";

// 2.227.0 mot UTRULLET stage, med ekte (pseudonymiserte) saker.
//
//   A. #1206: ankevisningen finner vedtaket på type og NØYAKTIG tidspunkt (`decisionForCase`). Holder det for sakene som er
//      avgjort før endringen? Hver avgjort manuell vurdering og anke skal ha et slikt vedtak, med tekst.
//   B. #1206: ett felt er nok for begge rutene. Prøvd mot en sak som ALT er avgjort: en tjener som fortsatt krever det gamle feltet,
//      svarer 400 før den ser på saken; en som godtar ett felt, svarer 409. Ingenting endres.
//   C. #1206: siden har ett tekstfelt i hvert skjema, med hjelpeteksten knyttet til feltet.
//   D. #1204: forhåndsvisningen på modulsida har ikke `coursesNotified`, og kurslista har fortsatt tallet bak merket.
//
// Testen avgjør ingen sak og skriver ingenting på stage. Selve avgjørelsen er dekket av `m2-manual-review`, `m2-appeal-flow` og
// `e2e/review-single-reason-1206`. Rapporten har bare tall, ingen navn eller begrunnelser.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}`, "x-stage-test-role": "ADMINISTRATOR", "x-locale": "nb" });

test.skip(!auth, `hopper over: ${reason}`);

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.227.0", hva, verdi })}\n`, "utf8");
};

type Vedtak = { decisionType: string; finalisedAt: string; decisionReason: string | null };
type Rad = Record<string, any>;

async function hent(sti: string): Promise<Rad> {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, { headers: hoder(), signal: AbortSignal.timeout(60_000) });
  expect(svar.status, sti.replace(/[a-z0-9]{20,}/g, "<id>")).toBe(200);
  return (await svar.json()) as Rad;
}

/** Hvorfor en avgjort sak ikke har et vedtak visningen finner, eller null når alt er som det skal. */
function mangel(vedtak: Vedtak[], type: string, tidspunkt: string | null): string | null {
  if (!tidspunkt) return "saken har ikke tidspunkt";
  const avTypen = vedtak.filter((v) => v.decisionType === type);
  if (avTypen.length === 0) return "ingen vedtak av typen";
  const treff = avTypen.find((v) => new Date(v.finalisedAt).getTime() === new Date(tidspunkt).getTime());
  if (!treff) return "vedtak av typen, men på et annet tidspunkt";
  return treff.decisionReason?.trim() ? null : "vedtaket har ingen tekst";
}

test("A: hver avgjort manuell vurdering og anke har vedtaket visningen leter etter", async () => {
  test.setTimeout(900_000);
  const funn: Record<string, Record<string, number>> = {};
  for (const [navn, liste, nokkel, type, felt] of [
    ["manuelle vurderinger", "reviews", "review", "MANUAL_OVERRIDE", "reviewedAt"],
    ["anker", "appeals", "appeal", "APPEAL_RESOLUTION", "resolvedAt"],
  ] as const) {
    const saker = (await hent(`/api/${liste}?status=RESOLVED&limit=200`))[liste] as Rad[];
    const teller: Record<string, number> = { avgjort: saker.length, ok: 0 };
    for (const sak of saker) {
      const detalj = (await hent(`/api/${liste}/${encodeURIComponent(sak.id)}`))[nokkel] as Rad;
      const hvorfor = mangel((detalj.submission?.decisions ?? []) as Vedtak[], type, detalj[felt] ?? null) ?? "ok";
      teller[hvorfor] = (teller[hvorfor] ?? 0) + 1;
    }
    funn[navn] = teller;
  }
  noter("A", funn);
  for (const [navn, teller] of Object.entries(funn)) expect(teller.ok, `${navn}: ${JSON.stringify(teller)}`).toBe(teller.avgjort);
});

test("B: rutene godtar ett felt (prøvd mot saker som alt er avgjort, så ingenting endres)", async () => {
  await forventMinstVersjon(BASE, "2.227.0");
  const svarene: Record<string, unknown> = {};
  for (const [liste, handling] of [["reviews", "override"], ["appeals", "resolve"]] as const) {
    const sak = ((await hent(`/api/${liste}?status=RESOLVED&limit=1`))[liste] as Rad[])[0];
    if (!sak) { svarene[liste] = "ingen avgjort sak på stage"; continue; }
    await vent();
    const svar = await fetch(`${BASE}/api/${liste}/${encodeURIComponent(sak.id)}/${handling}`, {
      method: "POST",
      headers: { ...hoder(), "content-type": "application/json" },
      body: JSON.stringify({ passFailTotal: true, decisionReason: "Stage-test 2.227.0: saken er alt avgjort." }),
    });
    const kode = ((await svar.json().catch(() => ({}))) as Rad).error;
    svarene[liste] = { status: svar.status, kode };
    expect(kode, `${liste}: krever fortsatt det gamle feltet`).not.toBe("validation_error");
    expect(svar.status, `${liste}: en avgjort sak skal ikke kunne avgjøres på nytt`).toBe(409);
  }
  noter("B", svarene);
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

test("C: siden har ett tekstfelt i hvert skjema, og hjelpeteksten er knyttet til feltet", async ({ page }) => {
  await forventMinstVersjon(BASE, "2.227.0");
  await forberedSide(page);
  await page.goto(`${BASE}/review`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);
  await expect(page.locator('label[for="reviewDecisionReason"]')).toHaveText("Begrunnelse til deltakeren");
  await expect(page.locator('label[for="handlerDecisionReason"]')).toHaveText("Begrunnelse til deltakeren");
  await expect(page.locator("#reviewDecisionReason")).toHaveAttribute("aria-describedby", /\breviewDecisionReasonHint\b/);
  await expect(page.locator("#handlerDecisionReason")).toHaveAttribute("aria-describedby", /\bhandlerDecisionReasonHint\b/);
  await expect(page.locator("#reviewDecisionReasonHint")).toHaveText("Deltakeren ser denne teksten på resultatsiden.");
  await expect(page.locator("#handlerDecisionReasonHint")).toHaveText("Deltakeren ser denne teksten på resultatsiden og i e-posten om utfallet av anken.");
  await expect(page.locator("#reviewOverrideReason, #handlerResolutionNote")).toHaveCount(0);
});

test("D: forhåndsvisningen lover ingen beskjed, og kurslista har fortsatt tallet bak merket", async () => {
  await forventMinstVersjon(BASE, "2.227.0");
  const kurs = (await hent("/api/admin/content/courses")).courses as Rad[];
  expect(kurs.length).toBeGreaterThan(0);
  // `newerModuleMajors` sendes bare for kurs som ligger bak; antallet noteres, så rapporten viser om merket finnes i ekte data.
  const bak = kurs.filter((k) => Number(k.newerModuleMajors) > 0).length;

  const moduler = (await hent("/api/admin/content/modules")).modules as Rad[];
  let maalt = 0;
  for (const modul of moduler) {
    const versjon = modul.activeVersion?.id ?? modul.activeVersionId;
    if (!versjon) continue;
    await vent();
    const svar = await fetch(`${BASE}/api/admin/content/modules/${encodeURIComponent(modul.id)}/module-versions/${encodeURIComponent(versjon)}/publish-preview-versioned`, { headers: hoder() });
    if (svar.status !== 200) { await svar.arrayBuffer(); continue; }
    const forhaandsvisning = (await svar.json()) as Rad;
    expect(forhaandsvisning).toHaveProperty("coursesWithModule");
    expect(forhaandsvisning).not.toHaveProperty("coursesNotified");
    maalt += 1;
    if (maalt >= 3) break;
  }
  noter("D", { kurs: kurs.length, kursMedMerke: bak, forhaandsvisningerMaalt: maalt });
  expect(maalt, "ingen forhåndsvisning svarte 200: kravet er ikke målt").toBeGreaterThan(0);
});
