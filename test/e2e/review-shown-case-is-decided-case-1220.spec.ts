import { expect, test, type Page, type Route } from "@playwright/test";

// #1220: saken på skjermen er saken som avgjøres. Før kunne siden velge en ny sak og fortsatt vise den forrige deltakerens
// besvarelse, og da gikk avgjørelsen til feil person. Tre veier dit: søket i køen, to raske klikk, og en treg henting.
//
// Begge køene i `review.js` har samme mønster, så hver test går gjennom begge.

const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const NAMES = ["Anna", "Berit"];
const answerOf = (name: string) => `Besvarelsen til ${name}.`;

type Queue = {
  name: string; role: string; api: string; rows: string; search: string; panel: string; answer: string;
  decide: string; claim: string; decidePath: string; row: (index: number) => Record<string, unknown>; list: string; one: string;
};

const submission = (index: number) => ({
  id: `sub-${index}`, submittedAt: "2026-12-19T09:00:00.000Z", deliveryType: "text", rawText: answerOf(NAMES[index]), status: "UNDER_REVIEW",
  user: { id: `u-${index}`, name: NAMES[index], email: `${NAMES[index].toLowerCase()}@x.no`, department: "Fag" },
  module: { id: `m-${index}`, title: `Modul ${index}`, titleSearch: [`Modul ${index}`], description: null },
  moduleVersion: { id: "mv-1" }, mcqAttempts: [], llmEvaluations: [], appeals: [], manualReviews: [],
  decisions: [{ id: `dec-${index}`, decisionType: "AUTOMATIC", passFailTotal: false, totalScore: 64, finalisedAt: "2026-12-19T10:00:00.000Z", decisionReason: "Auto", decisionReasonCode: null, decisionReasonParams: null }],
});

const QUEUES: Queue[] = [
  {
    name: "manuell vurdering", role: "REVIEWER", api: "reviews", list: "reviews", one: "review", rows: "#manualReviewQueueBody tr",
    search: "#mrQueueSearch", panel: "#manualReviewDetailsSection", answer: "#reviewSubmissionView", decide: "#overrideReview", claim: "#claimReview",
    decidePath: "override",
    row: (index) => ({
      id: `case-${index}`, reviewStatus: "IN_REVIEW", triggerReason: "manual", createdAt: "2026-12-19T10:00:00.000Z", reviewerId: "me",
      reviewer: { id: "me", name: "Behandler", email: "me@x.no" }, reviewedAt: null, overrideDecision: null, overrideReason: null, submission: submission(index),
    }),
  },
  {
    name: "anke", role: "APPEAL_HANDLER", api: "appeals", list: "appeals", one: "appeal", rows: "#appealQueueBody tr",
    search: "#appealQueueSearch", panel: "#appealDetailsSection", answer: "#appealSubmissionView", decide: "#resolveAppeal", claim: "#claimAppeal",
    decidePath: "resolve",
    row: (index) => ({
      id: `case-${index}`, appealStatus: "IN_REVIEW", appealReason: "Uenig.", createdAt: "2026-12-21T10:00:00.000Z", claimedAt: "2026-12-21T11:00:00.000Z",
      resolvedAt: null, resolvedById: "me", resolutionNote: null, resolvedBy: null, sla: { status: "ON_TRACK" },
      appealedBy: { id: `u-${index}`, name: NAMES[index], email: `${NAMES[index].toLowerCase()}@x.no` }, submission: submission(index),
    }),
  },
];

