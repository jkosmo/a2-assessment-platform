import { expect, test, type Page, type Route } from "@playwright/test";

// #1216: lenka i e-post om en diskusjon, åpnet av en som ikke har kurset i «Mine kurs» (eier, administrator). Diskusjonen vises alene.
// Kjører den ekte participant.js mot falske API-er. At tjeneren slipper eieren inn, måles i test/m2-discussion-owner-access-1216.test.ts.

const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const LINK = "/participant?courseId=c9&threadId=t-1";
const NO_ACCESS = "Kurset finnes ikke, eller du har ikke tilgang til det.";
const TITLES: Record<string, string> = { nb: "Brannvern", "en-GB": "Fire safety" };

type Setup = { courses?: string[]; status?: number; error?: string; title?: string; discussionsEnabled?: boolean };

async function mock(page: Page, setup: Setup = {}) {
  const calls: string[] = [];
  const replies: string[] = [];
  const state = { status: setup.status ?? 200, error: setup.error ?? "internal_error" };
  await page.addInitScript(() => {
    try { if (!localStorage.getItem("participant.locale")) localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ }
  });
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/api/courses/c9")) calls.push(`${r.method()} ${u.pathname}`); });
  await page.route("**/participant/config", (r: Route) => r.fulfill(json({
    authMode: "mock", navigation: { items: [], workspaceItems: [] },
    identityDefaults: { participant: { userId: "owner-1", email: "o@x.no", name: "Eier", department: "X", roles: ["SUBJECT_MATTER_OWNER"] } },
    calibrationWorkspace: { accessRoles: [] }, flow: {}, output: {},
  })));
  await page.route("**/version", (r: Route) => r.fulfill(json({ version: "test" })));
  await page.route("**/api/me", (r: Route) => r.fulfill(json({ user: { roles: ["SUBJECT_MATTER_OWNER"] }, consent: { accepted: true, currentVersion: "1.0" } })));
  await page.route("**/api/queue-counts", (r: Route) => r.fulfill(json({ counts: {} })));
  await page.route("**/api/courses", (r: Route) => r.fulfill(json({
    courses: (setup.courses ?? []).map((id) => ({ id, title: `Kurs ${id}`, description: null, moduleCount: 0, progress: { completed: 0, total: 0, courseStatus: "NOT_STARTED" } })),
  })));
  await page.route("**/api/courses/completions", (r: Route) => r.fulfill(json({ completions: [] })));
  await page.route("**/api/courses/enrollments", (r: Route) => r.fulfill(json({ enrollments: [] })));
  await page.route("**/api/courses/c1", (r: Route) => r.fulfill(json({ course: { id: "c1", title: "Kurs c1", discussionsEnabled: false, modules: [], items: [] } })));

  const author = { id: "u1", name: "Deltaker", anonymized: false };
  const thread = () => ({
    id: "t-1", courseId: "c9", courseItemId: null, kind: "QUESTION", status: "OPEN", title: "Hvor er slukkeren?", bodyHtml: "<p>Jeg finner den ikke.</p>",
    deleted: false, pinned: false, acceptedReplyId: null, author, createdAt: "2026-12-28T10:00:00.000Z", updatedAt: "2026-12-28T10:00:00.000Z",
    isSubscribed: false, canEdit: false, canDelete: false, canAccept: false, canModerate: false, replyCount: replies.length,
    replies: replies.map((text, i) => ({ id: `r${i}`, bodyHtml: `<p>${text}</p>`, deleted: false, author: { id: "owner", name: "Eier", anonymized: false }, isAccepted: false, canEdit: true, canDelete: true, createdAt: "2026-12-28T11:00:00.000Z", updatedAt: "2026-12-28T11:00:00.000Z" })),
  });
  await page.route("**/api/courses/c9/discussions", (r: Route) => r.fulfill(json({ threads: [thread()] })));
  await page.route("**/api/courses/c9/discussions/t-1", (r: Route) => {
    if (state.status !== 200) return r.fulfill(json({ error: state.error }, state.status));
    return r.fulfill(json({ thread: thread(), course: { id: "c9", title: setup.title ?? TITLES[r.request().headers()["x-locale"]] ?? "?", discussionsEnabled: setup.discussionsEnabled ?? true } }));
  });
  await page.route("**/api/courses/c9/discussions/t-1/replies", (r: Route) => {
    replies.push(r.request().postDataJSON().bodyMarkdown);
    return r.fulfill(json({ thread: thread() }, 201));
  });
  return { calls, state };
}

