import { expect, test } from "@playwright/test";
import type { Route } from "@playwright/test";
import { mockCommonApis } from "./admin-content-helpers.js";

// Prod 2.154.2, 13.11.2026: modulen «Test: Frihet under ansvar» var publisert (versjon 1.0 live), men
// kom ikke opp i kursbyggerens søk. Den hadde to nyere, upubliserte lagringer, og står da som
// «published_with_draft» i biblioteket. Velgeren slapp bare gjennom nøyaktig «published» (#440).
//
// Regelen fra #440 er «bare publiserte moduler kan legges i et kurs». En modul med en live versjon og
// et nyere utkast ER publisert: deltakerne får den live versjonen.

const kurs = { id: "course-1", title: "Kurs", description: null, certificationLevel: "basic", moduleCount: 0, updatedAt: "2026-04-18T12:00:00.000Z", publishedAt: null, archivedAt: null, modules: [] };

test.describe("kursbyggerens søk tilbyr alle moduler som er live", () => {
  test("live med nyere utkast tilbys og kan legges til; upublisert og arkivert tilbys ikke", async ({ page }) => {
    await mockCommonApis(page, {
      courses: [kurs],
      libraryModules: [
        { id: "m-live", title: "Test: Bare publisert", status: "published" },
        { id: "m-utkast", title: "Test: Frihet under ansvar", status: "published_with_draft" },
        { id: "m-aldri", title: "Test: Aldri publisert", status: "unpublished_draft" },
        { id: "m-tom", title: "Test: Tomt skall", status: "ready" },
        { id: "m-arkivert", title: "Test: Arkivert", status: "archived" },
      ],
    });
    await page.route("**/api/admin/content/courses/*/items", async (route: Route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) });
    });
    await page.route("**/api/admin/content/sections", async (route: Route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sections: [] }) });
    });
    await page.goto("/admin-content/courses/course-1");

    const input = page.locator("#comboboxInput");
    await expect(input).toBeVisible();
    await input.click();
    // Som i meldingen fra prod: «test:».
    await input.pressSequentially("test:");
    const valg = page.locator("#comboboxDropdown .combobox-option");
    await expect(valg).toHaveCount(2);
    await expect(valg.nth(0)).toContainText("Test: Bare publisert");
    await expect(valg.nth(1)).toContainText("Test: Frihet under ansvar");

    await valg.nth(1).click();
    await page.locator("#addItemBtn").click();
    await expect(page.locator('.form-row[data-item-type="MODULE"]')).toHaveCount(1);
    await expect(page.locator('.form-row[data-item-type="MODULE"]')).toContainText("Test: Frihet under ansvar");
  });

  // Samme melding fra prod: kurset sto som «Ulagrede endringer» bare fordi forfatteren hadde skrevet i søket.
  test("å søke er ikke en endring i kurset; å legge til er det", async ({ page }) => {
    await mockCommonApis(page, {
      courses: [kurs],
      libraryModules: [{ id: "m-live", title: "Test: Bare publisert", status: "published" }],
    });
    await page.route("**/api/admin/content/courses/*/items", async (route: Route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) });
    });
    await page.route("**/api/admin/content/sections", async (route: Route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sections: [] }) });
    });
    await page.goto("/admin-content/courses/course-1");

    const input = page.locator("#comboboxInput");
    await input.click();
    await input.pressSequentially("test:");
    await expect(page.locator("#comboboxDropdown .combobox-option")).toHaveCount(1);
    await expect(page.locator("#formPageDirty")).toHaveText(/^Alt lagret$|^All saved$/);
    await expect(page.locator("#formSaveBtn")).toBeDisabled();

    // Kontroll: et element lagt til ER en endring.
    await page.locator("#comboboxDropdown .combobox-option").first().click();
    await page.locator("#addItemBtn").click();
    await expect(page.locator("#formPageDirty")).toHaveText(/^Ulagrede endringer$|^Unsaved changes$/);
    await expect(page.locator("#formSaveBtn")).toBeEnabled();
  });

  // Feltet lukker lista 150 ms etter at det mistet fokus. Kom forfatteren tilbake innen da («Legg til», så rett i feltet igjen),
  // lukket den gamle nedtellingen lista som nettopp var åpnet.
  test("raskt ut av søkefeltet og inn igjen: lista står åpen; ut uten å komme tilbake: den lukkes", async ({ page }) => {
    await mockCommonApis(page, { courses: [kurs], libraryModules: [{ id: "m-live", title: "Test: Bare publisert", status: "published" }] });
    await page.route("**/api/admin/content/courses/*/items", async (route: Route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) });
    });
    await page.route("**/api/admin/content/sections", async (route: Route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sections: [] }) });
    });
    await page.goto("/admin-content/courses/course-1");
    const input = page.locator("#comboboxInput");
    const liste = page.locator("#comboboxDropdown");
    await input.click();
    await expect(liste.locator(".combobox-option")).toHaveCount(1);

    // Ut og inn i samme vending, og så forbi de 150 ms.
    await input.evaluate(async (el: HTMLInputElement) => {
      el.blur();
      el.focus();
      await new Promise((ferdig) => setTimeout(ferdig, 300));
    });
    await expect(liste).toBeVisible();

    // Kontroll: forlater forfatteren feltet, lukkes lista fortsatt.
    await input.evaluate((el: HTMLInputElement) => el.blur());
    await expect(liste).toBeHidden();
  });

  // Forfatteren publiserer modulen i en annen fane. Kurset har ulagret arbeid, så å laste sida på nytt er ingen utvei.
  for (const hendelse of ["visibilitychange", "focus"] as const) {
    test(`lista hentes på nytt når forfatteren kommer tilbake (${hendelse}); feiler hentingen, står den forrige`, async ({ page }) => {
      await mockCommonApis(page, { courses: [kurs], libraryModules: [] });
      let moduler: Array<{ id: string; title: string; status: string; lifecycle: string }> = [
        { id: "m-live", title: "Test: Bare publisert", status: "published", lifecycle: "published" },
        { id: "m-ny", title: "Test: Frihet under ansvar", status: "unpublished_draft", lifecycle: "draft" },
      ];
      let feiler = false;
      let hentinger = 0;
      await page.route("**/api/admin/content/modules/library**", async (route: Route) => {
        hentinger += 1;
        if (feiler) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "list_library_failed" }) });
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ modules: moduler }) });
      });
      await page.route("**/api/admin/content/courses/*/items", async (route: Route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) });
      });
      await page.route("**/api/admin/content/sections", async (route: Route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sections: [] }) });
      });
      await page.goto("/admin-content/courses/course-1");
      const komTilbake = () =>
        page.evaluate((navn) => {
          if (navn === "focus") window.dispatchEvent(new Event("focus"));
          else document.dispatchEvent(new Event("visibilitychange"));
        }, hendelse);

      const input = page.locator("#comboboxInput");
      await input.click();
      await input.pressSequentially("test:");
      const valg = page.locator("#comboboxDropdown .combobox-option");
      await expect(valg).toHaveCount(1);
      const foer = hentinger;

      // Modulen publiseres «i den andre fanen», og forfatteren kommer tilbake. Søketeksten står.
      moduler = moduler.map((m) => (m.id === "m-ny" ? { ...m, status: "published", lifecycle: "published" } : m));
      await komTilbake();
      await expect(valg).toHaveCount(2);
      await expect(valg.nth(1)).toContainText("Test: Frihet under ansvar");
      await expect(input).toHaveValue("test:");
      expect(hentinger).toBe(foer + 1);

      // Feiler neste henting, står lista som den var — den tømmes ikke.
      feiler = true;
      await komTilbake();
      await expect.poll(() => hentinger).toBe(foer + 2);
      await expect(valg).toHaveCount(2);
    });
  }

  // Meldt av produkteier 23.12.2026: «Eksporter» slo på Lagre og Avbryt, enda eksporten bare leser. Nedlastingen tar fokus
  // fra vinduet; når fokuset kommer tilbake, hentes biblioteket på nytt og innholdslista tegnes om (2.181.5), og omtegningen
  // merket kurset som ulagret. Det samme skjedde ved et vanlig fanebytte. Testene over så det ikke: de har et tomt kurs, og
  // et tomt kurs har ingen liste å tegne om.
  for (const hendelse of ["visibilitychange", "focus"] as const) {
    test(`å komme tilbake til fanen er ikke en endring i kurset (${hendelse}); å fjerne et element etterpå er det`, async ({ page }) => {
      await mockCommonApis(page, { courses: [kurs], libraryModules: [] });
      let moduler: Array<{ id: string; title: string; status: string; lifecycle: string }> = [
        { id: "m-live", title: "Test: Bare publisert", status: "published", lifecycle: "published" },
        { id: "m-ny", title: "Test: Frihet under ansvar", status: "unpublished_draft", lifecycle: "draft" },
      ];
      await page.route("**/api/admin/content/modules/library**", async (route: Route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ modules: moduler }) });
      });
      // Kurset har ett element: lista finnes, og tegnes om når forfatteren kommer tilbake.
      await page.route("**/api/admin/content/courses/*/items", async (route: Route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: [{ id: "ci-1", type: "MODULE", sortOrder: 0, moduleId: "m-i-kurset", sectionId: null, title: "Modul i kurset", discussionsEnabled: true, archivedAt: null, liveShownMajor: 1, shownMajor: 1, newestMajor: 1 }],
          }),
        });
      });
      await page.route("**/api/admin/content/sections", async (route: Route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sections: [] }) });
      });
      await page.route("**/api/admin/content/courses/course-1/export-package", async (route: Route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ envelope: { exportFormat: "a2-content-export/v1", scope: "course", course: { course: { title: "Kurs", items: [] } } } }) });
      });
      await page.goto("/admin-content/courses/course-1");
      const rader = page.locator('.form-row[data-item-type="MODULE"]');
      await expect(rader).toHaveCount(1);

      const input = page.locator("#comboboxInput");
      await input.click();
      await input.pressSequentially("test:");
      const valg = page.locator("#comboboxDropdown .combobox-option");
      await expect(valg).toHaveCount(1);

      // Slik det ble meldt: «Eksporter» fra kursets hode (synlig eller under «Mer»). Fila lastes ned, uten spørsmål om å
      // forlate sida, og kurset står som lagret.
      const dialoger: string[] = [];
      page.on("dialog", (d) => { dialoger.push(d.type()); void d.accept().catch(() => {}); });
      const eksportknapp = page.locator('.form-page-actions [data-action="export"]');
      const meny = eksportknapp.locator("xpath=ancestor::details[contains(@class, 'row-more')]");
      if ((await meny.count()) > 0) await meny.first().locator("summary").click();
      const nedlasting = page.waitForEvent("download");
      await eksportknapp.click();
      await nedlasting;
      expect(dialoger).toEqual([]);
      await expect(page.locator("#formPageDirty")).toHaveText(/^Alt lagret$|^All saved$/);
      await expect(page.locator("#formSaveBtn")).toBeDisabled();

      // Nedlastingen tok fokus fra vinduet; forfatteren kommer tilbake. (En hodeløs nettleser mister ikke fokus selv, så
      // testen sender hendelsen.) Søket får det nye valget i samme vending som lista tegnes om, så når valget står der,
      // er omtegningen gjort.
      moduler = moduler.map((m) => (m.id === "m-ny" ? { ...m, status: "published", lifecycle: "published" } : m));
      // Klikket på «Eksporter» tok fokus fra søkefeltet, og da lukkes lista etter 150 ms. En lukket lista får ingen nye valg, så
      // testen går tilbake til feltet først. (Uten dette gikk den bare når hendelsen kom innen de 150 ms.)
      await input.click();
      await expect(input).toHaveAttribute("aria-expanded", "true");
      await page.evaluate((navn) => {
        if (navn === "focus") window.dispatchEvent(new Event("focus"));
        else document.dispatchEvent(new Event("visibilitychange"));
      }, hendelse);
      await expect(valg).toHaveCount(2);
      await expect(rader).toHaveCount(1);
      await expect(page.locator("#formPageDirty")).toHaveText(/^Alt lagret$|^All saved$/);
      await expect(page.locator("#formSaveBtn")).toBeDisabled();
      await expect(page.locator("#formCancelLink")).toBeDisabled();

      // Kontroll: den omtegnede lista virker fortsatt, og en ekte endring merker kurset.
      await rader.first().locator("[data-remove]").click();
      await expect(rader).toHaveCount(0);
      await expect(page.locator("#formPageDirty")).toHaveText(/^Ulagrede endringer$|^Unsaved changes$/);
      await expect(page.locator("#formSaveBtn")).toBeEnabled();
    });
  }
});
