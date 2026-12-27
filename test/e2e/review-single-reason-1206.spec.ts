import { test, expect, type Page, type Route } from "@playwright/test";

// #1206: ett begrunnelsesfelt i hvert skjema. Testen går veien en vurderer og en ankebehandler går: ta saken, skriv én
// tekst, avgjør. Før denne fylte ingen nettlesertest ut skjemaene.
//
// Kallet som sendes, sammenlignes i sin helhet (toEqual), så et gammelt felt som sniker seg inn igjen, gir rødt.

const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const REASON = "Svaret mangler et eksempel på risikovurdering.";
const REVIEWED_AT = "2026-12-20T10:00:00.000Z";
const RESOLVED_AT = "2026-12-22T12:00:00.000Z";

const AUTOMATIC = {
  id: "dec-1", decisionType: "AUTOMATIC", passFailTotal: false, totalScore: 64, finalisedAt: "2026-12-19T10:00:00.000Z",
  decisionReason: "Automatic fail by threshold rules.", decisionReasonCode: "AUTO_FAIL_THRESHOLDS", decisionReasonParams: null,
};
const OVERRIDE = {
  id: "dec-2", decisionType: "MANUAL_OVERRIDE", passFailTotal: false, totalScore: 64, finalisedAt: REVIEWED_AT,
  decisionReason: "Vurdererens begrunnelse til deltakeren.", decisionReasonCode: null, decisionReasonParams: null,
};
const RESOLUTION = {
  id: "dec-3", decisionType: "APPEAL_RESOLUTION", passFailTotal: true, totalScore: 64, finalisedAt: RESOLVED_AT,
  decisionReason: "Ankebehandlerens begrunnelse til deltakeren.", decisionReasonCode: null, decisionReasonParams: null,
};

const submission = (extra: Record<string, unknown>) => ({
  id: "sub-1", submittedAt: "2026-12-19T09:00:00.000Z", deliveryType: "text", rawText: "Et svar.",
  user: { id: "u-1", name: "Kandidat", email: "k@x.no", department: "Fag" },
  module: { id: "m-1", title: "Modul 3", titleSearch: ["Modul 3"], description: null },
  moduleVersion: { id: "mv-1" }, mcqAttempts: [], llmEvaluations: [], ...extra,
});

async function mockShell(page: Page, role: string, locale = "nb") {
  await page.addInitScript((loc) => {
    try { localStorage.setItem("participant.locale", loc); } catch { /* standardspråk */ }
  }, locale);
  await page.route("**/participant/config", (r: Route) => r.fulfill(json({
    authMode: "mock",
    navigation: { items: [], workspaceItems: [] },
    identityDefaults: { reviewer: { userId: "me", email: "me@x.no", name: "Behandler", roles: [role] } },
    calibrationWorkspace: { accessRoles: [] },
  })));
  await page.route("**/version", (r: Route) => r.fulfill(json({ version: "test" })));
  await page.route("**/api/me", (r: Route) => r.fulfill(json({
    user: { id: "me", roles: [role] },
    consent: { accepted: true, currentVersion: "1.0" },
  })));
  await page.route("**/api/queue-counts", (r: Route) => r.fulfill(json({ counts: {} })));
  // Den køen testen ikke handler om, er tom. Testens egne ruter legges til etterpå og går foran.
  await page.route("**/api/reviews**", (r: Route) => r.fulfill(json({ reviews: [] })));
  await page.route("**/api/appeals**", (r: Route) => r.fulfill(json({ appeals: [] })));
}

