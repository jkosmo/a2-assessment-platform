import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { buildMockModuleExport, clickEnabledButton, localizedText, mockCommonApis } from "./admin-content-helpers.js";

// #1217: vurderingskriteriene må finnes på alle tre språk før modulen kan publiseres. Forfatterens vei: Publiser → stopp → «Fyll inn det
// som mangler» → publisert. Og fra Innstillinger: et endret kriterium får nye oversettelser med lagringen.

// Slik skillet leverte dem til og med 2.235.0, og ett som mangler bare nynorsk.
const KRITERIER = {
  reasoning: "0–4: 0 = mangler; 2 = delvis; 4 = full",
  evidence: { nb: "0–2: 0 = ingen; 1 = noe; 2 = alt", "en-GB": "0–2: 0 = none; 1 = some; 2 = all" },
};

const STOPP = {
  error: "publish_blocked_by_validation",
  issues: [{ severity: "blocking", code: "translation_incomplete", message: "rubricCriteria: missing en-GB, nn", field: "rubricCriteria", missingLocales: ["en-GB", "nn"] }],
};

async function aapneModulen(page: Page, kriterier: Record<string, unknown> = KRITERIER) {
  const bunt = buildMockModuleExport({
    id: "module-1",
    title: "Trade unions",
    moduleVersionId: "module-1-version-1",
    assessmentMode: "FREETEXT_ONLY",
    taskText: localizedText("Scenario text"),
    assessorExpectedContent: localizedText("Guidance"),
    mcqQuestions: [],
  });
  bunt.selectedConfiguration.rubricVersion = { id: "rubric-1", versionNo: 1, criteria: kriterier, scalingRule: { max_total: 6, practical_weight: 100 } } as never;
  const state = await mockCommonApis(page, { modules: [{ id: "module-1", title: "Trade unions" }], moduleExports: { "module-1": bunt } });
  const publiseringer = { antall: 0 };
  await page.route("**/api/admin/content/modules/*/module-versions/*/publish", async (route: Route) => {
    publiseringer.antall += 1;
    const stoppet = publiseringer.antall === 1;
    await route.fulfill({ status: stoppet ? 422 : 200, contentType: "application/json", body: JSON.stringify(stoppet ? STOPP : { moduleVersion: { id: "module-1-version-2", versionNo: 2 } }) });
  });
  await page.goto("/admin-content/module/module-1/conversation");
  return { state, publiseringer };
}

async function publiserOgFyll(page: Page) {
  await clickEnabledButton(page, /Publish|Publiser/);
  await clickEnabledButton(page, /Fyll inn det som mangler|Fill in what is missing/);
}

