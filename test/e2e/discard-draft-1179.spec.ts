import { expect, test, type Page, type Route } from "@playwright/test";
import { buildMockModuleExport, mockCommonApis, revealRowAction } from "./admin-content-helpers.js";

// #1179 (doc/design/PLAN_1179_FORKAST_UTKAST.md): «Forkast utkast» for moduler og seksjoner, i lista og i hodet. Knappen vises bare
// når tjeneren sier at noe kan forkastes (`discardable`) og leseren kan styre elementet. Påstandene er på det som SENDES (kroppen
// med det fanen eller raden så) og det som VISES etterpå (bekreftelsen, meldingen, lista eller hodet lastet på nytt).

const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const nb = (page: Page) => page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ } });
const L3 = (text: string) => JSON.stringify({ nb: text, nn: text, "en-GB": text });
const rad = (page: Page, id: string) => page.locator(`tr[data-row-id="${id}"]`);
const toast = (page: Page) => page.locator("#toastRegion");

/** Svarer på nettleserens spørsmål og husker teksten. `answer: false` er Avbryt. */
function answerDialogs(page: Page, answer = true) {
  const messages: string[] = [];
  page.on("dialog", (dialog) => {
    messages.push(dialog.message());
    void (answer ? dialog.accept() : dialog.dismiss()).catch(() => {});
  });
  return messages;
}

/** POST-ene til forkastingen, med kroppen; svaret gis av `reply`. */
async function recordDiscard(page: Page, pattern: string, reply: (route: Route) => Promise<void> | void) {
  const sent: Array<Record<string, unknown>> = [];
  await page.route(pattern, async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent.push(route.request().postDataJSON() as Record<string, unknown>);
    return reply(route);
  });
  return sent;
}

const CHANGED = (code: string) => json({ error: code, message: "x" }, 409);

// ---------------------------------------------------------------------------
// Modullista
// ---------------------------------------------------------------------------

const MODULE_STORED_TITLE = JSON.stringify({ nb: "Risikovurdering", nn: "Risikovurdering", "en-GB": "Risk assessment" });
const MODULER = [
  { id: "mod-utkast", title: "Risikovurdering", titleLocales: ["nb", "nn", "en-GB"], status: "published_with_draft", courseCount: 0, activeVersionNo: 5, latestVersionNo: 6, storedTitle: MODULE_STORED_TITLE, discardable: { keepsVersionNo: 5 } },
  { id: "mod-nummer", title: "Sikkerhetskultur", titleLocales: ["nb", "nn", "en-GB"], status: "published_with_draft", courseCount: 0, activeVersionNo: 7, activeVersionMajor: 2, activeVersionMinor: 1, latestVersionNo: 8, storedTitle: "Sikkerhetskultur", discardable: { keepsVersionNo: 7 } },
  // Publisert med en nyere versjon som ikke kan forkastes (tjeneren sier null): ingen knapp, selv om merket sier «Nyere utkast».
  { id: "mod-ingen", title: "Avvik", titleLocales: ["nb", "nn", "en-GB"], status: "published_with_draft", courseCount: 0, activeVersionNo: 2, latestVersionNo: 3, storedTitle: "Avvik", discardable: null },
  { id: "mod-annen", title: "Andres modul", titleLocales: ["nb", "nn", "en-GB"], status: "published_with_draft", courseCount: 0, activeVersionNo: 1, latestVersionNo: 2, storedTitle: "Andres modul", discardable: { keepsVersionNo: 1 }, canManage: false },
];

async function openLibrary(page: Page) {
  await mockCommonApis(page, { libraryModules: MODULER as never });
  await nb(page);
  const loads = { count: 0 };
  page.on("request", (req) => { if (req.url().includes("/api/admin/content/modules/library")) loads.count += 1; });
  await page.goto("/admin-content");
  await expect(rad(page, "mod-utkast")).toBeVisible();
  return loads;
}

