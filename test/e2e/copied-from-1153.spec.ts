import { expect, test, type Page, type Route } from "@playwright/test";
import { mockCommonApis, buildMockModuleExport, localizedText } from "./admin-content-helpers.js";

// #1153 (doc/design/PLAN_1153_KOPIER_HUSKER_OPPHAVET.md; produkteier 28.11.2026): listene og hodet viser «Kopi av «…»» med lenke til
// originalen, og originalen viser antallet kopier («2 kopier») og «Kopiert til». En arkivert original står med «(arkivert)». Tjeneren
// sender `copiedFrom`, `copyCount` og `copies`; klienten viser dem (copy-origin.js).

const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const nb = (page: Page) => page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ } });
const L3 = (text: string) => JSON.stringify({ nb: text, nn: text, "en-GB": text });

function course(id: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    id, title: L3(title), description: null, certificationLevel: "basic", enrollmentPolicy: "OPEN", moduleCount: 1, sortOrder: null,
    updatedAt: "2026-11-01T08:00:00.000Z", archivedAt: null, inProgressCount: 0, canManage: true, themes: [], versionMajor: 1, versionMinor: 0,
    publishedAt: "2026-10-01T08:00:00.000Z", lifecycle: "published", copiedFrom: null, copyCount: 0, ...extra,
  };
}

test("kurslista: kopien viser «Kopi av «…»» med lenke; originalen viser «2 kopier»", async ({ page }) => {
  await mockCommonApis(page, {});
  await nb(page);
  await page.route(/\/api\/admin\/content\/courses(\?.*)?$/, (r: Route) => r.fulfill(json({ courses: [
    course("k-orig", "Informasjonssikkerhet", { copyCount: 2 }),
    course("k-kopi", "Informasjonssikkerhet (kopi)", { copiedFrom: { id: "k-orig", title: "Informasjonssikkerhet", archived: false } }),
  ] })));
  await page.goto("/admin-content/courses");
  const kopi = page.locator('tr[data-row-id="k-kopi"] .copy-origin-note');
  await expect(kopi).toHaveText("Kopi av «Informasjonssikkerhet»");
  await expect(kopi.locator("a")).toHaveAttribute("href", "/admin-content/courses/k-orig");
  // Linja står på egen linje under navnet (stilen i shared.css). Stage-testen 2.195.0 viste den i flukt med navnet: regelen hadde
  // havnet inne i en annen velger, og teksttesten over så ikke det.
  expect(await kopi.evaluate((el) => getComputedStyle(el).display)).toBe("block");
  expect(await kopi.evaluate((el) => getComputedStyle(el).fontSize)).toBe("12px");
  await expect(page.locator('tr[data-row-id="k-orig"] .copy-origin-note')).toHaveText("2 kopier");
});

test("modullista: en kopi av en arkivert original står med «(arkivert)»; én kopi er «1 kopi»", async ({ page }) => {
  await mockCommonApis(page, {
    libraryModules: [
      { id: "m-orig", title: "Phishing", status: "published", copiedFrom: null, copyCount: 1 },
      { id: "m-kopi", title: "Phishing (kopi)", status: "published", copiedFrom: { id: "m-gammel", title: "Phishing 2025", archived: true }, copyCount: 0 },
    ] as never,
  });
  await nb(page);
  await page.goto("/admin-content");
  await expect(page.locator('tr[data-row-id="m-kopi"] .copy-origin-note')).toHaveText("Kopi av «Phishing 2025» (arkivert)", { timeout: 15_000 });
  await expect(page.locator('tr[data-row-id="m-kopi"] .copy-origin-note a')).toHaveAttribute("href", "/admin-content/module/m-gammel/conversation");
  await expect(page.locator('tr[data-row-id="m-orig"] .copy-origin-note')).toHaveText("1 kopi");
});

