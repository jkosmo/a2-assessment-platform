import { expect, test, type Page, type Route } from "@playwright/test";
import { readAuth, stageBaseUrl } from "./stageAuth.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// #1140 etappe 4b (2.214.0) mot stage, med ekte API og ekte klient:
//   - «Oppdater dette kurset» på et publisert kurs skriver til kursets UTKAST: navnet og rekkefølgen fra fila står i utkastet, og
//     kurset (navn, liste, teller, versjon) er som før;
//   - har kurset alt et utkast, går fila fra utkastet inn i det samme utkastet (telleren øker);
//   - en fil som ikke er laget fra det som ligger (samme fil en gang til, eller en fil uten det den er laget fra), avvises med
//     `import_course_changed`, og dialogen viser teksten på norsk, ikke koden;
//   - `replaceExisting` finnes ikke lenger for kurs (`400 import_mode_unsupported`);
//   - dialogen etter importen sier at endringene ligger i utkastet, og kursbyggeren åpner utkastet.
// Kloningen av det andre eier, dekkes av integrasjonstestene (test/m2-course-update-import-1095.test.ts og
// test/m2-course-export-1140-e4a.test.ts): tokenet er administrator og eier alt, så ingenting klones med det.
//
// Det testen skriver på stage: «Stage-test 2214 …»-seksjoner og -kurs, som ryddes til slutt.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-auth.json` og skal ALDRI logges eller skrives ut.

const { auth, reason } = readAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);

const tre = (nb: string) => ({ nb, nn: nb, "en-GB": nb });
const stempel = Date.now();

async function api(metode: string, sti: string, body?: unknown): Promise<{ status: number; json: Record<string, any>; tekst: string }> {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { ...hoder(), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const tekst = await svar.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(tekst) as Record<string, any>; } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst };
}

let configCache: Record<string, unknown> | null = null;
async function forberedSide(page: Page) {
  await page.route("**/api/**", async (r: Route) => {
    await vent();
    await r.continue({ headers: { ...r.request().headers(), ...hoder() } });
  });
  configCache ??= (await (await fetch(`${BASE}/participant/config`)).json()) as Record<string, unknown>;
  await page.route("**/participant/config", (r: Route) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...configCache, authMode: "mock" }) }),
  );
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* ignore */ } });
}

const kursIder: string[] = [];
const seksjonIder: string[] = [];

test.afterAll(async () => {
  for (const courseId of kursIder) {
    const draft = await api("GET", `/api/admin/content/courses/${courseId}/draft`);
    if (draft.status === 200) await api("DELETE", `/api/admin/content/courses/${courseId}/draft?draftId=${draft.json.draft.id}&revision=${draft.json.draft.revision}`);
    await api("POST", `/api/admin/content/courses/${courseId}/unpublish`);
    await arkiverKurs(api, courseId);
    const slettet = await api("DELETE", `/api/admin/content/courses/${courseId}`);
    if (slettet.status >= 300) console.log(`rydding: kurs ${courseId} ikke slettet (${slettet.status}) — slett manuelt`);
  }
  for (const id of seksjonIder) {
    await api("POST", `/api/admin/content/sections/${id}/archive`);
    const slettet = await api("DELETE", `/api/admin/content/sections/${id}`);
    if (slettet.status >= 300) console.log(`rydding: seksjon ${id} ikke slettet (${slettet.status}) — slett manuelt`);
  }
});

async function seksjon(navn: string) {
  const s = await api("POST", "/api/admin/content/sections", { title: tre(`Stage-test 2214 ${navn} ${stempel}`), bodyMarkdown: tre(`Tekst i ${navn}.`) });
  expect(s.status, s.tekst.slice(0, 300)).toBe(201);
  const id = s.json.section.id as string;
  seksjonIder.push(id);
  expect((await api("POST", `/api/admin/content/sections/${id}/publish`)).status).toBe(200);
  return id;
}

