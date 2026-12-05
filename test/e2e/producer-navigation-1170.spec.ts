import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { buildMockModuleExport, mockCommonApis } from "./admin-content-helpers.js";

// #1170 (doc/DECISIONS.md «Produsentnavigasjon: samme fane …», plan doc/design/PLAN_1170_PRODUSENTNAVIGASJON.md):
//
//   - «Åpne» i kursbyggeren åpner i SAMME fane. Er kurset ulagret, lagres det først, uten «forlate sida?».
//   - Appens tilbake og nettleserens tilbake fører til samme sted: ligger kurset eller lista rett under, går appens tilbake ett
//     steg (`history.back()`), så historikken ikke vokser og nettleserens fram-knapp åpner elementet igjen.
//   - Modulen åpnet fra et kurs sier «← Tilbake til kurset».
//   - Fanen står i adressen (`?tab=`) på kurs, seksjon, klasse og modul, uten nye oppføringer.
//
// `history.length` er målet for «vokser ikke»: en `location.href` til kurset legger en oppføring til (og kaster fram-historikken),
// en `history.back()` gjør det ikke.

const KURS = "/admin-content/courses/course-1";
const OPPHAV = encodeURIComponent(KURS);
const SEKSJON_FRA_KURS = `/admin-content/sections?id=sec-a&returnTo=${OPPHAV}`;
const MODUL_FRA_KURS = `/admin-content/module/module-1/conversation?returnTo=${OPPHAV}`;

const tekst = (navn: string) => JSON.stringify({ nb: `${navn} bokmål`, nn: `${navn} nynorsk`, "en-GB": `${navn} english` });

const historikk = (page: Page) => page.evaluate(() => window.history.length);

/** Alle spørsmål nettleseren stiller (confirm, beforeunload), besvart med OK. */
function samleDialoger(page: Page) {
  const dialoger: string[] = [];
  page.on("dialog", (dialog) => {
    dialoger.push(dialog.type());
    return dialog.accept();
  });
  return dialoger;
}

async function norsk(page: Page) {
  await page.addInitScript(() => {
    try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ }
  });
}

async function mockSeksjoner(page: Page) {
  const rad = (id: string, navn: string) => ({ id, title: tekst(navn), activeVersionId: "v1", archivedAt: null, versionNo: 1, latestVersionNo: 1, courseCount: 1, courses: [], updatedAt: "2026-11-15T08:00:00.000Z", lifecycle: "published", canManage: true });
  const opprettet: Array<Record<string, unknown>> = [];
  await page.route("**/api/admin/content/sections", (route: Route) => {
    if (route.request().method() === "POST") {
      opprettet.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ section: { id: "sec-ny", title: tekst("Ny"), bodyMarkdown: tekst("Tekst"), activeVersionId: null, archivedAt: null, hasUnpublishedChanges: true, versionNo: 1, canManage: true }, altWarnings: [] }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sections: [rad("sec-a", "Seksjon A"), rad("sec-b", "Seksjon B")] }) });
  });
  await page.route("**/api/admin/content/sections/preview", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ html: "<p>forhåndsvisning</p>" }) }),
  );
  for (const [id, navn] of [["sec-a", "Seksjon A"], ["sec-b", "Seksjon B"]] as const) {
    await page.route(`**/api/admin/content/sections/${id}`, (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ section: { id, title: tekst(navn), bodyMarkdown: tekst("Tekst"), activeVersionId: "v1", archivedAt: null, hasUnpublishedChanges: false, versionNo: 1, publishedVersionNo: 1, canManage: true, assets: [] } }),
      }),
    );
  }
  await page.route("**/api/admin/content/owners**", (route: Route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ owners: [] }) }));
  return { opprettet };
}

