import { expect, test } from "@playwright/test";
import { stepTexts } from "../../skills/a2-authoring-api/scripts/rubric-check.mjs";
import { vent } from "./pace.js";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";

// 2.236.0 mot UTRULLET stage (#1217), med den EKTE språkmodellen: en modul med kriteriene som ren tekst på norsk, slik skillet leverte dem.
// Forfatteren trykker «Publiser», blir stoppet, trykker «Fyll inn det som mangler», og modulen publiseres. Etterpå leses kriteriene fra
// tjeneren: tekst på alle språkene, den norske urørt, og samme skala og trinn i alle.
// Testen lager én modul med «Stage-test 2.236.0» i navnet, og avpubliserer og sletter den til slutt.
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
const KRITERIER: Record<string, string> = {
  begrunnelse: "0–4: 0 = begrunnelsen mangler; 2 = nevner én grunn uten å forklare den; 4 = forklarer grunnen med et eksempel fra oppgaven",
  kilder: "0–2: 0 = ingen kilder; 1 = én kilde; 2 = to eller flere kilder, og hvorfor de er til å stole på",
};
const trinn = (tekst: string) => {
  const { min, max, steps } = stepTexts(tekst, undefined, { defaultMax: 10 });
  return { min, max, trinn: steps.map((s) => s.step) };
};
let modul = "";

test.afterAll(async () => {
  if (!auth || !modul) return;
  await api("POST", `/modules/${modul}/unpublish`, {});
  let svar = await api("DELETE", `/modules/${modul}`);
  if (svar.status >= 400) {
    await api("POST", `/modules/${modul}/archive`, {});
    svar = await api("DELETE", `/modules/${modul}`);
  }
  expect(svar.status, svar.vis).toBeLessThan(300);
});

test("versjonen er minst 2.236.0", async () => {
  await forventMinstVersjon(BASE, "2.236.0");
});

test("Publiser stopper på kriteriene, «Fyll inn det som mangler» oversetter dem, og modulen publiseres", async ({ page }) => {
  test.setTimeout(240_000);
  const ny = await api("POST", "/modules", { title: L(`Stage-test 2.236.0 ${Date.now()}`), certificationLevel: "foundation" });
  expect(ny.status, ny.vis).toBe(201);
  modul = ny.json.module.id;
  const versjon = await api("POST", `/modules/${modul}/versions`, {
    assessmentMode: "FREETEXT_ONLY",
    taskText: L("Forklar planen med egne ord, og vis til kilder."),
    assessorExpectedContent: L("Et svar som forklarer planen og viser til kilder."),
    rubric: { criteria: KRITERIER, scalingRule: { max_total: 6, practical_weight: 100 } },
    promptTemplate: { systemPrompt: L("Vurder."), userPromptTemplate: L("Vurder: {{answer}}") },
  });
  expect(versjon.status, versjon.vis).toBe(201);

  await page.route("**/api/**", async (route) => {
    await vent();
    await route.continue({ headers: { ...route.request().headers(), ...HODER() } });
  });
  const config = (await (await fetch(`${BASE}/participant/config`)).json()) as Record<string, unknown>;
  await page.route("**/participant/config", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...config, authMode: "mock" }) }),
  );
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ } });

  await page.goto(`${BASE}/admin-content/module/${modul}/conversation`);
  await page.locator("button:enabled").filter({ hasText: /^\s*Publiser\s*$/ }).last().click();
  await expect(page.getByText("Vurderingskriteriene — mangler en-GB, nn", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Fyll inn det som mangler" }).last().click();

  const bunt = async () => (await api("GET", `/modules/${modul}/export`)).json.moduleExport;
  await expect.poll(async () => Boolean((await bunt()).module.activeVersionId), { timeout: 120_000, intervals: [4_000] }).toBe(true);

  const { criteria, scalingRule } = (await bunt()).selectedConfiguration.rubricVersion as { criteria: Record<string, Record<string, string>>; scalingRule: object };
  expect(Object.keys(criteria)).toEqual(Object.keys(KRITERIER));
  expect(scalingRule).toMatchObject({ max_total: 6, practical_weight: 100 });
  for (const [id, kilde] of Object.entries(KRITERIER)) {
    expect(criteria[id]!.nb).toBe(kilde);
    for (const locale of ["nn", "en-GB"]) {
      const oversatt = criteria[id]![locale]!;
      console.log(`${id} ${locale}: ${oversatt}`);
      expect(trinn(oversatt), `${id} ${locale}: ${oversatt}`).toEqual(trinn(kilde));
    }
    expect(criteria[id]!["en-GB"]).not.toBe(kilde);
  }
});