async function publisertKurs(navn: string) {
  const a = await seksjon(`${navn} del A`);
  const b = await seksjon(`${navn} del B`);
  const tittel = `Stage-test 2214 kurs ${navn} ${stempel}`;
  const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: tre(tittel) });
  expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
  const courseId = kurs.json.course.id as string;
  kursIder.push(courseId);
  expect((await api("PUT", `/api/admin/content/courses/${courseId}/items`, { items: [{ type: "SECTION", sectionId: a }, { type: "SECTION", sectionId: b }] })).status).toBe(204);
  expect((await api("POST", `/api/admin/content/courses/${courseId}/publish`)).status).toBe(200);
  return { courseId, a, b, tittel };
}

async function eksporter(courseId: string) {
  const ut = await api("GET", `/api/admin/content/courses/${courseId}/export-package`);
  expect(ut.status, ut.tekst.slice(0, 300)).toBe(200);
  return JSON.parse(JSON.stringify(ut.json.envelope)) as any;
}

/** Det som er publisert: navnet, telleren, versjonen og lista, slik kursdetaljen og elementruta gir dem. */
async function publisert(courseId: string) {
  const detalj = await api("GET", `/api/admin/content/courses/${courseId}`);
  expect(detalj.status, detalj.tekst.slice(0, 300)).toBe(200);
  const c = detalj.json.course;
  return { tittel: JSON.stringify(c.title), contentRevision: c.contentRevision, versjon: `${c.versionMajor}.${c.versionMinor}`, publishedAt: c.publishedAt !== null };
}

const importer = (courseId: string, fil: unknown, mode = "updateExisting") =>
  api("POST", "/api/admin/content/courses/import", { payload: fil, mode, targetId: courseId });

