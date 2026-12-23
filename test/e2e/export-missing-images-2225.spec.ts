import { expect, test, type Page, type Route } from "@playwright/test";
import { mockCommonApis, revealRowAction } from "./admin-content-helpers.js";

// 2.225.0 — et bilde som mangler i bildelageret, stopper ikke eksporten. Tjeneren lager pakka uten det som mangler og fører
// det i `missingAssets` på seksjonen (test/m2-export-missing-assets-2225.test.ts). Her: forfatteren får vite hvilke bilder,
// i de tre flatene som leser pakka: kurseksporten, seksjonseksporten og «Dupliser» for en seksjon.
//
// Svarene er bygget etter tjenerkoden (`buildSectionExportPayload`): `missingAssets: [{ sourceId, filename, whole }]`.

const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const toast = (page: Page) => page.locator("#toastRegion");
const missing = (...names: string[]) => names.map((filename, i) => ({ sourceId: `asset-${i}`, filename, whole: i % 2 === 0 }));

const COURSE = { id: "course-1", title: "Velkommen", description: null, certificationLevel: "basic", moduleCount: 1, updatedAt: "2026-10-11T12:00:00.000Z", publishedAt: null, archivedAt: null, sortOrder: null, modules: [] };
const courseEnvelope = (sections: unknown[]) => ({
  exportFormat: "a2-content-export/v1",
  scope: "course",
  course: { course: { title: "Velkommen", items: sections.map((section, sortOrder) => ({ type: "SECTION", sortOrder, section })) } },
});

async function exportCourseFromList(page: Page, envelope: unknown, locale = "nb") {
  await mockCommonApis(page, { courses: [COURSE], libraryModules: [] });
  await page.route("**/api/admin/content/courses/course-1/export-package", (route) => json(route, 200, { envelope }));
  await page.addInitScript((loc) => { try { localStorage.setItem("participant.locale", loc); } catch { /* ignore */ } }, locale);
  await page.goto("/admin-content/courses");
  const knapp = page.locator('.list-table tbody tr[data-row-id="course-1"] [data-action="export"]');
  await revealRowAction(page, knapp);
  const download = page.waitForEvent("download");
  await knapp.click();
  return download;
}

test.describe("kurseksporten sier hvilke bilder som manglet", () => {
  test("to bilder i to seksjoner: fila lastes ned, og meldingen er en advarsel med begge navnene", async ({ page }) => {
    const download = await exportCourseFromList(page, courseEnvelope([
      { title: { nb: "A" }, bodyMarkdown: { nb: "a" }, missingAssets: missing("flyt.svg") },
      { title: { nb: "B" }, bodyMarkdown: { nb: "b" } },
      { title: { nb: "C" }, bodyMarkdown: { nb: "c" }, missingAssets: missing("diagram.png") },
    ]));
    expect((await download).suggestedFilename()).toMatch(/^course-velkommen-.*\.json$/);
    await expect(toast(page)).toContainText("Kurs «Velkommen» er eksportert.");
    await expect(toast(page)).toContainText("2 bilder manglet helt eller delvis i bildelageret og er utelatt: flyt.svg, diagram.png");
    await expect(toast(page).locator(".toast--warning")).toHaveCount(1);
  });

  test("KONTROLL: ingenting manglet → vanlig melding, ingen advarsel og ingenting om bilder", async ({ page }) => {
    await exportCourseFromList(page, courseEnvelope([{ title: { nb: "A" }, bodyMarkdown: { nb: "a" }, assets: [] }]));
    await expect(toast(page)).toContainText("Kurs «Velkommen» er eksportert.");
    await expect(toast(page)).not.toContainText("manglet");
    await expect(toast(page).locator(".toast--warning")).toHaveCount(0);
  });

  test("på engelsk, ett bilde: entall", async ({ page }) => {
    await exportCourseFromList(page, courseEnvelope([{ title: { nb: "A" }, bodyMarkdown: { nb: "a" }, missingAssets: missing("flow.svg") }]), "en-GB");
    await expect(toast(page)).toContainText("Course «Velkommen» exported.");
    await expect(toast(page)).toContainText("1 image was missing, fully or partly, from image storage and has been left out: flow.svg");
  });

  test("på nynorsk, sju bilete: dei fem første namna og «…»", async ({ page }) => {
    await exportCourseFromList(page, courseEnvelope([{ title: { nb: "A" }, bodyMarkdown: { nb: "a" }, missingAssets: missing("1.svg", "2.svg", "3.svg", "4.svg", "5.svg", "6.svg", "7.svg") }]), "nn");
    await expect(toast(page)).toContainText("7 bilete mangla heilt eller delvis i biletlageret og er utelatne: 1.svg, 2.svg, 3.svg, 4.svg, 5.svg …");
    await expect(toast(page)).not.toContainText("6.svg");
  });
});

