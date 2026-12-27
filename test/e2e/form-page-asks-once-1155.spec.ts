import { test, expect, type Page, type Route } from "@playwright/test";
import { mockCommonApis, revealRowAction } from "./admin-content-helpers.js";

// #1155 (QA-porten 2.157.2): når spør skjemasida før ulagret arbeid går tapt?
//
//   Spurte for mye:  en lenke ut av et skjema med ulagret tekst ga sidas spørsmål, og etter OK nettleserens eget.
//   Spurte ikke:     nettleserens tilbake-knapp, bytte av menyspråk, og (klasser) å legge til eller fjerne en deltaker
//                    eller et kurs — alle forkastet ulagret tekst uten et ord.
//   Smått:           valgt fane fulgte med til neste element; en klasse som lastet ferdig etter at forfatteren hadde
//                    gått videre, ble tegnet over det som sto der; en listejobb tegnet lista over en åpen klasse.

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
  await page.addInitScript(() => {
    try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ }
  });
}

/** Samler alle spørsmål nettleseren stiller (med type), og svarer det `svar()` sier akkurat da. */
function samleDialoger(page: Page, svar: () => "ok" | "avbryt") {
  const dialoger: string[] = [];
  page.on("dialog", (dialog) => {
    dialoger.push(dialog.type());
    return svar() === "ok" ? dialog.accept() : dialog.dismiss();
  });
  return dialoger;
}

/** Spør sida før man lukker fanen? Målt uten å forlate sida. */
const sporVedLukking = (page: Page) =>
  page.evaluate(() => {
    const hendelse = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(hendelse);
    return hendelse.defaultPrevented;
  });

/** Et svar testen holder tilbake til den slipper det. */
function tilbakeholdt() {
  let slipp!: () => void;
  const port = new Promise<void>((ferdig) => { slipp = ferdig; });
  return { port, slipp, kall: 0 };
}

// ───────────────────────────── Seksjoner ─────────────────────────────

const tekst = (navn: string) => ({ nb: `${navn} bokmål`, nn: `${navn} nynorsk`, "en-GB": `${navn} english` });
const SEKSJONER = { "sec-a": { title: tekst("Tittel A"), body: tekst("Tekst A") }, "sec-b": { title: tekst("Tittel B"), body: tekst("Tekst B") } } as const;
type SeksjonId = keyof typeof SEKSJONER;

async function mockSeksjoner(page: Page) {
  await mockBase(page);
  const rad = (id: SeksjonId) => ({ id, title: JSON.stringify(SEKSJONER[id].title), activeVersionId: "v1", archivedAt: null, versionNo: 1, courseCount: 0, updatedAt: "2026-10-25T08:00:00.000Z", lifecycle: "published", canManage: true, courses: [] });
  await page.route("**/api/admin/content/sections", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sections: [rad("sec-a"), rad("sec-b")] }) }),
  );
  await page.route("**/api/admin/content/sections/preview", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ html: "<p>forhåndsvisning</p>" }) }),
  );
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

async function aapneSeksjon(page: Page, id: SeksjonId) {
  await page.locator(`[data-action="edit"][data-id="${id}"]`).click();
  await expect(page.locator("#titleInput")).toHaveValue(SEKSJONER[id].title.nb);
}

