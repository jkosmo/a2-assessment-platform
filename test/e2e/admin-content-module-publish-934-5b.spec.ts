import { expect, test, type Page, type Route } from "@playwright/test";
import { buildMockModuleExport, mockCommonApis } from "./admin-content-helpers.js";

// #934 skive 5b, skrevet om for #1140 etappe 3a (doc/design/PLAN_1140_E3.md, punkt 2): moduldialogen på modulsida. Påstandene er på
// HVA som sendes og hva dialogen SIER, ikke på at dialogen finnes.
//   - Dialogen spør bare mindre eller hoved for modulen. Ingen liste med valg per kurs, og ingen svar per kurs i kallet.
//   - Én setning om følgen: «Går til N kurs» (mindre, kursene på linja) / «Ingen kurs endres. Eierne av N kurs får beskjed …»
//     (hoved). Tallene kommer fra serveren (`coursesOnLine`, `coursesWithModule`, `coursesNotified`).
//   - Avgjørelse 4 (produkteier 2026-11-30): ligger modulen i et kurs, spørres det ALLTID, også når ingen har bestått.
//   - En gammel server (404) eller bryteren av (409 module_versioning_not_active) gir den gamle veien, som før.
//   - 2.211.0 (#1140 3d): sida krever ikke `courses` i forhåndsvisningen. Tjeneren sender den tom til 3e; mocken her har den
//     slik tjeneren sender den i dag, og én test viser at dialogen virker uten den (tilstanden etter 3e).

const MODULE = "module-1";
const VERSION = "module-1-version-2";

/** Forhåndsvisningen slik tjeneren sender den i 2.211.0. `coursesNotified` følger `coursesWithModule` når testen ikke setter den. */
const preview = (overrides: Record<string, unknown> = {}) => {
  const body: Record<string, unknown> = {
    moduleId: MODULE,
    moduleVersion: { id: VERSION, versionNo: 2, versionMajor: null, versionMinor: null },
    currentMajor: 2,
    anyonePassed: true,
    textOnly: false,
    coursesWithModule: 4,
    coursesOnLine: 3,
    courses: [],
    ...overrides,
  };
  return { coursesNotified: body.coursesWithModule, ...body };
};

type Answer = { status: number; body: unknown };
const off: Answer = { status: 409, body: { error: "module_versioning_not_active", message: "x" } };
const notFound: Answer = { status: 404, body: { error: "not_found" } };
const ok: Answer = { status: 200, body: { moduleVersion: { id: VERSION, versionNo: 2, versionMajor: 2, versionMinor: 2 }, courses: [], validationWarnings: [] } };
const on = (overrides: Record<string, unknown> = {}): Answer => ({ status: 200, body: preview(overrides) });

/** Svarene tas i rekkefølge; det siste gjelder resten av gangene. */
async function setup(page: Page, opts: { previews: Answer[]; publishes?: Answer[]; passedCount?: number; locale?: string }) {
  const moduleExport = buildMockModuleExport({ id: MODULE, title: "Risikovurdering", moduleVersionId: VERSION });
  const current = moduleExport.selectedConfiguration.moduleVersion;
  current.versionNo = 2;
  current.publishedAt = null;
  moduleExport.versions.moduleVersions = [
    current,
    { id: "module-1-version-1", versionNo: 1, versionMajor: 2, versionMinor: 1, createdAt: "2026-09-18T09:00:00.000Z", publishedAt: "2026-09-18T10:00:00.000Z" },
  ];
  await mockCommonApis(page, { modules: [{ id: MODULE, title: "Risikovurdering" }], moduleExports: { [MODULE]: moduleExport } });
  const calls = { previews: 0, versioned: [] as Array<Record<string, unknown>>, old: [] as Array<Record<string, unknown>>, passedCount: 0 };
  await page.route("**/api/admin/content/modules/*/passed-count", (route: Route) => {
    calls.passedCount += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ passedCount: opts.passedCount ?? 0 }) });
  });
  await page.route("**/module-versions/*/publish-preview-versioned", (route: Route) => {
    const answer = opts.previews[Math.min(calls.previews, opts.previews.length - 1)];
    calls.previews += 1;
    return route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
  });
  await page.route("**/module-versions/*/publish-versioned", (route: Route) => {
    const list = opts.publishes ?? [ok];
    const answer = list[Math.min(calls.versioned.length, list.length - 1)];
    calls.versioned.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
  });
  await page.route("**/module-versions/*/publish", (route: Route) => {
    calls.old.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ moduleVersion: { id: VERSION, versionNo: 2 }, validationWarnings: [] }) });
  });
  const locale = opts.locale ?? "nb";
  await page.addInitScript((value) => { try { localStorage.setItem("participant.locale", value); } catch { /* ignore */ } }, locale);
  return calls;
}