async function mockReview(page: Page, sent: unknown[]) {
  let status = "OPEN";
  const review = () => ({
    id: "rev-1", reviewStatus: status, triggerReason: "manual", createdAt: "2026-12-19T10:00:00.000Z",
    reviewerId: status === "OPEN" ? null : "me", reviewer: status === "OPEN" ? null : { id: "me", name: "Behandler", email: "me@x.no" },
    reviewedAt: status === "RESOLVED" ? REVIEWED_AT : null, overrideDecision: null, overrideReason: null,
    submission: submission({ status: "UNDER_REVIEW", decisions: [AUTOMATIC], appeals: [] }),
  });
  await page.route("**/api/reviews?**", (r: Route) => r.fulfill(json({ reviews: status === "RESOLVED" ? [] : [review()] })));
  await page.route("**/api/reviews/rev-1", (r: Route) => r.fulfill(json({ review: review() })));
  await page.route("**/api/reviews/rev-1/claim", (r: Route) => { status = "IN_REVIEW"; return r.fulfill(json({ review: review() })); });
  await page.route("**/api/reviews/rev-1/override", (r: Route) => {
    sent.push(r.request().postDataJSON());
    status = "RESOLVED";
    return r.fulfill(json({ review: review(), overrideDecision: OVERRIDE }));
  });
}

async function mockAppeal(page: Page, sent: unknown[], over: { appeal?: Record<string, unknown>; submission?: Record<string, unknown> } = {}) {
  let status = "OPEN";
  const appeal = () => ({
    id: "ap-1", appealStatus: status, appealReason: "Uenig i vurderingen.", createdAt: "2026-12-21T10:00:00.000Z",
    claimedAt: status === "OPEN" ? null : "2026-12-21T11:00:00.000Z", resolvedAt: null, resolvedById: status === "OPEN" ? null : "me",
    resolutionNote: null, appealedBy: { id: "u-1", name: "Kandidat", email: "k@x.no" }, resolvedBy: null, sla: { status: "ON_TRACK" },
    submission: submission({ decisions: [OVERRIDE, AUTOMATIC], manualReviews: [], ...over.submission }),
    ...over.appeal,
  });
  await page.route("**/api/appeals?**", (r: Route) => r.fulfill(json({ appeals: status === "RESOLVED" ? [] : [appeal()] })));
  await page.route("**/api/appeals/ap-1", (r: Route) => r.fulfill(json({ appeal: appeal(), sla: { status: "ON_TRACK" } })));
  await page.route("**/api/appeals/ap-1/claim", (r: Route) => { status = "IN_REVIEW"; return r.fulfill(json({ appeal: appeal() })); });
  await page.route("**/api/appeals/ap-1/resolve", (r: Route) => {
    sent.push(r.request().postDataJSON());
    status = "RESOLVED";
    return r.fulfill(json({ appeal: appeal(), resolutionDecision: RESOLUTION }));
  });
}

