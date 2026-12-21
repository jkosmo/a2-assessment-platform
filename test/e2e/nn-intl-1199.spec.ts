import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { mockCommonApis } from "./admin-content-helpers.js";

// #1199: Chromium kjenner ikke «nn» i Intl og faller tilbake til amerikansk dato og rotsortering (å som a, ø som o, æ som ae).
// 2.210.1 rettet de felles hjelperne; her prøves to av stedene som kalte Intl selv: datoen på kursbeviset og sorteringen i
// de felles listene (list-page.js). Node kjenner «nn», så bare en test i nettleseren ser feilen.

async function openCertificate(page: Page, locale: string) {
  await page.route("**/participant/config", (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authMode: "mock",
        navigation: { items: [], workspaceItems: [] },
        identityDefaults: {
          participant: { userId: "participant-1", email: "p@x.no", name: "P", department: "X", roles: ["PARTICIPANT"] },
        },
        calibrationWorkspace: { accessRoles: [] },
        flow: {},
        output: {},
      }),
    }),
  );
  await page.route("**/version", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ version: "test" }) }),
  );
  await page.route("**/api/courses/completions/cert-nn", (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        certificateId: "cert-nn",
        courseId: "c1",
        courseTitle: "Arbeidsrett",
        certificationLevel: "intermediate",
        completedAt: "2026-12-11T10:00:00.000Z",
        participantName: "Kari Nordmann",
        moduleCount: 3,
      }),
    }),
  );
  await page.addInitScript((value) => { try { localStorage.setItem("participant.locale", value); } catch { /* ignore */ } }, locale);
  await page.goto("/certificate?id=cert-nn");
  await expect(page.locator("#certificate")).toBeVisible();
}

test("#1199 — kursbeviset på nynorsk har norsk dato (11. desember 2026), ikke amerikansk", async ({ page }) => {
  await openCertificate(page, "nn");
  await expect(page.locator("#certCompletedAt")).toHaveText("11. desember 2026");
});

test("#1199 — KONTROLL: kursbeviset på engelsk er britisk (11 December 2026)", async ({ page }) => {
  await openCertificate(page, "en-GB");
  await expect(page.locator("#certCompletedAt")).toHaveText("11 December 2026");
});

const kurs = (id: string, title: string) => ({
  id, title, description: null, certificationLevel: "basic", moduleCount: 1, updatedAt: "2026-12-11T12:00:00.000Z",
  publishedAt: "2026-12-11T12:00:00.000Z", archivedAt: null, sortOrder: null, modules: [], themes: [],
});

async function courseTitlesInOrder(page: Page, locale: string) {
  await mockCommonApis(page, {
    courses: [kurs("c-z", "Zebra"), kurs("c-ae", "Ærlig"), kurs("c-o", "Øving"), kurs("c-aa", "Ålesund"), kurs("c-a", "Apple")],
    libraryModules: [],
  });
  await page.addInitScript((value) => {
    try {
      localStorage.setItem("participant.locale", value);
    } catch { /* ignore */ }
  }, locale);
  await page.goto("/admin-content/courses");
  await expect(page.locator('tr[data-row-id="c-z"]')).toBeVisible();
  return page.locator("tr[data-row-id] td.col-title").evaluateAll((cells) => cells.map((c) => (c.textContent ?? "").trim()));
}

test("#1199 — kurslista på nynorsk sorterer æ, ø og å etter z", async ({ page }) => {
  const titles = await courseTitlesInOrder(page, "nn");
  expect(titles).toEqual(["Apple", "Zebra", "Ærlig", "Øving", "Ålesund"]);
});

test("#1199 — KONTROLL: bokmål sorterer likt", async ({ page }) => {
  const titles = await courseTitlesInOrder(page, "nb");
  expect(titles).toEqual(["Apple", "Zebra", "Ærlig", "Øving", "Ålesund"]);
});
