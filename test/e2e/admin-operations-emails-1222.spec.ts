import { test, expect, type Page, type Route } from "@playwright/test";

// #1222: feltet for hvem som får driftsvarsler. Siden sier fra når ingen får dem, sender adressene som en liste, og stopper en
// adresse som er feil skrevet før noe lagres.

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function aapne(page: Page, start: { operationsEmails: string[]; operationsRecipientCount: number }) {
  const lagret: Array<Record<string, unknown>> = [];
  let naa = start;
  await page.route("**/participant/config", (route) => json(route, {
    authMode: "mock",
    navigation: { items: [], workspaceItems: [] },
    identityDefaults: { contentAdmin: { userId: "admin-1", email: "admin@x.no", name: "Admin", roles: ["ADMINISTRATOR"] } },
    calibrationWorkspace: { accessRoles: [] },
  }));
  await page.route("**/version", (route) => json(route, { version: "test" }));
  await page.route("**/api/me", (route) => json(route, { user: { roles: ["ADMINISTRATOR"] }, consent: { accepted: true, currentVersion: "1.0" } }));
  await page.route("**/api/admin/platform/failed-assessments", (route) => json(route, { failedAssessments: [] }));
  await page.route("**/api/admin/platform", (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as Record<string, unknown> & { operationsEmails: string[] };
      lagret.push(body);
      naa = { operationsEmails: body.operationsEmails, operationsRecipientCount: body.operationsEmails.length };
      return json(route, { saved: true });
    }
    return json(route, { platformName: "A2", consentBody: {}, certificateBackground: false, ...naa });
  });
  await page.addInitScript(() => localStorage.setItem("participant.locale", "nb"));
  await page.goto("/admin-platform");
  await expect(page.locator("#platformName")).toHaveValue("A2");
  return lagret;
}

const felt = (page: Page) => page.getByLabel("E-postadresser");
const ingen = (page: Page) => page.getByText("Ingen får disse e-postene nå. Legg inn minst én adresse.");
const lagreKnapp = (page: Page) => page.getByRole("button", { name: "Lagre innstillinger" });

test.describe("#1222 — e-postadresser for driftsvarsler", () => {
  test("ingen mottakere: siden sier fra, og beskjeden forsvinner når adressene er lagret", async ({ page }) => {
    const lagret = await aapne(page, { operationsEmails: [], operationsRecipientCount: 0 });
    await expect(ingen(page)).toBeVisible();
    await felt(page).fill("kari@example.com,  drift@example.com");
    await lagreKnapp(page).click();
    await expect(page.locator("#saveFeedback")).toHaveText("Innstillinger lagret.");
    expect(lagret).toHaveLength(1);
    expect(lagret[0].operationsEmails).toEqual(["kari@example.com", "drift@example.com"]);
    // Nettleseren fjerner mellomrommet rundt komma i et e-postfelt med flere adresser.
    await expect(felt(page)).toHaveValue("kari@example.com,drift@example.com");
    await expect(ingen(page)).toBeHidden();
  });

  test("tomt felt, men lagrede administratorer: ingen beskjed, og en tom liste sendes", async ({ page }) => {
    const lagret = await aapne(page, { operationsEmails: [], operationsRecipientCount: 2 });
    await expect(felt(page)).toBeVisible();
    await expect(ingen(page)).toBeHidden();
    await lagreKnapp(page).click();
    await expect(page.locator("#saveFeedback")).toHaveText("Innstillinger lagret.");
    expect(lagret[0].operationsEmails).toEqual([]);
  });

  test("feil skrevet adresse: beskjeden sier hvilket felt, og ingenting sendes før den er rettet", async ({ page }) => {
    const lagret = await aapne(page, { operationsEmails: ["kari@example.com"], operationsRecipientCount: 1 });
    await felt(page).fill("kari@example.com; drift@example.com");
    await lagreKnapp(page).click();
    await expect(page.locator("#saveFeedback")).toHaveText("Sjekk e-postadressene for driftsvarsler. Skill dem med komma.");
    await expect(felt(page)).toBeFocused();
    expect(lagret).toEqual([]);
    await felt(page).fill("kari@example.com");
    await lagreKnapp(page).click();
    await expect(page.locator("#saveFeedback")).toHaveText("Innstillinger lagret.");
    expect(lagret).toHaveLength(1);
  });
});
