import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";
import { buildMockModuleExport, clickEnabledButton, localizedText, mockCommonApis } from "./admin-content-helpers.js";

// #1177 skive 4 (doc/design/PLAN_1177_MODUL_TITTEL_I_UTKASTET.md, «4. Oversettingen»): lagringen i modulens Rediger oversetter bare
// det som er endret siden sist lagret, fra språket som ble endret, og et språk som ikke ble oversatt, står TOMT i det som lagres.
// Påstandene er på det som SENDES: kallene til oversetterne og lagringen (POST …/versions).

const MODULE = "module-1";

const question = (n: number) => ({
  stem: localizedText(`Question ${n}`),
  options: [localizedText(`A${n}`), localizedText(`B${n}`)],
  correctAnswer: localizedText(`B${n}`),
  rationale: localizedText(`Because ${n}`),
});

type Calls = {
  draft: Array<Record<string, any>>;
  sections: Array<Record<string, any>>;
  mcq: Array<Record<string, any>>;
  versions: Array<Record<string, any>>;
};

async function setup(page: Page, opts: {
  assessmentMode?: string;
  mcqQuestions?: ReturnType<typeof question>[];
  failLocale?: string;
  conflict?: boolean;
  title?: Record<string, string>;
  locale?: string;
} = {}) {
  const moduleExport = buildMockModuleExport({
    id: MODULE,
    title: "Risiko",
    moduleVersionId: "module-1-version-1",
    taskText: localizedText("Scenario"),
    assessorExpectedContent: localizedText("Guidance"),
    description: localizedText("Beskrivelse"),
    assessmentMode: opts.assessmentMode ?? "FREETEXT_PLUS_MCQ",
    mcqQuestions: opts.mcqQuestions ?? [question(1), question(2)],
  });
  if (opts.title) moduleExport.module.title = opts.title;
  await mockCommonApis(page, { modules: [{ id: MODULE, title: "Risiko", activeVersion: { versionNo: 1 } }], moduleExports: { [MODULE]: moduleExport } });
  const calls: Calls = { draft: [], sections: [], mcq: [], versions: [] };
  // Registrert etter mockCommonApis: disse ser kallet først, og sender det videre til mocken (eller avviser målspråket som feiler).
  const record = (list: Array<Record<string, any>>) => async (route: Route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    list.push(body);
    if (opts.failLocale && body.targetLocale === opts.failLocale) {
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "generation_failed", message: "x" }) });
    }
    return route.fallback();
  };
  await page.route("**/api/admin/content/generate/module-draft/localize", record(calls.draft));
  await page.route("**/api/admin/content/sections/localize", record(calls.sections));
  await page.route("**/api/admin/content/generate/mcq/localize", record(calls.mcq));
  await page.route("**/api/admin/content/modules/*/versions", async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    calls.versions.push(route.request().postDataJSON() as Record<string, any>);
    if (opts.conflict) {
      return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "module_changed", message: "Modulen er lagret et annet sted." }) });
    }
    return route.fallback();
  });
  await page.addInitScript((locale) => { try { localStorage.setItem("participant.locale", locale); } catch { /* ignore */ } }, opts.locale ?? "nb");
  await page.goto(`/admin-content/module/${MODULE}/conversation`);
  await expect(page.locator("#previewEditTaskText")).toHaveValue(/Scenario/);
  return { calls, moduleExport };
}

async function save(page: Page, calls: Calls, count = 1) {
  await page.locator("#formSaveBtn").click();
  await expect.poll(() => calls.versions.length, { timeout: 10000 }).toBe(count);
  return calls.versions[count - 1];
}