test.describe("#1179 — «Forkast utkast» i modullista", () => {
  test("knappen står bare når tjeneren sier at noe kan forkastes, og leseren kan styre modulen", async ({ page }) => {
    await openLibrary(page);
    await expect(rad(page, "mod-utkast").locator('[data-action="discard-draft"]')).toHaveCount(1);
    await expect(rad(page, "mod-ingen").locator('[data-action="discard-draft"]')).toHaveCount(0);
    await expect(rad(page, "mod-annen").locator('[data-action="discard-draft"]')).toHaveCount(0);
    // Fast rekkefølge under «Mer»: … Eksporter · Forkast utkast · Avpubliser · Arkiver.
    const knapp = await revealRowAction(page, rad(page, "mod-utkast").locator('[data-action="discard-draft"]'));
    await expect(knapp).toHaveText("Forkast utkast");
    await expect(rad(page, "mod-utkast").locator(".row-more-menu > .row-action-btn")).toHaveText(["Døp om", "Dupliser", "Eksporter", "Forkast utkast", "Avpubliser", "Arkiver"]);
  });

  test("bekreftelsen nevner versjonen deltakerne fortsatt ser; kroppen er det raden så; lista lastes på nytt", async ({ page }) => {
    const loads = await openLibrary(page);
    const messages = answerDialogs(page);
    const sent = await recordDiscard(page, "**/api/admin/content/modules/*/discard-draft", (route) =>
      route.fulfill(json({ moduleId: "mod-utkast", discardedVersionNos: [6], keptVersionNo: 5 })));
    const before = loads.count;
    await (await revealRowAction(page, rad(page, "mod-utkast").locator('[data-action="discard-draft"]'))).click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ expectedVersionNo: 6, expectedTitle: MODULE_STORED_TITLE });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Deltakerne ser fortsatt v5.");
    expect(messages[0]).toContain("Tittelen, beskrivelsen og innholdet");
    await expect(toast(page)).toContainText("Utkastet er forkastet");
    await expect.poll(() => loads.count).toBeGreaterThan(before);
  });

  test("en modul med versjonsnummer: bekreftelsen sier «v2.1», som merket", async ({ page }) => {
    await openLibrary(page);
    const messages = answerDialogs(page, false);
    await (await revealRowAction(page, rad(page, "mod-nummer").locator('[data-action="discard-draft"]'))).click();
    await expect.poll(() => messages.length).toBe(1);
    expect(messages[0]).toContain("Deltakerne ser fortsatt v2.1.");
  });

  test("Avbryt sender ingenting", async ({ page }) => {
    await openLibrary(page);
    const messages = answerDialogs(page, false);
    const sent = await recordDiscard(page, "**/api/admin/content/modules/*/discard-draft", (route) => route.fulfill(json({})));
    await (await revealRowAction(page, rad(page, "mod-utkast").locator('[data-action="discard-draft"]'))).click();
    await expect.poll(() => messages.length).toBe(1);
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);
  });

  test("409 module_changed: den felles teksten, og lista lastes på nytt", async ({ page }) => {
    const loads = await openLibrary(page);
    answerDialogs(page);
    await recordDiscard(page, "**/api/admin/content/modules/*/discard-draft", (route) => route.fulfill(CHANGED("module_changed")));
    const before = loads.count;
    await (await revealRowAction(page, rad(page, "mod-utkast").locator('[data-action="discard-draft"]'))).click();
    await expect(toast(page)).toContainText("lagret et annet sted");
    await expect.poll(() => loads.count).toBeGreaterThan(before);
  });
});

// ---------------------------------------------------------------------------
// Modulens hode
// ---------------------------------------------------------------------------

const MODULE_ID = "module-1";
const STORED = JSON.stringify({ nb: "Frihet under ansvar (utkast)" });
const actions = (page: Page) => page.locator(".form-page-actions .row-actions");

