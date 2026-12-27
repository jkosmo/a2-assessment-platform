import { test, expect, type Page, type Route } from "@playwright/test";
import { revealRowAction } from "./admin-content-helpers.js";

// #1154 (QA-porten 2.157.2): seksjonslista og seksjonsskjemaet tegner i samme element og bytter uten at sida lastes.
// En jobb som blir ferdig ETTER at forfatteren har byttet visning, skrev likevel i det som da sto på skjermen:
//   - «Oversett» startet i seksjon A la nynorsk og engelsk fra A inn i seksjon B, og merket B som ulagret,
//   - et bilde lastet opp i A ble satt inn i teksten til B,
//   - første lagring av en ny seksjon tegnet skjemaet over lista når svaret kom,
//   - en jobb startet i lista («Avpubliser») tegnet lista over et skjema som var åpnet i mellomtiden.
// Hver jobb husker nå hvilken visning den startet i, og lar skjermen være hvis forfatteren har gått videre.
//
// #1163 skive 2: «Oversett» er borte; lagringen oversetter, bak arbeidsvinduet (work-dialog.js), som gjør resten av sida
// inaktiv til lagringen er ferdig. Forfatteren kan ikke lenger åpne en annen seksjon eller «Erstatt fra fil» midt i en
// oversetting; bare nettleserens tilbake-knapp virker. Testene for «Oversett» er erstattet av lagringen gjennom den veien.

async function mockBase(page: Page) {
  await page.route("**/participant/config", (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authMode: "mock",
        navigation: { items: [], workspaceItems: [] },
        identityDefaults: { contentAdmin: { userId: "smo-1", email: "smo@x.no", name: "SMO", roles: ["SUBJECT_MATTER_OWNER"] } },
        calibrationWorkspace: { accessRoles: [] },
      }),
    }),
  );
  await page.route("**/version", (route: Route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ version: "test" }) }));
  await page.route("**/api/me", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: { roles: ["SUBJECT_MATTER_OWNER"] }, consent: { accepted: true, currentVersion: "1.0" } }) }),
  );
  await page.route("**/api/admin/content/sections/preview", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ html: "<p>forhåndsvisning</p>" }) }),
  );
  await page.addInitScript(() => {
    try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ }
  });
}

const tekst = (navn: string) => ({ nb: `${navn} bokmål`, nn: `${navn} nynorsk`, "en-GB": `${navn} english` });
const SEKSJONER = {
  "sec-a": { title: tekst("Tittel A"), body: tekst("Tekst A") },
  "sec-b": { title: tekst("Tittel B"), body: tekst("Tekst B") },
} as const;
type SeksjonId = keyof typeof SEKSJONER;

const rad = (id: SeksjonId) => ({
  id, title: JSON.stringify(SEKSJONER[id].title), activeVersionId: "v1", archivedAt: null, versionNo: 1, courseCount: 0,
  updatedAt: "2026-10-25T08:00:00.000Z", lifecycle: "published", canManage: true, courses: [],
});

async function mockSeksjoner(page: Page) {
  await mockBase(page);
  await page.route("**/api/admin/content/sections", (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sections: [rad("sec-a"), rad("sec-b")] }) });
  });
  for (const id of Object.keys(SEKSJONER) as SeksjonId[]) {
    await page.route(`**/api/admin/content/sections/${id}`, (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ section: { id, title: JSON.stringify(SEKSJONER[id].title), bodyMarkdown: JSON.stringify(SEKSJONER[id].body), activeVersionId: "v1", archivedAt: null, hasUnpublishedChanges: false, assets: [] } }),
      }),
    );
  }
}

// #1213: bildet settes inn fra kode, så det kommer ingen `input`-hendelse. Seksjonen sto som «Alt lagret», «Lagre» var slått av,
// og bildet i teksten gikk tapt uten et spørsmål når forfatteren gikk videre.
test("#1213: et opplastet bilde merker seksjonen som ulagret, og bildet lagres", async ({ page }) => {
  await mockSeksjoner(page);
  await page.route("**/api/admin/content/sections/sec-a/assets", (route: Route) =>
    route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ asset: { id: "asset-1", ref: "asset:asset-1" } }) }),
  );
  const dialoger: string[] = [];
  // Spørsmålet om alt-teksten besvares; spørsmålet om å forlate sida avvises.
  page.on("dialog", (dialog) => {
    dialoger.push(dialog.type());
    return dialog.type() === "prompt" ? dialog.accept("Et diagram") : dialog.dismiss();
  });
  await page.goto("/admin-content/sections");
  await page.locator('[data-action="edit"][data-id="sec-a"]').click();
  await expect(page.locator("#titleInput")).toHaveValue(SEKSJONER["sec-a"].title.nb);
  await expect(page.locator("#formSaveBtn")).toBeDisabled();

  await page.locator("#imageFileInput").setInputFiles({ name: "bilde.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) });
  await expect(page.locator("#markdownInput")).toHaveValue(/!\[Et diagram\]\(asset:asset-1\)/);
  await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
  await expect(page.locator("#formSaveBtn")).toBeEnabled();

  await page.locator("#navKurs").click();
  expect(dialoger).toEqual(["prompt", "confirm"]);
  await expect(page.locator("#markdownInput")).toHaveValue(/asset:asset-1/);
});