test.describe("#1217 — kriteriene på alle språkene", () => {
  test("bare kriteriene mangler: «Fyll inn det som mangler» fyller hullene, lagrer og publiserer", async ({ page }) => {
    const { state, publiseringer } = await aapneModulen(page);
    await clickEnabledButton(page, /Publish|Publiser/);
    // Meldingen navngir feltet, ikke `rubricCriteria`.
    await expect(page.getByText("Assessment criteria — missing en-GB, nn", { exact: true })).toBeVisible();
    await clickEnabledButton(page, /Fyll inn det som mangler|Fill in what is missing/);
    await expect.poll(() => publiseringer.antall).toBe(2);

    // Språk som har tekst, står. Den rene teksten er norsk, og de to andre er oversatt fra den.
    expect(state.lastModuleVersionBody.rubric.criteria).toEqual({
      reasoning: { nb: KRITERIER.reasoning, nn: `${KRITERIER.reasoning} [nn]`, "en-GB": `${KRITERIER.reasoning} [en-GB]` },
      evidence: { ...KRITERIER.evidence, nn: expect.stringContaining("[nn]") },
    });
    // Hver tekst sendes én gang per språk den mangler, og aldri poeng, vekt eller synlighet.
    const sendt = state.criteriaLocalizationBodies.flatMap((b) => b.criteria.map((c: Record<string, string>) => `${c.id}>${b.targetLocale}`)).sort();
    expect(sendt).toEqual(["evidence>nn", "reasoning>en-GB", "reasoning>nn"]);
    expect(state.lastModuleVersionBody.rubric.scalingRule).toMatchObject({ practical_weight: 100, max_total: 6 });
  });

  test("feiler oversettingen til ett språk, lagres resten, og modulen publiseres ikke", async ({ page }) => {
    const { state, publiseringer } = await aapneModulen(page);
    await page.route("**/api/admin/content/generate/rubric/localize", async (route: Route) => {
      if (route.request().postDataJSON().targetLocale === "nn") {
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "generation_failed" }) });
        return;
      }
      await route.fallback();
    });
    await publiserOgFyll(page);
    await expect.poll(() => state.lastModuleVersionBody?.rubric).toBeTruthy();
    expect(state.lastModuleVersionBody.rubric.criteria).toEqual({
      reasoning: { nb: KRITERIER.reasoning, "en-GB": `${KRITERIER.reasoning} [en-GB]` },
      evidence: KRITERIER.evidence,
    });
    await expect(page.getByText("Could not translate every gap.", { exact: false }).first()).toBeVisible();
    expect(publiseringer.antall).toBe(1);
  });

  test("Innstillinger: feiler oversettingen av et endret kriterium, står språket tomt, og forfatteren får beskjed", async ({ page }) => {
    const { state } = await aapneModulen(page, {
      reasoning: { nb: "0–4: 0 = gammel; 4 = gammel", nn: "0–4: 0 = gamal; 4 = gamal", "en-GB": "0–4: 0 = old; 4 = old" },
    });
    await page.route("**/api/admin/content/generate/rubric/localize", async (route: Route) => {
      const body = route.request().postDataJSON();
      if (body.targetLocale !== "nn") return route.fallback();
      // Slik ruta svarer når oversettelsen mistet et trinn.
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ criteria: [], rejected: ["reasoning"] }) });
    });
    await page.locator("#formTab-settings").click();
    await page.locator(".vk-description").first().fill("0–4: 0 = new; 4 = new");
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => state.lastModuleVersionBody?.rubric).toBeTruthy();
    expect(state.lastModuleVersionBody.rubric.criteria.reasoning.description).toEqual({
      "en-GB": "0–4: 0 = new; 4 = new",
      nb: "0–4: 0 = new; 4 = new [nb]",
    });
    await expect(page.locator(".toast").filter({ hasText: /criteria/i })).toContainText("nn");
  });

  test("Innstillinger: et nytt kriterium skrevet på engelsk lagres som engelsk og oversettes til de to andre", async ({ page }) => {
    const { state } = await aapneModulen(page, {});
    await page.locator("#formTab-settings").click();
    await page.locator(".vk-add").first().click();
    await page.locator(".vk-label").last().fill("Clarity");
    await page.locator(".vk-description").last().fill("0–4: 0 = unclear; 2 = partly; 4 = clear");
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => state.lastModuleVersionBody?.rubric).toBeTruthy();
    const [kriterium] = Object.values(state.lastModuleVersionBody.rubric.criteria) as Array<Record<string, unknown>>;
    expect(kriterium.label).toEqual({ "en-GB": "Clarity", nb: "Clarity [nb]", nn: "Clarity [nn]" });
    expect(kriterium.description).toEqual({
      "en-GB": "0–4: 0 = unclear; 2 = partly; 4 = clear",
      nb: "0–4: 0 = unclear; 2 = partly; 4 = clear [nb]",
      nn: "0–4: 0 = unclear; 2 = partly; 4 = clear [nn]",
    });
  });

  test("kursets publisering sier hva som mangler, og lenker til modulen", async ({ page }) => {
    await mockCommonApis(page, { courses: [{ id: "course-1", title: "Labour rights", certificationLevel: "basic", moduleCount: 1, publishedAt: null }] });
    await page.route("**/api/admin/content/courses/course-1/publish-preview", (route: Route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        courseId: "course-1",
        allPublished: false,
        publishable: false,
        unpublishedItems: [{ type: "MODULE", id: "module-1", title: "Trade unions", publishable: false, blockers: [{ code: "translation_incomplete", message: "Modulen mangler …", field: "rubricCriteria", missingLocales: ["en-GB", "nn"] }] }],
      }),
    }));
    await page.goto("/admin-content/courses");
    await page.locator("#coursesTableBody tr").filter({ hasText: "Labour rights" }).locator('[data-action="publish"]').click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog).toContainText("assessment criteria");
    await expect(dialog).toContainText("en-GB, nn");
    await expect(dialog).not.toContainText("rubricCriteria");
    await expect(dialog.locator(".cascade-publish-fix")).toHaveAttribute("href", "/admin-content/module/module-1/conversation");
  });
});