test.describe("#1155 — seksjoner", () => {
  test("en lenke ut av et skjema med ulagret tekst spør ÉN gang: sidas spørsmål, ikke nettleserens etterpå", async ({ page }) => {
    await mockSeksjoner(page);
    const dialoger = samleDialoger(page, () => "ok");
    await page.goto("/admin-content/sections");
    await aapneSeksjon(page, "sec-a");
    await page.locator("#titleInput").fill("Ulagret navn");
    await page.locator("#navKurs").click();
    await expect(page).toHaveURL(/\/admin-content\/courses/);
    expect(dialoger).toEqual(["confirm"]);
  });

  test("kontroll: svarer forfatteren Avbryt, blir hen stående, og lukking av fanen spør fortsatt", async ({ page }) => {
    await mockSeksjoner(page);
    const dialoger = samleDialoger(page, () => "avbryt");
    await page.goto("/admin-content/sections");
    await aapneSeksjon(page, "sec-a");
    await page.locator("#titleInput").fill("Ulagret navn");
    await page.locator("#navKurs").click();
    expect(dialoger).toEqual(["confirm"]);
    await expect(page).toHaveURL(/\/admin-content\/sections\?id=sec-a/);
    await expect(page.locator("#titleInput")).toHaveValue("Ulagret navn");
    expect(await sporVedLukking(page)).toBe(true);
  });

  test("svaret gjelder den ene navigeringen: blir det ikke noe av den, spør lukking av fanen igjen etter et øyeblikk", async ({ page }) => {
    await mockSeksjoner(page);
    const dialoger = samleDialoger(page, () => "ok");
    await page.goto("/admin-content/sections");
    await aapneSeksjon(page, "sec-a");
    // Noe annet stopper navigeringen etter at sida har spurt (her: testen selv).
    await page.evaluate(() => {
      document.addEventListener("click", (event) => {
        if (event.target instanceof Element && event.target.closest("#navKurs")) event.preventDefault();
      });
    });

    // Uten endringer: lenka spør ikke, og ingenting huskes. Skriver forfatteren etterpå, spør lukking som vanlig.
    await page.locator("#navKurs").click();
    expect(dialoger).toEqual([]);
    await page.locator("#titleInput").fill("Ulagret navn");
    expect(await sporVedLukking(page)).toBe(true);

    // Med endringer og OK: rett etterpå spør ikke lukking en gang til …
    await page.locator("#navKurs").click();
    expect(dialoger).toEqual(["confirm"]);
    expect(await sporVedLukking(page)).toBe(false);
    // … men forfatteren står her fortsatt, med ulagret tekst, og da spør den igjen.
    await page.waitForTimeout(2300);
    expect(await sporVedLukking(page)).toBe(true);
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
  });

  // QA-porten 2.158.1: «← Tilbake til kurset» (seksjonen er åpnet fra et kurs) forlater sida fra kode, ikke med en lenke,
  // og spurte fortsatt to ganger.
  test("«← Tilbake til kurset» fra et skjema med ulagret tekst spør ÉN gang", async ({ page }) => {
    await mockSeksjoner(page);
    const dialoger = samleDialoger(page, () => "ok");
    await page.goto("/admin-content/sections?id=sec-a&returnTo=%2Fadmin-content%2Fcourses%2Fkurs-1");
    await expect(page.locator("#titleInput")).toHaveValue(SEKSJONER["sec-a"].title.nb);
    await page.locator("#titleInput").fill("Ulagret navn");
    await page.locator("#formBackLink").click();
    await expect(page).toHaveURL(/\/admin-content\/courses\/kurs-1/);
    expect(dialoger).toEqual(["confirm"]);
  });

  test("nettleserens tilbake-knapp fra et skjema med ulagret tekst spør; Avbryt beholder skjemaet, teksten og adressen", async ({ page }) => {
    await mockSeksjoner(page);
    let svar: "ok" | "avbryt" = "avbryt";
    const dialoger = samleDialoger(page, () => svar);
    await page.goto("/admin-content/sections");
    await aapneSeksjon(page, "sec-a");
    await page.locator("#titleInput").fill("Ulagret navn");

    await page.goBack();
    await expect.poll(() => dialoger).toEqual(["confirm"]);
    await expect(page.locator("#titleInput")).toHaveValue("Ulagret navn");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
    expect(new URL(page.url()).search).toBe("?id=sec-a");

    // OK: da går hen til lista, og lista spør ikke igjen.
    svar = "ok";
    await page.goBack();
    await expect(page.locator("#sectionsTableBody")).toContainText("Tittel A bokmål");
    expect(dialoger).toEqual(["confirm", "confirm"]);
    expect(new URL(page.url()).search).toBe("");
  });

  test("kontroll: tilbake-knappen fra et skjema uten endringer spør ikke", async ({ page }) => {
    await mockSeksjoner(page);
    const dialoger = samleDialoger(page, () => "avbryt");
    await page.goto("/admin-content/sections");
    await aapneSeksjon(page, "sec-a");
    await page.goBack();
    await expect(page.locator("#sectionsTableBody")).toContainText("Tittel A bokmål");
    expect(dialoger).toEqual([]);
  });

  test("bytte av menyspråk i et skjema beholder ulagret tekst og «ulagret»", async ({ page }) => {
    await mockSeksjoner(page);
    let hentinger = 0;
    await page.route("**/api/admin/content/sections/sec-a", (route: Route) => { hentinger += 1; return route.fallback(); });
    await page.goto("/admin-content/sections");
    await aapneSeksjon(page, "sec-a");
    await page.locator("#titleInput").fill("Ulagret navn");
    await page.locator("#markdownInput").fill("Ulagret tekst");
    const foer = hentinger;

    await page.locator("#localeSelect").selectOption("en-GB");
    await expect(page.locator("#formPageDirty")).toHaveText("Unsaved changes");
    await expect(page.locator("#titleInput")).toHaveValue("Ulagret navn");
    await expect(page.locator("#markdownInput")).toHaveValue("Ulagret tekst");
    await expect(page.locator("#formSaveBtn")).toBeEnabled();
    expect(hentinger).toBe(foer);
  });

  test("kontroll: språkbytte i et skjema uten endringer lar det stå som «alt lagret», på det nye språket", async ({ page }) => {
    await mockSeksjoner(page);
    await page.goto("/admin-content/sections");
    await aapneSeksjon(page, "sec-a");
    await page.locator("#localeSelect").selectOption("en-GB");
    await expect(page.locator("#formPageDirty")).toHaveText("All saved");
    await expect(page.locator("#titleInput")).toHaveValue(SEKSJONER["sec-a"].title.nb);
  });

  test("neste seksjon åpner på første fane, også når forrige ble forlatt på «Innstillinger»", async ({ page }) => {
    await mockSeksjoner(page);
    await page.route("**/api/admin/content/owners**", (route: Route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ owners: [] }) }));
    await page.goto("/admin-content/sections");
    await aapneSeksjon(page, "sec-a");
    await page.locator("#formTab-innstillinger").click();
    await expect(page.locator("#titleInput")).toBeHidden();
    await page.locator("#formBackLink").click();
    await page.locator('[data-action="edit"][data-id="sec-b"]').click();
    await expect(page.locator("#formTab-rediger")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#titleInput")).toBeVisible();
    await expect(page.locator("#titleInput")).toHaveValue(SEKSJONER["sec-b"].title.nb);
  });
});