/** Åpner siden. `hold(index)` stopper hentingen av den saken til funksjonen den gir tilbake, kalles. */
async function open(page: Page, queue: Queue) {
  const decided: string[] = [];
  const gates = new Map<string, Promise<void>>();
  const fetched: string[] = [];
  const hold = (index: number) => {
    let release!: () => void;
    gates.set(`case-${index}`, new Promise((resolve) => { release = resolve; }));
    return () => { gates.delete(`case-${index}`); release(); };
  };
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ } });
  await page.route("**/participant/config", (r: Route) => r.fulfill(json({
    authMode: "mock", navigation: { items: [], workspaceItems: [] },
    identityDefaults: { reviewer: { userId: "me", email: "me@x.no", name: "Behandler", roles: [queue.role] } },
    calibrationWorkspace: { accessRoles: [] },
  })));
  await page.route("**/version", (r: Route) => r.fulfill(json({ version: "test" })));
  await page.route("**/api/me", (r: Route) => r.fulfill(json({ user: { id: "me", roles: [queue.role] }, consent: { accepted: true, currentVersion: "1.0" } })));
  await page.route("**/api/queue-counts", (r: Route) => r.fulfill(json({ counts: {} })));
  await page.route("**/api/reviews**", (r: Route) => r.fulfill(json({ reviews: [] })));
  await page.route("**/api/appeals**", (r: Route) => r.fulfill(json({ appeals: [] })));
  await page.route(`**/api/${queue.api}?**`, (r: Route) => r.fulfill(json({ [queue.list]: NAMES.map((_, index) => queue.row(index)) })));
  for (const index of NAMES.keys()) {
    await page.route(`**/api/${queue.api}/case-${index}`, async (r: Route) => {
      await gates.get(`case-${index}`);
      fetched.push(`case-${index}`);
      await r.fulfill(json({ [queue.one]: queue.row(index), sla: { status: "ON_TRACK" } }));
    });
    await page.route(`**/api/${queue.api}/case-${index}/${queue.decidePath}`, (r: Route) => {
      decided.push(`case-${index}`);
      return r.fulfill(json({ [queue.one]: queue.row(index) }));
    });
  }
  await page.goto("/review");
  await expect(page.locator(queue.rows)).toHaveCount(2);
  await expect(page.locator(queue.answer)).toContainText(answerOf("Anna"));
  await expect(page.locator(queue.decide)).toBeEnabled();
  return { decided, fetched, hold };
}

for (const queue of QUEUES) {
  test.describe(`#1220 ${queue.name}: saken på skjermen er saken som avgjøres`, () => {
    test("søket velger en annen sak: den hentes og vises, og avgjørelsen gjelder den", async ({ page }) => {
      const { decided } = await open(page, queue);
      await page.locator(queue.search).fill("Berit");
      await expect(page.locator(queue.rows)).toHaveCount(1);
      await expect(page.locator(queue.answer)).toContainText(answerOf("Berit"));
      await expect(page.locator(queue.panel)).not.toContainText("Anna");
      await page.locator(`${queue.panel} textarea`).fill("En begrunnelse til Berit.");
      await page.locator(queue.decide).click();
      await expect.poll(() => decided).toEqual(["case-1"]);
    });

    test("KONTROLL: søket beholder den valgte saken, teksten og visningen, og henter ikke på nytt", async ({ page }) => {
      const { fetched } = await open(page, queue);
      const before = fetched.length;
      await page.locator(`${queue.panel} textarea`).fill("En påbegynt begrunnelse.");
      await page.locator(queue.search).fill("Anna");
      await expect(page.locator(queue.rows)).toHaveCount(1);
      await expect(page.locator(queue.answer)).toContainText(answerOf("Anna"));
      await expect(page.locator(`${queue.panel} textarea`)).toHaveValue("En påbegynt begrunnelse.");
      await expect(page.locator(queue.decide)).toBeEnabled();
      expect(fetched.length).toBe(before);
    });

    test("mens den neste saken hentes: den forrige deltakeren er borte, og ingenting kan avgjøres", async ({ page }) => {
      const { hold } = await open(page, queue);
      const release = hold(1);
      await page.locator(queue.rows, { hasText: "Berit" }).click();
      await expect(page.locator(queue.decide)).toBeDisabled();
      await expect(page.locator(queue.claim)).toBeDisabled();
      await expect(page.locator(queue.panel)).not.toContainText("Anna");
      release();
      await expect(page.locator(queue.answer)).toContainText(answerOf("Berit"));
      await expect(page.locator(queue.decide)).toBeEnabled();
    });

    test("to raske klikk, og svaret for den første kommer sist: den siste saken blir stående", async ({ page }) => {
      const { hold, fetched } = await open(page, queue);
      const release = hold(0);
      await page.locator(queue.rows, { hasText: "Berit" }).click();
      await expect(page.locator(queue.answer)).toContainText(answerOf("Berit"));
      await page.locator(queue.rows, { hasText: "Anna" }).click();
      await page.locator(queue.rows, { hasText: "Berit" }).click();
      await expect(page.locator(queue.answer)).toContainText(answerOf("Berit"));
      const before = fetched.length;
      const late = page.waitForResponse((response) => response.url().endsWith("/case-0"));
      release();
      await (await late).finished();
      expect(fetched.length).toBeGreaterThan(before);
      // Svaret er framme; gi siden tid til å (ikke) tegne det.
      await page.waitForTimeout(200);
      await expect(page.locator(queue.answer)).toContainText(answerOf("Berit"));
      await expect(page.locator(queue.panel)).not.toContainText("Anna");
    });
  });
}