const shared = (page: Page) => page.locator("#sharedDiscussion");
// Beskjeden står i siden hele tiden, skjult. Krev at den er synlig før teksten leses.
const notice = (page: Page) => page.locator("#courseLinkNotice");
const list = (page: Page) => page.locator("#courseAccordion");

for (const courses of [[], ["c1"]]) {
  test(`eieren med ${courses.length} egne kurs åpner lenka: diskusjonen alene, og svaret sendes`, async ({ page }) => {
    const { calls } = await mock(page, { courses });
    await page.goto(LINK);
    await expect(shared(page).getByRole("heading", { name: "Brannvern" })).toBeVisible();
    await expect(shared(page)).toContainText("Hvor er slukkeren?");
    await expect(shared(page)).toContainText("Jeg finner den ikke.");
    await expect(list(page)).toBeHidden();
    await expect(notice(page)).toBeHidden();

    await shared(page).locator("[data-disc-reply-text]").fill("Ved utgangen.");
    await shared(page).locator("[data-disc-reply-form] button[type=submit]").click();
    await expect(shared(page).locator(".disc-reply")).toContainText("Ved utgangen.");
    // Kurset selv hentes aldri, og tråden hentes én gang.
    expect(calls).toEqual(["GET /api/courses/c9/discussions/t-1", "POST /api/courses/c9/discussions/t-1/replies"]);
  });
}

test("oppfriskning åpner tråden igjen; «Tilbake til Mine kurs» viser lista, og nettleserens tilbake åpner tråden", async ({ page }) => {
  await mock(page, { courses: ["c1"] });
  await page.goto(LINK);
  await expect(shared(page)).toContainText("Hvor er slukkeren?");
  await page.reload();
  await expect(shared(page)).toContainText("Hvor er slukkeren?");

  await page.locator("#courseBackBtn").click();
  await expect(shared(page)).toBeHidden();
  await expect(list(page)).toContainText("Kurs c1");
  await expect(page.locator("#courseBackBar")).toBeHidden();
  await expect(page).toHaveURL(/\/participant$/);

  await page.goBack();
  await expect(shared(page)).toContainText("Hvor er slukkeren?");
  await expect(list(page)).toBeHidden();
  await page.goForward();
  await expect(shared(page)).toBeHidden();
  await expect(list(page)).toContainText("Kurs c1");
});

test("fra lista åpnes et eget kurs, og tilbake-stegene går gjennom lista til tråden", async ({ page }) => {
  await mock(page, { courses: ["c1"] });
  await page.goto(LINK);
  await expect(shared(page)).toContainText("Hvor er slukkeren?");
  await page.locator("#courseBackBtn").click();
  await list(page).locator(".course-accordion-header").first().click();
  await expect(page.locator('.course-accordion-item[data-course-id="c1"].is-focused')).toBeVisible();
  await expect(shared(page)).toBeHidden();
  await page.goBack();
  await expect(page.locator(".course-accordion-item.is-focused")).toHaveCount(0);
  await expect(shared(page)).toBeHidden();
  await page.goBack();
  await expect(shared(page)).toContainText("Hvor er slukkeren?");
  await expect(list(page)).toBeHidden();
});

test("språkbytte gir kursets navn og panelet på det nye språket, også uten egne kurs", async ({ page }) => {
  const { state } = await mock(page);
  await page.goto(LINK);
  await expect(shared(page).getByRole("heading", { name: "Brannvern" })).toBeVisible();
  await page.locator("#localeSelect").selectOption("en-GB");
  await expect(shared(page).getByRole("heading", { name: "Fire safety" })).toBeVisible();
  await expect(shared(page)).toContainText("Discussion");
  await expect(shared(page)).toContainText("Hvor er slukkeren?");

  // Feiler hentingen ved neste bytte, blir diskusjonen stående, uten en beskjed om at den ikke finnes.
  state.status = 500;
  const failed = page.waitForResponse("**/api/courses/c9/discussions/t-1");
  await page.locator("#localeSelect").selectOption("nb");
  await (await failed).finished();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  await expect(shared(page)).toContainText("Hvor er slukkeren?");
  await expect(notice(page)).toBeHidden();
});