// ───────────────────────────── Klasser ─────────────────────────────

const KLASSER = [
  { id: "cls-1", name: "Kull 2026", description: "Første kull", isSystem: false, lifecycle: "active", _count: { members: 0, courseAssignments: 0 } },
  { id: "cls-2", name: "Kull 2027", description: "", isSystem: false, lifecycle: "active", _count: { members: 0, courseAssignments: 0 } },
];

async function mockKlasser(page: Page) {
  await mockBase(page);
  const tildelt: Array<{ courseId: string; title: string; dueAt: string | null }> = [];
  await page.route("**/api/admin/content/classes", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ classes: KLASSER }) }),
  );
  await page.route("**/api/admin/content/classes/*", (route: Route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ class: KLASSER.find((k) => k.id === id) ?? KLASSER[0] }) });
  });
  await page.route("**/api/admin/content/classes/*/members", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ members: [] }) }),
  );
  await page.route("**/api/admin/content/classes/*/courses", (route: Route) => {
    if (route.request().method() === "POST") {
      tildelt.push({ courseId: "course-1", title: "Arbeidsmiljø", dueAt: null });
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ courses: tildelt }) });
  });
  await page.route("**/api/admin/content/courses", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ courses: [{ id: "course-1", title: JSON.stringify({ nb: "Arbeidsmiljø" }), displayTitle: "Arbeidsmiljø", archivedAt: null, publishedAt: "2026-01-01T00:00:00.000Z" }] }) }),
  );
  await page.route("**/api/admin/content/owners**", (route: Route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ owners: [] }) }));
}

async function aapneKlasse(page: Page, id: string) {
  await page.locator(`[data-action="open"][data-id="${id}"]`).click();
  await expect(page.locator("#className")).toHaveValue(KLASSER.find((k) => k.id === id)!.name);
}

