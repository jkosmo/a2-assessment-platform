import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { mockCommonApis } from "./admin-content-helpers.js";

// #1201 skive B (doc/design/PLAN_1201.md): mens fristen løper etter en ny hovedversjon, sier kursbyggerens hode når e-posten
// sendes, og eieren kan angre. Serveren sender `majorUndo` i kursdetaljen bare når det fortsatt går; klienten sjekker fristen en
// gang til. Knappen står i hodets statuslinje, som tegnes om, så klikket er delegert fra sida.

const COURSE = "/admin-content/courses/course-1";
const ITEMS = [
  { id: "ci-1", type: "SECTION", sortOrder: 0, moduleId: null, sectionId: "sec-a", title: "Seksjon A", discussionsEnabled: true, archivedAt: null },
];
const iMinutter = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

function course(overrides: Record<string, unknown> = {}) {
  return {
    id: "course-1",
    title: { "en-GB": "Generativ KI", nb: "Generativ KI", nn: "Generativ KI" },
    description: null,
    certificationLevel: "basic",
    moduleCount: 0,
    updatedAt: "2026-12-21T12:00:00.000Z",
    publishedAt: "2026-10-11T12:00:00.000Z",
    archivedAt: null,
    modules: [],
    versionMajor: 3,
    versionMinor: 0,
    certificateHolders: 0,
    majorEmailRecipients: 42,
    contentRevision: 5,
    canManage: true,
    majorUndo: { version: "3.0", backTo: "2.5", publishedAt: iMinutter(-10), until: iMinutter(50), emailRecipients: 42 },
    ...overrides,
  };
}

/**
 * Åpner kurset. `undo` er svaret serveren gir på angringen. Etter en vellykket angring (eller en avvisning) svarer kursdetaljen
 * uten `majorUndo` og med versjon 2.5, slik serveren ville gjort.
 */
async function openCourse(page: Page, overrides: Record<string, unknown> = {}, undo: { status: number; body: unknown } = { status: 200, body: { undone: { from: "3.0", to: "2.5", emailsStopped: 42, certificatesDeleted: 0, certificatesMoved: 0 } } }) {
  const state = { detail: course(overrides) as Record<string, unknown>, undoCalls: 0 };
  await mockCommonApis(page, { courses: [state.detail as never], libraryModules: [] });
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
  await page.route("**/api/admin/content/courses/*/items", async (route: Route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: ITEMS }) });
  });
  await page.route("**/api/admin/content/courses/course-1", async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ course: state.detail }) });
  });
  await page.route("**/api/admin/content/courses/course-1/undo-major-version", async (route: Route) => {
    expect(route.request().method()).toBe("POST");
    state.undoCalls += 1;
    state.detail = undo.status === 200 ? { ...state.detail, versionMajor: 2, versionMinor: 5, majorUndo: null } : { ...state.detail, majorUndo: null };
    await route.fulfill({ status: undo.status, contentType: "application/json", body: JSON.stringify(undo.body) });
  });
  await page.goto(COURSE);
  await expect(page.locator("#moduleList li")).toHaveCount(1);
  return state;
}

const linje = (page: Page) => page.locator("[data-course-major-undo]");
const knapp = (page: Page) => page.locator("[data-major-undo]");