test.describe("#1177 skive 4 — modulens lagring oversetter bare det som er endret", () => {
  test("en tømt beskrivelse sendes som null (gjennomgangen av skive 4: mutasjonen overlevde)", async ({ page }) => {
    const { calls } = await setup(page);
    await page.locator("#previewEditDescription").fill("");
    const body = await save(page, calls);
    expect(body.replaceText).toBe(true);
    expect(body.description).toBeNull();
  });

  test("ingen endret tekst: ingen oversetting; lagringen sender det lagrede, som hele kart", async ({ page }) => {
    const { calls } = await setup(page);
    // Skrevet, tatt med til Innstillinger (utkastet), tilbake og satt tilbake: ulagret, men ingen tekst er endret.
    await page.locator("#previewEditTitle").fill("Midlertidig");
    await page.locator("#formTab-settings").click();
    await page.locator("#formTab-edit").click();
    await expect(page.locator("#previewEditTitle")).toHaveValue("Midlertidig");
    await page.locator("#previewEditTitle").fill("Risiko (NB)");
    const body = await save(page, calls);

    expect(calls.draft).toEqual([]);
    expect(calls.sections).toEqual([]);
    expect(calls.mcq).toEqual([]);
    expect(body.replaceText).toBe(true);
    expect(body.title).toEqual(localizedText("Risiko"));
    expect(body.description).toEqual(localizedText("Beskrivelse"));
    expect(body.taskText).toEqual(localizedText("Scenario"));
    expect(body.mcqSet.questions).toEqual([question(1), question(2)]);
  });

  test("bare bokmålstittelen er endret: bare tittelen oversettes; brødteksten og spørsmålene sendes som lagret", async ({ page }) => {
    const { calls } = await setup(page);
    await page.locator("#previewEditTitle").fill("Ny tittel");
    const body = await save(page, calls);

    expect(calls.draft).toEqual([]);
    expect(calls.mcq).toEqual([]);
    expect(calls.sections.map((c) => [c.title, c.bodyMarkdown, c.sourceLocale, c.targetLocale])).toEqual([
      ["Ny tittel", undefined, "nb", "nn"],
      ["Ny tittel", undefined, "nb", "en-GB"],
    ]);
    expect(body.replaceText).toBe(true);
    expect(body.title).toEqual({ nb: "Ny tittel", nn: "Ny tittel [nn]", "en-GB": "Ny tittel [en-GB]" });
    expect(body.description).toEqual(localizedText("Beskrivelse"));
    expect(body.taskText).toEqual(localizedText("Scenario"));
    expect(body.assessorExpectedContent).toEqual(localizedText("Guidance"));
    expect(body.mcqSet.questions).toEqual([question(1), question(2)]);
  });

  test("bare oppgaveteksten er endret: tittelen oversettes ikke, og bare oppgaveteksten tas fra svaret", async ({ page }) => {
    const { calls } = await setup(page);
    await page.locator("#previewEditTaskText").fill("Nytt scenario");
    const body = await save(page, calls);

    expect(calls.sections).toEqual([]);
    expect(calls.draft.map((c) => [c.title, c.taskText, c.sourceLocale, c.targetLocale])).toEqual([
      [undefined, "Nytt scenario", "nb", "nn"],
      [undefined, "Nytt scenario", "nb", "en-GB"],
    ]);
    expect(body.title).toEqual(localizedText("Risiko"));
    expect(body.taskText).toEqual({ nb: "Nytt scenario", nn: "Nytt scenario [nn]", "en-GB": "Nytt scenario [en-GB]" });
    // Mocken svarer med en oversatt veiledning også; den var ikke endret og sendes som lagret.
    expect(body.assessorExpectedContent).toEqual(localizedText("Guidance"));
  });

  test("ett spørsmål er endret: bare det går til oversetteren; det andre sendes som lagret", async ({ page }) => {
    const { calls } = await setup(page);
    await page.locator("#previewEditMcqStem1").fill("Nytt spørsmål?");
    const body = await save(page, calls);

    expect(calls.draft).toEqual([]);
    expect(calls.sections).toEqual([]);
    expect(calls.mcq.map((c) => [c.targetLocale, c.questions.map((q: any) => q.stem)])).toEqual([
      ["nn", ["Nytt spørsmål?"]],
      ["en-GB", ["Nytt spørsmål?"]],
    ]);
    expect(body.mcqSet.questions[0]).toEqual(question(1));
    expect(body.mcqSet.questions[1].stem).toEqual({ nb: "Nytt spørsmål?", nn: "Nytt spørsmål? [nn]", "en-GB": "Nytt spørsmål? [en-GB]" });
    // Fasiten er et av alternativene på hvert språk.
    expect(body.mcqSet.questions[1].correctAnswer).toEqual(body.mcqSet.questions[1].options[1]);
  });

  test("nynorsk feiler: tittelen, beskrivelsen og oppgaveteksten lagres uten nynorsk, og meldingen nevner nn", async ({ page }) => {
    const { calls } = await setup(page, { failLocale: "nn" });
    await page.locator("#previewEditTitle").fill("Ny tittel");
    await page.locator("#previewEditDescription").fill("Ny beskrivelse");
    await page.locator("#previewEditTaskText").fill("Nytt scenario");
    await page.locator("#previewEditMcqStem0").fill("Nytt spørsmål?");
    const body = await save(page, calls);

    expect(body.replaceText).toBe(true);
    expect(body.title).toEqual({ nb: "Ny tittel", "en-GB": "Ny tittel [en-GB]" });
    expect(body.description).toEqual({ nb: "Ny beskrivelse", "en-GB": "Ny beskrivelse [en-GB]" });
    expect(body.taskText).toEqual({ nb: "Nytt scenario", "en-GB": "Nytt scenario [en-GB]" });
    // Den urørte veiledningen står med alle språk; det endrede spørsmålet uten nynorsk.
    expect(body.assessorExpectedContent).toEqual(localizedText("Guidance"));
    expect(body.mcqSet.questions[0].stem).toEqual({ nb: "Nytt spørsmål?", "en-GB": "Nytt spørsmål? [en-GB]" });
    expect(body.mcqSet.questions[1]).toEqual(question(2));
    await expect(page.getByText(/Ikke oversatt til: nn\./).first()).toBeVisible();
  });

  test("et felt skjemaet viste på et reservespråk, og som ikke er rørt, lagres ikke som det språket og oversettes ikke", async ({ page }) => {
    // Tittelen finnes bare på bokmål; skjemaet står på nynorsk og viser bokmålstittelen.
    const { calls } = await setup(page, { title: { nb: "Risiko" }, locale: "nn" });
    await expect(page.locator("#previewEditTitle")).toHaveValue("Risiko");
    await page.locator("#previewEditTaskText").fill("Nytt scenario");
    const body = await save(page, calls);

    expect(calls.sections).toEqual([]);
    expect(body.title).toEqual({ nb: "Risiko" });
    expect(calls.draft.map((c) => [c.taskText, c.sourceLocale, c.targetLocale])).toEqual([
      ["Nytt scenario", "nn", "nb"],
      ["Nytt scenario", "nn", "en-GB"],
    ]);
  });

  test("fanebytte og så lagring: spørsmålenes andre språk står (#902-klassen)", async ({ page }) => {
    const { calls } = await setup(page);
    await page.locator("#previewEditMcqStem0").fill("Nytt spørsmål?");
    // Forhåndsvisningen tegner det ulagrede utkastet, og Rediger tegnes på nytt fra det.
    await page.locator("#formTab-preview").click();
    await expect(page.locator(".preview-pane")).toContainText("Nytt spørsmål?");
    await page.locator("#formTab-edit").click();
    await expect(page.locator("#previewEditMcqStem0")).toHaveValue("Nytt spørsmål?");
    const body = await save(page, calls);

    // Bare det endrede spørsmålet oversettes; det urørte er ikke blitt «endret» av fanebyttet.
    expect(calls.mcq.map((c) => c.questions.length)).toEqual([1, 1]);
    expect(body.mcqSet.questions[1]).toEqual(question(2));
    expect(body.mcqSet.questions[0].stem).toEqual({ nb: "Nytt spørsmål?", nn: "Nytt spørsmål? [nn]", "en-GB": "Nytt spørsmål? [en-GB]" });
    // Det endrede spørsmålet oversettes helt fra bokmål (alternativene med).
    expect(body.mcqSet.questions[0].options[0]).toEqual({ nb: "A1 (NB)", nn: "A1 (NB) [nn]", "en-GB": "A1 (NB) [en-GB]" });
  });

  test("generert utkast, så en endring på bokmål: endringen oversettes", async ({ page }) => {
    const { calls } = await setup(page, { assessmentMode: "FREETEXT_ONLY", mcqQuestions: [] });
    await page.route("**/api/admin/content/generate/rubric", (route: Route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({ rubric: { criteria: [] } }),
    }));
    await clickEnabledButton(page, /^Generate content$|^Generer innhold$/);
    await page.locator("#dialogGenerate .chat-textarea").fill("Kildenotater.");
    await page.locator("#dialogGenerate .chat-submit-btn").click();
    await expect(page.locator("#dialogGeneratePlan")).toBeVisible({ timeout: 10000 });
    await page.locator('#dialogGeneratePlan [data-bp-action="use"]').click();
    await expect(page.locator("#previewEditTaskText")).toHaveValue(/^Scenario for /, { timeout: 15000 });
    // Genereringen oversatte utkastet (to kall); det teller ikke med under.
    await expect.poll(() => calls.draft.length).toBe(2);
    const generated = calls.draft.length;

    await page.locator("#previewEditTaskText").fill("Rettet scenario");
    const body = await save(page, calls);

    expect(calls.draft.slice(generated).map((c) => [c.taskText, c.targetLocale])).toEqual([
      ["Rettet scenario", "nn"],
      ["Rettet scenario", "en-GB"],
    ]);
    expect(body.taskText).toEqual({ nb: "Rettet scenario", nn: "Rettet scenario [nn]", "en-GB": "Rettet scenario [en-GB]" });
    // Tittelen var ikke endret.
    expect(body.title).toEqual(localizedText("Risiko"));
  });

  test("409 module_changed: fanen viser ikke oversettelsene som lagret, og neste Lagre oversetter igjen", async ({ page }) => {
    const { calls } = await setup(page, { conflict: true });
    await page.locator("#previewEditTitle").fill("Ny tittel");
    const body = await save(page, calls);
    expect(body.title).toEqual({ nb: "Ny tittel", nn: "Ny tittel [nn]", "en-GB": "Ny tittel [en-GB]" });

    // På nynorsk står den lagrede nynorsktittelen i fanen, ikke oversettelsen som ble avvist.
    await page.locator('[data-form-locale="nn"]').click();
    await expect(page.locator(".preview-pane")).toContainText("Risiko (NN)");
    await expect(page.locator(".preview-pane")).not.toContainText("[nn]");
    await page.locator('[data-form-locale="nb"]').click();
    await expect(page.locator(".preview-pane")).toContainText("Ny tittel");

    // Lagre igjen: endringen er fortsatt ulagret og oversettes på nytt, og tittelen sendes fortsatt som hele kartet.
    const sectionsBefore = calls.sections.length;
    const again = await save(page, calls, 2);
    expect(calls.sections.length).toBe(sectionsBefore + 2);
    expect(again.replaceText).toBe(true);
    expect(again.title).toEqual({ nb: "Ny tittel", nn: "Ny tittel [nn]", "en-GB": "Ny tittel [en-GB]" });
  });
});
