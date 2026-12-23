import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { mockCommonApis } from "./admin-content-helpers.js";

// #1140 etappe 3b (doc/design/PLAN_1140_E3.md, punkt 3 og 4): kursbyggerens rad med «Ny hovedversjon tilgjengelig», «Ta i bruk»
// og «Avbryt», og kursets ene «Publiser» med og uten versjonsspørsmålet. Også på 390 og 360 px.
//
// ⚠️ Svarene under er bygget etter serverkoden (src/routes/adminCourses.ts og src/modules/course/courseEditionPublish.ts) og
// doc/API_REFERENCE.md, ikke etter hva klienten forventer:
//   - `GET …/items` og `GET …/draft`: modulene har `liveShownMajor` (det kurset står på), `shownMajor` (det lista ber om) og
//     `newestMajor` (den nyeste publiserte);
//   - kursdetaljen og utkastet har `newVersions: { items: [{ type, id, title, versionId, isNew, publishable, blockers }], leftOut,
//     publishable }`;
//   - `POST …/draft/publish` tar `{ loaded: { draftId, revision } | { expectedRevision }, versionIds, version? }` og svarer
//     `{ course, publishedItems, version }`; uten svar når innholdet er endret og noen har kursbevis: `400 course_version_required`.

const COURSE_URL = "/admin-content/courses/course-1";
const API = "/api/admin/content/courses/course-1";
const TITLE = { nb: "Generativ KI", nn: "Generativ KI", "en-GB": "Generative AI" };

type Row = {
  type: "MODULE" | "SECTION";
  id: string;
  title: string;
  liveMajor?: number;
  newestMajor?: number;
  shownMajor?: number;
  // 2.209.0: utkastets merker for et element uten publisert versjon (`GET …/draft`).
  unpublished?: boolean;
  publishesWithCourse?: boolean;
  notReady?: boolean;
};
type NewVersion = { type: "MODULE" | "SECTION"; id: string; title: string; versionId: string; isNew: boolean; publishable: boolean; blockers: unknown[] };
type State = {
  course: Record<string, unknown>;
  published: Row[];
  draft: null | { id: string; revision: number; items: Row[] };
  newVersions: NewVersion[];
  leftOut: unknown[];
  otherCourses: number;
  requests: Array<{ method: string; path: string; body: unknown }>;
  failPublish: null | { status: number; body: unknown };
};

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

function newVersionsBody(state: State) {
  return { items: state.newVersions, leftOut: state.leftOut, publishable: state.newVersions.every((item) => item.publishable), otherCourses: state.otherCourses };
}

function detail(state: State) {
  const hasDraft = state.draft != null;
  return { ...state.course, hasDraft, lifecycle: hasDraft ? "published_with_draft" : "published", newVersions: newVersionsBody(state) };
}

function itemBody(row: Row, index: number, shownMajor?: number) {
  const live = row.liveMajor ?? null;
  return {
    id: `ci-${row.id}`,
    type: row.type,
    sortOrder: index,
    moduleId: row.type === "MODULE" ? row.id : null,
    sectionId: row.type === "SECTION" ? row.id : null,
    title: row.title,
    discussionsEnabled: true,
    archivedAt: null,
    // #1140 etappe 5b: en seksjon har de samme tre feltene når kurset har en rad for den (her: når fiksturen gir `liveMajor`).
    ...(row.type === "MODULE" || row.liveMajor !== undefined ? { liveShownMajor: live, shownMajor: shownMajor ?? live, newestMajor: row.newestMajor ?? null } : {}),
  };
}

function draftBody(state: State) {
  const draft = state.draft!;
  return {
    id: draft.id,
    revision: draft.revision,
    source: "form",
    updatedById: "user-kari",
    updatedByName: "Kari Nordmann",
    updatedAt: "2026-12-04T08:12:00.000Z",
    course: {
      title: JSON.stringify(TITLE),
      description: null,
      certificationLevel: "basic",
      enrollmentPolicy: "OPEN",
      discussionsEnabled: true,
      discussionOwnerNotifications: true,
      sortOrder: null,
      themeIds: [],
    },
    items: draft.items.map((row, index) => ({
      ...itemBody(row, index, row.shownMajor),
      unpublished: row.unpublished ?? false,
      missing: false,
      publishesWithCourse: row.publishesWithCourse ?? false,
      notReady: row.notReady ?? false,
    })),
    newVersions: newVersionsBody(state),
  };
}

const PUBLISHED: Row[] = [
  { type: "MODULE", id: "mod-a", title: "Modul A", liveMajor: 1, newestMajor: 2 },
  { type: "SECTION", id: "sec-b", title: "Seksjon B" },
];

type Setup = {
  holders?: number;
  draft?: State["draft"];
  newVersions?: NewVersion[];
  leftOut?: unknown[];
  otherCourses?: number;
  locale?: string;
  viewport?: { width: number; height: number };
  /** #1140 etappe 5b: kursets publiserte liste, når testen trenger en annen enn `PUBLISHED`. */
  published?: Row[];
};