/** Kurset «course-1» (ikke publisert) med en modul og en seksjon, seksjonssida og modulsida. */
async function mockKursOgElementer(page: Page, { lagring = 200 }: { lagring?: number } = {}) {
  await norsk(page);
  await mockCommonApis(page, {
    courses: [{ id: "course-1", title: "Arbeidsmiljø", description: null, certificationLevel: "basic", moduleCount: 1, updatedAt: "2026-11-01T12:00:00.000Z", publishedAt: null, archivedAt: null, modules: [] }],
    libraryModules: [{ id: "module-1", title: "Fagforeninger", status: "published" }],
    modules: [{ id: "module-1", title: "Fagforeninger", activeVersion: { versionNo: 1 } }],
    moduleExports: { "module-1": buildMockModuleExport({ id: "module-1", title: "Fagforeninger", moduleVersionId: "module-1-version-1" }) },
  });
  const seksjoner = await mockSeksjoner(page);
  let kurshentinger = 0;
  await page.route("**/api/admin/content/courses/course-1", (route: Route) => {
    if (route.request().method() === "GET") kurshentinger += 1;
    return route.fallback();
  });
  await page.route("**/api/admin/content/courses/*/items", (route: Route) => {
    if (route.request().method() === "PUT") return route.fulfill({ status: 204, body: "" });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          { type: "MODULE", moduleId: "module-1", title: "Fagforeninger", sortOrder: 0, discussionsEnabled: true },
          { type: "SECTION", sectionId: "sec-a", title: "Seksjon A", sortOrder: 1, discussionsEnabled: true },
        ],
      }),
    });
  });
  const lagringer: Array<{ items?: Array<{ type: string }> }> = [];
  await page.route("**/api/admin/content/courses/*/content", (route: Route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    lagringer.push(route.request().postDataJSON());
    if (lagring !== 200) {
      return route.fulfill({ status: lagring, contentType: "application/json", body: JSON.stringify({ error: "course_changed", message: "The course was saved somewhere else." }) });
    }
    return route.fallback();
  });
  return { lagringer, seksjoner, kurshentinger: () => kurshentinger };
}

const aapne = (page: Page, type: "SECTION" | "MODULE") => page.locator(`.form-row[data-item-type="${type}"] a[data-open-item]`);

