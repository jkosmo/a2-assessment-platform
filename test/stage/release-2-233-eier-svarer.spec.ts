import { expect, test, type Page, type Route } from "@playwright/test";
import { arkiverKurs } from "./arkiver.js";
import { vent } from "./pace.js";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";

// 2.233.0 mot UTRULLET stage, gjennom den ekte siden (#1216): deltakerkontoen åpner lenka til en tråd i et begrenset kurs den ikke er
// tildelt. Først uten å eie kurset (kontrollen: beskjeden, og 404), så som eier: tråden vises, og svaret kommer fram. Etterpå er
// kontoen fortsatt ikke deltaker.
//
// Testen lager ett kurs og én seksjon med «Stage-test 2.233.0» i navnet. Begge arkiveres etterpå.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial", retries: 0 });

type Rolle = "ADMINISTRATOR" | "PARTICIPANT";
const hoder = (rolle: Rolle) => ({ authorization: `Bearer ${auth!.accessToken}`, "x-stage-test-role": rolle });

async function api(rolle: Rolle, metode: string, sti: string, kropp?: unknown) {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { ...hoder(rolle), "x-locale": "nb", ...(kropp === undefined ? {} : { "content-type": "application/json" }) },
    ...(kropp === undefined ? {} : { body: JSON.stringify(kropp) }),
    signal: AbortSignal.timeout(60_000),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* tomt svar */ }
  return { status: svar.status, json, tekst, vis: `${svar.status} ${tekst.slice(0, 300)}` };
}

const L = (nb: string) => ({ "en-GB": nb, nb, nn: nb });
const STEMPEL = Date.now();
const NAVN = `Stage-test 2.233.0 ${STEMPEL}`;
let kursId = "";
let traadId = "";

test.afterAll(async () => {
  if (!auth || !kursId) return;
  const arkivert = await arkiverKurs((metode, sti, kropp) => api("ADMINISTRATOR", metode, sti, kropp), kursId);
  expect(arkivert.status, arkivert.tekst.slice(0, 300)).toBe(200);
});

test("versjonen er minst 2.233.0", async () => {
  await forventMinstVersjon(BASE, "2.233.0");
});

async function aapneLenka(page: Page) {
  await page.route("**/api/**", async (r: Route) => {
    await vent();
    await r.continue({ headers: { ...r.request().headers(), ...hoder("PARTICIPANT") } });
  });
  const config = await (await fetch(`${BASE}/participant/config`)).json();
  await page.route("**/participant/config", (r: Route) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      ...config, authMode: "mock",
      identityDefaults: { ...config.identityDefaults, participant: { userId: "stage", email: "stage@x.no", name: "Stage", roles: ["PARTICIPANT"] } },
    }) }));
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ } });
  await page.goto(`${BASE}/participant?courseId=${kursId}&threadId=${traadId}`);
}

test("uten å eie kurset: 404 og beskjeden", async ({ page }) => {
  test.setTimeout(180_000);
  const seksjon = await api("ADMINISTRATOR", "POST", "/api/admin/content/sections", { title: L(NAVN), bodyMarkdown: L("Innhold.") });
  expect(seksjon.status, seksjon.vis).toBe(201);
  const seksjonId = seksjon.json.section.id as string;
  const seksjonUte = await api("ADMINISTRATOR", "POST", `/api/admin/content/sections/${seksjonId}/publish`, {});
  expect(seksjonUte.status, seksjonUte.vis).toBeLessThan(300);
  const kurs = await api("ADMINISTRATOR", "POST", "/api/admin/content/courses", {
    enrollmentPolicy: "RESTRICTED", title: L(NAVN), certificationLevel: "basic", discussionsEnabled: true,
  });
  expect(kurs.status, kurs.vis).toBe(201);
  kursId = kurs.json.course.id;
  const satt = await api("ADMINISTRATOR", "PUT", `/api/admin/content/courses/${kursId}/items`, { items: [{ type: "SECTION", sectionId: seksjonId }] });
  expect(satt.status, satt.vis).toBeLessThan(300);
  const ute = await api("ADMINISTRATOR", "POST", `/api/admin/content/courses/${kursId}/publish`, {});
  expect(ute.status, ute.vis).toBeLessThan(300);

  const spurt = await api("ADMINISTRATOR", "POST", `/api/courses/${kursId}/discussions`, { kind: "QUESTION", title: "Hvor er slukkeren?", bodyMarkdown: "Stage-test." });
  expect(spurt.status, spurt.vis).toBe(201);
  traadId = spurt.json.thread.id;
  // Uten følging sender ikke svaret i neste test e-post.
  await api("ADMINISTRATOR", "DELETE", `/api/courses/${kursId}/discussions/${traadId}/subscription`);

  const lest = await api("PARTICIPANT", "GET", `/api/courses/${kursId}/discussions/${traadId}`);
  expect(lest.status, lest.vis).toBe(404);
  await aapneLenka(page);
  await expect(page.locator("#courseLinkNotice")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#courseLinkNotice")).toContainText("Kurset finnes ikke, eller du har ikke tilgang", { timeout: 30_000 });
  await expect(page.locator("#sharedDiscussion")).toBeHidden();
});

test("som eier uten rollen fagansvarlig: tråden vises alene, svaret kommer fram, og eieren er ikke deltaker", async ({ page }) => {
  test.setTimeout(180_000);
  const meg = await api("PARTICIPANT", "GET", "/api/me");
  const epost = String(meg.json.user.email).toLowerCase();
  const funnet = await api("ADMINISTRATOR", "GET", `/api/admin/content/users/search?q=${encodeURIComponent(epost)}`);
  const id = (funnet.json.users as Array<{ id: string; email: string }>).find((u) => u.email.toLowerCase() === epost)?.id;
  expect(id, "deltakerkontoen finnes i brukersøket").toBeTruthy();
  const lagtTil = await api("ADMINISTRATOR", "POST", `/api/admin/content-owners/COURSE/${kursId}`, { userId: id });
  expect(lagtTil.status, lagtTil.vis).toBeLessThan(300);

  await aapneLenka(page);
  const diskusjon = page.locator("#sharedDiscussion");
  await expect(diskusjon.getByRole("heading", { name: NAVN })).toBeVisible({ timeout: 30_000 });
  await expect(diskusjon).toContainText("Hvor er slukkeren?");
  await expect(page.locator("#courseAccordion")).toBeHidden();
  await diskusjon.locator("[data-disc-reply-text]").fill("Ved utgangen.");
  await diskusjon.locator("[data-disc-reply-form] button[type=submit]").click();
  await expect(diskusjon.locator(".disc-reply")).toContainText("Ved utgangen.", { timeout: 30_000 });

  const traad = await api("ADMINISTRATOR", "GET", `/api/courses/${kursId}/discussions/${traadId}`);
  expect(traad.json.thread.replies).toHaveLength(1);
  expect((await api("PARTICIPANT", "GET", `/api/courses/${kursId}`)).status, "kurset selv er fortsatt stengt").toBe(404);
  const mine = await api("PARTICIPANT", "GET", "/api/courses");
  expect((mine.json.courses as Array<{ id: string }>).some((k) => k.id === kursId)).toBe(false);
  const status = await api("ADMINISTRATOR", "GET", `/api/cohort-status/course/${kursId}`);
  expect(status.status, status.vis).toBe(200);
  expect(status.json.total).toBe(0);
});