async function openBuilder(page: Page, setup: Setup = {}) {
  const holders = setup.holders ?? 0;
  const state: State = {
    course: {
      id: "course-1",
      title: TITLE,
      description: null,
      certificationLevel: "basic",
      enrollmentPolicy: "OPEN",
      discussionsEnabled: true,
      discussionOwnerNotifications: true,
      slug: "generativ-ki",
      sortOrder: null,
      themeIds: [],
      moduleCount: 1,
      updatedAt: "2026-12-01T12:00:00.000Z",
      publishedAt: "2026-10-11T12:00:00.000Z",
      archivedAt: null,
      versionMajor: 1,
      versionMinor: 0,
      certificateHolders: holders,
      majorEmailRecipients: holders,
      contentRevision: 5,
      modules: [{ moduleId: "mod-a", sortOrder: 0, moduleTitle: "Modul A" }],
    },
    published: (setup.published ?? PUBLISHED).map((row) => ({ ...row })),
    draft: setup.draft ?? null,
    newVersions: setup.newVersions ?? [],
    leftOut: setup.leftOut ?? [],
    otherCourses: setup.otherCourses ?? 0,
    requests: [],
    failPublish: null,
  };
  if (setup.viewport) await page.setViewportSize(setup.viewport);
  await mockCommonApis(page, { courses: [detail(state) as never], libraryModules: [] });
  await page.addInitScript((loc) => { try { localStorage.setItem("participant.locale", loc); } catch { /* ignore */ } }, setup.locale ?? "nb");
  const record = (route: Route) => {
    const raw = route.request().postData();
    state.requests.push({ method: route.request().method(), path: new URL(route.request().url()).pathname, body: raw ? JSON.parse(raw) : null });
  };

  await page.route((url) => url.pathname === API, async (route) => {
    if (route.request().method() !== "GET") { record(route); return json(route, 500, { error: "unexpected_write" }); }
    return json(route, 200, { course: detail(state) });
  });
  await page.route((url) => url.pathname === `${API}/items`, async (route) => {
    if (route.request().method() !== "GET") { record(route); return json(route, 500, { error: "unexpected_write" }); }
    return json(route, 200, { items: state.published.map((row, index) => itemBody(row, index)) });
  });
  await page.route((url) => url.pathname === `${API}/draft`, async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      if (!state.draft) return json(route, 404, { error: "course_draft_not_found", message: "This course has no draft." });
      return json(route, 200, { draft: draftBody(state) });
    }
    record(route);
    if (method !== "PUT") return json(route, 405, { error: "method_not_allowed" });
    const body = route.request().postDataJSON() as { items: Array<{ type: "MODULE" | "SECTION"; moduleId?: string; sectionId?: string; shownMajor?: number }> };
    state.draft = {
      id: state.draft?.id ?? "draft-new",
      revision: (state.draft?.revision ?? 0) + 1,
      items: body.items.map((item) => {
        const id = (item.type === "MODULE" ? item.moduleId : item.sectionId) as string;
        const known = state.published.find((row) => row.id === id) ?? { type: item.type, id, title: id };
        return { ...known, shownMajor: item.shownMajor };
      }),
    };
    return json(route, 200, { draft: draftBody(state) });
  });
  await page.route((url) => url.pathname === `${API}/draft/publish`, async (route) => {
    record(route);
    if (state.failPublish) { const fail = state.failPublish; state.failPublish = null; return json(route, fail.status, fail.body); }
    const body = route.request().postDataJSON() as { versionIds?: string[]; version?: string };
    const items = state.draft?.items ?? state.published;
    const adopted = items.some((row) => row.shownMajor !== undefined && row.liveMajor !== undefined && row.shownMajor > row.liveMajor);
    const listChanged = items.map((row) => row.id).join("|") !== state.published.map((row) => row.id).join("|");
    const changed = adopted || listChanged || (body.versionIds ?? []).length > 0;
    if (changed && holders > 0 && !body.version) {
      return json(route, 400, { error: "course_version_required", message: "x", details: { certificateHolders: holders } });
    }
    state.published = items.map((row) => ({ ...row, liveMajor: row.shownMajor ?? row.liveMajor, shownMajor: undefined }));
    state.draft = null;
    state.newVersions = [];
    const major = body.version === "major" && holders > 0;
    state.course = { ...state.course, versionMajor: major ? 2 : 1, versionMinor: major ? 0 : 1, contentRevision: Number(state.course.contentRevision) + 1 };
    return json(route, 200, { course: state.course, publishedItems: [], version: { kind: major ? "major" : "minor" } });
  });

  await page.goto(COURSE_URL);
  await expect(page.locator("#comboboxInput")).toBeVisible();
  return state;
}

const row = (page: Page, id: string) => page.locator(`#moduleList [data-ref-id="${id}"]`);
const publishButton = (page: Page) => page.locator('.form-page-actions [data-action="publish-draft"]');
const writes = (state: State) => state.requests;