// Seksjonslista (samme oppsett som section-portability-916.spec.ts).
async function mockSectionPage(page: Page) {
  await page.route("**/participant/config", (route) => json(route, 200, {
    authMode: "mock",
    navigation: { items: [], workspaceItems: [] },
    identityDefaults: { contentAdmin: { userId: "smo-1", email: "smo@x.no", name: "SMO", roles: ["SUBJECT_MATTER_OWNER"] } },
    calibrationWorkspace: { accessRoles: [] },
  }));
  await page.route("**/version", (route) => json(route, 200, { version: "test" }));
  await page.route("**/api/me", (route) => json(route, 200, { user: { roles: ["SUBJECT_MATTER_OWNER"] }, consent: { accepted: true, currentVersion: "1.0" } }));
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
  await page.route("**/api/admin/content/sections", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return json(route, 200, {
      sections: [{
        id: "sec-1",
        title: JSON.stringify({ nb: "Seksjon med figur", "en-GB": "Section with figure", nn: "Seksjon med figur" }),
        activeVersionId: "v1",
        archivedAt: null,
        versionNo: 1,
        courseCount: 0,
        updatedAt: "2026-01-01T00:00:00.000Z",
        canManage: true,
      }],
    });
  });
}
const sectionEnvelope = (missingAssets?: unknown[]) => ({
  exportFormat: "a2-content-export/v1",
  exportedAt: "2026-12-23T00:00:00.000Z",
  scope: "section",
  section: { title: { nb: "Seksjon med figur" }, bodyMarkdown: { nb: "# Hei" }, audit: {}, ...(missingAssets ? { missingAssets } : {}) },
});

test.describe("seksjonen sier hvilke bilder som manglet", () => {
  test("«Eksporter»: fila lastes ned, med advarsel og navnet", async ({ page }) => {
    await mockSectionPage(page);
    await page.route("**/api/admin/content/sections/sec-1/export-package", (route) => json(route, 200, { envelope: sectionEnvelope(missing("figur.svg")) }));
    await page.goto("/admin-content/sections");
    await page.locator("details.row-more > summary").first().click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Eksporter$/ }).click();
    await download;
    await expect(toast(page)).toContainText("Seksjon eksportert.");
    await expect(toast(page)).toContainText("1 bilde manglet helt eller delvis i bildelageret og er utelatt: figur.svg");
    await expect(toast(page).locator(".toast--warning")).toHaveCount(1);
  });

  test("«Dupliser»: kopien lages av den samme pakka, og forfatteren får vite at bildet ikke er med", async ({ page }) => {
    await mockSectionPage(page);
    await page.route("**/api/admin/content/sections/sec-1/export-package", (route) => json(route, 200, { envelope: sectionEnvelope(missing("figur.svg", "tabell.png")) }));
    let sendt: { mode?: string; payload?: { section?: { title?: Record<string, string> } } } | null = null;
    await page.route("**/api/admin/content/sections/import", (route) => {
      sendt = route.request().postDataJSON();
      return json(route, 201, { sectionId: "sec-kopi" });
    });
    await page.goto("/admin-content/sections");
    const knapp = page.locator('[data-action="duplicate"][data-id="sec-1"]');
    await revealRowAction(page, knapp);
    await knapp.click();
    await expect.poll(() => sendt?.mode).toBe("createNew");
    expect(sendt!.payload!.section!.title!.nb).toBe("Seksjon med figur (kopi)");
    await expect(toast(page)).toContainText("Kopi opprettet som utkast.");
    await expect(toast(page)).toContainText("2 bilder manglet helt eller delvis i bildelageret og er utelatt: figur.svg, tabell.png");
  });

  test("KONTROLL: «Dupliser» uten mangler sier bare at kopien er laget", async ({ page }) => {
    await mockSectionPage(page);
    await page.route("**/api/admin/content/sections/sec-1/export-package", (route) => json(route, 200, { envelope: sectionEnvelope() }));
    await page.route("**/api/admin/content/sections/import", (route) => json(route, 201, { sectionId: "sec-kopi" }));
    await page.goto("/admin-content/sections");
    const knapp = page.locator('[data-action="duplicate"][data-id="sec-1"]');
    await revealRowAction(page, knapp);
    await knapp.click();
    await expect(toast(page)).toContainText("Kopi opprettet som utkast.");
    await expect(toast(page)).not.toContainText("manglet");
  });
});