test.describe("#1155 — klasser", () => {
  test("å tildele et kurs beholder ulagret navn og beskrivelse, og klassen står fortsatt som ulagret", async ({ page }) => {
    await mockKlasser(page);
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await page.locator("#className").fill("Nytt navn");
    await page.locator("#classDescription").fill("Ny beskrivelse");
    await page.locator("#courseSelect").selectOption("course-1");
    await page.locator("#assignCourseBtn").click();

    // Klassen er hentet på nytt (kurset står i lista), og det ulagrede står.
    await expect(page.locator("#courseChips")).toContainText("Arbeidsmiljø");
    await expect(page.locator("#className")).toHaveValue("Nytt navn");
    await expect(page.locator("#classDescription")).toHaveValue("Ny beskrivelse");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
    await expect(page.locator("#formPageTitle")).toHaveText("Nytt navn");
  });

  test("kontroll: uten ulagret tekst står klassen som «Alt lagret» etter at et kurs er tildelt", async ({ page }) => {
    await mockKlasser(page);
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await page.locator("#courseSelect").selectOption("course-1");
    await page.locator("#assignCourseBtn").click();
    await expect(page.locator("#courseChips")).toContainText("Arbeidsmiljø");
    await expect(page.locator("#className")).toHaveValue("Kull 2026");
    await expect(page.locator("#formPageDirty")).toHaveText("Alt lagret");
  });

  test("bytte av menyspråk med en åpen klasse lar klassen stå, med ulagret navn", async ({ page }) => {
    await mockKlasser(page);
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await page.locator("#className").fill("Nytt navn");
    await page.locator("#localeSelect").selectOption("en-GB");
    await expect(page.locator("#formPageDirty")).toHaveText("Unsaved changes");
    await expect(page.locator("#className")).toHaveValue("Nytt navn");
    expect(new URL(page.url()).search).toBe("?id=cls-1");
  });

  // QA-porten 2.158.1 (regresjon i denne pakken): «ulagret» fra en klasse man forlot med OK, levde til neste klasse var
  // ferdig lastet. Språkbytte i det vinduet leste et navnefelt som ikke fantes, og satte tomt navn inn i den nye klassen.
  test("språkbytte mens en klasse laster, setter ikke tomt navn inn i den", async ({ page }) => {
    await mockKlasser(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/classes/cls-2", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ class: KLASSER[1] }) });
    });
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await page.locator("#className").fill("Ulagret navn i klasse 1");
    await page.locator("#formBackLink").click();
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2027");
    await page.locator('[data-action="open"][data-id="cls-2"]').click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.locator("#localeSelect").selectOption("en-GB");

    svar.slipp();
    await expect(page.locator("#className")).toHaveValue("Kull 2027");
    await expect(page.locator("#formPageDirty")).toHaveText("All saved");
  });

  test("nettleserens tilbake-knapp fra en klasse med ulagret navn spør; Avbryt beholder klassen og navnet", async ({ page }) => {
    await mockKlasser(page);
    const dialoger = samleDialoger(page, () => "avbryt");
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await page.locator("#className").fill("Nytt navn");
    await page.goBack();
    await expect.poll(() => dialoger).toEqual(["confirm"]);
    await expect(page.locator("#className")).toHaveValue("Nytt navn");
    expect(new URL(page.url()).search).toBe("?id=cls-1");
  });

  test("neste klasse åpner på første fane, også når forrige ble forlatt på «Innstillinger»", async ({ page }) => {
    await mockKlasser(page);
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await page.locator("#formTab-innstillinger").click();
    await expect(page.locator("#className")).toBeHidden();
    await page.locator("#formBackLink").click();
    await page.locator('[data-action="open"][data-id="cls-2"]').click();
    await expect(page.locator("#className")).toBeVisible();
    await expect(page.locator("#className")).toHaveValue("Kull 2027");

  });

  // Samme regel når klassen åpnes av nettleserens tilbake-knapp (ruta), ikke av «Åpne» i lista. #1170: adressen avgjør fanen, og
  // en oppføring uten `?tab=` åpner første fane. (Med lista rett under går «← Tilbake» ett steg tilbake, så historikken under
  // bygges med en klasse åpnet rett fra adressen.)
  test("en klasse åpnet av nettleserens tilbake-knapp, uten fane i adressen, åpner på første fane", async ({ page }) => {
    await mockKlasser(page);
    await page.goto("/deltakere/klasser?id=cls-1");
    await expect(page.locator("#className")).toHaveValue("Kull 2026");
    await page.locator("#formBackLink").click();
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2027");
    await page.locator('[data-action="open"][data-id="cls-2"]').click();
    await expect(page.locator("#className")).toHaveValue("Kull 2027");
    await page.locator("#formTab-innstillinger").click();
    await expect(page.locator("#className")).toBeHidden();
    await page.goBack();
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");
    await page.goBack();
    await expect(page.locator("#className")).toHaveValue("Kull 2026");
    await expect(page.locator("#className")).toBeVisible();
  });

  test("en klasse som laster ferdig etter at forfatteren har gått tilbake, tegnes ikke over lista", async ({ page }) => {
    await mockKlasser(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/classes/cls-1", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ class: KLASSER[0] }) });
    });
    await page.goto("/deltakere/klasser");
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");
    await page.locator('[data-action="open"][data-id="cls-1"]').click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.goBack();
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");
    await expect(page.locator("#className")).toHaveCount(0);
  });

  test("en arkivering startet i lista tegner ikke lista over en klasse som er åpnet i mellomtiden", async ({ page }) => {
    await mockKlasser(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/classes/cls-1/archive", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    await page.goto("/deltakere/klasser");
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");
    await (await revealRowAction(page, page.locator('[data-action="archive"][data-id="cls-1"]'))).click();
    // #1168: bekreftes i sidas dialog, ikke nettleserens spørreboks.
    await page.locator("#moduleLifecycleDialogConfirmBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    await aapneKlasse(page, "cls-2");
    await page.locator("#className").fill("Ulagret navn");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#className")).toHaveValue("Ulagret navn");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
  });
});