test.describe("#1206: én begrunnelse til deltakeren", () => {
  test("manuell vurdering: for kort tekst stoppes, så avgjøres saken med én tekst", async ({ page }) => {
    const sent: unknown[] = [];
    await mockShell(page, "REVIEWER");
    await mockReview(page, sent);
    await page.goto("/review");
    await expect(page.locator("#manualReviewQueueBody")).toContainText("Modul 3");
    await expect(page.locator("#manualReviewDetailsSection textarea")).toHaveCount(1);

    await page.locator("#claimReview").click();
    await expect(page.locator("#overrideReview")).toBeEnabled();

    const field = page.locator("#manualReviewDetailsSection").getByLabel("Begrunnelse til deltakeren");
    await expect(field).toHaveAccessibleDescription("Deltakeren ser denne teksten på resultatsiden.");

    await field.fill("kort");
    await page.locator("#overrideReview").click();
    await expect(page.locator("#overrideValidationMessage")).toHaveText("Begrunnelsen må være minst 5 tegn.");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    expect(sent, "en for kort tekst skal ikke sendes").toEqual([]);

    await field.fill(REASON);
    await page.locator("#reviewPassFailTotal").selectOption("false");
    await page.locator("#overrideReview").click();
    await expect.poll(() => sent).toEqual([{ passFailTotal: false, decisionReason: REASON }]);
    await expect(page.locator("#manualReviewQueueBody")).not.toContainText("Modul 3");
  });

  test("anke: for kort tekst stoppes, så avgjøres saken med én tekst", async ({ page }) => {
    const sent: unknown[] = [];
    await mockShell(page, "APPEAL_HANDLER");
    await mockAppeal(page, sent);
    await page.goto("/review");
    await expect(page.locator("#appealQueueBody")).toContainText("Modul 3");
    await expect(page.locator("#appealDetailsSection textarea")).toHaveCount(1);

    await page.locator("#claimAppeal").click();
    await expect(page.locator("#appealCaseHeaderChips")).toContainText("Under behandling");

    const field = page.locator("#appealDetailsSection").getByLabel("Begrunnelse til deltakeren");
    await expect(field).toHaveAccessibleDescription("Deltakeren ser denne teksten på resultatsiden og i e-posten om utfallet av anken.");

    await field.fill("kort");
    await page.locator("#resolveAppeal").click();
    await expect(page.locator("#resolveValidationMessage")).toHaveText("Begrunnelsen må være minst 5 tegn.");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    expect(sent, "en for kort tekst skal ikke sendes").toEqual([]);

    await field.fill(REASON);
    await page.locator("#handlerPassFailTotal").selectOption("true");
    await page.locator("#resolveAppeal").click();
    await expect.poll(() => sent).toEqual([{ passFailTotal: true, decisionReason: REASON }]);
    await expect(page.locator("#appealQueueBody")).not.toContainText("Modul 3");
  });

  for (const [locale, label, description] of [
    ["nn", "Grunngjeving til deltakaren", "Deltakaren ser denne teksten på resultatsida og i e-posten om utfallet av anken."],
    ["en-GB", "Explanation to the participant", "The participant sees this text on the results page and in the email about the outcome of the appeal."],
  ]) {
    test(`feltet og hjelpeteksten på ${locale}`, async ({ page }) => {
      await mockShell(page, "APPEAL_HANDLER", locale);
      await mockAppeal(page, []);
      await page.goto("/review");
      await expect(page.locator("#appealQueueBody")).toContainText("Modul 3");
      await expect(page.locator("#appealDetailsSection").getByLabel(label)).toHaveAccessibleDescription(description);
    });
  }

  test("ankebehandleren ser begrunnelsen fra den manuelle vurderingen i en sak avgjort før endringen", async ({ page }) => {
    await mockShell(page, "APPEAL_HANDLER");
    await mockAppeal(page, [], {
      submission: {
        manualReviews: [{
          id: "rev-1", reviewStatus: "RESOLVED", triggerReason: "manual", reviewerId: "r-1", createdAt: "2026-12-19T10:00:00.000Z",
          reviewedAt: REVIEWED_AT, overrideDecision: "FAIL", overrideReason: "Det gamle interne notatet.",
        }],
      },
    });
    await page.goto("/review");
    await expect(page.locator("#appealDecisionHistory")).toContainText("Vurdererens begrunnelse til deltakeren.");
    await expect(page.locator("#appealHandlerDetails")).toContainText("Begrunnelse for overstyringen: Vurdererens begrunnelse til deltakeren.");
  });

  // #1218: en sak lukket av anken har samme status i databasen som en erstattet av et nytt forsøk. Teksten må skille dem.
  for (const [marker, text] of [
    ["superseded_by_submission:sub-2", "Erstattet av en ny innlevering"],
    ["superseded_by_appeal:ap-1", "Lukket fordi anken er avgjort"],
  ]) {
    test(`en manuell vurdering lukket uten vedtak viser «${text}», ikke merket fra databasen`, async ({ page }) => {
      await mockShell(page, "APPEAL_HANDLER");
      await mockAppeal(page, [], {
        submission: {
          manualReviews: [{
            id: "rev-1", reviewStatus: "SUPERSEDED", triggerReason: "manual", reviewerId: null, createdAt: "2026-12-19T10:00:00.000Z",
            reviewedAt: "2026-12-20T15:00:00.000Z", overrideDecision: null, overrideReason: marker,
          }],
        },
      });
      await page.goto("/review");
      await expect(page.locator("#appealDecisionHistory")).toContainText(text);
      await expect(page.locator("#appealHandlerDetails")).toContainText(`: ${text}`);
      await expect(page.locator("#appealDetailsSection")).not.toContainText("superseded_by_");
    });
  }
});
