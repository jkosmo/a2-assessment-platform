import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function readFile(relativePath) {
  return fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

describe("workspace validation accessibility", () => {
  it("shared CSS defines hint and validation state classes", () => {
    const css = readFile("public/static/shared.css");

    // Smoke: class names exist — not tied to formatting or brace style
    expect(css).toContain(".hint");
    expect(css).toContain(".field-error");
    expect(css).toContain(".field-warning");
    expect(css).toContain(".field-success");
    expect(css).toContain(".is-invalid");

    // Smoke: hint pseudo-element carries an icon character (ℹ U+2139)
    expect(css).toContain("\\2139");
  });

  it("keeps validation wiring for participant and reviewer validation fields", () => {
    const participantHtml = readFile("public/participant.html");
    // Accessibility: module selection and submission validation must remain wired up
    expect(participantHtml).toContain('aria-describedby="moduleSelectionHint"');
    expect(participantHtml).toContain('id="submissionValidationHint"');
    // Testgjennomgangen 2026-11 (avsnitt 2): at `selectedModuleGuidanceText` er borte, sjekkes i
    // test/participant-console-config.test.ts (den serverte sida).

    const reviewHtml = readFile("public/review.html");
    expect(reviewHtml).toContain('aria-describedby="handlerDecisionReasonHint resolveValidationMessage"');
    expect(reviewHtml).toContain('aria-describedby="reviewDecisionReasonHint overrideValidationMessage"');
    expect(reviewHtml).toContain('id="reviewActionSequenceHint"');
  });

  it("exposes course surfaces in participant, admin-content, and results workspaces", () => {
    const participantHtml = readFile("public/participant.html");
    // Course accordion mount point must exist for the participant course flow
    expect(participantHtml).toContain('id="courseAccordion"');

    // #896 S3c: courses used to be a TAB inside the advanced editor (`tabKurs` / `coursesTab`).
    // That page is deleted and both ids are gone from the codebase — courses have had their own
    // workspace at /admin-content/courses since #325. Assert the surface that actually exists.
    const coursesHtml = readFile("public/admin-content-courses.html");
    expect(coursesHtml).toContain('id="pageContent"');
    expect(coursesHtml).toContain('id="navKurs"');

    const resultsHtml = readFile("public/results.html");
    // Course report body must be present in the results workspace
    expect(resultsHtml).toContain('id="courseReportBody"');
    expect(resultsHtml).toContain('id="participantBody"');
    expect(resultsHtml).toContain('id="courseLearnerBody"');
    expect(resultsHtml).not.toContain('data-i18n="results.courses.detail.failedModules"');
    expect(resultsHtml).not.toContain('data-i18n="results.courses.detail.underReviewModules"');
  });

  it("keeps runtime alert and invalid-field hooks for validation errors", () => {
    const participantJs = readFile("public/participant.js");
    // Smoke: CSS class names are referenced — not tied to exact classList API call pattern
    expect(participantJs).toContain("field-error");
    expect(participantJs).toContain("field-success");
    expect(participantJs).toContain("is-invalid");
    expect(participantJs).toContain("alert");

    const reviewJs = readFile("public/review.js");
    expect(reviewJs).toContain("field-error");
    expect(reviewJs).toContain("is-invalid");
    expect(reviewJs).toContain("alert");
    // Contract: reviewer identity functions exist (owns the claim-check logic)
    expect(reviewJs).toContain("isSelectedReviewClaimedByCurrentUser");
    expect(reviewJs).toContain("getCurrentReviewerEmail");
  });
});
