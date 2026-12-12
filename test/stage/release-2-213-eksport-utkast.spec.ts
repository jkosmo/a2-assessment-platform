import { expect, test, type Page, type Route } from "@playwright/test";
import { readAuth, stageBaseUrl } from "./stageAuth.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// #1140 etappe 4a (2.213.0) mot stage, med ekte API og ekte klient:
//   - et kurs med utkast eksporteres fra utkastet (navnet og lista), med utkastets id og teller og kursets teller i `origin`;
//   - en import med den fila avvises med `course_has_draft`, og dialogen viser teksten på norsk, ikke koden;
//   - utkastet forkastet: fila er kurset igjen (`draft: null`), og eksport → import uten endringer gir ingen nye versjoner.
// Versjonsregelen per modul (andres utkast, eldre linje, `import_module_older_line`) dekkes av integrasjonstesten
// test/m2-course-export-1140-e4a.test.ts: tokenet er administrator og forvalter alt.
//
// Det testen skriver på stage: «Stage-test 2213 …»-seksjon og -kurs, som ryddes til slutt.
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
  const s = await api("POST", "/api/admin/content/sections", { title: tre(`Stage-test 2213 ${navn} ${stempel}`), bodyMarkdown: tre(`Tekst i ${navn}.`) });
  expect(s.status, s.tekst.slice(0, 300)).toBe(201);
  const id = s.json.section.id as string;
  seksjonIder.push(id);
  expect((await api("POST", `/api/admin/content/sections/${id}/publish`)).status).toBe(200);
  return id;
}

async function kursMedUtkast() {
  const a = await seksjon("del A");
  const b = await seksjon("del B");
  const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: tre(`Stage-test 2213 kurs ${stempel}`) });
  expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
  const courseId = kurs.json.course.id as string;
  kursIder.push(courseId);
  expect((await api("PUT", `/api/admin/content/courses/${courseId}/items`, { items: [{ type: "SECTION", sectionId: a }, { type: "SECTION", sectionId: b }] })).status).toBe(204);
  expect((await api("POST", `/api/admin/content/courses/${courseId}/publish`)).status).toBe(200);
  const detalj = await api("GET", `/api/admin/content/courses/${courseId}`);
  const revisjon = detalj.json.course.contentRevision as number;
  expect(Number.isInteger(revisjon), detalj.tekst.slice(0, 300)).toBe(true);
  // Utkastet: B før A, og nytt navn.
  const lagret = await api("PUT", `/api/admin/content/courses/${courseId}/draft`, {
    loaded: { expectedRevision: revisjon },
    title: tre(`Stage-test 2213 utkastnavn ${stempel}`),
    items: [{ type: "SECTION", sectionId: b }, { type: "SECTION", sectionId: a }],
  });
  expect(lagret.status, lagret.tekst.slice(0, 300)).toBe(200);
  return { courseId, a, b, revisjon, draft: lagret.json.draft as { id: string; revision: number } };
}

async function eksporter(courseId: string) {
  const ut = await api("GET", `/api/admin/content/courses/${courseId}/export-package`);
  expect(ut.status, ut.tekst.slice(0, 300)).toBe(200);
  return ut.json.envelope as any;
}

test.describe("#1140 etappe 4a — eksporten fra kursets utkast, mot stage", () => {
  test("API: fila er utkastet; importen avvises med course_has_draft; uten utkast er fila kurset, og rundturen gir ingen nye versjoner", async () => {
    const { courseId, a, b, revisjon, draft } = await kursMedUtkast();
    const fil = await eksporter(courseId);
    expect(fil.course.course.title.nb).toBe(`Stage-test 2213 utkastnavn ${stempel}`);
    expect(fil.course.course.items.map((it: any) => it.origin.sectionId)).toEqual([b, a]);
    expect(fil.course.course.origin).toMatchObject({ courseId, contentRevision: revisjon, draft: { id: draft.id, revision: draft.revision } });

    const avvist = await api("POST", "/api/admin/content/courses/import", { payload: fil, mode: "updateExisting", targetId: courseId });
    expect(avvist.status, avvist.tekst.slice(0, 300)).toBe(409);
    expect(avvist.json.error).toBe("course_has_draft");

    const forkast = await api("DELETE", `/api/admin/content/courses/${courseId}/draft?draftId=${draft.id}&revision=${draft.revision}`);
    expect(forkast.status, forkast.tekst.slice(0, 300)).toBe(204);
    const kursfil = await eksporter(courseId);
    expect(kursfil.course.course.origin).toMatchObject({ courseId, draft: null });
    expect(kursfil.course.course.items.map((it: any) => it.origin.sectionId)).toEqual([a, b]);
    const rundtur = await api("POST", "/api/admin/content/courses/import", { payload: kursfil, mode: "updateExisting", targetId: courseId });
    expect(rundtur.status, rundtur.tekst.slice(0, 400)).toBe(201);
    expect(rundtur.json.summary).toMatchObject({ updatedSections: 0, updatedModules: 0, createdSections: 0, removedSections: 0 });
  });

  test("klienten: fila fra utkastet gir avvisningen på norsk i dialogen, ikke koden", async ({ page }) => {
    const { courseId } = await kursMedUtkast();
    const fil = await eksporter(courseId);

    await forberedSide(page);
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto(`${BASE}/admin-content/courses`, { waitUntil: "domcontentloaded" });
    await expect(page.locator(".list-table tbody tr").first()).toBeVisible({ timeout: 45000 });
    await page.setInputFiles("#importCoursePackageFile", { name: "kurs.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fil)) });
    await expect(page.locator("#courseImportChoiceDialog")).toBeVisible({ timeout: 45000 });
    await page.locator("#courseImportUpdateBtn").click();
    await expect(page.getByText("Kurset har et utkast som ikke er publisert")).toBeVisible({ timeout: 45000 });
    await expect(page.getByText("course_has_draft")).toHaveCount(0);
  });
});
