import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { mockCommonApis, buildMockModuleExport } from "./admin-content-helpers.js";

// #1223: en modul laget med skillet har kriteriene som ren tekst. Innstillinger viste dem tomme, og en lagring av bare den praktiske
// vekten slettet teksten for KI-vurdereren og deltakeren. Her går forfatterens vei: åpne Innstillinger, endre ett felt, Lagre.

const KRITERIER = {
  reasoning: "0–4: 0 = missing; 2 = partial; 4 = full",
  evidence: { "en-GB": "0–2: 0 = none; 1 = some; 2 = all", nb: "0–2: 0 = ingen; 1 = noe; 2 = alt" },
};

async function aapneInnstillinger(page: Page, kriterier: Record<string, unknown> = KRITERIER) {
  const bunt = buildMockModuleExport({ id: "module-1", title: "Trade unions", moduleVersionId: "module-1-version-1" });
  bunt.selectedConfiguration.rubricVersion = {
    id: "rubric-1",
    versionNo: 1,
    criteria: kriterier,
    scalingRule: { max_total: 8, practical_weight: 70, assessor_notes: "beholdes" },
  } as never;
  const state = await mockCommonApis(page, { modules: [{ id: "module-1", title: "Trade unions" }], moduleExports: { "module-1": bunt } });
  await page.goto("/admin-content/module/module-1/conversation");
  await page.locator("#formTab-settings").click();
  await expect(page.locator("#settingsCriteriaEditor .vk-card")).toHaveCount(Object.keys(kriterier).length);
  return state;
}

test.describe("#1223 — kriterier laget med skillet i Innstillinger", () => {
  test("teksten og skalaen vises, og åpningen er ingen endring", async ({ page }) => {
    await aapneInnstillinger(page);
    await expect(page.locator(".vk-description").first()).toHaveValue(KRITERIER.reasoning);
    await expect(page.locator(".vk-description").last()).toHaveValue(KRITERIER.evidence["en-GB"]);
    await expect(page.locator(".vk-weight-value").first()).toHaveText("4");
    await expect(page.locator(".vk-weight-value").last()).toHaveText("2");
    await expect(page.locator("#formPageDirty")).not.toHaveClass(/is-dirty/);
  });

  test("bare den praktiske vekten endret: kriteriene sendes nøyaktig som de er lagret", async ({ page }) => {
    const state = await aapneInnstillinger(page);
    await page.locator("#settingsPracticalWeight").fill("60");
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => state.lastModuleVersionBody?.rubric).toBeTruthy();
    expect(state.lastModuleVersionBody.rubric).toEqual({
      criteria: KRITERIER,
      scalingRule: { max_total: 8, practical_weight: 60, assessor_notes: "beholdes" },
    });
  });

  test("ett kriterium endret: det andre sendes nøyaktig som det er lagret", async ({ page }) => {
    const state = await aapneInnstillinger(page);
    await page.locator(".vk-description").first().fill("0–4: 0 = nothing; 4 = everything");
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => state.lastModuleVersionBody?.rubric).toBeTruthy();
    const { criteria, scalingRule } = state.lastModuleVersionBody.rubric;
    expect(criteria.reasoning.description).toMatchObject({ "en-GB": "0–4: 0 = nothing; 4 = everything" });
    expect(criteria.reasoning.label).toBe("");
    // The text states the scale, so no number is stored: one would override the scale of every language.
    expect(criteria.reasoning).not.toHaveProperty("maxScore");
    expect(criteria.evidence).toEqual(KRITERIER.evidence);
    expect(scalingRule.max_total).toBe(6);
  });

  test("genereres kriteriene på nytt på engelsk, oversettes de til norsk (#1217)", async ({ page }) => {
    const state = await aapneInnstillinger(page);
    await page.route("**/api/admin/content/generate/rubric", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ rubric: { criteria: [{ id: "evidence", label: "Evidence", description: "0–2: 0 = none; 2 = all sources", maxScore: 2, candidateVisible: true }] } }),
    }));
    await page.locator("#settingsCriteriaEditor .vk-regenerate").click();
    await expect(page.locator("#settingsCriteriaEditor .vk-card")).toHaveCount(1);
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => state.lastModuleVersionBody?.rubric).toBeTruthy();
    const { evidence } = state.lastModuleVersionBody.rubric.criteria;
    expect(evidence.description).toEqual({
      "en-GB": "0–2: 0 = none; 2 = all sources",
      nb: "0–2: 0 = none; 2 = all sources [nb]",
      nn: "0–2: 0 = none; 2 = all sources [nn]",
    });
    expect(evidence).not.toHaveProperty("maxScore");
  });

  test("kontroll: kriterier laget i plattformen — det endrede skrives, det andre står", async ({ page }) => {
    const state = await aapneInnstillinger(page, {
      clarity: { label: "Clarity", description: "Is it clear?", maxScore: 5, weight: 0.5, candidateVisible: true },
      depth: { label: "Depth", description: "Is it deep?", maxScore: 5, weight: 0.5, candidateVisible: false },
    });
    await page.locator(".vk-description").first().fill("Is it very clear?");
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => state.lastModuleVersionBody?.rubric).toBeTruthy();
    const { criteria, scalingRule } = state.lastModuleVersionBody.rubric;
    expect(criteria.depth).toEqual({ label: "Depth", description: "Is it deep?", maxScore: 5, weight: 0.5, candidateVisible: false });
    expect(criteria.clarity).toMatchObject({ maxScore: 5, candidateVisible: true, manuallyEdited: true });
    expect(scalingRule).toMatchObject({ max_total: 10, practical_weight: 70 });
  });
});