async function openModule(page: Page, { discardable = true } = {}) {
  const bunt = buildMockModuleExport({ id: MODULE_ID, title: "Frihet under ansvar", moduleVersionId: "v6", activeVersionId: "v5" });
  const utkast = { ...bunt.selectedConfiguration.moduleVersion!, id: "v6", versionNo: 6 };
  const publisert = { ...bunt.selectedConfiguration.moduleVersion!, id: "v5", versionNo: 5, versionMajor: 2, versionMinor: 1, publishedAt: "2026-11-13T08:00:00.000Z" };
  bunt.versions.moduleVersions = [utkast, publisert] as never;
  bunt.selectedConfiguration.moduleVersion = utkast as never;
  const module = bunt.module as Record<string, unknown>;
  module.storedTitle = STORED;
  module.discardable = discardable ? { versionNos: [6], keepsVersionNo: 5 } : null;
  await mockCommonApis(page, { modules: [{ id: MODULE_ID, title: "Frihet under ansvar", activeVersion: { versionNo: 5 } }], moduleExports: { [MODULE_ID]: bunt } });
  await nb(page);
  const loads = { count: 0 };
  page.on("request", (req) => { if (req.method() === "GET" && req.url().endsWith(`/modules/${MODULE_ID}/export`)) loads.count += 1; });
  await page.goto(`/admin-content/module/${MODULE_ID}/conversation`);
  await page.locator("#previewEditTitle").waitFor();
  /** Tjeneren etter forkastingen: bare den publiserte versjonen, ingenting å forkaste. */
  const discardOnServer = () => {
    bunt.versions.moduleVersions = [publisert] as never;
    bunt.selectedConfiguration.moduleVersion = publisert as never;
    module.discardable = null;
    module.storedTitle = "Frihet under ansvar";
  };
  return { loads, discardOnServer };
}

const discardItem = (page: Page) => actions(page).locator('.row-more-menu [data-ws-key="discardDraft"]');

async function clickDiscardInHeader(page: Page) {
  await actions(page).locator("details.row-more > summary").click();
  await discardItem(page).click();
}

test.describe("#1179 — «Forkast utkast» i modulens hode", () => {
  test("står under «Mer» bare når bunten sier at noe kan forkastes", async ({ page }) => {
    await openModule(page, { discardable: false });
    await expect(actions(page).locator('[data-ws-key="publish"]')).toHaveCount(1);
    await expect(discardItem(page)).toHaveCount(0);

    await openModule(page);
    await expect(discardItem(page)).toHaveCount(1);
    await expect(actions(page).locator(".row-more-menu > .row-action-btn")).toHaveText(["Dupliser", "Eksporter", "Erstatt fra fil", "Forkast utkast", "Avpubliser", "Arkiver"]);
  });

  test("kroppen kommer fra bunten; etterpå er modulen lastet på nytt, uten utkast og uten «Publiser utkastet»", async ({ page }) => {
    const { loads, discardOnServer } = await openModule(page);
    const messages = answerDialogs(page);
    const sent = await recordDiscard(page, `**/api/admin/content/modules/${MODULE_ID}/discard-draft`, (route) => {
      discardOnServer();
      return route.fulfill(json({ moduleId: MODULE_ID, discardedVersionNos: [6], keptVersionNo: 5 }));
    });
    const before = loads.count;
    await clickDiscardInHeader(page);

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ expectedVersionNo: 6, expectedTitle: STORED });
    expect(messages[0]).toContain("Deltakerne ser fortsatt v2.1.");
    // Ingenting ulagret: bekreftelsen nevner det ikke.
    expect(messages[0]).not.toContain("ikke har lagret");
    await expect(toast(page)).toContainText("Utkastet er forkastet");
    await expect.poll(() => loads.count).toBeGreaterThan(before);
    const state = page.locator("#moduleFormHead .form-page-state");
    await expect(state.locator(".status-badge--published")).toHaveCount(1);
    await expect(state.locator(".status-chip:not(.version-chip)")).toHaveCount(0);
    await expect(actions(page).locator('[data-ws-key="publish"]')).toHaveCount(0);
    await expect(actions(page).locator('[data-ws-key="discardDraft"]')).toHaveCount(0);
  });

  test("med ulagrede endringer sier bekreftelsen at de går med; Avbryt sender ingenting og lar dem stå", async ({ page }) => {
    await openModule(page);
    const messages = answerDialogs(page, false);
    const sent = await recordDiscard(page, `**/api/admin/content/modules/${MODULE_ID}/discard-draft`, (route) => route.fulfill(json({})));
    await page.locator("#previewEditTitle").fill("Skrevet, ikke lagret");
    await clickDiscardInHeader(page);
    await expect.poll(() => messages.length).toBe(1);
    expect(messages[0]).toContain("Endringene du ikke har lagret, forkastes også.");
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);
    await expect(page.locator("#previewEditTitle")).toHaveValue("Skrevet, ikke lagret");
  });

  test("409 module_changed: den felles teksten, og modulen lastes på nytt", async ({ page }) => {
    const { loads } = await openModule(page);
    answerDialogs(page);
    await recordDiscard(page, `**/api/admin/content/modules/${MODULE_ID}/discard-draft`, (route) => route.fulfill(CHANGED("module_changed")));
    const before = loads.count;
    await clickDiscardInHeader(page);
    await expect(toast(page)).toContainText("lagret et annet sted");
    await expect.poll(() => loads.count).toBeGreaterThan(before);
  });

  test("en annens modul har ingen «Forkast utkast»", async ({ page }) => {
    const bunt = buildMockModuleExport({ id: MODULE_ID, title: "Frihet under ansvar", moduleVersionId: "v6", activeVersionId: "v5" });
    (bunt.module as Record<string, unknown>).discardable = { versionNos: [6], keepsVersionNo: 5 };
    bunt.canManage = false;
    await mockCommonApis(page, { modules: [{ id: MODULE_ID, title: "Frihet under ansvar" }], moduleExports: { [MODULE_ID]: bunt } });
    await nb(page);
    await page.goto(`/admin-content/module/${MODULE_ID}/conversation`);
    await page.locator("#moduleFormHead .form-page-head").waitFor();
    await expect(actions(page).locator(".row-more-menu > .row-action-btn")).toHaveText(["Dupliser", "Eksporter"]);
  });
});

