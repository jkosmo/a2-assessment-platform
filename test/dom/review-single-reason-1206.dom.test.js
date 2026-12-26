import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// #1206: den ekte review.html og den ekte review.js, med tjeneren byttet ut. Nettlesertesten
// (test/e2e/review-single-reason-1206.spec.ts) går samme vei i en ekte nettleser; denne kjører i den raske runden.
//
// review.js starter seg selv ved import, så fila lastes én gang, og testene bytter ut saken tjeneren svarer med.

const REVIEWED_AT = "2026-12-20T10:00:00.000Z";
const RESOLVED_AT = "2026-12-22T12:00:00.000Z";
const decision = (decisionType, finalisedAt, decisionReason, passFailTotal = false) => ({
  id: `${decisionType}-${finalisedAt}`, decisionType, finalisedAt, decisionReason, passFailTotal, totalScore: 64,
  decisionReasonCode: null, decisionReasonParams: null,
});
const OVERRIDE = decision("MANUAL_OVERRIDE", REVIEWED_AT, "Vurdererens begrunnelse.");
const RESOLUTION = decision("APPEAL_RESOLUTION", RESOLVED_AT, "Ankebehandlerens begrunnelse.", true);
const OLD_REVIEW = {
  id: "rev-0", reviewStatus: "RESOLVED", triggerReason: "manual", reviewerId: "r-1", createdAt: "2026-12-19T10:00:00.000Z",
  reviewedAt: REVIEWED_AT, overrideDecision: "FAIL", overrideReason: "Gammelt internt notat.",
};

let review;
let appeal;
const sent = [];

const submission = (extra) => ({
  id: "sub-1", submittedAt: "2026-12-19T09:00:00.000Z", status: "UNDER_REVIEW", rawText: "Et svar.",
  user: { id: "u-1", name: "Kandidat", email: "k@x.no" }, module: { id: "m-1", title: "Modul 3", titleSearch: [] },
  mcqAttempts: [], llmEvaluations: [], decisions: [], appeals: [], manualReviews: [], ...extra,
});
const makeAppeal = (over = {}, sub = {}) => ({
  id: "ap-1", appealStatus: "IN_REVIEW", appealReason: "Uenig.", createdAt: "2026-12-21T10:00:00.000Z", claimedAt: null,
  resolvedAt: null, resolvedById: "me", resolutionNote: null, appealedBy: { name: "Kandidat", email: "k@x.no" },
  submission: submission({ decisions: [OVERRIDE], manualReviews: [OLD_REVIEW], ...sub }), ...over,
});

function answer(url, options) {
  const p = new URL(url, "http://localhost").pathname;
  if (options?.method === "POST") sent.push({ path: p, body: JSON.parse(options.body) });
  if (p === "/participant/config") {
    return {
      authMode: "mock", navigation: { items: [], workspaceItems: [] }, calibrationWorkspace: { accessRoles: [] },
      identityDefaults: { reviewer: { userId: "me", email: "me@x.no", name: "B", roles: ["REVIEWER", "APPEAL_HANDLER"] } },
    };
  }
  if (p === "/api/me") return { user: { id: "me", roles: ["REVIEWER", "APPEAL_HANDLER"] }, consent: { accepted: true } };
  if (p === "/api/reviews") return { reviews: [review] };
  if (p.startsWith("/api/reviews/")) return { review };
  if (p === "/api/appeals") return { appeals: [appeal] };
  if (p.startsWith("/api/appeals/")) return { appeal };
  return {};
}

const el = (id) => document.getElementById(id);
const click = (id) => el(id).dispatchEvent(new Event("click", { bubbles: true }));
/** Henter køene på nytt, som et språkbytte gjør, og venter til detaljene er tegnet. */
async function reload(locale, ready) {
  el("localeSelect").value = locale;
  el("localeSelect").dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(ready);
}
const showAppeal = (next, text) => {
  appeal = next;
  return reload("nb", () => expect(el("appealDecisionHistory").textContent).toContain(text));
};

let originalFetch;
beforeAll(async () => {
  originalFetch = global.fetch;
  global.fetch = vi.fn(async (url, options) => ({ ok: true, status: 200, text: async () => JSON.stringify(answer(String(url), options)), json: async () => answer(String(url)) }));
  localStorage.setItem("participant.locale", "nb");
  const html = readFileSync(path.join(process.cwd(), "public/review.html"), "utf8");
  document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").querySelector("main").outerHTML;
  review = {
    id: "rev-1", reviewStatus: "IN_REVIEW", triggerReason: "manual", reviewerId: "me", reviewer: { id: "me", name: "B", email: "me@x.no" },
    createdAt: "2026-12-19T10:00:00.000Z", reviewedAt: null, overrideDecision: null, overrideReason: null, submission: submission(),
  };
  appeal = makeAppeal();
  await import("../../public/review.js");
  await vi.waitFor(() => {
    expect(el("overrideReview").disabled).toBe(false);
    expect(el("appealDecisionHistory").textContent).toContain("Uenig.");
  }, { timeout: 5000 });
}, 60_000);
afterAll(() => { global.fetch = originalFetch; });
beforeEach(() => { sent.length = 0; });