async function clickPublish(page: Page) {
  await page.goto(`/admin-content/module/${MODULE}/conversation`);
  await page.getByRole("button", { name: /^Publiser$/ }).click();
}

const dialog = (page: Page) => page.locator("#modulePublishDialog");
const send = (page: Page) => page.locator("#modulePublishConfirm");
const consequence = (page: Page) => page.locator("#modulePublishConsequence");
const kind = (page: Page, value: "minor" | "major") => page.locator(`input[name="moduleVersionKind"][value="${value}"]`);

test.describe("#934 skive 5b — bryteren av, eller gammel server: dialogen er den gamle", () => {
  for (const [navn, svar] of [["bryteren av (409)", off], ["gammel server (404)", notFound]] as const) {
    test(`${navn}: revisjonsspørsmålet stilles som før, og «Ja» går til det gamle endepunktet`, async ({ page }) => {
      const calls = await setup(page, { previews: [svar], passedCount: 3 });
      await clickPublish(page);
      await expect(page.locator("#dialogChoice")).toBeVisible();
      await expect(page.locator("#dialogChoiceBody")).toContainText("3");
      await expect(dialog(page)).toBeHidden();
      expect(calls.old).toEqual([]);
      await page.getByRole("button", { name: /Ja — erstatt tidligere bestått/ }).click();
      await expect.poll(() => calls.old.length).toBe(1);
      expect(calls.old[0]).toEqual({ supersedesEarlierPasses: true });
      expect(calls.versioned).toEqual([]);
    });

    test(`${navn}: ingen har bestått, så det publiseres uten spørsmål`, async ({ page }) => {
      const calls = await setup(page, { previews: [svar], passedCount: 0 });
      await clickPublish(page);
      await expect.poll(() => calls.old.length).toBe(1);
      expect(calls.old[0]).toEqual({ supersedesEarlierPasses: false });
      expect(calls.versioned).toEqual([]);
      await expect(dialog(page)).toBeHidden();
    });
  }

  test("bryteren går av mens dialogen står (409 ved sending): den gamle veien tar over, og ingen rå feilkode vises", async ({ page }) => {
    const calls = await setup(page, { previews: [on()], publishes: [off], passedCount: 2 });
    await clickPublish(page);
    await expect(dialog(page)).toBeVisible();
    await send(page).click();
    await expect.poll(() => calls.versioned.length).toBe(1);
    await expect(page.locator("#dialogChoice")).toBeVisible();
    await expect(page.locator("#dialogChoiceBody")).toContainText("2");
    await expect(page.locator("#dialogChoiceBody")).not.toContainText("module_versioning_not_active");
    await page.getByRole("button", { name: /Nei — tidligere bestått gjelder fortsatt/ }).click();
    await expect.poll(() => calls.old.length).toBe(1);
    expect(calls.old[0]).toEqual({ supersedesEarlierPasses: false });
  });

  test("gammel server ved sending (404): den gamle veien tar over", async ({ page }) => {
    const calls = await setup(page, { previews: [on()], publishes: [notFound], passedCount: 0 });
    await clickPublish(page);
    await send(page).click();
    await expect.poll(() => calls.old.length).toBe(1);
    expect(calls.old[0]).toEqual({ supersedesEarlierPasses: false });
  });

  test("en annen feil på forhåndsvisningen: forfatteren får vite det, ingenting publiseres, og «prøv igjen» leser på nytt", async ({ page }) => {
    const calls = await setup(page, {
      previews: [{ status: 500, body: { error: "internal_error", message: "boom" } }, on()],
      passedCount: 3,
    });
    await clickPublish(page);
    await expect(page.locator("#dialogChoice")).toBeVisible();
    await expect(page.locator("#dialogChoiceBody")).not.toContainText("internal_error");
    expect(calls.old).toEqual([]);
    expect(calls.versioned).toEqual([]);
    await page.locator("#dialogChoiceActions button").first().click();
    await expect(dialog(page)).toBeVisible();
    expect(calls.old).toEqual([]);
  });
});