test.describe("#1170 — fra kurset til et element og tilbake", () => {
  test("«Åpne» åpner seksjonen i samme fane; nettleserens og appens tilbake lander begge på kurset uten at historikken vokser", async ({ page, context }) => {
    await mockKursOgElementer(page);
    const dialoger = samleDialoger(page);
    await page.goto(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    await expect(aapne(page, "SECTION")).not.toHaveAttribute("target", /.+/);

    await aapne(page, "SECTION").click();
    await expect(page).toHaveURL(SEKSJON_FRA_KURS);
    expect(context.pages()).toHaveLength(1);
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til kurset");
    const medElement = await historikk(page);

    // Nettleserens tilbake.
    await page.goBack();
    await expect(page).toHaveURL(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();

    // Fram igjen, og appens tilbake: samme sted, og historikken er like lang (ett steg tilbake, ikke en ny oppføring).
    await page.goForward();
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til kurset");
    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    expect(await historikk(page)).toBe(medElement);
    // Fram-historikken står: nettleserens fram-knapp åpner seksjonen igjen.
    await page.goForward();
    await expect(page).toHaveURL(SEKSJON_FRA_KURS);
    expect(dialoger).toEqual([]);
  });

  test("modulen åpnet fra kurset sier «← Tilbake til kurset» og går ett steg tilbake dit", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto(KURS);
    await aapne(page, "MODULE").click();
    await expect(page).toHaveURL(MODUL_FRA_KURS);
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til kurset");
    const medElement = await historikk(page);

    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL(KURS);
    expect(await historikk(page)).toBe(medElement);
  });

  test("kontroll: modulen åpnet uten kurs sier «← Tilbake til moduler»", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto("/admin-content/module/module-1/conversation");
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til moduler");
    await expect(page.locator("#formBackLink")).toHaveAttribute("href", "/admin-content");
  });

  test("ny fane (Ctrl-klikk på «Åpne»): appens tilbake går til kurset i den nye fanen", async ({ page, context }) => {
    // Den nye fanen trenger de samme svarene: mockene legges på hele nettleserkonteksten (route og addInitScript finnes der også).
    await mockKursOgElementer(context as unknown as Page);
    await page.goto(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    const [fane] = await Promise.all([context.waitForEvent("page"), aapne(page, "SECTION").click({ modifiers: ["Control"] })]);
    await fane.waitForLoadState();
    // Kurset står i den gamle fanen; den nye har ingen historikk (men nettleseren sender kurset som forrige side).
    await expect(page).toHaveURL(KURS);
    await expect(fane).toHaveURL(SEKSJON_FRA_KURS);
    expect(await historikk(fane)).toBe(1);
    await expect(fane.locator("#formBackLink")).toHaveText("← Tilbake til kurset");
    await fane.locator("#formBackLink").click();
    await expect(fane).toHaveURL(KURS);
    await expect(aapne(fane, "SECTION")).toBeVisible();
  });

  test("bokmerke eller lenke fra et annet sted: appens tilbake går til kurset med en ny oppføring", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto(SEKSJON_FRA_KURS);
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til kurset");
    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();

    await page.goto(MODUL_FRA_KURS);
    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL(KURS);
  });

  test("«Åpne» med en ulagret flytting lagrer kurset først, spør ikke «forlate …?», og åpner så seksjonen", async ({ page }) => {
    const { lagringer } = await mockKursOgElementer(page);
    const dialoger = samleDialoger(page);
    await page.goto(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    await page.locator('[data-move="down"][data-index="0"]').click();
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");

    await aapne(page, "SECTION").click();
    await expect(page).toHaveURL(SEKSJON_FRA_KURS);
    expect(lagringer).toHaveLength(1);
    expect(lagringer[0]!.items?.map((item) => item.type)).toEqual(["SECTION", "MODULE"]);
    expect(dialoger).toEqual([]);
  });

  test("kontroll: «Åpne» uten ulagrede endringer lagrer ikke", async ({ page }) => {
    const { lagringer } = await mockKursOgElementer(page);
    await page.goto(KURS);
    await aapne(page, "SECTION").click();
    await expect(page).toHaveURL(SEKSJON_FRA_KURS);
    expect(lagringer).toHaveLength(0);
  });

  test("feiler lagringen, blir produsenten stående på kurset med feilmeldingen", async ({ page }) => {
    const { lagringer } = await mockKursOgElementer(page, { lagring: 409 });
    const dialoger = samleDialoger(page);
    await page.goto(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    await page.locator('[data-move="down"][data-index="0"]').click();
    await aapne(page, "SECTION").click();

    await expect.poll(() => lagringer.length).toBe(1);
    await expect(page.locator("#formErrorBanner")).toBeVisible();
    await expect(page).toHaveURL(KURS);
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
    expect(dialoger).toEqual([]);
  });

  test("lenka til en blokkert modul i publiseringsdialogen bærer opphavet", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.route("**/api/admin/content/courses/*/publish-preview", (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          courseId: "course-1", allPublished: false, publishable: false,
          unpublishedItems: [{ type: "MODULE", id: "module-1", title: "Fagforeninger", publishable: false, blockers: [{ code: "no_content" }] }],
        }),
      }),
    );
    await page.goto(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    await page.locator('[data-action="publish"]').first().click();
    await expect(page.locator(".cascade-publish-fix")).toHaveAttribute("href", MODUL_FRA_KURS);
  });

  test("kurset fra nettleserens hurtigbuffer lastes på nytt når ingenting er ulagret", async ({ page }) => {
    const { kurshentinger } = await mockKursOgElementer(page);
    await page.goto(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    const foer = kurshentinger();
    const visFraHurtigbuffer = () => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));

    await visFraHurtigbuffer();
    await expect.poll(kurshentinger).toBe(foer + 1);
    await expect(aapne(page, "SECTION")).toBeVisible();

    // Kontroll: med ulagrede endringer står skjemaet som det er.
    await page.locator('[data-move="down"][data-index="0"]').click();
    await visFraHurtigbuffer();
    await page.waitForTimeout(300);
    expect(kurshentinger()).toBe(foer + 1);
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
  });

  test("et nytt kurs blir ikke liggende i historikken: tilbake fra det lagrede kurset går til kurslista", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto("/admin-content/courses");
    await page.goto("/admin-content/courses/new");
    await page.locator("#title-nb").fill("Nytt kurs");
    await page.locator("#certLevel").selectOption("basic");
    const foer = await historikk(page);
    await page.locator("#formSaveBtn").click();
    await expect(page).toHaveURL("/admin-content/courses/course-2");
    expect(await historikk(page)).toBe(foer);
    await page.goBack();
    await expect(page).toHaveURL("/admin-content/courses");
  });

  test("kurslista → «Nytt kurs» → lagre → «← Tilbake til alle kurs» er ett steg tilbake til lista", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto("/admin-content/courses");
    await page.locator("#newCourseBtn").click();
    await expect(page).toHaveURL("/admin-content/courses/new");
    await page.locator("#title-nb").fill("Nytt kurs");
    await page.locator("#certLevel").selectOption("basic");
    const medKurs = await historikk(page);
    await page.locator("#formSaveBtn").click();
    await expect(page).toHaveURL("/admin-content/courses/course-2");
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til alle kurs");
    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL("/admin-content/courses");
    expect(await historikk(page)).toBe(medKurs);
    await page.goForward();
    await expect(page).toHaveURL("/admin-content/courses/course-2");
  });
});