// QA-porten 23.12.2026: varslene lukker seg ikke selv, og toast.js viste ikke en melding med samme hovedtekst som en som sto.
// Neste eksport med «Seksjon eksportert.» ble da slukt, og de gamle filnavnene ble stående.
test("to eksporter etter hverandre: begge varslene vises, med hvert sitt filnavn; nøyaktig samme varsel vises én gang", async ({ page }) => {
  await mockSectionPage(page);
  const svar = [missing("figur.svg"), missing("tabell.png"), missing("tabell.png")];
  let kall = 0;
  await page.route("**/api/admin/content/sections/sec-1/export-package", (route) => json(route, 200, { envelope: sectionEnvelope(svar[Math.min(kall++, svar.length - 1)]) }));
  await page.goto("/admin-content/sections");
  const eksporter = async () => {
    const meny = page.locator("details.row-more").first();
    if (!(await meny.evaluate((el) => (el as HTMLDetailsElement).open))) await meny.locator("summary").click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Eksporter$/ }).click();
    await download;
  };
  await eksporter();
  await expect(toast(page)).toContainText("figur.svg");
  await eksporter();
  await expect(toast(page)).toContainText("tabell.png");
  await expect(toast(page)).toContainText("figur.svg");
  await expect(toast(page).locator(".toast--warning")).toHaveCount(2);
  // KONTROLL: samme hovedtekst OG samme detalj er fortsatt støy, og vises ikke en gang til.
  await eksporter();
  await expect.poll(() => kall).toBe(3);
  await expect(toast(page).locator(".toast--warning")).toHaveCount(2);
});