test.describe("#1140 etappe 3a — modulsidas dialog uten kursliste", () => {
  test("mindre er valgt fra start, sier hvor mange kurs den går til, og sender bare valget for modulen", async ({ page }) => {
    const calls = await setup(page, { previews: [on()], passedCount: 3 });
    await clickPublish(page);
    await expect(dialog(page)).toBeVisible();
    await expect(kind(page, "minor")).toBeChecked();
    await expect(consequence(page)).toHaveText("Går til 3 kurs.");
    // Ingen valg per kurs: ingen kursrader, og ingen andre radioknapper enn modulens to.
    await expect(dialog(page).locator("[data-course-id]")).toHaveCount(0);
    await expect(dialog(page).locator('input[type="radio"]')).toHaveCount(2);
    await send(page).click();
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "minor" });
    expect(calls.old).toEqual([]);
    expect(calls.passedCount).toBe(0);
    await expect(dialog(page)).toBeHidden();
  });

  test("hoved: «Ingen kurs endres», eierne får beskjed, og kallet har bare valget for modulen", async ({ page }) => {
    const calls = await setup(page, { previews: [on()] });
    await clickPublish(page);
    await kind(page, "major").check();
    await expect(consequence(page)).toHaveText("Ingen kurs endres. Eierne av 4 kurs får beskjed og kan ta den i bruk.");
    await expect(dialog(page)).toContainText("Hovedversjon — blir 3.0");
    await send(page).click();
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "major" });
  });

  test("fram og tilbake: setningen følger valget, og det siste valget sendes", async ({ page }) => {
    const calls = await setup(page, { previews: [on({ coursesWithModule: 1, coursesOnLine: 1 })] });
    await clickPublish(page);
    await expect(consequence(page)).toHaveText("Går til 1 kurs.");
    await kind(page, "major").check();
    await expect(consequence(page)).toHaveText("Ingen kurs endres. Eierne av 1 kurs får beskjed og kan ta den i bruk.");
    await kind(page, "minor").check();
    await expect(consequence(page)).toHaveText("Går til 1 kurs.");
    await send(page).click();
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "minor" });
  });

  test("ingen kurs på linja: mindre sier at ingen kurs endres", async ({ page }) => {
    await setup(page, { previews: [on({ coursesWithModule: 2, coursesOnLine: 0 })] });
    await clickPublish(page);
    await expect(consequence(page)).toHaveText("Ingen kurs viser denne hovedversjonen av modulen, så ingen kurs endres.");
  });

  test("avgjørelse 4: modulen ligger i et kurs og ingen har bestått — det spørres likevel", async ({ page }) => {
    const calls = await setup(page, { previews: [on({ anyonePassed: false, coursesWithModule: 1, coursesOnLine: 1 })] });
    await clickPublish(page);
    await expect(dialog(page)).toBeVisible();
    expect(calls.versioned).toEqual([]);
  });

  test("KONTROLL: ikke i noe kurs og ingen har bestått — ikke noe valg, den sendes som mindre", async ({ page }) => {
    const calls = await setup(page, { previews: [on({ anyonePassed: false, coursesWithModule: 0, coursesOnLine: 0 })] });
    await clickPublish(page);
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "minor" });
    await expect(dialog(page)).toBeHidden();
  });

  test("ikke i noe kurs, men noen har bestått: det spørres, og hoved sier at bare nummeret endres", async ({ page }) => {
    const calls = await setup(page, { previews: [on({ anyonePassed: true, coursesWithModule: 0, coursesOnLine: 0 })] });
    await clickPublish(page);
    await kind(page, "major").check();
    await expect(consequence(page)).toHaveText("Modulen ligger ikke i noe kurs, så bare nummeret på modulen endres.");
    await send(page).click();
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "major" });
  });

  // 2.211.0 (#1140 3d): testen av en server fra før vendingen (lista per kurs, uten tallene) er tatt ut. Ingen slik tjener finnes
  // lenger (prod er på 2.210.1), og sida krever nå tallene, ikke lista. Denne testen er tilstanden etter 3e: ingen `courses`.
  test("forhåndsvisning uten `courses` (etter 3e): det spørres, følgen står, og bare valget for modulen sendes", async ({ page }) => {
    const utenListe: Record<string, unknown> = { ...preview({ anyonePassed: false }) };
    delete utenListe.courses;
    const calls = await setup(page, { previews: [{ status: 200, body: utenListe }], passedCount: 3 });
    await clickPublish(page);
    await expect(dialog(page)).toBeVisible();
    await expect(consequence(page)).toHaveText("Går til 3 kurs.");
    await kind(page, "major").check();
    await expect(consequence(page)).toHaveText("Ingen kurs endres. Eierne av 4 kurs får beskjed og kan ta den i bruk.");
    await send(page).click();
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "major" });
    expect(calls.old).toEqual([]);
    expect(calls.passedCount).toBe(0);
  });

  test("en versjon som har nummer: ikke noe valg, den sendes som mindre", async ({ page }) => {
    const calls = await setup(page, { previews: [on({ moduleVersion: { id: VERSION, versionNo: 2, versionMajor: 2, versionMinor: 1 } })] });
    await clickPublish(page);
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "minor" });
    await expect(dialog(page)).toBeHidden();
  });

  test("#1177 skive 3: bare tittelen eller beskrivelsen er endret: ikke noe valg, den sendes som mindre", async ({ page }) => {
    const calls = await setup(page, { previews: [on({ textOnly: true })] });
    await clickPublish(page);
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "minor" });
    await expect(dialog(page)).toBeHidden();
  });

  test("første publisering: ikke noe valg", async ({ page }) => {
    const calls = await setup(page, { previews: [on({ currentMajor: null })] });
    await clickPublish(page);
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "minor" });
    await expect(dialog(page)).toBeHidden();
  });

  for (const [kode, tekst] of [
    ["module_version_outdated", "eldre hovedversjon"],
    ["module_version_older_minor", "nyere versjon i samme hovedversjon"],
    ["client_outdated", "Last siden på nytt"],
  ] as const) {
    test(`${kode} fra serveren: lokalisert tekst, ikke rå kode, og ingenting sendes på nytt av seg selv`, async ({ page }) => {
      const calls = await setup(page, {
        previews: [on({ moduleVersion: { id: VERSION, versionNo: 2, versionMajor: 2, versionMinor: 0 } })],
        publishes: [{ status: 409, body: { error: kode, message: "x" } }],
      });
      await clickPublish(page);
      await expect.poll(() => calls.versioned.length).toBe(1);
      await expect(page.locator("#dialogChoiceBody")).toContainText(tekst);
      await expect(page.locator("#dialogChoiceBody")).not.toContainText(kode);
      await page.waitForTimeout(150);
      expect(calls.versioned).toHaveLength(1);
    });
  }

  test("publiseringsporten stopper (422): oversettelsesgaten vises, som før", async ({ page }) => {
    const calls = await setup(page, {
      previews: [on()],
      publishes: [{ status: 422, body: { error: "publish_blocked_by_validation", issues: [{ code: "translation_incomplete", severity: "blocking", field: "title", missingLocales: ["nn"] }] } }],
    });
    await clickPublish(page);
    await send(page).click();
    await expect.poll(() => calls.versioned.length).toBe(1);
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator("#dialogChoice")).toBeVisible();
    await expect(page.locator("#dialogChoiceBody")).toContainText("nn");
    expect(calls.old).toEqual([]);
  });

  test("Avbryt og Esc: ingenting sendes, og neste åpning starter på mindre med ett kall per klikk", async ({ page }) => {
    const calls = await setup(page, { previews: [on()] });
    await clickPublish(page);
    await kind(page, "major").check();
    await page.locator("#modulePublishCancel").click();
    await expect(dialog(page)).toBeHidden();

    await page.getByRole("button", { name: /^Publiser$/ }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(kind(page, "minor")).toBeChecked();
    await expect(consequence(page)).toHaveText("Går til 3 kurs.");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    expect(calls.versioned).toEqual([]);
    expect(calls.old).toEqual([]);

    await page.getByRole("button", { name: /^Publiser$/ }).click();
    await expect(dialog(page)).toBeVisible();
    await send(page).click();
    await expect.poll(() => calls.versioned.length).toBe(1);
    await expect(dialog(page)).toBeHidden();
    await page.waitForTimeout(150);
    expect(calls.versioned).toHaveLength(1);
  });

  test("to klikk på «Publiser» mens forhåndsvisningen er på vei: ett oppslag og én dialog", async ({ page }) => {
    await setup(page, { previews: [on()] });
    let oppslag = 0;
    await page.route("**/module-versions/*/publish-preview-versioned", async (route: Route) => {
      oppslag += 1;
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(preview()) });
    });
    await page.goto(`/admin-content/module/${MODULE}/conversation`);
    await page.getByRole("button", { name: /^Publiser$/ }).dblclick();
    await expect(dialog(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(oppslag).toBe(1);
  });

  for (const [locale, tittel, mindre, hoved] of [
    ["en-GB", "Publish a new version of the module", "Goes to 3 courses.", "No course changes. The owners of 4 courses are told and can take it into use."],
    ["nb", "Publiser en ny versjon av modulen", "Går til 3 kurs.", "Ingen kurs endres. Eierne av 4 kurs får beskjed og kan ta den i bruk."],
    ["nn", "Publiser ein ny versjon av modulen", "Går til 3 kurs.", "Ingen kurs blir endra. Eigarane av 4 kurs får beskjed og kan ta han i bruk."],
  ] as const) {
    test(`teksten finnes på ${locale}, uten rå nøkler`, async ({ page }) => {
      await setup(page, { previews: [on()], locale });
      await page.goto(`/admin-content/module/${MODULE}/conversation`);
      await page.locator('[data-action-key="publish"], button').filter({ hasText: /^(Publish|Publiser)$/ }).first().click();
      await expect(page.locator("#modulePublishTitle")).toHaveText(tittel);
      await expect(consequence(page)).toHaveText(mindre);
      await kind(page, "major").check();
      await expect(consequence(page)).toHaveText(hoved);
      const tekst = await dialog(page).innerText();
      expect(tekst).not.toMatch(/courses\.version\.|shell\.publish\.|shell\.action\.|\{n\}|\{next\}/);
    });
  }
});

