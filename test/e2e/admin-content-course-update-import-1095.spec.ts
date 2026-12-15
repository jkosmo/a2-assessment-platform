import { expect, test } from "@playwright/test";
import type { Route } from "@playwright/test";

import { mockCommonApis } from "./admin-content-helpers.js";

// #1095: en kurspakke som ble eksportert fra dette miljøet bærer kursets id. Når forfatteren
// importerer den, spør dialogen: oppdater det kurset (nye versjoner legges klar) eller importer som
// nytt kurs. En fil uten identitet, eller med en id som ikke finnes her, importeres som nytt kurs
// uten å spørre — slik det alltid var.

const LIBRARY = "/admin-content/courses";

function pakke(origin: { courseId: string } | null, items: unknown[] = []) {
  return {
    exportFormat: "a2-content-export/v1",
    exportedAt: "2026-10-12T08:00:00.000Z",
    exportedBy: null,
    exportedByEmail: null,
    scope: "course",
    course: {
      course: {
        title: { nb: "Justert kurs", nn: "Justert kurs", "en-GB": "Adjusted course" },
        description: null,
        certificationLevel: null,
        ...(origin ? { origin } : {}),
        audit: { publishedAt: null, publishedBy: null, publishedByEmail: null, sourceVersionNo: null },
        items,
      },
    },
  };
}