test.describe("#1140 etappe 3b — «Ta i bruk» på raden", () => {
  test("raden sier at det finnes en nyere hovedversjon; «Ta i bruk» og «Avbryt» bytter merknaden, og Lagre sender `shownMajor` bare når den er tatt i bruk", async ({ page }) => {
    const state = await openBuilder(page);
    const a = row(page, "mod-a");
    await expect(a.locator("[data-item-newer-major]")).toHaveText(/Ny hovedversjon tilgjengelig \(v2\)/);
    await expect(a.locator("[data-adopt]")).toHaveText("Ta i bruk");
    // KONTROLL: seksjonen har ingen slik merknad.
    await expect(row(page, "sec-b").locator("[data-item-newer-major], [data-adopt]")).toHaveCount(0);
    // Uten utkast og uten nye versjoner er det ingenting å publisere.
    await expect(publishButton(page)).toHaveCount(0);

    await a.locator("[data-adopt]").click();
    await expect(a.locator("[data-item-adopted]")).toHaveText(/Bytter til v2 når kurset publiseres \(nå v1\)/);
    await expect(a.locator("[data-adopt-cancel]")).toBeFocused();
    await expect(page.locator("#formPageDirty")).not.toHaveText("Alt lagret");

    await a.locator("[data-adopt-cancel]").click();
    await expect(a.locator("[data-item-newer-major]")).toBeVisible();
    await expect(a.locator("[data-item-adopted]")).toHaveCount(0);
    await expect(a.locator("[data-adopt]")).toBeFocused();

    // Etter «Avbryt»: en annen endring lagres uten `shownMajor`.
    await page.locator('[data-move="up"][data-index="1"]').click();
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => writes(state).length).toBe(1);
    const first = writes(state)[0].body as { items: Array<{ moduleId?: string; shownMajor?: number }> };
    expect(first.items.find((item) => item.moduleId === "mod-a")).not.toHaveProperty("shownMajor");

    // «Ta i bruk» og Lagre: til utkastet, med `shownMajor: 2`. Raden viser det etter omlasting, og «Publiser» står.
    await row(page, "mod-a").locator("[data-adopt]").click();
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => writes(state).length).toBe(2);
    const second = writes(state)[1];
    expect(second.path).toBe(`${API}/draft`);
    expect((second.body as { items: Array<{ moduleId?: string; shownMajor?: number }> }).items.find((item) => item.moduleId === "mod-a")).toMatchObject({ shownMajor: 2 });
    await expect(row(page, "mod-a").locator("[data-item-adopted]")).toBeVisible();
    await expect(publishButton(page)).toHaveText("Publiser");
  });

  // 2.224.1: å ta bort merkingen i «Avbryt» ble ikke fanget av testen over. Der er skjemaet alt ulagret (av «Ta i bruk») når
  // «Avbryt» trykkes. Her er «Ta i bruk» lagret i utkastet, så skjemaet åpner uten endringer, og «Avbryt» er endringen.
  test("«Avbryt» på en versjon som er tatt i bruk i det lagrede utkastet, er en endring: Lagre slås på, og sender raden uten `shownMajor`", async ({ page }) => {
    const state = await openBuilder(page, {
      draft: { id: "draft-1", revision: 3, items: [{ type: "MODULE", id: "mod-a", title: "Modul A", liveMajor: 1, newestMajor: 2, shownMajor: 2 }, { type: "SECTION", id: "sec-b", title: "Seksjon B" }] },
    });
    const a = row(page, "mod-a");
    await expect(a.locator("[data-item-adopted]")).toBeVisible();
    // KONTROLL: utkastet er lastet, og ingenting er endret ennå.
    await expect(page.locator("#formPageDirty")).toHaveText("Alt lagret");
    await expect(page.locator("#formSaveBtn")).toBeDisabled();

    await a.locator("[data-adopt-cancel]").click();
    await expect(a.locator("[data-item-newer-major]")).toBeVisible();
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
    await expect(page.locator("#formSaveBtn")).toBeEnabled();

    await page.locator("#formSaveBtn").click();
    await expect.poll(() => writes(state).length).toBe(1);
    const saved = writes(state)[0].body as { items: Array<{ moduleId?: string; shownMajor?: number }> };
    expect(saved.items.find((item) => item.moduleId === "mod-a")).not.toHaveProperty("shownMajor");
  });

  test("på engelsk og nynorsk", async ({ page }) => {
    await openBuilder(page, { locale: "en-GB" });
    await expect(row(page, "mod-a").locator("[data-item-newer-major]")).toHaveText(/New major version available \(v2\)/);
    await expect(row(page, "mod-a").locator("[data-adopt]")).toHaveText("Use it");
    await row(page, "mod-a").locator("[data-adopt]").click();
    await expect(row(page, "mod-a").locator("[data-item-adopted]")).toHaveText(/Changes to v2 when the course is published \(now v1\)/);
  });

  test("på nynorsk", async ({ page }) => {
    await openBuilder(page, { locale: "nn" });
    await expect(row(page, "mod-a").locator("[data-item-newer-major]")).toHaveText(/Ny hovudversjon tilgjengeleg \(v2\)/);
    await row(page, "mod-a").locator("[data-adopt]").click();
    await expect(row(page, "mod-a").locator("[data-item-adopted]")).toHaveText(/Byter til v2 når kurset blir publisert \(no v1\)/);
  });

  for (const width of [390, 360]) {
    test(`${width} px: raden med merknad og knapp får plass, og «Ta i bruk» og «Avbryt» kan trykkes`, async ({ page }) => {
      await openBuilder(page, { viewport: { width, height: 800 } });
      const a = row(page, "mod-a");
      const adopt = a.locator("[data-adopt]");
      await expect(adopt).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const box = await adopt.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await adopt.click();
      const cancel = a.locator("[data-adopt-cancel]");
      await expect(cancel).toBeVisible();
      const cancelBox = await cancel.boundingBox();
      expect(cancelBox!.x + cancelBox!.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await cancel.click();
      await expect(a.locator("[data-adopt]")).toBeVisible();
    });
  }
});