// ───────────────────────────── Kurs (#1214) ─────────────────────────────

const KURS = {
  id: "course-1", title: { nb: "Lagret navn", nn: "Lagra namn", "en-GB": "Saved name" }, description: null, certificationLevel: "basic",
  enrollmentPolicy: "RESTRICTED", moduleCount: 1, updatedAt: "2026-12-01T12:00:00.000Z", publishedAt: null, archivedAt: null,
  modules: [], contentRevision: 1, themeIds: [], canManage: true,
};

async function mockKurs(page: Page) {
  await mockCommonApis(page, { courses: [KURS as never] });
  await page.route("**/api/admin/content/courses/course-1/items", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [
      { type: "MODULE", moduleId: "mod-a", sortOrder: 0, title: { nb: "Modul norsk", nn: "Modul nynorsk", "en-GB": "Module English" } },
      { type: "SECTION", sectionId: "sec-a", sortOrder: 1, title: { nb: "Seksjon norsk", nn: "Seksjon nynorsk", "en-GB": "Section English" } },
    ] }) }),
  );
  await page.route("**/api/admin/content/themes", (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ themes: [
      { id: "t-1", name: JSON.stringify({ nb: "Ledelse", nn: "Leiing", "en-GB": "Management" }) },
      { id: "t-2", name: JSON.stringify({ nb: "Avtaler", nn: "Avtalar", "en-GB": "Contracts" }) },
    ] }) }),
  );
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ } });
}