describe("#1206: ett felt i hvert skjema", () => {
  for (const [name, section, field, message, button, url] of [
    ["manuell vurdering", "manualReviewDetailsSection", "reviewDecisionReason", "overrideValidationMessage", "overrideReview", "/api/reviews/rev-1/override"],
    ["anke", "appealDetailsSection", "handlerDecisionReason", "resolveValidationMessage", "resolveAppeal", "/api/appeals/ap-1/resolve"],
  ]) {
    it(`${name}: for kort tekst stoppes, og én tekst er nok`, async () => {
      expect(el(section).querySelectorAll("textarea")).toHaveLength(1);
      el(field).value = " kort ";
      click(button);
      await vi.waitFor(() => expect(el(message).textContent).toBe("Begrunnelsen må være minst 5 tegn."));
      expect(el(field).getAttribute("aria-invalid")).toBe("true");
      expect(sent).toEqual([]);

      await vi.waitFor(() => expect(el(button).disabled).toBe(false));
      el(field).value = "Svaret mangler et eksempel.";
      click(button);
      await vi.waitFor(() => expect(sent).toEqual([{ path: url, body: { passFailTotal: true, decisionReason: "Svaret mangler et eksempel." } }]));
    });
  }

  it("feltet og hjelpeteksten finnes på tre språk, og hjelpeteksten er knyttet til feltet", async () => {
    const expected = {
      "en-GB": ["Explanation to the participant", "results page", "email"],
      nn: ["Grunngjeving til deltakaren", "resultatsida", "e-posten"],
      nb: ["Begrunnelse til deltakeren", "resultatsiden", "e-posten"],
    };
    for (const [locale, [label, page, email]] of Object.entries(expected)) {
      await reload(locale, () => expect(document.querySelector('label[for="reviewDecisionReason"]').textContent).toBe(label));
      expect(document.querySelector('label[for="handlerDecisionReason"]').textContent).toBe(label);
      const hint = (id) => el(el(id).getAttribute("aria-describedby").split(" ")[0]).textContent;
      expect(hint("reviewDecisionReason")).toContain(page);
      expect(hint("reviewDecisionReason")).not.toContain(email);
      expect(hint("handlerDecisionReason")).toContain(page);
      expect(hint("handlerDecisionReason")).toContain(email);
    }
  });
});

describe("#1206: ankevisningen henter begrunnelsene fra vedtakene", () => {
  it("en manuell vurdering avgjort før endringen: begrunnelsen fra vedtaket vises", async () => {
    await showAppeal(makeAppeal(), "Vurdererens begrunnelse.");
    expect(el("appealHandlerDetails").textContent).toContain("Begrunnelse for overstyringen: Vurdererens begrunnelse.");
  });

  it("en avgjort anke viser sin egen begrunnelse og sitt eget utfall", async () => {
    await showAppeal(makeAppeal({ appealStatus: "RESOLVED", resolvedAt: RESOLVED_AT }, { decisions: [RESOLUTION, OVERRIDE] }), "Ankebehandlerens begrunnelse.");
    expect(el("appealDecisionHistory").lastElementChild.querySelector(".case-history-decision").textContent).toBe("Bestått");
  });

  it("en ny anke etter en avgjort anke arver ikke begrunnelsen fra den gamle", async () => {
    await showAppeal(makeAppeal({ appealReason: "Anke nummer to." }, { decisions: [RESOLUTION, OVERRIDE] }), "Anke nummer to.");
    expect(el("appealHandlerDetails").textContent.split("=== ")[1]).not.toContain("Ankebehandlerens begrunnelse.");
    expect(el("appealDecisionHistory").textContent).not.toContain("Ankebehandlerens begrunnelse.");
  });

  it("saker erstattet av en ny innlevering viser statusen, ikke merket fra databasen", async () => {
    const marker = "superseded_by_submission:sub-2";
    await showAppeal(makeAppeal(
      { appealStatus: "SUPERSEDED", resolvedAt: RESOLVED_AT, resolutionNote: marker },
      { decisions: [], manualReviews: [{ ...OLD_REVIEW, reviewStatus: "SUPERSEDED", overrideDecision: null, overrideReason: marker }] },
    ), "Erstattet av en ny innlevering");
    const rows = [...el("appealDecisionHistory").querySelectorAll(".case-history-decision")].map((n) => n.textContent);
    // Manuell vurdering, anken da den kom inn (viser ankens status, som før), og avslutningen av anken.
    expect(rows).toEqual(Array(3).fill("Erstattet av en ny innlevering"));
    expect(el("appealDetailsSection").textContent).not.toContain("superseded_by_submission");
  });
});