/** Et svar testen holder tilbake til den slipper det. `kall` teller hvor mange forespørsler som har kommet. */
function tilbakeholdt() {
  let slipp!: () => void;
  const port = new Promise<void>((ferdig) => { slipp = ferdig; });
  return { port, slipp, kall: 0 };
}

async function aapne(page: Page, id: SeksjonId) {
  await page.locator(`[data-action="edit"][data-id="${id}"]`).click();
  await expect(page.locator("#titleInput")).toHaveValue(SEKSJONER[id].title.nb);
}

/** Seksjon B slik den skal stå når ingenting har skrevet i den: alle tre språk, og «Alt lagret». */
async function forventUroertB(page: Page) {
  await expect(page.locator("#formPageDirty")).toHaveText("Alt lagret");
  await expect(page.locator("#markdownInput")).toHaveValue(SEKSJONER["sec-b"].body.nb);
  for (const [pille, sprak] of [["nn", "nn"], ["en-GB", "en-GB"]] as const) {
    await page.locator(`[data-form-locale="${pille}"]`).click();
    await expect(page.locator("#titleInput")).toHaveValue(SEKSJONER["sec-b"].title[sprak]);
    await expect(page.locator("#markdownInput")).toHaveValue(SEKSJONER["sec-b"].body[sprak]);
  }
  await expect(page.locator("#formPageDirty")).toHaveText("Alt lagret");
}

