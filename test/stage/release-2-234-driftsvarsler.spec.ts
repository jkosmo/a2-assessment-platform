import { expect, test, type Page, type Route } from "@playwright/test";
import { vent } from "./pace.js";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";

// 2.234.0 mot UTRULLET stage, gjennom den ekte siden (#1222): administratoren lagrer adresser for driftsvarsler, laster siden på nytt, og
// de står der. Etterpå settes feltet tilbake til det som sto der. Testen sender ingen e-post.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial", retries: 0 });

const hoder = () => ({ authorization: `Bearer ${auth!.accessToken}`, "x-stage-test-role": "ADMINISTRATOR" });
const ADRESSER = ["stage-test-1222@example.com", "stage-test-1222-felles@example.com"];
let foer: string[] | null = null;

async function innstillinger(metode: "GET" | "PUT", kropp?: unknown) {
  await vent();
  const svar = await fetch(`${BASE}/api/admin/platform`, {
    method: metode,
    headers: { ...hoder(), ...(kropp ? { "content-type": "application/json" } : {}) },
    ...(kropp ? { body: JSON.stringify(kropp) } : {}),
    signal: AbortSignal.timeout(60_000),
  });
  expect(svar.status).toBe(200);
  return (await svar.json()) as { operationsEmails: string[]; operationsRecipientCount: number };
}

test.afterAll(async () => {
  if (!auth || !foer) return;
  await innstillinger("PUT", { operationsEmails: foer });
  expect((await innstillinger("GET")).operationsEmails).toEqual(foer);
});

test("versjonen er minst 2.234.0", async () => {
  await forventMinstVersjon(BASE, "2.234.0");
});

async function aapneSiden(page: Page) {
  await page.route("**/api/**", async (r: Route) => {
    await vent();
    await r.continue({ headers: { ...r.request().headers(), ...hoder() } });
  });
  const config = await (await fetch(`${BASE}/participant/config`)).json();
  await page.route("**/participant/config", (r: Route) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      ...config, authMode: "mock",
      identityDefaults: { ...config.identityDefaults, administrator: { userId: "stage", email: "stage@x.no", name: "Stage", roles: ["ADMINISTRATOR"] } },
    }) }));
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ } });
  await page.goto(`${BASE}/admin-platform`);
  await expect(page.locator("#consentVersion")).not.toHaveText(/^\W*$/, { timeout: 30_000 });
}

test("adressene lagres gjennom siden, står etter ny lasting, og antallet mottakere følger med", async ({ page }) => {
  test.setTimeout(120_000);
  foer = (await innstillinger("GET")).operationsEmails;
  await aapneSiden(page);
  const felt = page.getByLabel("E-postadresser");
  await expect(felt).toHaveValue(foer.join(","));
  await felt.fill(ADRESSER.join(", "));
  await page.getByRole("button", { name: "Lagre innstillinger" }).click();
  await expect(page.locator("#saveFeedback")).toHaveText("Innstillinger lagret.", { timeout: 30_000 });
  await page.reload();
  await expect(felt).toHaveValue(ADRESSER.join(","), { timeout: 30_000 });
  await expect(page.locator("#operationsEmailsNobody")).toBeHidden();
  const naa = await innstillinger("GET");
  expect(naa.operationsEmails).toEqual(ADRESSER);
  expect(naa.operationsRecipientCount).toBe(2);
});