test("språket byttes før tråden er hentet: kursets navn kommer på det nye språket", async ({ page }) => {
  await mock(page, { courses: ["c1"] });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  await page.route("**/api/courses/c9/discussions/t-1", async (r: Route) => { if (first) { first = false; await held; } await r.fallback(); });
  await page.goto(LINK);
  await expect(list(page)).toContainText("Kurs c1");
  await page.locator("#localeSelect").selectOption("en-GB");
  release();
  await expect(shared(page).getByRole("heading", { name: "Fire safety" })).toBeVisible();
});

test("er diskusjonen slått av i kurset, kan tråden leses, men verken svar eller nye innlegg tilbys", async ({ page }) => {
  await mock(page, { discussionsEnabled: false });
  await page.goto(LINK);
  await expect(shared(page)).toContainText("Hvor er slukkeren?");
  await expect(shared(page).locator("[data-disc-off]")).toHaveText("Diskusjoner er slått av for dette kurset.");
  await expect(shared(page).locator("[data-disc-reply-form]")).toHaveCount(0);
  await shared(page).locator("[data-disc-back]").click();
  await expect(shared(page).locator("[data-disc-thread]")).toHaveCount(1);
  await expect(shared(page).locator("[data-disc-new]")).toBeHidden();
});

test("kontroll: 404 for den som ikke har tilgang gir beskjeden, og kurslista står", async ({ page }) => {
  await mock(page, { courses: ["c1"], status: 404, error: "course_not_found" });
  await page.goto(LINK);
  await expect(notice(page)).toBeVisible();
  await expect(notice(page)).toContainText(NO_ACCESS);
  await expect(shared(page)).toBeHidden();
  await expect(list(page)).toContainText("Kurs c1");
  await expect(page.locator("#courseBackBar")).toBeHidden();
});

test("tråden finnes ikke lenger: beskjeden sier det, ikke at tilgangen mangler", async ({ page }) => {
  await mock(page, { status: 404, error: "thread_not_found" });
  await page.goto(LINK);
  await expect(notice(page)).toBeVisible();
  await expect(notice(page)).toContainText("Den diskusjonstråden finnes ikke lenger");
});

test("en feil hos tjeneren sies som en feil, og en oppfriskning åpner tråden når den svarer igjen", async ({ page }) => {
  const { state } = await mock(page, { status: 500 });
  await page.goto(LINK);
  await expect(notice(page)).toBeVisible();
  await expect(notice(page)).toContainText("Diskusjonen kunne ikke hentes");
  await expect(notice(page)).not.toContainText("tilgang");
  state.status = 200;
  await page.reload();
  await expect(shared(page)).toContainText("Hvor er slukkeren?");
  await expect(notice(page)).toBeHidden();
});

test("en lenke til bare kurset spør ikke om diskusjonen", async ({ page }) => {
  const { calls } = await mock(page, { courses: ["c1"] });
  await page.goto("/participant?courseId=c9");
  await expect(notice(page)).toBeVisible();
  await expect(notice(page)).toContainText(NO_ACCESS);
  expect(calls).toEqual([]);
});

test("åpner personen et eget kurs og går til lista mens tråden hentes, tar ikke diskusjonen over siden", async ({ page }) => {
  await mock(page, { courses: ["c1"] });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let answered = false;
  await page.route("**/api/courses/c9/discussions/t-1", async (r: Route) => { await held; await r.fallback(); answered = true; });
  await page.goto(LINK);
  await list(page).locator(".course-accordion-header").first().click();
  const focused = page.locator('.course-accordion-item[data-course-id="c1"].is-focused');
  await expect(focused).toBeVisible();
  await expect(page).toHaveURL(/\/participant\?courseId=c1$/); // tråden hører til det andre kurset
  await page.locator("#courseBackBtn").click();
  await expect(focused).toHaveCount(0);
  const response = page.waitForResponse("**/api/courses/c9/discussions/t-1");
  release();
  await (await response).finished();
  await expect.poll(() => answered).toBe(true);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  await expect(shared(page)).toBeHidden();
  await expect(list(page)).toContainText("Kurs c1");
});

test("390 px: ingenting går ut av skjermen, og svarfeltet kan brukes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page, { title: "Brannvernopplæringforalleansatte".repeat(3) });
  await page.goto(LINK);
  await expect(shared(page).locator("[data-disc-reply-text]")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const box = await shared(page).boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "test-results/1216-390.png", fullPage: true });
});
