import { expect, test, type Page, type Route } from "@playwright/test";
import { mockCommonApis } from "./admin-content-helpers.js";

// 2.210.0: #1140 skive 3c og regelendringen for «Publiser kurs» (produkteier 2026-12-07).
//   - «Publiser kurs» i kurslista: en kollegas upubliserte modul viser den sperrede dialogen FØR trykket, med grunnen på leserens språk
//     og en lenke til modulen (`item_not_owned`). En kollegas upubliserte seksjon står med merknaden om at den blir skjult
//     (`staysHidden`), og stopper ikke.
//   - Merket «Ny hovedversjon» i kurslista (`newerModuleMajors`), med hva forfatteren skal gjøre.
// Svarene er bygget etter serverkoden: `getCoursePublishPreview` (applyCascadeOwnership) og kurslista i adminCourses.ts.

const COURSE = "/api/admin/content/courses/course-n";
const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const baseCourse = (overrides: Record<string, unknown> = {}) => ({
  id: "course-n",
  title: "Kurs med kollegas innhold",
  description: null,
  certificationLevel: "basic",
  moduleCount: 2,
  updatedAt: "2026-12-07T12:00:00.000Z",
  publishedAt: null,
  archivedAt: null,
  versionMajor: 1,
  versionMinor: 0,
  certificateHolders: 0,
  majorEmailRecipients: 0,
  contentRevision: 1,
  newerModuleMajors: 0,
  modules: [{ moduleId: "mod-own", sortOrder: 0, moduleTitle: "Egen modul" }, { moduleId: "mod-theirs", sortOrder: 1, moduleTitle: "Kollegas modul" }],
  ...overrides,
});

const NOT_OWNED = { code: "item_not_owned", message: "Modulen er ikke publisert, og eies av andre. Eieren må publisere den, eller ta den ut av kurset.", params: {} };
const OWN_MODULE = { type: "MODULE", id: "mod-own", title: "Egen modul", versionId: "mv-own", publishable: true, blockers: [] };
const THEIR_MODULE = { type: "MODULE", id: "mod-theirs", title: "Kollegas modul", versionId: "mv-theirs", publishable: false, blockers: [NOT_OWNED] };
const THEIR_SECTION = { type: "SECTION", id: "sec-theirs", title: "Kollegas seksjon", versionId: "sv-theirs", publishable: true, blockers: [], staysHidden: true };

async function setup(page: Page, opts: { preview?: unknown; courses?: unknown[]; locale?: string } = {}) {
  await mockCommonApis(page, { courses: (opts.courses ?? [baseCourse()]) as never, libraryModules: [] });
  await page.addInitScript((value) => { try { localStorage.setItem("participant.locale", value); } catch { /* ignore */ } }, opts.locale ?? "nb");
  const sent: Array<Record<string, unknown>> = [];
  if (opts.preview) await page.route((url) => url.pathname === `${COURSE}/publish-preview`, (route) => json(route, 200, opts.preview));
  await page.route((url) => url.pathname === `${COURSE}/publish`, async (route) => {
    sent.push((route.request().postDataJSON() ?? {}) as Record<string, unknown>);
    return json(route, 200, { course: { id: "course-n", publishedAt: "2026-12-07T12:00:00.000Z" }, publishedItems: [] });
  });
  await page.goto("/admin-content/courses");
  return sent;
}

const publishFromList = (page: Page) => page.locator("#coursesTableBody tr").filter({ hasText: "Kurs med kollegas innhold" }).locator('[data-action="publish"]');

test.describe("2.210.0 — «Publiser kurs» følger kursets «Publiser» for andres innhold", () => {
  test("en kollegas upubliserte modul: den sperrede dialogen før trykket, med grunnen og en lenke til modulen. Ingenting sendes", async ({ page }) => {
    const sent = await setup(page, { preview: { courseId: "course-n", allPublished: false, publishable: false, unpublishedItems: [OWN_MODULE, THEIR_MODULE, THEIR_SECTION] } });
    await publishFromList(page).click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#cascadePublishTitle")).toHaveText("Kan ikke publisere ennå");
    const blocked = dialog.locator(".cascade-publish-item.is-blocked");
    await expect(blocked).toHaveCount(1);
    await expect(blocked).toContainText("Kollegas modul");
    await expect(blocked.locator(".cascade-publish-blocker")).toHaveText("Ikke publisert, og eies av andre. Eieren må publisere den, eller du tar den ut av kurset før du publiserer.");
    await expect(blocked.locator(".cascade-publish-fix")).toHaveText("Åpne modulen");
    await expect(blocked.locator(".cascade-publish-fix")).toHaveAttribute("href", /mod-theirs/);
    // Seksjonen stopper ikke, men forfatteren ser at den blir skjult.
    const hidden = dialog.locator("[data-stays-hidden-item]");
    await expect(hidden).toContainText("Kollegas seksjon");
    await expect(hidden.locator("[data-stays-hidden]")).toHaveText("Ikke publisert, og eies av andre. Den publiseres ikke med kurset, og deltakerne ser den ikke før eieren publiserer den.");
    // KONTROLL: egen modul har verken sperre eller merknad.
    const own = dialog.locator(".cascade-publish-item").filter({ hasText: "Egen modul" });
    await expect(own.locator(".cascade-publish-blocker, [data-stays-hidden]")).toHaveCount(0);
    await expect(page.locator("#cascadePublishConfirmBtn")).toBeHidden();
    await page.locator("#cascadePublishCancelBtn").click();
    await expect(dialog).toBeHidden();
    expect(sent).toEqual([]);
  });

  test("på engelsk og nynorsk", async ({ page }) => {
    await setup(page, { locale: "en-GB", preview: { courseId: "course-n", allPublished: false, publishable: false, unpublishedItems: [THEIR_MODULE, THEIR_SECTION] } });
    await publishFromList(page).click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog.locator(".cascade-publish-blocker")).toHaveText("Not published, and owned by someone else. The owner must publish it, or you take it out of the course before you publish.");
    await expect(dialog.locator("[data-stays-hidden]")).toHaveText("Not published, and owned by someone else. It is not published with the course, and participants will not see it until the owner publishes it.");
  });

  test("bare en kollegas seksjon står upublisert: dialogen publiserer rett (uten kaskaden), med merknaden", async ({ page }) => {
    const sent = await setup(page, { preview: { courseId: "course-n", allPublished: true, publishable: true, unpublishedItems: [THEIR_SECTION] } });
    await publishFromList(page).click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#cascadePublishTitle")).not.toHaveText("Kan ikke publisere ennå");
    await expect(dialog.locator("[data-stays-hidden-item]")).toContainText("Kollegas seksjon");
    await page.locator("#cascadePublishConfirmBtn").click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0].publishItems ?? false).toBe(false);
  });

  test("KONTROLL: forfatterens egen upubliserte seksjon får ingen merknad, og går med kaskaden", async ({ page }) => {
    const ownSection = { ...THEIR_SECTION, id: "sec-own", title: "Egen seksjon", staysHidden: undefined };
    const sent = await setup(page, { preview: { courseId: "course-n", allPublished: false, publishable: true, unpublishedItems: [ownSection] } });
    await publishFromList(page).click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog.locator(".cascade-publish-item")).toContainText("Egen seksjon");
    await expect(dialog.locator("[data-stays-hidden]")).toHaveCount(0);
    await page.locator("#cascadePublishConfirmBtn").click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0].publishItems).toBe(true);
  });
});