test.describe("#1201 skive B — «Angre hovedversjon» i kursbyggeren", () => {
  test("linja sier når hovedversjonen ble publisert og når e-posten sendes; angring spør, sender og laster kurset på nytt", async ({ page }) => {
    const state = await openCourse(page);
    await expect(linje(page)).toBeVisible();
    await expect(linje(page)).toContainText("Hovedversjon 3.0 ble publisert");
    await expect(linje(page)).toContainText("E-posten til 42 deltakere sendes");
    await expect(linje(page)).toContainText("Fram til da kan du angre.");
    await expect(knapp(page)).toHaveText("Angre hovedversjon");

    // Avbryt i spørsmålet: ingenting sendes.
    page.once("dialog", (dialog) => { void dialog.dismiss(); });
    await knapp(page).click();
    expect(state.undoCalls).toBe(0);
    await expect(linje(page)).toBeVisible();

    let sporsmal = "";
    page.once("dialog", (dialog) => { sporsmal = dialog.message(); void dialog.accept(); });
    await knapp(page).click();
    await expect(page.locator(".toast__message").first()).toHaveText("Hovedversjonen er angret. Kurset er nå versjon 2.5.");
    expect(sporsmal).toContain("Angre hovedversjon 3.0?");
    expect(sporsmal).toContain("Kurset blir versjon 2.5.");
    expect(sporsmal).toContain("Det du publiserte, blir stående.");
    expect(state.undoCalls).toBe(1);
    // Kurset er lastet på nytt: linja er borte, og versjonen i hodet er den nye.
    await expect(linje(page)).toHaveCount(0);
    await expect(page.locator(".form-page-header, .form-page-head, header").first()).toContainText("2.5");
  });

  test("én mottaker og ingen mottakere har egne setninger", async ({ page }) => {
    await openCourse(page, { majorUndo: { version: "3.0", backTo: "2.5", publishedAt: iMinutter(-10), until: iMinutter(50), emailRecipients: 1 } });
    await expect(linje(page)).toContainText("E-posten til 1 deltaker sendes");
    await openCourse(page, { majorUndo: { version: "3.0", backTo: "2.5", publishedAt: iMinutter(-10), until: iMinutter(50), emailRecipients: 0 } });
    await expect(linje(page)).toContainText("Du kan angre den fram til");
    await expect(linje(page)).not.toContainText("E-posten til");
  });

  test("ingen linje uten tilbud, etter fristen, eller for den som ikke kan endre kurset — kontrollcase: kurset er åpnet", async ({ page }) => {
    await openCourse(page, { majorUndo: null });
    await expect(linje(page)).toHaveCount(0);
    // Sida har stått åpen over timen: serverens tilbud er gammelt, og klienten viser det ikke.
    await openCourse(page, { majorUndo: { version: "3.0", backTo: "2.5", publishedAt: iMinutter(-70), until: iMinutter(-10), emailRecipients: 42 } });
    await expect(linje(page)).toHaveCount(0);
    await openCourse(page, { canManage: false });
    await expect(linje(page)).toHaveCount(0);
  });

  test("knappen virker etter at hodet er tegnet om (språkbytte)", async ({ page }) => {
    const state = await openCourse(page);
    await page.locator('[data-form-locale="nn"]').click();
    await page.locator('[data-form-locale="nb"]').click();
    await expect(knapp(page)).toBeVisible();
    page.once("dialog", (dialog) => { void dialog.accept(); });
    await knapp(page).click();
    await expect(page.locator(".toast__message").first()).toContainText("Hovedversjonen er angret.");
    expect(state.undoCalls).toBe(1);
  });

  test("e-posten er alt sendt: serveren avviser, sida sier hvorfor, og linja forsvinner", async ({ page }) => {
    const state = await openCourse(page, {}, { status: 409, body: { error: "major_undo_email_sent", message: "x" } });
    page.once("dialog", (dialog) => { void dialog.accept(); });
    await knapp(page).click();
    await expect(page.locator("[data-course-draft-error]")).toContainText("E-posten om denne hovedversjonen er alt sendt");
    expect(state.undoCalls).toBe(1);
    await expect(linje(page)).toHaveCount(0);
  });

  test("fristen gikk ut mens sida sto åpen: serveren avviser med sin egen tekst", async ({ page }) => {
    await openCourse(page, {}, { status: 409, body: { error: "major_undo_window_closed", message: "x" } });
    page.once("dialog", (dialog) => { void dialog.accept(); });
    await knapp(page).click();
    await expect(page.locator("[data-course-draft-error]")).toContainText("Fristen på én time er ute");
    await expect(linje(page)).toHaveCount(0);
  });

  test("fristen går ut mens sida står åpen: klikket sier fra og laster kurset på nytt, uten å kalle serveren", async ({ page }) => {
    const state = await openCourse(page, { majorUndo: { version: "3.0", backTo: "2.5", publishedAt: iMinutter(-60), until: new Date(Date.now() + 1500).toISOString(), emailRecipients: 42 } });
    await expect(knapp(page)).toBeVisible();
    await page.waitForTimeout(1700);
    await knapp(page).click();
    await expect(page.locator("[data-course-draft-error]")).toContainText("Fristen på én time er ute");
    await expect(linje(page)).toHaveCount(0);
    expect(state.undoCalls).toBe(0);
  });

  for (const bredde of [390, 360]) {
    test(`${bredde} px: linja og knappen får plass uten vannrett rulling`, async ({ page }) => {
      await page.setViewportSize({ width: bredde, height: 800 });
      await openCourse(page);
      await expect(knapp(page)).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const boks = await knapp(page).boundingBox();
      expect(boks!.x).toBeGreaterThanOrEqual(0);
      expect(boks!.x + boks!.width).toBeLessThanOrEqual(bredde);
    });
  }
});
