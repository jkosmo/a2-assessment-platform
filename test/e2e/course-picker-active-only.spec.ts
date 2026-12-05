import { test, expect, type Page, type Route } from "@playwright/test";

// 2.202.0: kursvelgerne på Resultater og Status viser som standard bare AKTIVE kurs (publisert, ikke arkivert). Lista var full av
// gamle, arkiverte og upubliserte kurs (produkteier 2026-12-01). Avkrysningen «Vis også upubliserte og arkiverte kurs» gir alle,
// med merkene. Et kurs som står valgt, forsvinner ikke fra velgeren når avkrysningen tas bort.

const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

const KURS = [
  { id: "c-ok", title: "Aktivt kurs", published: true, archived: false },
  { id: "c-unpub", title: "Upublisert kurs", published: false, archived: false },
  { id: "c-arch", title: "Arkivert kurs", published: false, archived: true },
];

async function mockBase(page: Page, identity: Record<string, unknown>) {
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
  await page.route("**/participant/config", (r: Route) => r.fulfill(json({
    authMode: "mock",
    navigation: { items: [], workspaceItems: [] },
    identityDefaults: identity,
    calibrationWorkspace: { accessRoles: [] },
  })));
  await page.route("**/version", (r: Route) => r.fulfill(json({ version: "test" })));
  await page.route("**/api/queue-counts", (r: Route) => r.fulfill(json({ counts: {} })));
}

const valgene = (page: Page, select: string) =>
  page.locator(`${select} option`).evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value).filter((v) => v !== ""));

test.describe("Resultater: kursvelgeren viser aktive kurs", () => {
  async function mockResults(page: Page) {
    await mockBase(page, { reportReader: { userId: "rep", email: "r@x.no", name: "Leser", roles: ["REPORT_READER"] } });
    await page.route("**/api/me", (r: Route) => r.fulfill(json({ user: { id: "rep", roles: ["REPORT_READER"] }, consent: { accepted: true, currentVersion: "1.0" } })));
    await page.route("**/api/reports/**", (r: Route) => r.fulfill(json({ rows: [] })));
    // Registrert sist, så den vinner over ruta over.
    await page.route("**/api/reports/courses/options", (r: Route) => r.fulfill(json({ courses: KURS })));
  }

  test("standard: bare aktive; avkrysningen viser alle med merker; et valgt kurs blir stående", async ({ page }) => {
    await mockResults(page);
    await page.goto("/results");
    await expect(page.locator("#filterCourseId option[value='c-ok']")).toHaveCount(1);
    expect(await valgene(page, "#filterCourseId")).toEqual(["c-ok"]);
    await expect(page.locator("#filterCourseShowAll")).not.toBeChecked();
    await expect(page.locator("label[for='filterCourseShowAll']")).toHaveText(/Vis også upubliserte og arkiverte kurs/);

    await page.locator("#filterCourseShowAll").check();
    expect(await valgene(page, "#filterCourseId")).toEqual(["c-ok", "c-unpub", "c-arch"]);
    await expect(page.locator("#filterCourseId option[value='c-unpub']")).toHaveText("Upublisert kurs (ikke publisert)");
    await expect(page.locator("#filterCourseId option[value='c-arch']")).toHaveText("Arkivert kurs (arkivert)");
    await expect(page.locator("#filterCourseId option[value='c-ok']")).toHaveText("Aktivt kurs");

    // Et arkivert kurs er valgt, og avkrysningen tas bort: kurset står, og rapporten hentes ikke på nytt for et annet kurs.
    const henting = page.waitForRequest((req) => req.url().includes("/api/reports/completion?") && req.url().includes("courseId=c-arch"));
    await page.locator("#filterCourseId").selectOption("c-arch");
    await henting;
    let annenHenting = false;
    page.on("request", (req) => { if (req.url().includes("/api/reports/completion?")) annenHenting = true; });
    await page.locator("#filterCourseShowAll").uncheck();
    expect(await valgene(page, "#filterCourseId")).toEqual(["c-ok", "c-arch"]);
    await expect(page.locator("#filterCourseId")).toHaveValue("c-arch");
    await page.waitForTimeout(300);
    expect(annenHenting, "avkrysningen henter ikke rapporten på nytt").toBe(false);

    // Velges et aktivt kurs, forsvinner det arkiverte.
    await page.locator("#filterCourseId").selectOption("c-ok");
    await page.locator("#filterCourseShowAll").check();
    await page.locator("#filterCourseShowAll").uncheck();
    expect(await valgene(page, "#filterCourseId")).toEqual(["c-ok"]);
  });
});

test.describe("Status: kursvelgeren viser aktive kurs", () => {
  test("standard: bare aktive; avkrysningen viser alle; et valgt kurs blir stående", async ({ page }) => {
    await mockBase(page, { contentAdmin: { userId: "smo-1", email: "smo@x.no", name: "SMO", roles: ["SUBJECT_MATTER_OWNER"] } });
    await page.route("**/api/me", (r: Route) => r.fulfill(json({ user: { roles: ["SUBJECT_MATTER_OWNER"] }, consent: { accepted: true, currentVersion: "1.0" } })));
    await page.route("**/api/cohort-status/courses", (r: Route) => r.fulfill(json({ courses: KURS })));
    await page.route("**/api/cohort-status/course/**", (r: Route) => r.fulfill(json({
      courseId: "c-arch", total: 0, counts: { ASSIGNED: 0, IN_PROGRESS: 0, OVERDUE: 0, COMPLETED: 0 }, byClass: [],
      generatedAt: "2026-12-01T12:00:00.000Z", coursePublished: false, courseArchived: true,
    })));
    await page.goto("/deltakere/status");
    await expect(page.locator("#courseSelect option[value='c-ok']")).toHaveCount(1);
    expect(await valgene(page, "#courseSelect")).toEqual(["c-ok"]);
    await expect(page.locator("label[for='courseShowAll']")).toHaveText(/Vis også upubliserte og arkiverte kurs/);

    await page.locator("#courseShowAll").check();
    expect(await valgene(page, "#courseSelect")).toEqual(["c-ok", "c-unpub", "c-arch"]);
    await page.locator("#courseSelect").selectOption("c-arch");
    await page.locator("#courseShowAll").uncheck();
    expect(await valgene(page, "#courseSelect")).toEqual(["c-ok", "c-arch"]);
    await expect(page.locator("#courseSelect")).toHaveValue("c-arch");
  });
});