test.describe("#1170 — kurslista og modullista rett under: appens tilbake er nettleserens tilbake", () => {
  test("kurs: lista → kurset → «← Tilbake til alle kurs» går ett steg tilbake, og fram åpner kurset igjen", async ({ page }) => {
    await mockKursOgElementer(page);
    const dialoger = samleDialoger(page);
    await page.goto("/admin-content/courses");
    await page.locator(`a[href="${KURS}"]`).first().click();
    await expect(aapne(page, "SECTION")).toBeVisible();
    await expect(page.locator("#formBackLink")).toHaveAttribute("href", "/admin-content/courses");
    const medKurs = await historikk(page);

    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL("/admin-content/courses");
    expect(await historikk(page)).toBe(medKurs);
    await page.goForward();
    await expect(page).toHaveURL(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    expect(dialoger).toEqual([]);
  });

  test("kurs: ulagret endring spør ÉN gang, og et steg tilbake er det som skjer", async ({ page }) => {
    await mockKursOgElementer(page);
    const dialoger = samleDialoger(page);
    await page.goto("/admin-content/courses");
    await page.locator(`a[href="${KURS}"]`).first().click();
    await expect(aapne(page, "SECTION")).toBeVisible();
    const medKurs = await historikk(page);
    await page.locator('[data-move="down"][data-index="0"]').click();
    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL("/admin-content/courses");
    expect(await historikk(page)).toBe(medKurs);
    expect(dialoger).toEqual(["confirm"]);
  });

  test("kontroll: et kurs åpnet rett fra adressen følger lenka til lista (en ny oppføring)", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    const foer = await historikk(page);
    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL("/admin-content/courses");
    expect(await historikk(page)).toBe(foer + 1);
  });

  test("modul: modullista → modulen → «← Tilbake til moduler» går ett steg tilbake, og fram åpner modulen igjen", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto("/admin-content");
    await page.locator('a[href="/admin-content/module/module-1/conversation"]').first().click();
    await expect(page).toHaveURL("/admin-content/module/module-1/conversation");
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til moduler");
    await expect(page.locator("#formBackLink")).toHaveAttribute("href", "/admin-content");
    const medModul = await historikk(page);

    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL("/admin-content");
    expect(await historikk(page)).toBe(medModul);
    await page.goForward();
    await expect(page).toHaveURL("/admin-content/module/module-1/conversation");
  });

  test("kontroll: modulen åpnet rett fra adressen følger lenka til modullista (en ny oppføring)", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto("/admin-content/module/module-1/conversation");
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til moduler");
    const foer = await historikk(page);
    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL("/admin-content");
    expect(await historikk(page)).toBe(foer + 1);
  });

  // QA-porten 2.201.0 (NO-GO): tilbake til lista er nå `history.back()`, og nettleserens hurtigbuffer viste lista slik den var før
  // kurset eller modulen ble laget eller endret. Lista hentes på nytt når sida vises fra hurtigbufferen.
  const vis = (page: Page, persisted: boolean) =>
    page.evaluate((p) => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: p })), persisted);

  test("kurslista fra hurtigbufferen hentes på nytt og viser kurset som er laget siden; en vanlig visning henter ikke", async ({ page }) => {
    await mockKursOgElementer(page);
    const kurs = [{ id: "course-1", title: "Arbeidsmiljø", description: null, certificationLevel: "basic", moduleCount: 1, updatedAt: "2026-11-01T12:00:00.000Z", publishedAt: null, archivedAt: null, modules: [] }];
    let hentinger = 0;
    await page.route("**/api/admin/content/courses", (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      hentinger += 1;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ courses: kurs }) });
    });
    await page.goto("/admin-content/courses");
    await expect(page.locator(".list-table")).toContainText("Arbeidsmiljø");
    const foer = hentinger;

    kurs.push({ ...kurs[0]!, id: "course-2", title: "Helt nytt kurs" });
    await vis(page, false);
    await page.waitForTimeout(300);
    expect(hentinger).toBe(foer);
    await expect(page.locator(".list-table")).not.toContainText("Helt nytt kurs");

    await vis(page, true);
    await expect(page.locator(".list-table")).toContainText("Helt nytt kurs");
    expect(hentinger).toBe(foer + 1);
  });

  test("modullista fra hurtigbufferen hentes på nytt og viser modulen som er laget siden; en vanlig visning henter ikke", async ({ page }) => {
    await mockKursOgElementer(page);
    const moduler = [{ id: "module-1", title: "Fagforeninger", status: "published", lifecycle: "published" }];
    let hentinger = 0;
    await page.route("**/api/admin/content/modules/library**", (route: Route) => {
      hentinger += 1;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ modules: moduler }) });
    });
    await page.goto("/admin-content");
    await expect(page.locator(".list-table")).toContainText("Fagforeninger");
    const foer = hentinger;

    moduler.push({ id: "module-2", title: "Helt ny modul", status: "draft", lifecycle: "draft" });
    await vis(page, false);
    await page.waitForTimeout(300);
    expect(hentinger).toBe(foer);
    await expect(page.locator(".list-table")).not.toContainText("Helt ny modul");

    await vis(page, true);
    await expect(page.locator(".list-table")).toContainText("Helt ny modul");
    expect(hentinger).toBe(foer + 1);
  });

  test("Ctrl-klikk på «← Tilbake til alle kurs» åpner lista i ny fane og lar kurset stå", async ({ page, context }) => {
    await mockKursOgElementer(context as unknown as Page);
    await page.goto("/admin-content/courses");
    await page.locator(`a[href="${KURS}"]`).first().click();
    await expect(aapne(page, "SECTION")).toBeVisible();
    const [fane] = await Promise.all([context.waitForEvent("page"), page.locator("#formBackLink").click({ modifiers: ["Control"] })]);
    await fane.waitForLoadState();
    await expect(fane).toHaveURL("/admin-content/courses");
    await expect(page).toHaveURL(KURS);
  });
});