// ---------------------------------------------------------------------------
// Seksjoner
// ---------------------------------------------------------------------------

const SECTION_TITLE = L3("Grunnleggende prinsipper (utkast)");

async function sectionApis(page: Page, { sections = [] as unknown[], detail = null as Record<string, unknown> | null } = {}) {
  await nb(page);
  await page.route("**/participant/config", (r: Route) => r.fulfill(json({ authMode: "mock", navigation: { items: [], workspaceItems: [] }, identityDefaults: { contentAdmin: { userId: "smo-1", email: "smo@x.no", name: "SMO", roles: ["SUBJECT_MATTER_OWNER"] } }, calibrationWorkspace: { accessRoles: [] } })));
  await page.route("**/version", (r: Route) => r.fulfill(json({ version: "test" })));
  await page.route("**/api/me", (r: Route) => r.fulfill(json({ user: { roles: ["SUBJECT_MATTER_OWNER"] }, consent: { accepted: true, currentVersion: "1.0" } })));
  await page.route("**/api/admin/content-owners**", (r: Route) => r.fulfill(json({ owners: [] })));
  await page.route("**/api/admin/content/sections/preview", (r: Route) => r.fulfill(json({ html: "<p>forhåndsvisning</p>" })));
  const loads = { list: 0, detail: 0 };
  await page.route(/\/api\/admin\/content\/sections(\?.*)?$/, (r: Route) => { loads.list += 1; return r.fulfill(json({ sections })); });
  if (detail) {
    await page.route("**/api/admin/content/sections/sec-x", (r: Route) => { loads.detail += 1; return r.fulfill(json({ section: detail })); });
  }
  return loads;
}

const sectionDetail = (extra: Record<string, unknown> = {}) => ({
  id: "sec-x",
  title: SECTION_TITLE,
  bodyMarkdown: L3("Ny tekst i utkastet"),
  activeVersionId: "v3",
  archivedAt: null,
  hasUnpublishedChanges: true,
  versionNo: 4,
  publishedVersionNo: 3,
  draftSavedAt: "2026-11-28T08:00:00.000Z",
  discardable: { keepsVersionNo: 3 },
  assets: [],
  canManage: true,
  courses: [],
  ...extra,
});

