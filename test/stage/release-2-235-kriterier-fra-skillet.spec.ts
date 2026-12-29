import { expect, test } from "@playwright/test";
import { vent } from "./pace.js";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";

// 2.235.0 mot UTRULLET stage (#1223): en modul med kriteriene som ren tekst, slik skillet leverer dem. Forfatteren åpner Innstillinger på den
// ekte siden, endrer bare den praktiske vekten og lagrer; deretter endrer hen ett kriterium. Kriteriene leses fra tjeneren etterpå.
// Testen lager én modul med «Stage-test 2.235.0» i navnet, publiserer den ikke, og sletter den til slutt.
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
const KRITERIER = {
  begrunnelse: "0–4: 0 = mangler; 2 = delvis; 4 = full",
  kilder: { nb: "0–2: 0 = ingen; 1 = noen; 2 = alle", "en-GB": "0–2: 0 = none; 1 = some; 2 = all" },
};
let modul = "";

async function lagretRubrikk() {
  const bunt = await api("GET", `/modules/${modul}/export`);
  expect(bunt.status, bunt.vis).toBe(200);
  return bunt.json.moduleExport.selectedConfiguration.rubricVersion as { criteria: any; scalingRule: any };
}

test.afterAll(async () => {
  if (!auth || !modul) return;
  let svar = await api("DELETE", `/modules/${modul}`);
  if (svar.status >= 400) {
    await api("POST", `/modules/${modul}/archive`, {});
    svar = await api("DELETE", `/modules/${modul}`);
  }
  expect(svar.status, svar.vis).toBeLessThan(300);
});

test("versjonen er minst 2.235.0", async () => {
  await forventMinstVersjon(BASE, "2.235.0");
});

test("Innstillinger viser teksten, og lagring av vekten og ett kriterium bevarer resten", async ({ page }) => {
  test.setTimeout(180_000);
  const ny = await api("POST", "/modules", { title: L(`Stage-test 2.235.0 ${Date.now()}`), certificationLevel: "foundation" });
  expect(ny.status, ny.vis).toBe(201);
  modul = ny.json.module.id;
  const versjon = await api("POST", `/modules/${modul}/versions`, {
    assessmentMode: "FREETEXT_ONLY",
    taskText: L("Forklar planen med egne ord."),
    assessorExpectedContent: L("Et svar som forklarer planen."),
    rubric: { criteria: KRITERIER, scalingRule: { max_total: 8, practical_weight: 100 } },
    promptTemplate: { systemPrompt: "Vurder.", userPromptTemplate: "Vurder: {{answer}}" },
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

  const aapneInnstillinger = async () => {
    await page.goto(`${BASE}/admin-content/module/${modul}/conversation`);
    await page.locator("#formTab-settings").click();
    await expect(page.locator("#settingsCriteriaEditor .vk-card")).toHaveCount(2, { timeout: 30_000 });
  };
  await aapneInnstillinger();
  await expect(page.locator(".vk-description").first()).toHaveValue(KRITERIER.begrunnelse);
  await expect(page.locator(".vk-description").last()).toHaveValue(KRITERIER.kilder.nb);

  await page.locator("#settingsPracticalWeight").fill("80");
  await page.locator("#formSaveBtn").click();
  await expect.poll(async () => (await lagretRubrikk()).scalingRule.practical_weight, { timeout: 60_000, intervals: [2_000] }).toBe(80);
  expect((await lagretRubrikk()).criteria).toEqual(KRITERIER);

  await aapneInnstillinger();
  await page.locator(".vk-description").first().fill("0–4: 0 = ingenting; 4 = alt");
  await page.locator("#formSaveBtn").click();
  await expect.poll(async () => JSON.stringify((await lagretRubrikk()).criteria.begrunnelse), { timeout: 60_000, intervals: [2_000] }).toContain("ingenting");
  expect((await lagretRubrikk()).criteria.kilder).toEqual(KRITERIER.kilder);
});