async function lastOpp(page: import("@playwright/test").Page, innhold: unknown) {
  await page.setInputFiles("#importCoursePackageFile", { name: "kurs.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(innhold)) });
}

test.describe("#1095 kursimport — oppdater kurset fila hører til, eller importer som nytt", () => {
  test.beforeEach(async ({ page }) => {
    await mockCommonApis(page, {
      courses: [{ id: "course-1", title: "Rapportskriving", description: null, certificationLevel: "basic", moduleCount: 1, updatedAt: "2026-10-11T12:00:00.000Z", publishedAt: "2026-10-11T12:00:00.000Z", archivedAt: null, modules: [] }],
      libraryModules: [],
    });
  });

  test("fila peker på et kurs som finnes: «Oppdater dette kurset» sender updateExisting med kursets id", async ({ page }) => {
    const sendt: unknown[] = [];
    await page.route("**/api/admin/content/courses/import", async (route: Route) => {
      sendt.push(route.request().postDataJSON());
      // #1140 etappe 4b: svaret for et publisert kurs. Alt ligger i utkastet (`draft`), og to elementer andre eier, er klonet.
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ courseId: "course-1", moduleIds: [], heldBackByTranslationGate: false, draft: { id: "utkast-1", revision: 1 }, summary: { updatedSections: 2, updatedModules: 1, createdSections: 1, createdModules: 1, removedSections: 1, removedModules: 0, unplacedModuleIds: [], replacedUnownedIds: [], clonedIds: [{ type: "MODULE", originalId: "mod-fremmed", cloneId: "mod-klon" }, { type: "SECTION", originalId: "sec-fremmed", cloneId: "sec-klon" }], keptUnownedIds: [], unchangedIds: [] } }) });
    });
    await page.goto(LIBRARY);
    // Navnene på klonene står i fila: elementet med originalens id i `origin`.
    await lastOpp(page, pakke({ courseId: "course-1" }, [
      { type: "MODULE", sortOrder: 0, origin: { moduleId: "mod-fremmed" }, module: { module: { title: { nb: "Fremmed test", nn: "Framand test", "en-GB": "Someone else's test" } } } },
      { type: "SECTION", sortOrder: 1, origin: { sectionId: "sec-fremmed" }, section: { title: { nb: "Fremmed del", nn: "Framand del", "en-GB": "Someone else's section" } } },
      { type: "SECTION", sortOrder: 2, origin: { sectionId: "sec-egen" }, section: { title: { nb: "Egen del", nn: "Eigen del", "en-GB": "My own section" } } },
    ]));

    const dialog = page.locator("#courseImportChoiceDialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#courseImportChoiceText")).toContainText("Rapportskriving");
    await page.locator("#courseImportUpdateBtn").click();

    await expect.poll(() => sendt.length).toBe(1);
    expect(sendt[0]).toMatchObject({ mode: "updateExisting", targetId: "course-1" });
    // Etterpå går siden til kurset — og oppsummeringen vises DER, ikke på siden som forsvant. Meldingen sier at endringene ligger
    // i utkastet, og nevner klonene ved navn (ikke de egne elementene).
    await expect(page).toHaveURL(/\/admin-content\/courses\/course-1$/);
    await expect(page.locator(".toast__message")).toContainText("Course updated: 3 element(s)");
    const detalj = page.locator(".toast__detail");
    await expect(detalj).toContainText("The changes are in the course's draft. Participants only see them when you press «Publish».");
    await expect(detalj).toContainText("«Someone else's test», «Someone else's section»: owned by others, and not changed.");
    await expect(detalj).toContainText("does not count for the copy");
    await expect(detalj).not.toContainText("My own section");
    // Tekstene fra før 4b er borte.
    await expect(detalj).not.toContainText("not added to the course");
    await expect(detalj).not.toContainText("replaced by your own copies");
  });

  test("#1140 4b: et upublisert kurs er skrevet rett i (ikke noe `draft` i svaret) — meldingen sier ikke «utkast»", async ({ page }) => {
    await page.route("**/api/admin/content/courses/import", (route: Route) =>
      route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ courseId: "course-1", moduleIds: [], heldBackByTranslationGate: false, summary: { updatedSections: 1, updatedModules: 0, createdSections: 0, createdModules: 0, removedSections: 0, removedModules: 0, unplacedModuleIds: [], replacedUnownedIds: [], clonedIds: [], keptUnownedIds: [], unchangedIds: [] } }) }));
    await page.goto(LIBRARY);
    await lastOpp(page, pakke({ courseId: "course-1" }));
    await page.locator("#courseImportUpdateBtn").click();
    await expect(page).toHaveURL(/\/admin-content\/courses\/course-1$/);
    await expect(page.locator(".toast__message")).toContainText("Course updated: 1 element(s)");
    await expect(page.locator(".toast__detail")).toContainText("The new versions go out when you press «Publish» in the course.");
    await expect(page.locator(".toast__detail")).not.toContainText("draft");
  });

  test("dialogens tekster følger språket (en-GB), ikke bokmål hardkodet i HTML", async ({ page }) => {
    await page.addInitScript(() => {
      try { window.localStorage.setItem("participant.locale", "en-GB"); } catch { /* blokkert lagring: testen faller på teksten */ }
    });
    await page.route("**/api/admin/content/courses/import", (route: Route) => route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ courseId: "course-1", moduleIds: [] }) }));
    await page.goto(LIBRARY);
    await lastOpp(page, pakke({ courseId: "course-1" }));
    await expect(page.locator("#courseImportChoiceDialog")).toBeVisible();
    await expect(page.locator("#courseImportChoiceTitle")).toHaveText("Update the course?");
    await expect(page.locator("#courseImportUpdateBtn")).toHaveText("Update this course");
    await expect(page.locator("#courseImportCreateBtn")).toHaveText("Import as a new course");
    await expect(page.locator("#courseImportCancelBtn")).toHaveText("Cancel");
    await page.locator("#courseImportCancelBtn").click();

    // Bytter forfatteren språk uten å laste siden på nytt, følger dialogen med.
    await page.selectOption("#localeSelect", "nb");
    await expect(page.locator("#courseImportChoiceTitle")).toHaveText("Oppdatere kurset?");
    await expect(page.locator("#courseImportUpdateBtn")).toHaveText("Oppdater dette kurset");
  });

  test("svarer oppslaget på kurset med 500, stopper importen med feilmelding — det blir ikke laget et nytt kurs", async ({ page }) => {
    const sendt: unknown[] = [];
    await page.route("**/api/admin/content/courses/import", async (route: Route) => {
      sendt.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ courseId: "course-9", moduleIds: [], heldBackByTranslationGate: false }) });
    });
    await page.route("**/api/admin/content/courses/course-1", (route: Route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal_error" }) }));
    await page.goto(LIBRARY);
    await lastOpp(page, pakke({ courseId: "course-1" }));
    await expect(page.locator(".toast--error .toast__message")).toContainText("Course import failed");
    await page.waitForTimeout(300);
    expect(sendt).toHaveLength(0);
    await expect(page.locator("#courseImportChoiceDialog")).toBeHidden();
  });

  test("«Importer som nytt kurs» i dialogen sender createNew; «Avbryt» sender ingenting", async ({ page }) => {
    const sendt: unknown[] = [];
    await page.route("**/api/admin/content/courses/import", async (route: Route) => {
      sendt.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ courseId: "course-9", moduleIds: [], heldBackByTranslationGate: false }) });
    });
    await page.goto(LIBRARY);
    await lastOpp(page, pakke({ courseId: "course-1" }));
    await expect(page.locator("#courseImportChoiceDialog")).toBeVisible();
    await page.locator("#courseImportCancelBtn").click();
    await expect(page.locator("#courseImportChoiceDialog")).toBeHidden();
    await page.waitForTimeout(300);
    expect(sendt).toHaveLength(0);

    await lastOpp(page, pakke({ courseId: "course-1" }));
    await page.locator("#courseImportCreateBtn").click();
    await expect.poll(() => sendt.length).toBe(1);
    expect(sendt[0]).toMatchObject({ mode: "createNew" });
    expect((sendt[0] as Record<string, unknown>).targetId).toBeUndefined();
  });

  // #1140 etappe 4a: avvisningene fra importen vises med plattformens tekst på brukerens språk, ikke som rå kode.
  for (const [code, text] of [
    ["import_module_older_line", "older major version of a module you changed"],
    ["origin_stale", "put the new file into the chat you are using to update the course"],
    // #1140 etappe 4b: fila er ikke laget fra kursets nåværende utkast; fila er laget med et eldre skill.
    ["import_course_changed", "The course has changed since this file was exported, so nothing was imported."],
    ["import_skill_outdated", "Get the newest edition of the skill"],
  ] as const) {
    test(`avvisningen ${code} vises med teksten, ikke koden`, async ({ page }) => {
      await page.route("**/api/admin/content/courses/import", (route: Route) =>
        route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: code, message: "server text", details: {} }) }));
      await page.goto(LIBRARY);
      await lastOpp(page, pakke({ courseId: "course-1" }));
      await expect(page.locator("#courseImportChoiceDialog")).toBeVisible();
      await page.locator("#courseImportUpdateBtn").click();
      await expect(page.getByText(text)).toBeVisible();
      await expect(page.getByText(code)).toHaveCount(0);
    });
  }

  test("en fil uten identitet, eller med en id som ikke finnes her, importeres som nytt kurs uten å spørre", async ({ page }) => {
    const sendt: unknown[] = [];
    await page.route("**/api/admin/content/courses/import", async (route: Route) => {
      sendt.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ courseId: "course-9", moduleIds: [], heldBackByTranslationGate: false }) });
    });
    await page.route("**/api/admin/content/courses/finnes-ikke", (route: Route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "course_not_found" }) }));
    await page.goto(LIBRARY);
    await lastOpp(page, pakke(null));
    await expect.poll(() => sendt.length).toBe(1);
    expect(sendt[0]).toMatchObject({ mode: "createNew" });

    await page.goto(LIBRARY);
    await lastOpp(page, pakke({ courseId: "finnes-ikke" }));
    await expect.poll(() => sendt.length).toBe(2);
    expect(sendt[1]).toMatchObject({ mode: "createNew" });
    await expect(page.locator("#courseImportChoiceDialog")).toBeHidden();
  });
});
