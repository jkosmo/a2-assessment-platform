import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { mockCommonApis } from "./admin-content-helpers.js";

// 2.210.1 (stage-testen 2026-12-11): kurskortet i kurslista viste datoen som «Dec 11, 2026» på nynorsk, mens bokmål viste
// «11. des. 2026». Den felles hjelperen (`createDateFormatter` i format-display.js) ga «nn» rett til Intl, og Chromium kjenner ikke
// «nn»: den faller tilbake til amerikansk. Node kjenner «nn», så enhets- og DOM-testene så det ikke; derfor e2e.
// Rettet i hjelperen (`intlLocale`): nynorsk formateres som bokmål, og alle sidene som bruker den, får det.

const kurs = (id: string, title: string) => ({
  id, title, description: null, certificationLevel: "basic", moduleCount: 1, updatedAt: "2026-12-11T12:00:00.000Z",
  publishedAt: "2026-12-11T12:00:00.000Z", archivedAt: null, sortOrder: null, modules: [], themes: [],
});

async function open(page: Page, locale: string) {
  await mockCommonApis(page, { courses: [kurs("c-dato", "Dato-kurs")], libraryModules: [] });
  await page.addInitScript((value) => { try { localStorage.setItem("participant.locale", value); } catch { /* ignore */ } }, locale);
  await page.goto("/admin-content/courses");
  await expect(page.locator('tr[data-row-id="c-dato"]')).toBeVisible();
}

const dato = (page: Page) => page.locator('tr[data-row-id="c-dato"] td.col-updated');

test("2.210.1 — nynorsk: datoen i kurslista er norsk (11. des. 2026), ikke amerikansk", async ({ page }) => {
  await open(page, "nn");
  await expect(dato(page)).toHaveText("11. des. 2026");
  await expect(dato(page)).not.toContainText("Dec");
});

test("2.210.1 — KONTROLL: bokmål er uendret (11. des. 2026)", async ({ page }) => {
  await open(page, "nb");
  await expect(dato(page)).toHaveText("11. des. 2026");
});

test("2.210.1 — KONTROLL: engelsk er britisk (11 Dec 2026), ikke gjort om til norsk", async ({ page }) => {
  await open(page, "en-GB");
  await expect(dato(page)).toHaveText("11 Dec 2026");
});