test.describe("#1154 — en jobb skriver bare i visningen den startet i", () => {
  test("en lagring i A som oversetter, og som blir ferdig etter at forfatteren har gått tilbake til lista, tegner ikke A over lista; B er urørt", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections/localize", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ bodyMarkdown: "OVERSATT tekst fra A" }) });
    });
    const lagret: Array<Record<string, any>> = [];
    await page.route("**/api/admin/content/sections/sec-a", (route: Route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      lagret.push(route.request().postDataJSON() as Record<string, any>);
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ section: { id: "sec-a", activeVersionId: "v1", archivedAt: null, versionNo: 2, hasUnpublishedChanges: true } }) });
    });
    page.on("dialog", (dialog) => void dialog.accept());

    await page.goto("/admin-content/sections");
    await aapne(page, "sec-a");
    await page.locator("#markdownInput").fill("Ny tekst i A");
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    // Arbeidsvinduet sperrer sida; nettleserens tilbake-knapp virker likevel.
    await page.goBack();
    await expect(page.locator("#sectionsTableBody")).toContainText("Tittel A bokmål");

    svar.slipp();
    await expect.poll(() => lagret.length).toBe(1);
    await expect(page.locator(".work-dialog")).toHaveCount(0);
    // Lagringen gjaldt A, med oversettelsene. Lista står, og B er urørt når den åpnes.
    expect(lagret[0]!.bodyMarkdown).toMatchObject({ nb: "Ny tekst i A", nn: "OVERSATT tekst fra A", "en-GB": "OVERSATT tekst fra A" });
    await expect(page.locator("#titleInput")).toHaveCount(0);
    await aapne(page, "sec-b");
    await forventUroertB(page);
  });

  test("kontroll: en lagring i seksjonen man står i, legger oversettelsene i feltene og sier «Alt lagret»", async ({ page }) => {
    await mockSeksjoner(page);
    await page.route("**/api/admin/content/sections/localize", (route: Route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ bodyMarkdown: "OVERSATT tekst fra A" }) }),
    );
    await page.route("**/api/admin/content/sections/sec-a", (route: Route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ section: { id: "sec-a", activeVersionId: "v1", archivedAt: null, versionNo: 2, hasUnpublishedChanges: true } }) });
    });
    await page.goto("/admin-content/sections");
    await aapne(page, "sec-a");
    await page.locator("#markdownInput").fill("Ny tekst i A");
    await page.locator("#formSaveBtn").click();
    await expect(page.locator("#formPageDirty")).toHaveText("Alt lagret");
    await page.locator('[data-form-locale="nn"]').click();
    // Tittelen var ikke endret, og står som den var; teksten er oversatt.
    await expect(page.locator("#titleInput")).toHaveValue(SEKSJONER["sec-a"].title.nn);
    await expect(page.locator("#markdownInput")).toHaveValue("OVERSATT tekst fra A");
  });

  test("et bilde lastet opp i A settes ikke inn i teksten til B", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections/sec-a/assets", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ asset: { id: "asset-1", ref: "asset:asset-1" } }) });
    });
    // Alt-teksten spørres det om i en dialog; «forlat siden»-spørsmål finnes ikke her (ingenting er skrevet).
    page.on("dialog", (dialog) => void dialog.accept("Et bilde"));

    await page.goto("/admin-content/sections");
    await aapne(page, "sec-a");
    await page.locator("#imageFileInput").setInputFiles({ name: "bilde.png", mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
    await expect.poll(() => svar.kall).toBe(1);
    await page.goBack();
    await aapne(page, "sec-b");

    svar.slipp();
    await page.waitForTimeout(800);
    await forventUroertB(page);
  });

  test("første lagring av en ny seksjon tegner ikke skjemaet over lista når forfatteren har gått tilbake", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections", async (route: Route) => {
      if (route.request().method() !== "POST") return route.fallback();
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ section: { id: "sec-ny", activeVersionId: "v1", archivedAt: null, hasUnpublishedChanges: false } }) });
    });
    // Lagringen er ikke ferdig, så skjemaet er fortsatt ulagret: tilbake-knappen spør (#1155), og forfatteren svarer OK.
    page.on("dialog", (dialog) => void dialog.accept());
    // Fra lista, så nettleserens tilbake-knapp har noe å gå tilbake til.
    await page.goto("/admin-content/sections");
    await page.locator("#newSectionBtn").click();
    await page.locator("#titleInput").fill("Ny seksjon");
    await page.locator("#markdownInput").fill("Ny tekst");
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.goBack();
    // Forutsetningen for målingen: forfatteren står i lista FØR svaret kommer.
    await expect(page.locator("#sectionsTableBody")).toContainText("Tittel A bokmål");
    await expect(page.locator("#titleInput")).toHaveCount(0);

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#sectionsTableBody")).toContainText("Tittel A bokmål");
    await expect(page.locator("#titleInput")).toHaveCount(0);
    expect(new URL(page.url()).search).toBe("");
  });

  test("en lagring i A som blir ferdig mens forfatteren skriver i B, merker ikke B som «Alt lagret»", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    const lagret: string[] = [];
    // #1163: lagringen er ett kall, `PUT …/sec-a` (GET til samme adresse er detaljen og går videre til mocken over).
    await page.route("**/api/admin/content/sections/sec-a", async (route: Route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      svar.kall += 1;
      lagret.push(route.request().postData() ?? "");
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ section: { id: "sec-a", activeVersionId: "v1", archivedAt: null, versionNo: 2, hasUnpublishedChanges: true } }) });
    });
    // Forfatteren forlater A mens lagringen går. Skjemaet er fortsatt ulagret, så tilbake-knappen spør (#1155): OK.
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto("/admin-content/sections");
    await aapne(page, "sec-a");
    // #1163 skive 2: forfatteren skriver selv på alle tre språk, så lagringen har ingenting å oversette og går uten
    // arbeidsvinduet (som ellers sperrer sida til den er ferdig).
    for (const sprak of ["nn", "en-GB", "nb"]) {
      await page.locator(`[data-form-locale="${sprak}"]`).click();
      await page.locator("#markdownInput").fill(`Ny tekst i A ${sprak}`);
    }
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    await expect(page.locator(".work-dialog")).toHaveCount(0);
    await page.goBack();
    await aapne(page, "sec-b");
    await page.locator("#titleInput").fill("Ulagret navn i B");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");

    svar.slipp();
    await page.waitForTimeout(800);
    // Lagringen av A ble sendt hel. B er fortsatt ulagret, med teksten sin.
    expect(lagret.join("")).toContain("Ny tekst i A");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
    await expect(page.locator("#titleInput")).toHaveValue("Ulagret navn i B");
    await expect(page.locator("#formSaveBtn")).toBeEnabled();
  });

  test("en seksjon som laster ferdig etter at forfatteren har åpnet en annen, legger ikke innholdet sitt i den", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections/sec-a", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ section: { id: "sec-a", title: JSON.stringify(SEKSJONER["sec-a"].title), bodyMarkdown: JSON.stringify(SEKSJONER["sec-a"].body), activeVersionId: "v1", archivedAt: null, hasUnpublishedChanges: false, assets: [] } }),
      });
    });
    await page.goto("/admin-content/sections");
    await page.locator('[data-action="edit"][data-id="sec-a"]').click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.goBack();
    await aapne(page, "sec-b");
    // Forfatteren har begynt å skrive i B. Svaret for A skal verken tegne B på nytt eller merke den «Alt lagret».
    await page.locator("#titleInput").fill("Ulagret navn i B");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#titleInput")).toHaveValue("Ulagret navn i B");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
    await expect(page.locator("#markdownInput")).toHaveValue(SEKSJONER["sec-b"].body.nb);
    await page.locator('[data-form-locale="nn"]').click();
    await expect(page.locator("#markdownInput")).toHaveValue(SEKSJONER["sec-b"].body.nn);
    expect(new URL(page.url()).search).toBe("?id=sec-b");
  });

  test("«Avpubliser» i A som blir ferdig etter at forfatteren har åpnet B, endrer ikke statusen i B", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections/sec-a/unpublish", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ section: { id: "sec-a", activeVersionId: null, archivedAt: null, hasUnpublishedChanges: false } }) });
    });
    await page.goto("/admin-content/sections");
    await aapne(page, "sec-a");
    // #1169 skive 2: Avpubliser står under «Mer».
    await (await revealRowAction(page, page.locator("#sectionLifecycleBtn"))).click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.goBack();
    await aapne(page, "sec-b");
    await expect(page.locator("#sectionLifecycleBtn")).toHaveText("Avpubliser");

    svar.slipp();
    await page.waitForTimeout(800);
    // B er fortsatt publisert: knappen tilbyr å avpublisere, ikke å publisere.
    await expect(page.locator("#sectionLifecycleBtn")).toHaveText("Avpubliser");
    await expect(page.locator("#moduleFormHead, .form-page-state").locator(".status-badge--published")).toHaveCount(1);
  });

  test("en seksjon som FEILER under lasting etter at forfatteren har åpnet en annen, viser ikke feilen over den", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections/sec-a", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal_error" }) });
    });
    await page.goto("/admin-content/sections");
    await page.locator('[data-action="edit"][data-id="sec-a"]').click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.goBack();
    await aapne(page, "sec-b");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#titleInput")).toHaveValue(SEKSJONER["sec-b"].title.nb);
    await expect(page.locator(".empty-state")).toHaveCount(0);
  });

  test("«Arkiver» i A som blir ferdig etter at forfatteren har åpnet B, gjør ikke B arkivert", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections/sec-a/archive", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ section: { id: "sec-a", activeVersionId: null, archivedAt: "2026-11-13T10:00:00.000Z", hasUnpublishedChanges: false } }) });
    });
    // #1168: «Arkiver» spør tjeneren først, og bekreftes i sidas dialog.
    await page.route("**/api/admin/content/sections/sec-a/archive-preview", (route: Route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sectionId: "sec-a", archived: false, published: true, uses: [] }) }));
    await page.goto("/admin-content/sections");
    await aapne(page, "sec-a");
    const arkiver = page.locator('.form-page-actions [data-editor-action="archive"]');
    if (!(await arkiver.isVisible())) await page.locator(".form-page-actions details.row-more > summary").click();
    await arkiver.click();
    await page.locator("#moduleLifecycleDialogConfirmBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.goBack();
    await aapne(page, "sec-b");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator(".form-page-state .status-badge--archived")).toHaveCount(0);
    await expect(page.locator("#sectionLifecycleBtn")).toHaveText("Avpubliser");
  });

  test("«Erstatt fra fil» i A som blir ferdig etter at forfatteren har gått til lista, tegner ikke A over lista", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections/import", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ section: { id: "sec-a" } }) });
    });
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto("/admin-content/sections");
    await aapne(page, "sec-a");
    await page.locator("#replaceFromFileInput").setInputFiles({ name: "seksjon.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ format: "a2-content-export/v1", scope: "section" })) });
    await expect.poll(() => svar.kall).toBe(1);
    await page.goBack();
    await expect(page.locator("#sectionsTableBody")).toContainText("Tittel A bokmål");
    await expect(page.locator("#titleInput")).toHaveCount(0);

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#sectionsTableBody")).toContainText("Tittel A bokmål");
    await expect(page.locator("#titleInput")).toHaveCount(0);
  });

  test("en jobb startet i lista tegner ikke lista over et skjema som er åpnet i mellomtiden", async ({ page }) => {
    await mockSeksjoner(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections/sec-a/unpublish", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ section: { id: "sec-a", activeVersionId: null, archivedAt: null, hasUnpublishedChanges: false } }) });
    });
    await page.goto("/admin-content/sections");
    await expect(page.locator("#sectionsTableBody")).toContainText("Tittel A bokmål");
    await (await revealRowAction(page, page.locator('[data-action="unpublish"][data-id="sec-a"]'))).click();
    await expect.poll(() => svar.kall).toBe(1);
    await aapne(page, "sec-b");
    await page.locator("#titleInput").fill("Ulagret navn");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#titleInput")).toHaveValue("Ulagret navn");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
  });
});