test.describe("#1214 — kurs", () => {
  test("bytte av menyspråk i et nytt kurs beholder navn, beskrivelse, nivå og «ulagret», uten et spørsmål", async ({ page }) => {
    await mockKurs(page);
    const dialoger = samleDialoger(page, () => "ok");
    await page.goto("/admin-content/courses/new");
    await page.locator("#title-nb").fill("Mitt nye kurs");
    await page.locator("#desc-nb").fill("Beskrivelsen");
    await page.locator("#certLevel").selectOption("advanced");

    await page.locator("#localeSelect").selectOption("en-GB");
    await expect(page.locator("#formPageDirty")).toHaveText("Unsaved changes");
    await expect(page.locator("#title-nb")).toHaveValue("Mitt nye kurs");
    await expect(page.locator("#title-nb")).toBeVisible();
    await expect(page.locator("#desc-nb")).toHaveValue("Beskrivelsen");
    await expect(page.locator("#certLevel")).toHaveValue("advanced");
    await expect(page.locator("#formPageTitle")).toHaveText("Mitt nye kurs");
    await expect(page.locator("#formSaveBtn")).toBeEnabled();
    expect(dialoger).toEqual([]);
  });

  test("i et lagret kurs følger alle ulagrede felt med, også innstillinger, tema og rekkefølgen, og titlene kommer på det nye språket", async ({ page }) => {
    await mockKurs(page);
    let hentinger = 0;
    await page.route("**/api/admin/content/courses/course-1", (route: Route) => { if (route.request().method() === "GET") hentinger += 1; return route.fallback(); });
    let lagret: Record<string, unknown> | null = null;
    await page.route("**/api/admin/content/courses/course-1/content", (route: Route) => {
      lagret = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ course: KURS }) });
    });
    await page.goto("/admin-content/courses/course-1");
    await expect(page.locator("#title-nb")).toHaveValue("Lagret navn");
    await expect(page.locator("#moduleList .form-row-title")).toHaveText(["Modul norsk", "Seksjon norsk"]);
    await page.locator("#desc-nb").fill("Ny beskrivelse");
    await page.locator('input[name="courseTheme"][value="t-1"]').check();
    await page.locator("#moduleList .form-row").nth(1).locator('[data-move="up"]').click();
    await expect(page.locator("#moduleList .form-row-title")).toHaveText(["Seksjon norsk", "Modul norsk"]);
    await page.locator("#formTab-innstillinger").click();
    await page.locator("#enrollmentPolicy").selectOption("OPEN");
    await page.locator("#sortOrder").fill("7");
    await page.locator("#discussionsEnabled").uncheck();
    await page.locator("#discussionOwnerNotifications").uncheck();
    const foer = hentinger;

    await page.locator("#localeSelect").selectOption("en-GB");
    await expect(page.locator("#formPageDirty")).toHaveText("Unsaved changes");
    // Samme fane, med det som var valgt.
    await expect(page.locator("#formTab-innstillinger")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#enrollmentPolicy")).toHaveValue("OPEN");
    await expect(page.locator("#sortOrder")).toHaveValue("7");
    await expect(page.locator("#discussionsEnabled")).not.toBeChecked();
    await expect(page.locator("#discussionOwnerNotifications")).not.toBeChecked();
    await page.locator("#formTab-rediger").click();
    await expect(page.locator("#desc-nb")).toHaveValue("Ny beskrivelse");
    await expect(page.locator('input[name="courseTheme"][value="t-1"]')).toBeChecked();
    await expect(page.locator(".course-theme-option")).toHaveText([/Contracts/, /Management/]);
    await expect(page.locator("#moduleList .form-row-title")).toHaveText(["Section English", "Module English"]);
    expect(hentinger).toBe(foer);

    await page.locator("#formSaveBtn").click();
    await expect.poll(() => lagret).not.toBeNull();
    expect(lagret!).toMatchObject({ enrollmentPolicy: "OPEN", sortOrder: 7, discussionsEnabled: false, discussionOwnerNotifications: false, themeIds: ["t-1"] });
    expect((lagret!.items as Array<Record<string, unknown>>).map((item) => item.sectionId ?? item.moduleId)).toEqual(["sec-a", "mod-a"]);
  });

  test("en modul lagt til før lagring får også tittelen på det nye språket", async ({ page }) => {
    await mockKurs(page);
    await page.route("**/api/admin/content/modules/library**", (route: Route) => {
      const paaEngelsk = new URL(route.request().url()).searchParams.get("locale") === "en-GB";
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ modules: [{ id: "mod-ny", title: paaEngelsk ? "Added module" : "Lagt til modul", status: "published", lifecycle: "published" }] }) });
    });
    await page.goto("/admin-content/courses/course-1");
    await page.locator("#comboboxInput").fill("lagt til");
    await page.locator("#comboboxDropdown .combobox-option").click();
    await page.locator("#addItemBtn").click();
    await expect(page.locator("#moduleList .form-row-title")).toHaveText(["Modul norsk", "Seksjon norsk", "Lagt til modul"]);
    await page.locator("#localeSelect").selectOption("en-GB");
    await expect(page.locator("#moduleList .form-row-title")).toHaveText(["Module English", "Section English", "Added module"]);
    await expect(page.locator("#formPageDirty")).toHaveText("Unsaved changes");
  });

  test("språkbytte mens en lagring går: feilen fra lagringen vises, og det forfatteren skrev, står", async ({ page }) => {
    await mockKurs(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/courses/course-1/content", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal_error" }) });
    });
    await page.goto("/admin-content/courses/course-1");
    await expect(page.locator("#title-nb")).toHaveValue("Lagret navn");
    await page.locator("#certLevel").selectOption("advanced");
    await page.locator("#formSaveBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.locator("#localeSelect").selectOption("en-GB");
    svar.slipp();
    await expect(page.locator("#formErrorBanner")).toBeVisible();
    await expect(page.locator("#certLevel")).toHaveValue("advanced");
    await expect(page.locator("#formSaveBtn")).toBeEnabled();
  });

  test("det samme når lagringen kom av «Åpne» på en rad", async ({ page }) => {
    await mockKurs(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/courses/course-1/content", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal_error" }) });
    });
    await page.goto("/admin-content/courses/course-1");
    await page.locator("#certLevel").selectOption("advanced");
    await page.locator("#moduleList a[data-form-saves-first]").first().click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.locator("#localeSelect").selectOption("en-GB");
    svar.slipp();
    await expect(page.locator("#formErrorBanner")).toBeVisible();
    await expect(page.locator("#certLevel")).toHaveValue("advanced");
  });

  test("kontroll: uten ulagrede endringer hentes kurset på det nye språket og står som «alt lagret»", async ({ page }) => {
    await mockKurs(page);
    await page.goto("/admin-content/courses/course-1");
    await expect(page.locator("#title-nb")).toHaveValue("Lagret navn");
    await page.locator("#localeSelect").selectOption("en-GB");
    await expect(page.locator("#formPageDirty")).toHaveText("All saved");
    await expect(page.locator("#title-en-GB")).toHaveValue("Saved name");
    // Innholdsspråket følger menyspråket når kurset hentes på nytt; med noe ulagret blir forfatteren stående på sitt.
    await expect(page.locator("#title-en-GB")).toBeVisible();
    await expect(page.locator("#moduleList .form-row-title")).toHaveText(["Module English", "Section English"]);
  });
});