test.describe("#1140 etappe 3a — liten skjerm", () => {
  for (const bredde of [390, 360]) {
    test(`${bredde} px: dialogen flyter ikke over, og knappene kan nås`, async ({ page }) => {
      await page.setViewportSize({ width: bredde, height: 780 });
      const calls = await setup(page, { previews: [on({ coursesWithModule: 1250, coursesOnLine: 1250 })], locale: "nn" });
      await page.goto(`/admin-content/module/${MODULE}/conversation`);
      await page.locator('[data-action-key="publish"], button').filter({ hasText: /^Publiser$/ }).first().click();
      await kind(page, "major").check();
      await expect(consequence(page)).toContainText("1250");

      const el = dialog(page);
      expect(await el.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      // Hvert element i dialogen, ikke bare dialogen: `overflow: auto` kan skjule det som stikker ut.
      const stikkerUt = await el.evaluate((node, viewport) => {
        const box = node.getBoundingClientRect();
        return [...node.querySelectorAll("*")]
          .filter((child) => child.getClientRects().length > 0)
          .filter((child) => {
            const rect = child.getBoundingClientRect();
            return rect.right > box.right + 0.5 || rect.left < box.left - 0.5 || rect.right > viewport;
          })
          .map((child) => `${child.tagName}.${child.className}`);
      }, bredde);
      expect(stikkerUt).toEqual([]);
      const box = await el.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(bredde);

      await send(page).scrollIntoViewIfNeeded();
      await send(page).click();
      await expect.poll(() => calls.versioned.length).toBe(1);
      expect(calls.versioned[0]).toEqual({ moduleVersion: "major" });
    });
  }
});

// 2.210.0 (#1140 skive 3c): «Eierne av N kurs får beskjed» er sann. N kommer fra `coursesNotified` (findModuleMajorNoticeTargets: kursene
// som får e-post), ikke fra alle kursene med modulen. Testene over sender det samme tallet for begge (mocken), så her skiller de seg.
test.describe("2.210.0 — hoved: tallet er kursene som får beskjed", () => {
  test("fire kurs med modulen, to får beskjed: setningen sier 2", async ({ page }) => {
    await setup(page, { previews: [on({ coursesWithModule: 4, coursesNotified: 2 })] });
    await clickPublish(page);
    await kind(page, "major").check();
    await expect(consequence(page)).toHaveText("Ingen kurs endres. Eierne av 2 kurs får beskjed og kan ta den i bruk.");
  });

  test("ett kurs får beskjed: entall", async ({ page }) => {
    await setup(page, { previews: [on({ coursesWithModule: 3, coursesNotified: 1 })] });
    await clickPublish(page);
    await kind(page, "major").check();
    await expect(consequence(page)).toHaveText("Ingen kurs endres. Eierne av 1 kurs får beskjed og kan ta den i bruk.");
  });

  test("kurs med modulen, men ingen får beskjed: setningen sier det, og publiseringen går som vanlig", async ({ page }) => {
    const calls = await setup(page, { previews: [on({ coursesWithModule: 2, coursesNotified: 0 })] });
    await clickPublish(page);
    await kind(page, "major").check();
    await expect(consequence(page)).toHaveText(
      "Ingen kurs endres, og ingen får beskjed på e-post: kursene med modulen er dine, arkivert eller uten andre eiere. De viser at den nye versjonen finnes, og den kan tas i bruk der.",
    );
    await send(page).click();
    await expect.poll(() => calls.versioned.length).toBe(1);
    expect(calls.versioned[0]).toEqual({ moduleVersion: "major" });
  });

  test("KONTROLL: ikke i noe kurs gir fortsatt «bare nummeret», også med feltet", async ({ page }) => {
    await setup(page, { previews: [on({ coursesWithModule: 0, coursesOnLine: 0, coursesNotified: 0 })] });
    await clickPublish(page);
    await kind(page, "major").check();
    await expect(consequence(page)).toHaveText("Modulen ligger ikke i noe kurs, så bare nummeret på modulen endres.");
  });

  for (const [locale, tekst] of [
    ["en-GB", "No course changes, and nobody is told by e-mail: the courses with the module are yours, archived, or have no other owner. They show that the new version exists, and it can be taken into use there."],
    ["nn", "Ingen kurs blir endra, og ingen får beskjed på e-post: kursa med modulen er dine, arkiverte eller utan andre eigarar. Dei viser at den nye versjonen finst, og han kan takast i bruk der."],
  ] as const) {
    test(`ingen får beskjed, på ${locale}`, async ({ page }) => {
      await setup(page, { previews: [on({ coursesWithModule: 2, coursesNotified: 0 })], locale });
      await page.goto(`/admin-content/module/${MODULE}/conversation`);
      await page.locator('[data-action-key="publish"], button').filter({ hasText: /^(Publish|Publiser)$/ }).first().click();
      await kind(page, "major").check();
      await expect(consequence(page)).toHaveText(tekst);
    });
  }
});