test.describe("#1170 — første lagring beholder opphavet", () => {
  test("en ny seksjon åpnet fra et kurs sier fortsatt «Tilbake til kurset» etter første lagring", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto(`/admin-content/sections?new&returnTo=${OPPHAV}`);
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til kurset");
    await page.locator("#titleInput").fill("Ny");
    await page.locator("#markdownInput").fill("Tekst.");
    await page.locator("#formSaveBtn").click();
    await expect(page).toHaveURL(`/admin-content/sections?id=sec-ny&returnTo=${OPPHAV}`);
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til kurset");
  });
});

// ───────────────────────────── Lista rett under ─────────────────────────────

const KLASSER = [
  { id: "cls-1", name: "Kull 2026", description: "", isSystem: false, lifecycle: "active", canManage: true, _count: { members: 0, courseAssignments: 0 } },
];

async function mockKlasser(page: Page) {
  await norsk(page);
  await mockCommonApis(page);
  await page.route("**/api/admin/content/classes", (route: Route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ class: { id: "cls-ny", name: "Ny klasse", description: "", isSystem: false, canManage: true } }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ classes: KLASSER }) });
  });
  await page.route("**/api/admin/content/classes/*", (route: Route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const klass = id === "cls-ny" ? { id: "cls-ny", name: "Ny klasse", description: "", isSystem: false, canManage: true } : KLASSER[0];
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ class: klass }) });
  });
  await page.route("**/api/admin/content/classes/*/members", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ members: [] }) }),
  );
  await page.route("**/api/admin/content/classes/*/courses", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ courses: [] }) }),
  );
  await page.route("**/api/admin/content/owners**", (route: Route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ owners: [] }) }));
}