// ───────────────── #1155, de kjente manglene fra 2.158.1 (bygget 28.11.2026) ─────────────────

test.describe("#1155 — jobber som blir ferdige etter at forfatteren har gått videre", () => {
  test("klasser: et kurs som tildeles, fulgt av «← Tilbake»: klassen tegnes ikke over lista når svaret kommer", async ({ page }) => {
    await mockKlasser(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/classes/cls-1/courses", async (route: Route) => {
      if (route.request().method() !== "POST") return route.fallback();
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await page.locator("#courseSelect").selectOption("course-1");
    await page.locator("#assignCourseBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.locator("#formBackLink").click();
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#className")).toHaveCount(0);
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");
  });

  test("klasser: en lagring av én klasse som blir ferdig mens forfatteren skriver i en annen, merker ikke den andre «Alt lagret»", async ({ page }) => {
    await mockKlasser(page);
    // Sidas spørsmål ved «← Tilbake» mens lagringen går (skjemaet er fortsatt ulagret): OK.
    samleDialoger(page, () => "ok");
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/classes/cls-1", async (route: Route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ class: { ...KLASSER[0], name: "Nytt navn A" } }) });
    });
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await page.locator("#className").fill("Nytt navn A");
    await page.locator("#formSaveBtn, [data-form-save]").first().click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.locator("#formBackLink").click();
    await aapneKlasse(page, "cls-2");
    await page.locator("#className").fill("Ulagret B");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#className")).toHaveValue("Ulagret B");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
  });

  test("klasser: kurset er tildelt, men klassen hentes fortsatt på nytt når forfatteren går «← Tilbake»: den tegnes ikke over lista", async ({ page }) => {
    await mockKlasser(page);
    const svar = tilbakeholdt();
    let hentinger = 0;
    await page.route("**/api/admin/content/classes/cls-1", async (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      hentinger += 1;
      // Den første hentingen åpner klassen; den andre er hentingen etter tildelingen, og den holdes tilbake.
      if (hentinger >= 2) { svar.kall += 1; await svar.port; }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ class: KLASSER[0] }) });
    });
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await page.locator("#courseSelect").selectOption("course-1");
    await page.locator("#assignCourseBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    // Skjemaet står mens hentingen går (`openClass` tegner «laster»); «← Tilbake» er lenka i hodet om den står, ellers lista via ruta.
    await page.evaluate(() => { history.pushState({}, "", "/deltakere/klasser"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#className")).toHaveCount(0);
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");
  });

  test("klasser: «Arkiver» i hodet, så tilbake-knappen mens arkiveringen går: klassen tegnes ikke over lista", async ({ page }) => {
    await mockKlasser(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/classes/cls-1/archive", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    const hode = page.locator(".form-page-actions").first();
    await hode.locator("details.row-more > summary").click();
    await hode.locator('[data-action="archive"]').click();
    await page.locator("#moduleLifecycleDialogConfirmBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    await page.goBack();
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2026");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#className")).toHaveCount(0);
  });

  test("klasser: «Slett» på en arkivert klasse, og en annen klasse åpnet mens slettingen går: den andre står, med ulagret navn", async ({ page }) => {
    await mockKlasser(page);
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/classes/cls-1", async (route: Route) => {
      const metode = route.request().method();
      if (metode === "DELETE") {
        svar.kall += 1;
        await svar.port;
        return route.fulfill({ status: 204, body: "" });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ class: { ...KLASSER[0], archivedAt: "2026-11-01T08:00:00.000Z", lifecycle: "archived" } }) });
    });
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    const hode = page.locator(".form-page-actions").first();
    await hode.locator("details.row-more > summary").click();
    await hode.locator('[data-action="delete"]').click();
    await page.locator("#moduleLifecycleDialogConfirmBtn").click();
    await expect.poll(() => svar.kall).toBe(1);
    // Inne i sida (ingen ny lasting, så slettingen som venter, lever): tilbake til lista, så den andre klassen.
    await page.goBack();
    await expect(page.locator("#classesTableBody")).toContainText("Kull 2027");
    await aapneKlasse(page, "cls-2");
    await page.locator("#className").fill("Ulagret navn");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#className")).toHaveValue("Ulagret navn");
  });

  test("klasser: to deltakere fjernet rett etter hverandre i samme klasse: begge er borte fra skjermen når svarene kommer", async ({ page }) => {
    await mockKlasser(page);
    const medlemmer = [
      { userId: "u-a", name: "Anne A", email: "anne@x.test" },
      { userId: "u-b", name: "Bjørn B", email: "bjorn@x.test" },
    ];
    const lagret = new Set(medlemmer.map((m) => m.userId));
    const svarA = tilbakeholdt();
    const svarB = tilbakeholdt();
    await page.route("**/api/admin/content/classes/cls-1/members", (route: Route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ members: medlemmer.filter((m) => lagret.has(m.userId)) }) }),
    );
    await page.route("**/api/admin/content/classes/cls-1/members/*", async (route: Route) => {
      const userId = new URL(route.request().url()).pathname.split("/").pop() ?? "";
      const svar = userId === "u-a" ? svarA : svarB;
      svar.kall += 1;
      await svar.port;
      lagret.delete(userId);
      await route.fulfill({ status: 204, body: "" });
    });
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    await expect(page.locator("#memberChips")).toContainText("Anne A");
    await page.locator('#memberChips [data-remove-member="u-a"]').click();
    await page.locator('#memberChips [data-remove-member="u-b"]').click();
    await expect.poll(() => svarA.kall + svarB.kall).toBe(2);

    // A først: klassen hentes på nytt mens B fortsatt står lagret. Så B: den hentes på nytt igjen, og B er borte.
    svarA.slipp();
    await expect(page.locator("#memberChips")).not.toContainText("Anne A");
    svarB.slipp();
    await expect(page.locator("#memberChips")).not.toContainText("Bjørn B");
  });

  test("klasser: «Hopp til hovedinnhold» i et skjema med ulagret navn spør ikke og henter ikke klassen på nytt", async ({ page }) => {
    await mockKlasser(page);
    const dialoger = samleDialoger(page, () => "avbryt");
    let hentet = 0;
    await page.route("**/api/admin/content/classes/cls-1", async (route: Route) => {
      if (route.request().method() === "GET") hentet += 1;
      return route.fallback();
    });
    await page.goto("/deltakere/klasser");
    await aapneKlasse(page, "cls-1");
    const før = hentet;
    await page.locator("#className").fill("Ulagret navn");
    await page.locator(".skip-nav").focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(500);
    expect(dialoger).toEqual([]);
    expect(hentet).toBe(før);
    await expect(page.locator("#className")).toHaveValue("Ulagret navn");
    await expect(page.locator("#formPageDirty")).toHaveText("Ulagrede endringer");
  });

  test("seksjoner: tilbake og fram mens en treg liste laster: lista tegnes ikke over seksjonen, og ulagret tekst står", async ({ page }) => {
    await mockSeksjoner(page);
    await page.goto("/admin-content/sections");
    await expect(page.locator("#sectionsTableBody")).toContainText("Tittel A");
    // Fra nå holdes lista tilbake.
    const svar = tilbakeholdt();
    await page.route("**/api/admin/content/sections", async (route: Route) => {
      svar.kall += 1;
      await svar.port;
      await route.fallback();
    });
    await aapneSeksjon(page, "sec-a");
    await page.goBack();
    await expect.poll(() => svar.kall).toBeGreaterThan(0);
    await page.goForward();
    await expect(page.locator("#titleInput")).toHaveValue("Tittel A bokmål");
    await page.locator("#titleInput").fill("Ulagret tittel");

    svar.slipp();
    await page.waitForTimeout(800);
    await expect(page.locator("#titleInput")).toHaveValue("Ulagret tittel");
    await expect(page.locator("#sectionsTableBody")).toHaveCount(0);
  });

  test("seksjoner: «Hopp til hovedinnhold» i et skjema med ulagret tekst spør ikke og henter ikke seksjonen på nytt", async ({ page }) => {
    await mockSeksjoner(page);
    const dialoger = samleDialoger(page, () => "avbryt");
    let hentet = 0;
    await page.route("**/api/admin/content/sections/sec-a", async (route: Route) => {
      if (route.request().method() === "GET") hentet += 1;
      return route.fallback();
    });
    await page.goto("/admin-content/sections");
    await aapneSeksjon(page, "sec-a");
    const før = hentet;
    await page.locator("#titleInput").fill("Ulagret tittel");
    await page.locator(".skip-nav").focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(500);
    expect(dialoger).toEqual([]);
    expect(hentet).toBe(før);
    await expect(page.locator("#titleInput")).toHaveValue("Ulagret tittel");
  });
});