test("seksjonslista og seksjonens hode: «Kopi av «…»» under navnet", async ({ page }) => {
  await mockCommonApis(page, {});
  await nb(page);
  const rad = (id: string, navn: string, extra: Record<string, unknown>) => ({ id, title: L3(navn), activeVersionId: "v1", versionNo: 1, latestVersionNo: 1, archivedAt: null, courseCount: 0, courses: [], updatedAt: "2026-11-01T08:00:00.000Z", canManage: true, lifecycle: "published", copiedFrom: null, copyCount: 0, ...extra });
  await page.route("**/api/admin/content/sections", (r: Route) => r.fulfill(json({ sections: [
    rad("s-orig", "Passord", { copyCount: 1 }),
    rad("s-kopi", "Passord (kopi)", { copiedFrom: { id: "s-orig", title: "Passord", archived: false } }),
  ] })));
  await page.route("**/api/admin/content/sections/s-kopi", (r: Route) => r.fulfill(json({ section: {
    id: "s-kopi", title: L3("Passord (kopi)"), bodyMarkdown: L3("Tekst."), activeVersionId: "v1", archivedAt: null, hasUnpublishedChanges: false, assets: [], canManage: true, courses: [],
    copiedFrom: { id: "s-orig", title: "Passord", archived: false }, copies: [],
  } })));
  await page.goto("/admin-content/sections");
  await expect(page.locator('tr[data-row-id="s-kopi"] .copy-origin-note')).toHaveText("Kopi av «Passord»");
  await expect(page.locator('tr[data-row-id="s-orig"] .copy-origin-note')).toHaveText("1 kopi");
  await page.goto("/admin-content/sections?id=s-kopi");
  const note = page.locator(".form-page-copy-note");
  await expect(note).toHaveText("Kopi av «Passord»", { timeout: 15_000 });
  await expect(note.locator("a")).toHaveAttribute("href", "/admin-content/sections?id=s-orig");
});

test("kursets hode: originalen viser «Kopiert til: «…», «…»» med lenker", async ({ page }) => {
  await mockCommonApis(page, { courses: [{ id: "course-1", title: "Informasjonssikkerhet", modules: [], publishedAt: "2026-10-01T08:00:00.000Z", lifecycle: "published",
    copiedFrom: null, copies: [{ id: "k-a", title: "Kopi A", archived: false }, { id: "k-b", title: "Kopi B", archived: false }] } as never] });
  await nb(page);
  await page.goto("/admin-content/courses/course-1");
  const note = page.locator(".form-page-copy-note");
  await expect(note).toHaveText("Kopiert til: «Kopi A», «Kopi B»", { timeout: 15_000 });
  await expect(note.locator("a")).toHaveCount(2);
});

test("modulens hode: «Kopi av «…»»", async ({ page }) => {
  await mockCommonApis(page, {
    modules: [{ id: "module-1", title: "Trade unions", activeVersion: { versionNo: 1 } }],
    moduleExports: {
      "module-1": { ...buildMockModuleExport({ id: "module-1", title: "Trade unions", moduleVersionId: "module-1-version-1", taskText: localizedText("Norsk scenario") }), copiedFrom: { id: "module-0", title: "Fagforeninger", archived: false }, copies: [] } as never,
    },
  });
  await nb(page);
  await page.goto("/admin-content/module/module-1/conversation");
  await expect(page.locator(".form-page-copy-note")).toHaveText("Kopi av «Fagforeninger»", { timeout: 15_000 });
});

test("uten kobling og uten kopier: ingen linje", async ({ page }) => {
  await mockCommonApis(page, {});
  await nb(page);
  await page.route(/\/api\/admin\/content\/courses(\?.*)?$/, (r: Route) => r.fulfill(json({ courses: [course("k-alene", "Alene")] })));
  await page.goto("/admin-content/courses");
  await expect(page.locator('tr[data-row-id="k-alene"]')).toBeVisible();
  await expect(page.locator('tr[data-row-id="k-alene"] .copy-origin-note')).toHaveCount(0);
});