test.describe("2.210.0 — merket «Ny hovedversjon» i kurslista", () => {
  test("ett kurs med én, ett med tre, ett uten: merket og hva forfatteren skal gjøre", async ({ page }) => {
    await setup(page, {
      courses: [
        baseCourse({ id: "c-one", title: "Kurs én", publishedAt: "2026-12-01T12:00:00.000Z", newerModuleMajors: 1 }),
        baseCourse({ id: "c-three", title: "Kurs tre", publishedAt: "2026-12-01T12:00:00.000Z", newerModuleMajors: 3 }),
        baseCourse({ id: "c-none", title: "Kurs uten", publishedAt: "2026-12-01T12:00:00.000Z", newerModuleMajors: 0 }),
      ],
    });
    const rowOf = (title: string) => page.locator("#coursesTableBody tr").filter({ hasText: title });
    const one = rowOf("Kurs én").locator("[data-newer-major]");
    await expect(one).toHaveAttribute("data-newer-major", "1");
    await expect(one).toContainText("Ny hovedversjon");
    await expect(one).toHaveAttribute("title", "1 modul har en ny hovedversjon som kurset ikke bruker ennå. Åpne kurset og trykk «Ta i bruk» på raden.");
    await expect(rowOf("Kurs tre").locator("[data-newer-major]")).toHaveAttribute("title", "3 moduler har en ny hovedversjon som kurset ikke bruker ennå. Åpne kurset og trykk «Ta i bruk» på radene.");
    // Skjermleseren får det samme som verktøytipset.
    await expect(rowOf("Kurs tre").locator("[data-newer-major] .sr-only")).toHaveText(". 3 moduler har en ny hovedversjon som kurset ikke bruker ennå. Åpne kurset og trykk «Ta i bruk» på radene.");
    // KONTROLL: et kurs uten nyere hovedversjoner har ikke merket.
    await expect(rowOf("Kurs uten")).toBeVisible();
    await expect(rowOf("Kurs uten").locator("[data-newer-major]")).toHaveCount(0);
  });

  // #1140 etappe 5b: seksjoner teller med, og teksten sier «element» når en seksjon er blant dem.
  test("seksjoner teller med i merket: «element» i stedet for «modul»", async ({ page }) => {
    await setup(page, {
      courses: [
        baseCourse({ id: "c-sec", title: "Kurs seksjon", publishedAt: "2026-12-01T12:00:00.000Z", newerModuleMajors: 0, newerSectionMajors: 1 }),
        baseCourse({ id: "c-both", title: "Kurs begge", publishedAt: "2026-12-01T12:00:00.000Z", newerModuleMajors: 2, newerSectionMajors: 1 }),
      ],
    });
    const rowOf = (title: string) => page.locator("#coursesTableBody tr").filter({ hasText: title });
    await expect(rowOf("Kurs seksjon").locator("[data-newer-major]")).toHaveAttribute("data-newer-major", "1");
    await expect(rowOf("Kurs seksjon").locator("[data-newer-major]")).toHaveAttribute("title", "1 element har en ny hovedversjon som kurset ikke bruker ennå. Åpne kurset og trykk «Ta i bruk» på raden.");
    await expect(rowOf("Kurs begge").locator("[data-newer-major]")).toHaveAttribute("data-newer-major", "3");
    await expect(rowOf("Kurs begge").locator("[data-newer-major]")).toHaveAttribute("title", "3 elementer har en ny hovedversjon som kurset ikke bruker ennå. Åpne kurset og trykk «Ta i bruk» på radene.");
  });

  test("390 px: merket bryter ikke sida", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await setup(page, { courses: [baseCourse({ id: "c-one", title: "Et kurs med en lang tittel som må brytes over flere linjer", newerModuleMajors: 2 })] });
    await expect(page.locator("[data-newer-major]")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});