// #1140 etappe 5b: det samme for en seksjon.
const WITH_SECTION_MAJOR: Row[] = [
  { type: "MODULE", id: "mod-a", title: "Modul A", liveMajor: 1, newestMajor: 1 },
  { type: "SECTION", id: "sec-b", title: "Seksjon B", liveMajor: 1, newestMajor: 2 },
];

test.describe("#1140 etappe 5b — «Ta i bruk» på en seksjonsrad", () => {
  test("seksjonsraden sier at det finnes en nyere hovedversjon; «Ta i bruk» sendes som `shownMajor` på seksjonen", async ({ page }) => {
    const state = await openBuilder(page, { published: WITH_SECTION_MAJOR });
    const b = row(page, "sec-b");
    await expect(b.locator("[data-item-newer-major]")).toHaveText(/Ny hovedversjon tilgjengelig \(v2\)/);
    // KONTROLL: modulen står på sin nyeste og har ingen merknad.
    await expect(row(page, "mod-a").locator("[data-item-newer-major], [data-adopt]")).toHaveCount(0);

    await b.locator("[data-adopt]").click();
    await expect(b.locator("[data-item-adopted]")).toHaveText(/Bytter til v2 når kurset publiseres \(nå v1\)/);
    await expect(page.locator("#formPageDirty")).not.toHaveText("Alt lagret");
    await b.locator("[data-adopt-cancel]").click();
    await expect(b.locator("[data-item-newer-major]")).toBeVisible();

    await b.locator("[data-adopt]").click();
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => writes(state).length).toBe(1);
    const sent = writes(state)[0];
    expect(sent.path).toBe(`${API}/draft`);
    const items = (sent.body as { items: Array<{ type: string; sectionId?: string; moduleId?: string; shownMajor?: number }> }).items;
    expect(items.find((item) => item.sectionId === "sec-b")).toMatchObject({ type: "SECTION", shownMajor: 2 });
    expect(items.find((item) => item.moduleId === "mod-a")).not.toHaveProperty("shownMajor");
    await expect(row(page, "sec-b").locator("[data-item-adopted]")).toBeVisible();
    await expect(publishButton(page)).toHaveText("Publiser");
  });

  test("med kursbevis: dialogen sier «1 element får ny hovedversjon» når det er en seksjon", async ({ page }) => {
    await openBuilder(page, {
      holders: 3,
      published: WITH_SECTION_MAJOR,
      draft: { id: "draft-1", revision: 2, items: [{ ...WITH_SECTION_MAJOR[0] }, { ...WITH_SECTION_MAJOR[1], shownMajor: 2 }] },
    });
    await expect(row(page, "sec-b").locator("[data-item-adopted]")).toBeVisible();
    await publishButton(page).click();
    await expect(page.locator("#courseVersionDialog")).toBeVisible();
    await expect(page.locator("#courseVersionText")).toContainText("1 element får ny hovedversjon");
  });

  test("390 px: seksjonsraden med merknad og knapp får plass", async ({ page }) => {
    await openBuilder(page, { published: WITH_SECTION_MAJOR, viewport: { width: 390, height: 800 } });
    const adopt = row(page, "sec-b").locator("[data-adopt]");
    await expect(adopt).toBeVisible();
    const box = await adopt.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});

test.describe("#1140 etappe 3b — kursets ene «Publiser»", () => {
  test("med kursbevis: «Ta i bruk» gir versjonsspørsmålet, dialogen sier at modulen får ny hovedversjon, og svaret sendes", async ({ page }) => {
    const state = await openBuilder(page, {
      holders: 3,
      draft: { id: "draft-1", revision: 2, items: [{ ...PUBLISHED[0], shownMajor: 2 }, { ...PUBLISHED[1] }] },
    });
    await expect(row(page, "mod-a").locator("[data-item-adopted]")).toBeVisible();
    await publishButton(page).click();
    const dialog = page.locator("#courseVersionDialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#courseVersionText")).toContainText("1 modul får ny hovedversjon");
    await expect(page.locator("#courseVersionList")).toBeHidden();
    await dialog.locator("input[value='major']").check();
    await expect(page.locator("#courseVersionSaveBtn")).toHaveText("Publiser som 2.0");
    await page.locator("#courseVersionSaveBtn").click();

    await expect.poll(() => writes(state).filter((r) => r.path === `${API}/draft/publish`).length).toBe(1);
    const sent = writes(state).find((r) => r.path === `${API}/draft/publish`)!.body;
    // Hovedversjon sender tallet dialogen viste (`confirmEmailRecipients`, #934 4b).
    expect(sent).toEqual({ loaded: { draftId: "draft-1", revision: 2 }, versionIds: [], version: "major", confirmEmailRecipients: 3 });
    await expect(page.locator(".toast__message").first()).toHaveText("Endringene er publisert.");
    // Etter publiseringen står kurset på v2, og raden har ingen merknad lenger.
    await expect(row(page, "mod-a").locator("[data-item-adopted], [data-item-newer-major]")).toHaveCount(0);
    await expect(publishButton(page)).toHaveCount(0);
  });

  test("med kursbevis: «Avbryt» i dialogen publiserer ingenting", async ({ page }) => {
    const state = await openBuilder(page, {
      holders: 3,
      draft: { id: "draft-1", revision: 2, items: [{ ...PUBLISHED[0], shownMajor: 2 }, { ...PUBLISHED[1] }] },
    });
    await publishButton(page).click();
    await expect(page.locator("#courseVersionDialog")).toBeVisible();
    await page.locator("#courseVersionCancelBtn").click();
    await expect(page.locator("#courseVersionDialog")).toBeHidden();
    expect(writes(state).filter((r) => r.path === `${API}/draft/publish`)).toEqual([]);
    await expect(publishButton(page)).toBeFocused();
  });

  test("uten kursbevis og uten utkast: «Publiser» står for de nye versjonene, dialogen lister dem, og ingen versjonsspørsmål", async ({ page }) => {
    const state = await openBuilder(page, {
      newVersions: [{ type: "SECTION", id: "sec-b", title: "Seksjon B", versionId: "secv-2", isNew: false, publishable: true, blockers: [] }],
    });
    await expect(publishButton(page)).toHaveText("Publiser");
    await publishButton(page).click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#courseVersionDialog")).toBeHidden();
    await expect(dialog).toContainText("Dette går ut med kurset:");
    await expect(dialog.locator("[data-new-version-item]")).toHaveCount(1);
    await expect(dialog.locator("[data-new-version-item]")).toContainText("Seksjon B");
    await page.locator("#cascadePublishConfirmBtn").click();

    await expect.poll(() => writes(state).filter((r) => r.path === `${API}/draft/publish`).length).toBe(1);
    const sent = writes(state).find((r) => r.path === `${API}/draft/publish`)!.body;
    expect(sent).toEqual({ loaded: { expectedRevision: 5 }, versionIds: ["secv-2"] });
    await expect(page.locator(".toast__message").first()).toHaveText("Endringene er publisert.");
    await expect(publishButton(page)).toHaveCount(0);
  });

  test("med kursbevis og nye versjoner uten utkast: spørsmålet, og dialogen lister det som går ut", async ({ page }) => {
    const state = await openBuilder(page, {
      holders: 2,
      newVersions: [{ type: "MODULE", id: "mod-a", title: "Modul A", versionId: "modv-3", isNew: false, publishable: true, blockers: [] }],
    });
    await publishButton(page).click();
    await expect(page.locator("#courseVersionDialog")).toBeVisible();
    await expect(page.locator("#courseVersionText")).toContainText("1 ny versjon går ut");
    await expect(page.locator("#courseVersionList")).toBeVisible();
    await expect(page.locator("#courseVersionList")).toContainText("Modul A");
    await page.locator("#courseVersionSaveBtn").click();
    await expect.poll(() => writes(state).filter((r) => r.path === `${API}/draft/publish`).length).toBe(1);
    expect(writes(state).find((r) => r.path === `${API}/draft/publish`)!.body).toEqual({ loaded: { expectedRevision: 5 }, versionIds: ["modv-3"], version: "minor" });
  });

  test("«Publiser kurs» (aldri publisert): en ny versjon av en modul som har vært ute, står i lista som «ny versjon» og går ut med kurset", async ({ page }) => {
    // Var stoppen `course_publish_has_republished_modules` (#934 5a-3), som viste til «Publiser nye versjoner».
    const COURSE2 = "/api/admin/content/courses/course-2";
    await mockCommonApis(page, {
      courses: [{
        id: "course-2", title: TITLE, description: null, certificationLevel: "basic", moduleCount: 1, updatedAt: "2026-12-01T12:00:00.000Z",
        publishedAt: null, archivedAt: null, versionMajor: 1, versionMinor: 0, certificateHolders: 0, majorEmailRecipients: 0, contentRevision: 1,
        modules: [{ moduleId: "mod-a", sortOrder: 0, moduleTitle: "Modul A" }],
      } as never],
      libraryModules: [],
    });
    await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
    await page.route((url) => url.pathname === `${COURSE2}/publish-preview`, (route) => json(route, 200, {
      courseId: "course-2",
      allPublished: false,
      publishable: true,
      unpublishedItems: [{ type: "MODULE", id: "mod-a", title: "Modul A", versionId: "modv-2", publishable: true, blockers: [], newVersion: true }],
    }));
    const sent: unknown[] = [];
    await page.route((url) => url.pathname === `${COURSE2}/publish`, async (route) => {
      sent.push(route.request().postDataJSON());
      return json(route, 200, { course: { id: "course-2" }, publishedItems: [{ type: "MODULE", id: "mod-a" }] });
    });
    await page.goto("/admin-content/courses");
    await page.locator('#coursesTableBody [data-action="publish"]').first().click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("[data-new-version-item]")).toContainText("Modul A");
    await expect(dialog.locator("[data-new-version]")).toHaveText("ny versjon");
    await page.locator("#cascadePublishConfirmBtn").click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ publishItems: true });
  });

  test("settet er endret siden dialogen (409 pending_versions_changed): melding, ingen feilbanner, og sida lastes på nytt", async ({ page }) => {
    const state = await openBuilder(page, {
      newVersions: [{ type: "SECTION", id: "sec-b", title: "Seksjon B", versionId: "secv-2", isNew: false, publishable: true, blockers: [] }],
    });
    state.failPublish = { status: 409, body: { error: "pending_versions_changed", message: "x", details: { currentVersionIds: [] } } };
    await publishButton(page).click();
    await page.locator("#cascadePublishConfirmBtn").click();
    await expect(page.locator(".toast__message").first()).toHaveText("Kurset er endret etter at du åpnet det. Ingenting ble publisert. Se over det som står nå, og publiser på nytt.");
    await expect(page.locator("[data-course-draft-error]")).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------
// 2.209.0 (produkteier 2026-12-07): «er ikke de underliggende elementene ferdig så bør ikke et kurs kunne publiseres, det må
// eventuelt være et valg om at underliggende element publiseres samtidig». Sperren står; forfatteren skal se HVA og HVORFOR, både
// før trykket (dialogen og raden) og når tjeneren sier nei (422). En ny modul forfatteren eier, publiseres med kurset. Dialogen sier
// hvor mange andre kurs en mindre versjon går til, og nevner nye versjoner som står igjen på en eldre linje.
// Svarene er bygget etter serverkoden: `newVersions.otherCourses` (countEditionOtherCourses), utkastets `publishesWithCourse` og
// `notReady` (courseDraftView), `422 course_pending_blocked` med `details.items` (assertEditionPublishable) og
// `422 course_publish_blocked_by_items` med `details.unpublishedItems` (publishCourseCascade).
// ---------------------------------------------------------------------------

const UNFINISHED_BLOCKER = {
  code: "translation_incomplete",
  message: "Modulen mangler oversettelse av «tittel» på nn, en-GB. Åpne modulen og bruk «Oversett det som mangler».",
  field: "title",
  missingLocales: ["nn", "en-GB"],
};
const NEW_ROW: Row = { type: "MODULE", id: "mod-new", title: "Ny modul", unpublished: true, publishesWithCourse: true };
const UNFINISHED_ROW: Row = { ...NEW_ROW, notReady: true };
const UNFINISHED_VERSION: NewVersion = { type: "MODULE", id: "mod-new", title: "Ny modul", versionId: "modv-new-1", isNew: true, publishable: false, blockers: [UNFINISHED_BLOCKER] };
const READY_VERSION: NewVersion = { ...UNFINISHED_VERSION, publishable: true, blockers: [] };
const publishPosts = (state: State) => writes(state).filter((r) => r.path === `${API}/draft/publish`);

test.describe("2.209.0 — en ny modul som ikke er ferdig, stopper kurset, og forfatteren ser hvorfor", () => {
  test("raden sier at modulen ikke er ferdig, og «Publiser» viser den sperrede dialogen med det som mangler. Ingenting sendes", async ({ page }) => {
    const state = await openBuilder(page, {
      draft: { id: "draft-1", revision: 2, items: [{ ...PUBLISHED[0] }, { ...UNFINISHED_ROW }] },
      newVersions: [UNFINISHED_VERSION],
    });
    await expect(row(page, "mod-new").locator('[data-item-problem="notReady"]')).toHaveText(
      "Ikke ferdig til å publiseres. Kurset kan ikke publiseres før den er rettet eller tatt ut av utkastet.",
    );
    // KONTROLL: modulen som er ute, har ingen slik merknad.
    await expect(row(page, "mod-a").locator("[data-item-problem]")).toHaveCount(0);

    await publishButton(page).click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#cascadePublishTitle")).toHaveText("Kan ikke publisere ennå");
    const item = dialog.locator(".cascade-publish-item.is-blocked");
    await expect(item).toContainText("Ny modul");
    await expect(item.locator(".cascade-publish-blocker")).toHaveText("Modulen mangler oversettelse av «tittel» på nn, en-GB. Åpne modulen og bruk «Fyll inn det som mangler».");
    await expect(item.locator(".cascade-publish-fix")).toHaveText("Åpne modulen");
    await expect(page.locator("#cascadePublishConfirmBtn")).toBeHidden();
    await page.locator("#cascadePublishCancelBtn").click();
    await expect(dialog).toBeHidden();
    expect(publishPosts(state)).toEqual([]);
    await expect(publishButton(page)).toBeFocused();
  });

  test("på engelsk", async ({ page }) => {
    await openBuilder(page, {
      locale: "en-GB",
      draft: { id: "draft-1", revision: 2, items: [{ ...PUBLISHED[0] }, { ...UNFINISHED_ROW }] },
      newVersions: [UNFINISHED_VERSION],
    });
    await expect(row(page, "mod-new").locator('[data-item-problem="notReady"]')).toHaveText(
      "Not ready to be published. The course cannot be published until it is fixed or taken out of the draft.",
    );
    await publishButton(page).click();
    await expect(page.locator("#cascadePublishTitle")).toHaveText("Cannot publish yet");
    await expect(page.locator("#cascadePublishDialog .cascade-publish-blocker")).toHaveText(
      "The module is missing a translation of «title» in nn, en-GB. Open the module and use «Fill in what is missing».",
    );
  });

  test("på nynorsk", async ({ page }) => {
    await openBuilder(page, {
      locale: "nn",
      draft: { id: "draft-1", revision: 2, items: [{ ...PUBLISHED[0] }, { ...UNFINISHED_ROW }] },
      newVersions: [UNFINISHED_VERSION],
    });
    await expect(row(page, "mod-new").locator('[data-item-problem="notReady"]')).toHaveText(
      "Ikkje ferdig til å publiserast. Kurset kan ikkje publiserast før det er retta eller teke ut av utkastet.",
    );
    await publishButton(page).click();
    await expect(page.locator("#cascadePublishTitle")).toHaveText("Kan ikkje publisere enno");
  });

  test("tjeneren sier nei (422 course_pending_blocked): den sperrede dialogen med det som mangler, ikke «kurset er endret»", async ({ page }) => {
    // Dialogen så modulen ferdig; noen endret den før trykket nådde fram.
    const state = await openBuilder(page, {
      draft: { id: "draft-1", revision: 2, items: [{ ...PUBLISHED[0] }, { ...NEW_ROW }] },
      newVersions: [READY_VERSION],
    });
    state.failPublish = { status: 422, body: { error: "course_pending_blocked", message: "x", details: { items: [UNFINISHED_VERSION] } } };
    await publishButton(page).click();
    await expect(page.locator("#cascadePublishDialog")).toBeVisible();
    await page.locator("#cascadePublishConfirmBtn").click();

    const dialog = page.locator("#cascadePublishDialog");
    await expect(page.locator("#cascadePublishTitle")).toHaveText("Kan ikke publisere ennå");
    await expect(dialog.locator(".cascade-publish-item.is-blocked")).toContainText("Ny modul");
    await expect(dialog.locator(".cascade-publish-blocker")).toContainText("Modulen mangler oversettelse av «tittel» på nn, en-GB.");
    await expect(page.locator("#cascadePublishConfirmBtn")).toBeHidden();
    await expect(page.locator(".toast__message", { hasText: "Kurset er endret" })).toHaveCount(0);
    await expect(page.locator("[data-course-draft-error]")).toHaveCount(0);
    await page.locator("#cascadePublishCancelBtn").click();
    await expect(dialog).toBeHidden();
    expect(publishPosts(state)).toHaveLength(1);
  });

  test("«Publiser kurs» (kaskaden): 422 course_publish_blocked_by_items ved sending gir den samme sperrede dialogen", async ({ page }) => {
    const COURSE2 = "/api/admin/content/courses/course-2";
    await mockCommonApis(page, {
      courses: [{
        id: "course-2", title: TITLE, description: null, certificationLevel: "basic", moduleCount: 1, updatedAt: "2026-12-01T12:00:00.000Z",
        publishedAt: null, archivedAt: null, versionMajor: 1, versionMinor: 0, certificateHolders: 0, majorEmailRecipients: 0, contentRevision: 1,
        modules: [{ moduleId: "mod-new", sortOrder: 0, moduleTitle: "Ny modul" }],
      } as never],
      libraryModules: [],
    });
    await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
    await page.route((url) => url.pathname === `${COURSE2}/publish-preview`, (route) => json(route, 200, {
      courseId: "course-2",
      allPublished: false,
      publishable: true,
      unpublishedItems: [{ type: "MODULE", id: "mod-new", title: "Ny modul", versionId: "modv-new-1", publishable: true, blockers: [] }],
    }));
    const sent: unknown[] = [];
    await page.route((url) => url.pathname === `${COURSE2}/publish`, async (route) => {
      sent.push(route.request().postDataJSON());
      return json(route, 422, {
        error: "course_publish_blocked_by_items",
        message: "x",
        details: { unpublishedItems: [{ type: "MODULE", id: "mod-new", title: "Ny modul", versionId: "modv-new-1", publishable: false, blockers: [UNFINISHED_BLOCKER] }] },
      });
    });
    await page.goto("/admin-content/courses");
    await page.locator('#coursesTableBody [data-action="publish"]').first().click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog).toBeVisible();
    await page.locator("#cascadePublishConfirmBtn").click();
    await expect.poll(() => sent.length).toBe(1);
    await expect(page.locator("#cascadePublishTitle")).toHaveText("Kan ikke publisere ennå");
    await expect(dialog.locator(".cascade-publish-blocker")).toContainText("Modulen mangler oversettelse av «tittel» på nn, en-GB.");
    await expect(page.locator("#cascadePublishConfirmBtn")).toBeHidden();
  });

  for (const width of [390, 360]) {
    test(`${width} px: den sperrede dialogen får plass, og Lukk kan trykkes`, async ({ page }) => {
      await openBuilder(page, {
        viewport: { width, height: 800 },
        draft: { id: "draft-1", revision: 2, items: [{ ...PUBLISHED[0] }, { ...UNFINISHED_ROW }] },
        newVersions: [UNFINISHED_VERSION],
      });
      await publishButton(page).click();
      const dialog = page.locator("#cascadePublishDialog");
      await expect(dialog).toBeVisible();
      const box = await dialog.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      const close = page.locator("#cascadePublishCancelBtn");
      const closeBox = await close.boundingBox();
      expect(closeBox!.x + closeBox!.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await close.click();
      await expect(dialog).toBeHidden();
    });
  }
});

test.describe("2.209.0 — en ny modul forfatteren eier, går ut med kurset", () => {
  test("raden sier at den publiseres med kurset, og «Publiser» sender den i settet. KONTROLL: andres nye modul sier at eieren må publisere den", async ({ page }) => {
    // Seksjonsbiblioteket sier at begge seksjonene er upublisert (raden leser det derfra, #1192 punkt 4).
    await page.route("**/api/admin/content/sections", (route: Route) => json(route, 200, {
      sections: [
        { id: "sec-new", title: "Ny seksjon", activeVersionId: null, archivedAt: null },
        { id: "sec-theirs", title: "Andres seksjon", activeVersionId: null, archivedAt: null },
      ],
    }));
    const state = await openBuilder(page, {
      draft: {
        id: "draft-1",
        revision: 2,
        items: [
          { ...PUBLISHED[0] },
          { ...NEW_ROW },
          { type: "MODULE", id: "mod-theirs", title: "Andres modul", unpublished: true },
          { type: "SECTION", id: "sec-new", title: "Ny seksjon", unpublished: true, publishesWithCourse: true },
          { type: "SECTION", id: "sec-theirs", title: "Andres seksjon", unpublished: true },
        ],
      },
      newVersions: [READY_VERSION],
    });
    await expect(row(page, "mod-new").locator('[data-item-note="publishesWithCourse"]')).toHaveText("Ikke publisert ennå. Publiseres sammen med kurset.");
    await expect(row(page, "mod-new").locator("[data-item-problem]")).toHaveCount(0);
    await expect(row(page, "mod-theirs").locator('[data-item-problem="unpublished"]')).toHaveText(
      "Ikke publisert, og eies av andre. Eieren må publisere den, eller ta den ut av utkastet før du publiserer.",
    );
    // En egen ny seksjon går også ut med kurset; andres er skjult for deltakerne til eieren publiserer den (stopper ikke).
    await expect(row(page, "sec-new").locator('[data-item-note="publishesWithCourse"]')).toBeVisible();
    await expect(row(page, "sec-theirs").locator('[data-item-note="sectionHidden"]')).toBeVisible();

    // Uten andres modul: «Publiser» tar den nye med.
    state.draft = { id: "draft-1", revision: 2, items: [{ ...PUBLISHED[0] }, { ...NEW_ROW }] };
    await page.reload();
    await expect(row(page, "mod-new").locator('[data-item-note="publishesWithCourse"]')).toBeVisible();
    await publishButton(page).click();
    const dialog = page.locator("#cascadePublishDialog");
    await expect(dialog).toContainText("Dette går ut med kurset:");
    await expect(dialog.locator(".cascade-publish-item")).toContainText("Ny modul");
    // Et nytt element merkes ikke «ny versjon» (det er ikke en ny versjon av noe som er ute).
    await expect(dialog.locator("[data-new-version-item]")).toHaveCount(0);
    await page.locator("#cascadePublishConfirmBtn").click();
    await expect.poll(() => publishPosts(state).length).toBe(1);
    expect(publishPosts(state)[0].body).toEqual({ loaded: { draftId: "draft-1", revision: 2 }, versionIds: ["modv-new-1"] });
  });
});

test.describe("2.209.0 — dialogen sier hvor de nye versjonene går", () => {
  const SECTION_VERSION: NewVersion = { type: "SECTION", id: "sec-b", title: "Seksjon B", versionId: "secv-2", isNew: false, publishable: true, blockers: [] };
  const OLDER_LINE = { type: "MODULE", id: "mod-a", title: "Modul A", reason: "older_line", shownMajor: 1, newestMajor: 2 };

  test("uten kursbevis: mindre versjoner går også til 2 andre kurs, og 1 modul står igjen på en eldre linje", async ({ page }) => {
    await openBuilder(page, { newVersions: [SECTION_VERSION], otherCourses: 2, leftOut: [OLDER_LINE] });
    await publishButton(page).click();
    const text = page.locator("#cascadePublishText");
    await expect(text).toContainText("Det som går ut som mindre versjon, går også til 2 andre kurs som bruker det.");
    await expect(text).toContainText("1 modul har en ny versjon som ikke går ut, fordi kurset bruker en eldre hovedversjon av den. Bruk «Ta i bruk» på raden først.");
  });

  test("med kursbevis: det samme står i versjonsspørsmålet", async ({ page }) => {
    await openBuilder(page, { holders: 2, newVersions: [SECTION_VERSION], otherCourses: 1, leftOut: [OLDER_LINE] });
    await publishButton(page).click();
    const text = page.locator("#courseVersionText");
    await expect(text).toContainText("Det som går ut som mindre versjon, går også til 1 annet kurs som bruker det.");
    await expect(text).toContainText("1 modul har en ny versjon som ikke går ut");
  });

  test("KONTROLL: ingen andre kurs og ingen eldre linje, ingen slike setninger", async ({ page }) => {
    await openBuilder(page, { newVersions: [SECTION_VERSION], otherCourses: 0, leftOut: [] });
    await publishButton(page).click();
    const text = page.locator("#cascadePublishText");
    await expect(text).toHaveText("Dette går ut med kurset:");
  });

  test("på engelsk", async ({ page }) => {
    await openBuilder(page, { locale: "en-GB", newVersions: [SECTION_VERSION], otherCourses: 3, leftOut: [OLDER_LINE, { ...OLDER_LINE, id: "mod-c" }] });
    await publishButton(page).click();
    await expect(page.locator("#cascadePublishText")).toContainText("What goes out as a minor version also goes to 3 other courses that use it.");
    await expect(page.locator("#cascadePublishText")).toContainText("2 modules have a new version that does not go out");
  });

  test("på nynorsk", async ({ page }) => {
    await openBuilder(page, { locale: "nn", newVersions: [SECTION_VERSION], otherCourses: 3, leftOut: [OLDER_LINE, { ...OLDER_LINE, id: "mod-c" }] });
    await publishButton(page).click();
    await expect(page.locator("#cascadePublishText")).toContainText("Det som går ut som mindre versjon, går òg til 3 andre kurs som brukar det.");
    await expect(page.locator("#cascadePublishText")).toContainText("2 modular har ein ny versjon som ikkje går ut");
  });
});