// QA-porten 23.12.2026: den som IMPORTERER fila, har ikke nødvendigvis sett advarselen ved eksporten.
test.describe("importen sier hvilke bilder fila mangler", () => {
  const kursfil = (missingAssets?: unknown[]) => ({
    exportFormat: "a2-content-export/v1", exportedAt: "2026-12-23T08:00:00.000Z", exportedBy: null, exportedByEmail: null, scope: "course",
    course: { course: { title: { nb: "Nytt kurs" }, description: null, certificationLevel: null, audit: { publishedAt: null, publishedBy: null, publishedByEmail: null, sourceVersionNo: null },
      items: [{ type: "SECTION", sortOrder: 0, section: { title: { nb: "A" }, bodyMarkdown: { nb: "a" }, ...(missingAssets ? { missingAssets } : {}) } }] } },
  });
  async function importerKurs(page: Page, fil: unknown) {
    await mockCommonApis(page, { courses: [COURSE], libraryModules: [] });
    await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
    await page.route("**/api/admin/content/courses/import", (route) => json(route, 201, { courseId: "course-1", moduleIds: [], heldBackByTranslationGate: false, cueWarnings: [] }));
    await page.goto("/admin-content/courses");
    await page.setInputFiles("#importCoursePackageFile", { name: "kurs.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fil)) });
    await expect(page).toHaveURL(/\/admin-content\/courses\/course-1$/);
  }

  test("kursimport: meldingen på kurssiden er en advarsel med filnavnet", async ({ page }) => {
    await importerKurs(page, kursfil(missing("flyt.svg")));
    await expect(page.locator(".toast--warning .toast__detail")).toContainText("Fila mangler 1 bilde som ikke fantes i bildelageret da fila ble laget: flyt.svg");
  });

  test("KONTROLL: kursimport av en fil uten mangler gir en vanlig kvittering", async ({ page }) => {
    await importerKurs(page, kursfil());
    await expect(toast(page).locator(".toast")).toHaveCount(1);
    await expect(toast(page).locator(".toast--warning")).toHaveCount(0);
    await expect(toast(page)).not.toContainText("Fila mangler");
  });

  test("«Oppdater dette kurset»: oppsummeringen på kurssiden nevner bildene fila mangler", async ({ page }) => {
    await mockCommonApis(page, { courses: [{ ...COURSE, publishedAt: "2026-10-11T12:00:00.000Z" }], libraryModules: [] });
    await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
    await page.route("**/api/admin/content/courses/import", (route) => json(route, 201, { courseId: "course-1", moduleIds: [], heldBackByTranslationGate: false, summary: { updatedSections: 1, updatedModules: 0, createdSections: 0, createdModules: 0, removedSections: 0, removedModules: 0, clonedIds: [], keptUnownedIds: [], unchangedIds: [] } }));
    await page.goto("/admin-content/courses");
    const fil = kursfil(missing("flyt.svg", "diagram.png")) as { course: { course: Record<string, unknown> } };
    fil.course.course.origin = { courseId: "course-1" };
    await page.setInputFiles("#importCoursePackageFile", { name: "kurs.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fil)) });
    await page.locator("#courseImportUpdateBtn").click();
    await expect(page).toHaveURL(/\/admin-content\/courses\/course-1$/);
    await expect(page.locator(".toast--warning .toast__detail")).toContainText("Fila mangler 2 bilder som ikke fantes i bildelageret da fila ble laget: flyt.svg, diagram.png");
  });

  // #937: seksjonsimporten tar en hel pakke, et kurselement løftet ut av en kursfil, eller en bar seksjon. Alle tre leses.
  const helPakke = sectionEnvelope(missing("figur.svg", "tabell.png"));
  const former: Array<[string, unknown]> = [
    ["en hel pakke", helPakke],
    ["et kurselement løftet ut av en kursfil", { type: "SECTION", sortOrder: 0, section: helPakke.section }],
    ["en bar seksjon", helPakke.section],
  ];
  for (const [navn, innhold] of former) test(`seksjonsimport av ${navn}: advarselen står der også etter at den nye seksjonen er åpnet`, async ({ page }) => {
    await mockSectionPage(page);
    await page.route("**/api/admin/content/sections/import", (route) => json(route, 201, { sectionId: "sec-new", sectionVersionId: "v1", assetCount: 0, published: false, links: { editor: "/admin-content/sections?id=sec-new" } }));
    await page.route("**/api/admin/content/sections/sec-new", (route) => json(route, 200, { section: { id: "sec-new", title: JSON.stringify({ nb: "Importert" }), bodyMarkdown: JSON.stringify({ nb: "# Importert" }), activeVersionId: null, versionNo: 1, archivedAt: null, hasUnpublishedChanges: false, updatedAt: "2026-01-01T00:00:00.000Z" } }));
    await page.route("**/api/admin/content/sections/preview", (route) => json(route, 200, { html: "<p>x</p>" }));
    await page.route("**/api/admin/content-owners/**", (route) => json(route, 200, { owners: [] }));
    await page.goto("/admin-content/sections");
    await page.locator("#importSectionFile").setInputFiles({ name: "seksjon.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(innhold), "utf8") });
    await expect(page).toHaveURL(/id=sec-new/);
    await expect(toast(page)).toContainText("Fila mangler 2 bilder som ikke fantes i bildelageret da fila ble laget: figur.svg, tabell.png");
    await expect(toast(page).locator(".toast--warning")).toHaveCount(1);
  });

  test("«Erstatt fra fil» i redigereren: samme advarsel", async ({ page }) => {
    await mockSectionPage(page);
    await page.route("**/api/admin/content/sections/sec-1", (route) => json(route, 200, { section: { id: "sec-1", title: JSON.stringify({ "en-GB": "Quality", nb: "Kvalitet", nn: "Kvalitet" }), bodyMarkdown: JSON.stringify({ "en-GB": "# Before", nb: "# Før", nn: "# Før" }), activeVersionId: "ver-1", versionNo: 3, hasUnpublishedChanges: false, updatedAt: "2026-08-27T08:00:00.000Z", archivedAt: null } }));
    await page.route("**/api/admin/content-owners**", (route) => json(route, 200, { owners: [] }));
    await page.route("**/api/admin/content/sections/preview", (route) => json(route, 200, { html: "<p>x</p>" }));
    await page.route("**/api/admin/content/sections/import", (route) => json(route, 201, { sectionId: "sec-1", sectionVersionId: "ver-2", assetCount: 0 }));
    page.on("dialog", (d) => d.accept());
    await page.goto("/admin-content/sections?id=sec-1");
    await page.waitForSelector("#replaceFromFileBtn", { state: "attached" });
    await page.locator("#replaceFromFileInput").setInputFiles({ name: "seksjon.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(sectionEnvelope(missing("figur.svg"))), "utf8") });
    await expect(toast(page)).toContainText("Fila mangler 1 bilde som ikke fantes i bildelageret da fila ble laget: figur.svg");
  });
});