test.describe("#1170 — lista rett under: appens tilbake er nettleserens tilbake", () => {
  test("seksjon: lista → seksjonen → «← Tilbake» går ett steg tilbake, og fram åpner seksjonen igjen", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto("/admin-content/sections");
    await page.locator('[data-action="edit"][data-id="sec-a"]').click();
    await expect(page.locator("#titleInput")).toHaveValue("Seksjon A bokmål");
    const medElement = await historikk(page);

    await page.locator("#formBackLink").click();
    await expect(page.locator("#sectionsTableBody")).toContainText("Seksjon A bokmål");
    expect(new URL(page.url()).search).toBe("");
    expect(await historikk(page)).toBe(medElement);

    await page.goForward();
    await expect(page.locator("#titleInput")).toHaveValue("Seksjon A bokmål");
  });

  test("seksjon: ulagret tekst spør ÉN gang når appens tilbake går ett steg tilbake", async ({ page }) => {
    await mockKursOgElementer(page);
    const dialoger = samleDialoger(page);
    await page.goto("/admin-content/sections");
    await page.locator('[data-action="edit"][data-id="sec-a"]').click();
    await page.locator("#titleInput").fill("Ulagret");
    await page.locator("#formBackLink").click();
    await expect(page.locator("#sectionsTableBody")).toContainText("Seksjon A bokmål");
    expect(dialoger).toEqual(["confirm"]);
  });

  test("klasse: lista → klassen → «← Tilbake» går ett steg tilbake, og fram åpner klassen igjen", async ({ page }) => {
    await mockKlasser(page);
    await page.goto("/deltakere/klasser");
    await page.locator('[data-action="open"][data-id="cls-1"]').click();
    await expect(page.locator("#className")).toHaveValue("Kull 2026");
    const medElement = await historikk(page);

    await page.locator("#formBackLink").click();
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");
    expect(new URL(page.url()).search).toBe("");
    expect(await historikk(page)).toBe(medElement);

    await page.goForward();
    await expect(page.locator("#className")).toHaveValue("Kull 2026");
  });

  test("kontroll: en klasse åpnet rett fra adressen går til lista med en ny oppføring", async ({ page }) => {
    await mockKlasser(page);
    await page.goto("/deltakere/klasser?id=cls-1");
    await expect(page.locator("#className")).toHaveValue("Kull 2026");
    const foer = await historikk(page);
    await page.locator("#formBackLink").click();
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");
    expect(await historikk(page)).toBe(foer + 1);
  });
});

// ───────────────────────────── Fanen i adressen ─────────────────────────────