/** Forkastingens svar: detaljen uten kurs og eierskap (tjenerens `toDetail`). */
const afterDiscard = {
  id: "sec-x",
  title: L3("Grunnleggende prinsipper"),
  bodyMarkdown: L3("Publisert tekst"),
  activeVersionId: "v3",
  archivedAt: null,
  hasUnpublishedChanges: false,
  versionNo: 3,
  publishedVersionNo: 3,
  draftSavedAt: null,
  discardable: null,
};

const editorDiscard = (page: Page) => actions(page).locator('.row-more-menu [data-editor-action="discard-draft"]');

test.describe("#1179 — «Forkast utkast» i seksjonens redigerer", () => {
  test("står under «Mer» bare når detaljen sier at noe kan forkastes", async ({ page }) => {
    await sectionApis(page, { detail: sectionDetail({ discardable: null }) });
    await page.goto("/admin-content/sections?id=sec-x");
    await page.locator(".form-page-head").waitFor();
    await expect(actions(page).locator("#sectionPublishNewBtn")).toHaveCount(1);
    await expect(editorDiscard(page)).toHaveCount(0);
  });

  test("kroppen er det fanen lastet; svaret legges i fanen uten ny henting, og fanen står som lagret", async ({ page }) => {
    const loads = await sectionApis(page, { detail: sectionDetail() });
    const messages = answerDialogs(page);
    const sent = await recordDiscard(page, "**/api/admin/content/sections/sec-x/discard-draft", (route) => route.fulfill(json({ section: afterDiscard })));
    await page.goto("/admin-content/sections?id=sec-x");
    await page.locator(".form-page-head").waitFor();
    await expect(actions(page).locator(".row-more-menu > .row-action-btn")).toHaveText(["Dupliser", "Eksporter", "Erstatt fra fil", "Forkast utkast", "Avpubliser", "Arkiver"]);
    await page.locator("#titleInput").fill("Skrevet, ikke lagret");
    await actions(page).locator("details.row-more > summary").click();
    await editorDiscard(page).click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ expectedVersionNo: 4, expectedTitle: SECTION_TITLE });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Deltakerne ser fortsatt v3.");
    expect(messages[0]).toContain("Endringene du ikke har lagret, forkastes også.");
    await expect(toast(page)).toContainText("Utkastet er forkastet");
    await expect(page.locator("#titleInput")).toHaveValue("Grunnleggende prinsipper");
    await expect(page.locator("#markdownInput")).toHaveValue("Publisert tekst");
    await expect(actions(page).locator("#sectionPublishNewBtn")).toHaveCount(0);
    await expect(actions(page).locator('[data-editor-action="discard-draft"]')).toHaveCount(0);
    await expect(page.locator("[data-section-draft-line]")).toHaveCount(0);
    // Eierskapet står (svaret har det ikke): Lagre er der fortsatt.
    await expect(page.locator("#formSaveBtn")).toHaveCount(1);
    expect(loads.detail).toBe(1);
  });

  test("Avbryt sender ingenting", async ({ page }) => {
    await sectionApis(page, { detail: sectionDetail() });
    const messages = answerDialogs(page, false);
    const sent = await recordDiscard(page, "**/api/admin/content/sections/sec-x/discard-draft", (route) => route.fulfill(json({ section: afterDiscard })));
    await page.goto("/admin-content/sections?id=sec-x");
    await page.locator(".form-page-head").waitFor();
    await actions(page).locator("details.row-more > summary").click();
    await editorDiscard(page).click();
    await expect.poll(() => messages.length).toBe(1);
    expect(messages[0]).not.toContain("ikke har lagret");
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);
  });

  test("409 section_changed: den felles teksten, og seksjonen hentes på nytt", async ({ page }) => {
    const loads = await sectionApis(page, { detail: sectionDetail() });
    answerDialogs(page);
    await recordDiscard(page, "**/api/admin/content/sections/sec-x/discard-draft", (route) => route.fulfill(CHANGED("section_changed")));
    await page.goto("/admin-content/sections?id=sec-x");
    await page.locator(".form-page-head").waitFor();
    await actions(page).locator("details.row-more > summary").click();
    await editorDiscard(page).click();
    await expect(toast(page)).toContainText("lagret et annet sted");
    await expect.poll(() => loads.detail).toBe(2);
  });
});