test.describe("#1140 etappe 4b — «Oppdater dette kurset» skriver til kursets utkast, mot stage", () => {
  test("API: fila går til utkastet og kurset er urørt; runde to går til samme utkast; en fil fra før avvises; replaceExisting finnes ikke", async () => {
    test.setTimeout(240_000);
    const { courseId, a, b } = await publisertKurs("api");
    const før = await publisert(courseId);

    // Runde én: kurset har ikke noe utkast. Fila bytter rekkefølgen, endrer navnet og teksten i del A.
    const fil = await eksporter(courseId);
    expect(fil.course.course.origin).toMatchObject({ courseId, contentRevision: før.contentRevision, draft: null });
    fil.course.course.title = tre(`Stage-test 2214 navn fra fila ${stempel}`);
    fil.course.course.items = [fil.course.course.items[1], fil.course.course.items[0]].map((it: any, sortOrder: number) => ({ ...it, sortOrder }));
    fil.course.course.items[1].section.bodyMarkdown = tre("Del A, justert i fila.");
    const første = await importer(courseId, fil);
    expect(første.status, første.tekst.slice(0, 400)).toBe(201);
    expect(første.json.draft).toMatchObject({ revision: 1 });
    expect(første.json.summary).toMatchObject({ updatedSections: 1, createdSections: 0, removedSections: 0, clonedIds: [] });
    // #1140 etappe 4e (2.217.0): de to listene som alltid var tomme, er ute av svaret.
    expect(første.json.summary).not.toHaveProperty("replacedUnownedIds");
    expect(første.json.summary).not.toHaveProperty("unplacedModuleIds");

    // Kurset er som før; utkastet har filas navn og rekkefølge.
    expect(await publisert(courseId)).toEqual(før);
    const utkast = await api("GET", `/api/admin/content/courses/${courseId}/draft`);
    expect(utkast.status, utkast.tekst.slice(0, 300)).toBe(200);
    expect(utkast.json.draft.source).toBe("import");
    expect(JSON.stringify(utkast.json.draft.course.title)).toContain(`Stage-test 2214 navn fra fila ${stempel}`);
    expect(utkast.json.draft.items.map((i: { sectionId: string }) => i.sectionId)).toEqual([b, a]);

    // Den samme fila en gang til: den er fra før utkastet.
    const igjen = await importer(courseId, fil);
    expect([igjen.status, igjen.json.error], igjen.tekst.slice(0, 300)).toEqual([409, "import_course_changed"]);

    // Runde to: en fersk fil (fra utkastet) går inn i SAMME utkast.
    const fil2 = await eksporter(courseId);
    expect(fil2.course.course.origin.draft).toEqual({ id: første.json.draft.id, revision: 1 });
    expect(fil2.course.course.items.map((it: any) => it.origin.sectionId)).toEqual([b, a]);
    fil2.course.course.title = tre(`Stage-test 2214 navn runde to ${stempel}`);
    const andre = await importer(courseId, fil2);
    expect(andre.status, andre.tekst.slice(0, 400)).toBe(201);
    expect(andre.json.draft).toEqual({ id: første.json.draft.id, revision: 2 });
    expect(await publisert(courseId)).toEqual(før);

    // En fil uten det den er laget fra (som fra en eksport før 2.213.0): avvist på et publisert kurs.
    const gammel = await eksporter(courseId);
    delete gammel.course.course.origin.contentRevision;
    delete gammel.course.course.origin.draft;
    const utenGrunnlag = await importer(courseId, gammel);
    expect([utenGrunnlag.status, utenGrunnlag.json.error], utenGrunnlag.tekst.slice(0, 300)).toEqual([409, "import_course_changed"]);

    // «Erstatt» finnes ikke for kurs.
    const erstatt = await importer(courseId, await eksporter(courseId), "replaceExisting");
    expect([erstatt.status, erstatt.json.error], erstatt.tekst.slice(0, 300)).toEqual([400, "import_mode_unsupported"]);
    expect(await publisert(courseId)).toEqual(før);
    expect((await api("GET", `/api/admin/content/courses/${courseId}/draft`)).json.draft.revision).toBe(2);
  });

  test("klienten: dialogen sier at endringene ligger i utkastet, kursbyggeren åpner utkastet, og en fil fra før avvises på norsk", async ({ page }) => {
    test.setTimeout(240_000);
    const { courseId, tittel } = await publisertKurs("ui");
    const fil = await eksporter(courseId);
    const nyttNavn = `Stage-test 2214 ui navn fra fila ${stempel}`;
    fil.course.course.title = tre(nyttNavn);

    await forberedSide(page);
    await page.setViewportSize({ width: 1280, height: 844 });
    const lastOpp = async () => {
      await page.goto(`${BASE}/admin-content/courses`, { waitUntil: "domcontentloaded" });
      await expect(page.locator(".list-table tbody tr").first()).toBeVisible({ timeout: 45000 });
      await page.setInputFiles("#importCoursePackageFile", { name: "kurs.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fil)) });
      await expect(page.locator("#courseImportChoiceDialog")).toBeVisible({ timeout: 45000 });
      await page.locator("#courseImportUpdateBtn").click();
    };

    await lastOpp();
    await expect(page).toHaveURL(new RegExp(`/admin-content/courses/${courseId}$`), { timeout: 60000 });
    await expect(page.locator(".toast", { hasText: "Endringene ligger i kursets utkast. Deltakerne ser dem først når du trykker «Publiser»." }).first()).toBeVisible({ timeout: 45000 });
    // Kursbyggeren viser utkastet: navnet fra fila står i skjemaet, og «Publiser» er der. Det publiserte navnet er det gamle.
    await expect(page.locator("#title-nb")).toHaveValue(nyttNavn, { timeout: 45000 });
    await expect(page.locator('.form-page-actions [data-action="publish-draft"]')).toHaveText("Publiser", { timeout: 45000 });
    expect((await publisert(courseId)).tittel).toContain(tittel);

    // Den samme fila en gang til: avvist, med teksten og ikke koden.
    await lastOpp();
    await expect(page.getByText("Kurset er endret etter at fila ble eksportert, så ingenting ble importert.")).toBeVisible({ timeout: 45000 });
    await expect(page.getByText("import_course_changed")).toHaveCount(0);
  });
});