test.describe("#1170 — fanen står i adressen", () => {
  test("kurs: Innstillinger står i adressen uten en ny oppføring, og overlever en oppfriskning", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto(KURS);
    await expect(aapne(page, "SECTION")).toBeVisible();
    const foer = await historikk(page);
    await page.locator("#formTab-innstillinger").click();
    await expect(page).toHaveURL(`${KURS}?tab=settings`);
    expect(await historikk(page)).toBe(foer);

    await page.reload();
    await expect(page.locator("#formTab-innstillinger")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#enrollmentPolicy")).toBeVisible();

    await page.locator("#formTab-rediger").click();
    await expect(page).toHaveURL(KURS);
  });

  test("seksjon: Innstillinger overlever en oppfriskning, og en oppføring med ?tab=settings åpner Innstillinger", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto("/admin-content/sections");
    await page.locator('[data-action="edit"][data-id="sec-a"]').click();
    await expect(page.locator("#titleInput")).toHaveValue("Seksjon A bokmål");
    const foer = await historikk(page);
    await page.locator("#formTab-innstillinger").click();
    await expect(page).toHaveURL("/admin-content/sections?id=sec-a&tab=settings");
    expect(await historikk(page)).toBe(foer);

    // Tilbake til lista og fram igjen: oppføringen har ?tab=settings, og sida viser det adressen sier.
    await page.locator("#formBackLink").click();
    await expect(page.locator("#sectionsTableBody")).toContainText("Seksjon A bokmål");
    await page.goForward();
    await expect(page.locator("#formTab-innstillinger")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#titleInput")).toBeHidden();

    await page.reload();
    await expect(page.locator("#formTab-innstillinger")).toHaveAttribute("aria-selected", "true");
  });

  test("seksjon: «Hopp til hovedinnhold» etter et fanebytte spør ikke om det ulagrede", async ({ page }) => {
    await mockKursOgElementer(page);
    const dialoger = samleDialoger(page);
    await page.goto("/admin-content/sections");
    await page.locator('[data-action="edit"][data-id="sec-a"]').click();
    await page.locator("#titleInput").fill("Ulagret");
    await page.locator("#formTab-innstillinger").click();
    await page.locator(".skip-nav").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main-content$/);
    await page.waitForTimeout(300);
    expect(dialoger).toEqual([]);
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
  });

  test("klasse: Innstillinger overlever en oppfriskning; «Hopp til hovedinnhold» etter fanebyttet spør ikke", async ({ page }) => {
    await mockKlasser(page);
    const dialoger = samleDialoger(page);
    await page.goto("/deltakere/klasser");
    await page.locator('[data-action="open"][data-id="cls-1"]').click();
    await page.locator("#className").fill("Ulagret");
    await page.locator("#formTab-innstillinger").click();
    await expect(page).toHaveURL("/deltakere/klasser?id=cls-1&tab=settings");
    await page.locator(".skip-nav").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main-content$/);
    await page.waitForTimeout(300);
    expect(dialoger).toEqual([]);

    await page.goto("/deltakere/klasser?id=cls-1&tab=settings");
    await expect(page.locator("#formTab-innstillinger")).toHaveAttribute("aria-selected", "true");
  });

  test("klasse: første lagring beholder fanen", async ({ page }) => {
    await mockKlasser(page);
    await page.goto("/deltakere/klasser");
    await page.locator("#newClassBtn").click();
    await page.locator("#className").fill("Ny klasse");
    await page.locator("#formTab-innstillinger").click();
    await expect(page).toHaveURL("/deltakere/klasser?new&tab=settings");
    const foer = await historikk(page);
    await page.locator("#formSaveBtn").click();
    await expect(page).toHaveURL("/deltakere/klasser?id=cls-ny&tab=settings");
    await expect(page.locator("#formTab-innstillinger")).toHaveAttribute("aria-selected", "true");
    expect(await historikk(page)).toBe(foer);
  });

  test("modul åpnet fra et kurs: fanen og opphavet står begge i adressen etter en oppfriskning", async ({ page }) => {
    await mockKursOgElementer(page);
    await page.goto(MODUL_FRA_KURS);
    await page.locator("#formTab-settings").click();
    await expect(page).toHaveURL(`${MODUL_FRA_KURS}&tab=settings`);
    await page.reload();
    await expect(page.locator("#formTab-settings")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#formBackLink")).toHaveText("← Tilbake til kurset");
  });
});