const SEKSJONER = [
  { id: "sec-utkast", title: SECTION_TITLE, titleLocales: ["nb", "nn", "en-GB"], versionNo: 3, latestVersionNo: 4, activeVersionId: "v3", lifecycle: "published_with_draft", discardable: { keepsVersionNo: 3 }, courseCount: 0, updatedAt: "2026-11-28T08:00:00.000Z" },
  { id: "sec-ingen", title: L3("Avvik"), titleLocales: ["nb", "nn", "en-GB"], versionNo: 2, latestVersionNo: 2, activeVersionId: "v2", lifecycle: "published", discardable: null, courseCount: 0, updatedAt: "2026-11-28T08:00:00.000Z" },
  { id: "sec-annen", title: L3("Andres seksjon"), titleLocales: ["nb", "nn", "en-GB"], versionNo: 1, latestVersionNo: 2, activeVersionId: "v1", lifecycle: "published_with_draft", discardable: { keepsVersionNo: 1 }, canManage: false, courseCount: 0, updatedAt: "2026-11-28T08:00:00.000Z" },
];

async function openSectionList(page: Page) {
  const loads = await sectionApis(page, { sections: SEKSJONER });
  await page.goto("/admin-content/sections");
  await expect(rad(page, "sec-utkast")).toBeVisible();
  return loads;
}

test.describe("#1179 — «Forkast utkast» i seksjonslista", () => {
  test("knappen står bare når tjeneren sier at noe kan forkastes, og leseren kan styre seksjonen", async ({ page }) => {
    await openSectionList(page);
    await expect(rad(page, "sec-utkast").locator('[data-action="discard-draft"]')).toHaveCount(1);
    await expect(rad(page, "sec-ingen").locator('[data-action="discard-draft"]')).toHaveCount(0);
    await expect(rad(page, "sec-annen").locator('[data-action="discard-draft"]')).toHaveCount(0);
  });

  test("bekreftelsen nevner versjonen; kroppen er det raden så; lista lastes på nytt", async ({ page }) => {
    const loads = await openSectionList(page);
    const messages = answerDialogs(page);
    const sent = await recordDiscard(page, "**/api/admin/content/sections/*/discard-draft", (route) => route.fulfill(json({ section: { ...afterDiscard, id: "sec-utkast" } })));
    const before = loads.list;
    await (await revealRowAction(page, rad(page, "sec-utkast").locator('[data-action="discard-draft"]'))).click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ expectedVersionNo: 4, expectedTitle: SECTION_TITLE });
    expect(messages[0]).toContain("Deltakerne ser fortsatt v3.");
    await expect(toast(page)).toContainText("Utkastet er forkastet");
    await expect.poll(() => loads.list).toBeGreaterThan(before);
  });

  test("Avbryt sender ingenting", async ({ page }) => {
    await openSectionList(page);
    const messages = answerDialogs(page, false);
    const sent = await recordDiscard(page, "**/api/admin/content/sections/*/discard-draft", (route) => route.fulfill(json({})));
    await (await revealRowAction(page, rad(page, "sec-utkast").locator('[data-action="discard-draft"]'))).click();
    await expect.poll(() => messages.length).toBe(1);
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);
  });

  test("409 section_changed: den felles teksten, og lista lastes på nytt", async ({ page }) => {
    const loads = await openSectionList(page);
    answerDialogs(page);
    await recordDiscard(page, "**/api/admin/content/sections/*/discard-draft", (route) => route.fulfill(CHANGED("section_changed")));
    const before = loads.list;
    await (await revealRowAction(page, rad(page, "sec-utkast").locator('[data-action="discard-draft"]'))).click();
    await expect(toast(page)).toContainText("lagret et annet sted");
    await expect.poll(() => loads.list).toBeGreaterThan(before);
  });
});
