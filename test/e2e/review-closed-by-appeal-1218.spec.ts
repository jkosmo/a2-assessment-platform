import { expect, test, type Page, type Route } from "@playwright/test";

// #1218: en avgjort anke lukker den manuelle vurderingen av samme innlevering. Har vurdereren saken åpen når det skjer, får hen vite
// hvorfor ingenting ble lagret, og saken går ut av køen. Teksten hen skrev, følger ikke med til neste sak.

const json = (status: number, body: unknown) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

const REVIEWS = ["Modul lukket", "Modul åpen"].map((title, index) => ({
  id: `rev-${index + 1}`, reviewStatus: "IN_REVIEW", triggerReason: "manual", createdAt: "2026-12-19T10:00:00.000Z",
  reviewerId: "me", reviewer: { id: "me", name: "Vurderer", email: "me@x.no" }, reviewedAt: null, overrideDecision: null, overrideReason: null,
  submission: {
    id: `sub-${index + 1}`, submittedAt: "2026-12-19T09:00:00.000Z", deliveryType: "text", rawText: "Et svar.",
    user: { id: "u-1", name: "Kandidat", email: "k@x.no", department: "Fag" },
    module: { id: `m-${index + 1}`, title, titleSearch: [title], description: null },
    moduleVersion: { id: "mv-1" }, mcqAttempts: [], llmEvaluations: [], appeals: [],
    decisions: [{ id: "dec-1", decisionType: "AUTOMATIC", passFailTotal: false, totalScore: 64, finalisedAt: "2026-12-19T10:00:00.000Z", decisionReason: "Auto", decisionReasonCode: null, decisionReasonParams: null }],
  },
}));

async function openReviews(page: Page, locale: string, answer: { error: string }, details: Record<string, unknown> = {}) {
  let closed = false;
  await page.addInitScript((loc) => { try { localStorage.setItem("participant.locale", loc); } catch { /* standardspråk */ } }, locale);
  await page.route("**/participant/config", (r: Route) => r.fulfill(json(200, {
    authMode: "mock", navigation: { items: [], workspaceItems: [] },
    identityDefaults: { reviewer: { userId: "me", email: "me@x.no", name: "Vurderer", roles: ["REVIEWER"] } },
    calibrationWorkspace: { accessRoles: [] },
  })));
  await page.route("**/version", (r: Route) => r.fulfill(json(200, { version: "test" })));
  await page.route("**/api/me", (r: Route) => r.fulfill(json(200, { user: { id: "me", roles: ["REVIEWER"] }, consent: { accepted: true, currentVersion: "1.0" } })));
  await page.route("**/api/queue-counts", (r: Route) => r.fulfill(json(200, { counts: {} })));
  await page.route("**/api/appeals**", (r: Route) => r.fulfill(json(200, { appeals: [] })));
  await page.route("**/api/reviews?**", (r: Route) => r.fulfill(json(200, { reviews: closed ? REVIEWS.slice(1) : REVIEWS })));
  for (const review of REVIEWS) await page.route(`**/api/reviews/${review.id}`, (r: Route) => r.fulfill(json(200, { review: { ...review, ...details } })));
  await page.route("**/api/reviews/rev-1/override", (r: Route) => {
    closed = answer.error === "review_closed_by_appeal";
    return r.fulfill(json(409, { error: answer.error, message: "Server text that must not be shown." }));
  });
  await page.goto("/review");
  await expect(page.locator("#manualReviewQueueBody tr")).toHaveCount(2);
  await page.locator("#manualReviewQueueBody tr", { hasText: "Modul lukket" }).click();
  if (details.reviewStatus) return;
  await expect(page.locator("#overrideReview")).toBeEnabled();
  await page.locator("#manualReviewDetailsSection textarea").fill("En begrunnelse for denne saken.");
  await page.locator("#overrideReview").click();
}

for (const [locale, text] of [
  ["nb", "Anken på denne besvarelsen er avgjort, så den manuelle vurderingen er lukket. Ingenting ble lagret."],
  ["nn", "Anken på dette svaret er avgjord, så den manuelle vurderinga er lukka. Ingenting vart lagra."],
  ["en-GB", "The appeal of this submission has been resolved, so the manual review is closed. Nothing was saved."],
]) {
  test(`anken ble avgjort mens vurdereren skrev (${locale}): grunnen vises, saken går ut av køen, og teksten følger ikke med`, async ({ page }) => {
    await openReviews(page, locale, { error: "review_closed_by_appeal" });
    await expect(page.locator(".toast__message", { hasText: text })).toBeVisible();
    await expect(page.locator("#manualReviewQueueBody tr")).toHaveCount(1);
    await expect(page.locator("#manualReviewQueueBody")).toContainText("Modul åpen");
    await expect(page.locator("#manualReviewDetailsSection textarea")).toHaveValue("");
    await expect(page.locator("#overrideValidationMessage")).toBeEmpty();
  });
}

test("KONTROLL: en sak en annen har tatt over, står i køen, og teksten og feilen står i skjemaet", async ({ page }) => {
  await openReviews(page, "nb", { error: "review_already_assigned" });
  await expect(page.locator("#overrideValidationMessage")).not.toBeEmpty();
  await expect(page.locator("#overrideValidationMessage")).toHaveText("En annen vurderer har tatt saken.");
  await expect(page.locator("#manualReviewQueueBody tr")).toHaveCount(2);
  await expect(page.locator("#manualReviewDetailsSection textarea")).toHaveValue("En begrunnelse for denne saken.");
});

for (const [name, overrideReason, label] of [
  ["av anken", "superseded_by_appeal:app-1", "Lukket fordi anken er avgjort"],
  ["av en ny innlevering (KONTROLL)", "superseded_by_submission:sub-9", "Erstattet av en ny innlevering"],
]) {
  test(`en sak lukket ${name} mens køen sto åpen: merket sier hvorfor, og saken kan ikke tas`, async ({ page }) => {
    await openReviews(page, "nb", { error: "" }, { reviewStatus: "SUPERSEDED", overrideReason });
    await expect(page.locator("#reviewCaseHeaderChips")).toContainText(label);
    await expect(page.locator("#claimReview")).toBeDisabled();
    await expect(page.locator("#overrideReview")).toBeDisabled();
  });
}
