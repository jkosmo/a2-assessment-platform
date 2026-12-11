import fs from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Locator, type Page, type Route } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.207.0–2.210.0 mot UTRULLET stage (#1140 etappe 3a–3c, doc/design/PLAN_1140_E3.md og doc/DECISIONS.md, «Uferdig innhold stopper
// kurset; eget nytt innhold går ut med det»). Det som bare kan ses med ekte data og ekte klient:
//
//   1. En modul får hovedversjon 2. Kurs A tar den i bruk («Ta i bruk» + «Publiser» i kursbyggeren), kurs B gjør det ikke. Deltakeren
//      får v2 i A og v1 i B. Kurslista viser «Ny hovedversjon» på B (1280 og 390 px), ikke på A.
//   2. Svartiden for kursdetaljen og GET av kursutkastet på de største kursene (noteres; feiler bare over 5 s).
//   3. En ny egen modul som ikke er ferdig (bare bokmålstittel): raden sier «Ikke ferdig», «Publiser» viser den sperrede dialogen før
//      trykket, og tjeneren sier 422 `course_pending_blocked`. Klientens 422-vei prøves med en fane som så modulen som ferdig.
//   4. En egen ny modul i settet (`versionIds`) publiseres som 1.0 med kurset.
//   5. «Publiser kurs» (kaskaden) som fagansvarlig med en kollegas upubliserte modul: sperret med `item_not_owned` før trykket, 422
//      `course_publish_blocked_by_items` ved sending; kollegaens seksjon `staysHidden`. Klientens 422-vei: modulen går over til
//      kollegaen mens dialogen står åpen.
//   6. Bare en kollegas seksjon er upublisert: kurset publiseres rett, seksjonen er skjult, og deltakeren fullfører uten den.
//   7. En gammel fane som kaller `publish-pending` eller `publish-pending-versioned`, får 409 `client_outdated`.
//   8. Kurs med kursbevis og svaret hoved: kurset går til x+1.0, og en ny egen modul i settet blir 1.0.
//   9. De sperrede dialogene på nb, nn og en-GB, på 390 og 360 px: skjermbilder, og ingenting flyter ut vannrett.
//
// «Kollegaen»: stage-testkontoen er én bruker (hodet `x-stage-test-role` bytter rolle, ikke person). En annen forfatter lages ved at
// testkontoen gir eierskapet til en annen stage-bruker og tar seg selv ut (`/api/admin/content-owners`). Hvem, sier
// STAGE_KOLLEGA_EPOST (en e-postadresse for en eksisterende stage-bruker; ikke skrevet her, repoet er offentlig). Uten den hoppes
// punkt 5 og 6 over. Ingen e-post går til kollegaen herfra: hen eier bare moduler og seksjoner, ikke kurs.
//
// E-posten om ny hovedversjon (`module_major_notice`) står i release-2-210-epost.spec.ts (to kjøringer, med venting imellom).
//
// Det testen skriver på stage, alt med «Stage-test 2.210.0» og et tidsstempel i navnet: kurs, moduler og seksjoner, og to kursbevis
// for testkontoen (punkt 6 og 8). Punkt 8 sender én e-post om ny kursversjon til testkontoen (#934 4b). Ryddingen avpubliserer,
// arkiverer og sletter som administrator; kurs med kursbevis kan ikke slettes og blir stående arkivert.
// Skjermbildene og funnene ligger i .tmp-stage-logs/stage-2210/ (test-results tømmes ved neste kjøring).
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
type Som = "fagansvarlig" | "admin" | "deltaker";
const ROLLEHODE: Record<Som, Record<string, string>> = {
  fagansvarlig: {},
  admin: { "x-stage-test-role": "ADMINISTRATOR" },
  deltaker: { "x-stage-test-role": "PARTICIPANT" },
};
const hoder = (som: Som): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}`, ...ROLLEHODE[som] });
const KOLLEGA_EPOST = (process.env.STAGE_KOLLEGA_EPOST ?? "").trim();

test.skip(!auth, `hopper over: ${reason}`);
// Ingen nytt forsøk: i seriell modus kjører et nytt forsøk hele fila på nytt, med nye testdata og en ny e-post fra punkt 8.
test.describe.configure({ mode: "serial", retries: 0 });

const UT = path.resolve(process.cwd(), ".tmp-stage-logs", "stage-2210");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(UT, { recursive: true });
  fs.appendFileSync(path.join(UT, "funn.jsonl"), `${JSON.stringify({ tid: new Date().toISOString(), hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
};
const bilde = async (page: Page, navn: string) => {
  fs.mkdirSync(UT, { recursive: true });
  await page.screenshot({ path: path.join(UT, `${navn}.png`) });
};

type Svar = { status: number; json: any; tekst: string; ms: number };
async function kall(som: Som, metode: string, sti: string, body?: unknown): Promise<Svar> {
  await vent();
  const start = Date.now();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { ...hoder(som), "x-locale": "nb", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  }).catch((feil: unknown) => {
    throw new Error(`${metode} ${sti.split("?")[0]} svarte ikke: ${feil instanceof Error ? feil.message : String(feil)}`);
  });
  const tekst = await svar.text();
  const ms = Date.now() - start;
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst, ms };
}
const api = (metode: string, sti: string, body?: unknown) => kall("fagansvarlig", metode, sti, body);
const admin = (metode: string, sti: string, body?: unknown) => kall("admin", metode, sti, body);
const deltaker = (metode: string, sti: string, body?: unknown) => kall("deltaker", metode, sti, body);
const vis = (svar: Svar) => `${svar.status} ${svar.tekst.slice(0, 400)}`;

const stempel = Date.now();
const navn = (hva: string) => `Stage-test 2.210.0 ${hva} ${stempel}`;
/** Tre ulike titler, så skjermbildene viser hvilket språk dialogen valgte. */
const L = (nb: string) => ({ "en-GB": `${nb} EN`, nb, nn: `${nb} NN` });
const kurssti = (id: string) => `/api/admin/content/courses/${id}`;
const modulsti = (id: string) => `/api/admin/content/modules/${id}`;
const seksjonssti = (id: string) => `/api/admin/content/sections/${id}`;
const opprettet = { kurs: [] as string[], moduler: [] as string[], seksjoner: [] as string[] };

// ── Oppsett ──

let minId = "";
let kollegaId = "";

async function meg(): Promise<string> {
  const svar = await api("GET", "/api/me");
  expect(svar.status, vis(svar)).toBe(200);
  if (svar.json.consent?.accepted === false) {
    const godtatt = await api("POST", "/api/me/consent", { consentVersion: svar.json.consent.currentVersion });
    expect(godtatt.status, vis(godtatt)).toBeLessThan(300);
  }
  const data = await api("GET", "/api/me/data");
  expect(data.status, vis(data)).toBe(200);
  expect(data.json.profile?.id, "fant ikke den interne id-en i /api/me/data").toBeTruthy();
  return data.json.profile.id as string;
}

async function finnKollega(): Promise<string> {
  if (!KOLLEGA_EPOST) return "";
  const søk = await api("GET", `/api/admin/content/users/search?q=${encodeURIComponent(KOLLEGA_EPOST)}`);
  expect(søk.status, vis(søk)).toBe(200);
  const id = (søk.json.users as Array<{ id: string; email: string }>).find((u) => u.email?.toLowerCase() === KOLLEGA_EPOST.toLowerCase())?.id ?? "";
  expect(id, "STAGE_KOLLEGA_EPOST finnes ikke som bruker på stage").not.toBe("");
  expect(id, "kollegaen må være en annen bruker enn testkontoen").not.toBe(minId);
  return id;
}

/** Et MCQ-sett med ett spørsmål. Spørsmålet varierer, så en ny versjon er mer enn en tekstendring (#1177: ellers alltid mindre). */
const sett = (spørsmål: string) => ({
  title: L("Sett"),
  questions: [{ stem: L(spørsmål), options: [L("Riktig"), L("Galt")], correctAnswer: L("Riktig"), rationale: L("Fordi.") }],
});

/** En ny versjon av modulen, ikke publisert (samme ruter som integrasjonstestene: ingen oversetting ved lagring). */
async function nyVersjon(moduleId: string, spørsmål: string): Promise<string> {
  const s = await api("POST", `${modulsti(moduleId)}/mcq-set-versions`, sett(spørsmål));
  expect(s.status, vis(s)).toBe(201);
  const v = await api("POST", `${modulsti(moduleId)}/module-versions`, {
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: s.json.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(v.status, vis(v)).toBe(201);
  return v.json.moduleVersion.id as string;
}

/** En modul testkontoen eier, med én versjon. Publisert (1.0) når `publiser` ikke er `false`. */
async function nyModul(hva: string, valg: { tittel?: Record<string, string>; publiser?: boolean } = {}) {
  const m = await api("POST", "/api/admin/content/modules", { title: valg.tittel ?? L(navn(hva)), certificationLevel: "basic" });
  expect(m.status, vis(m)).toBe(201);
  const moduleId = m.json.module.id as string;
  opprettet.moduler.push(moduleId);
  const v1 = await nyVersjon(moduleId, "Spørsmål i versjon 1");
  if (valg.publiser !== false) {
    const pub = await api("POST", `${modulsti(moduleId)}/module-versions/${v1}/publish`, {});
    expect(pub.status, vis(pub)).toBe(200);
  }
  return { moduleId, v1 };
}

/** En seksjon testkontoen eier. Publisert når `publiser` ikke er `false` (`draft: true` gir en upublisert). */
async function nySeksjon(hva: string, valg: { publiser?: boolean } = {}): Promise<string> {
  const s = await api("POST", "/api/admin/content/sections", { title: L(navn(hva)), bodyMarkdown: L("Innhold."), ...(valg.publiser === false ? { draft: true } : {}) });
  expect(s.status, vis(s)).toBe(201);
  const id = s.json.section.id as string;
  opprettet.seksjoner.push(id);
  if (valg.publiser !== false) {
    const pub = await api("POST", `${seksjonssti(id)}/publish`);
    expect(pub.status, vis(pub)).toBe(200);
  }
  return id;
}

type Element = { type: "MODULE"; moduleId: string; shownMajor?: number } | { type: "SECTION"; sectionId: string };
async function nyttKurs(hva: string, elementer: Element[], valg: { publiser?: boolean; policy?: "OPEN" | "RESTRICTED" } = {}): Promise<string> {
  const k = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: valg.policy ?? "OPEN", title: L(navn(hva)), certificationLevel: "basic" });
  expect(k.status, vis(k)).toBe(201);
  const id = k.json.course.id as string;
  opprettet.kurs.push(id);
  const satt = await api("PUT", `${kurssti(id)}/items`, { items: elementer });
  expect(satt.status, vis(satt)).toBe(204);
  if (valg.publiser !== false) {
    const pub = await api("POST", `${kurssti(id)}/publish`, {});
    expect(pub.status, vis(pub)).toBe(200);
  }
  return id;
}

/** Testkontoen gir eierskapet til kollegaen og tar seg selv ut. Etterpå er elementet «andres» for testkontoen som fagansvarlig. */
async function giTilKollega(type: "MODULE" | "SECTION", id: string) {
  const lagtTil = await api("POST", `/api/admin/content-owners/${type}/${id}`, { userId: kollegaId });
  expect(lagtTil.status, vis(lagtTil)).toBe(201);
  const ute = await api("DELETE", `/api/admin/content-owners/${type}/${id}/${minId}`);
  expect(ute.status, vis(ute)).toBe(200);
  const eiere = (ute.json.owners as Array<{ userId: string }>).map((o) => o.userId);
  expect(eiere).toEqual([kollegaId]);
}

const detalj = async (id: string, som: Som = "fagansvarlig") => {
  const d = await kall(som, "GET", kurssti(id));
  expect(d.status, vis(d)).toBe(200);
  return d.json.course;
};
const versjonAv = async (id: string) => {
  const c = await detalj(id);
  return `${c.versionMajor}.${c.versionMinor}`;
};
const bibliotekrad = async (moduleId: string) =>
  ((await api("GET", "/api/admin/content/modules/library")).json.modules as Array<any>).find((m) => m.id === moduleId);
/** Versjonen deltakeren får når hen åpner modulen fra kurset (samme kall som deltakersida). */
async function deltakerensVersjon(moduleId: string, kursId: string) {
  const svar = await deltaker("GET", `/api/modules/${moduleId}?courseId=${encodeURIComponent(kursId)}`);
  expect(svar.status, vis(svar)).toBe(200);
  const v = svar.json.module?.activeVersion ?? {};
  return { id: v.id as string | undefined, nummer: v.versionMajor === undefined ? null : `${v.versionMajor}.${v.versionMinor}` };
}
async function lesSeksjon(kursId: string, seksjonId: string) {
  const vist = await deltaker("GET", `/api/courses/${kursId}/sections/${seksjonId}`);
  expect(vist.status, vis(vist)).toBe(200);
  const lest = await deltaker("POST", `/api/courses/${kursId}/sections/${seksjonId}/read`, { sectionVersionId: vist.json.sectionVersionId });
  expect(lest.status, vis(lest)).toBeLessThan(300);
}
async function kursbevis(kursId: string) {
  const liste = await deltaker("GET", "/api/courses/completions");
  expect(liste.status, vis(liste)).toBe(200);
  return (liste.json.completions as Array<{ courseId: string; versionMajor: number; versionMinor: number; current: boolean }>).filter((c) => c.courseId === kursId);
}

// ── Nettleseren ──

let configCache: Record<string, unknown> | null = null;
const nettleserSpørsmål: string[] = [];
async function forberedSide(page: Page, locale = "nb") {
  await page.route("**/api/**", async (r: Route) => {
    await vent();
    await r.continue({ headers: { ...r.request().headers(), ...hoder("fagansvarlig") } });
  });
  configCache ??= (await (await fetch(`${BASE}/participant/config`)).json()) as Record<string, unknown>;
  await page.route("**/participant/config", (r: Route) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...configCache, authMode: "mock" }) }),
  );
  await page.addInitScript((loc) => {
    try { localStorage.setItem("participant.locale", loc); } catch { /* ignore */ }
  }, locale);
  page.on("dialog", (d) => { nettleserSpørsmål.push(d.message()); void d.dismiss(); });
}
async function nySide(browser: Browser, locale: string, bredde: number): Promise<Page> {
  const kontekst = await browser.newContext({ viewport: { width: bredde, height: 844 } });
  const page = await kontekst.newPage();
  await forberedSide(page, locale);
  return page;
}
const overløp = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
async function innenfor(page: Page, element: Locator, bredde: number) {
  const boks = await element.boundingBox();
  expect(boks, "elementet har ingen boks").not.toBeNull();
  return { x: Math.round(boks!.x), høyre: Math.round(boks!.x + boks!.width), innenfor: boks!.x >= 0 && boks!.x + boks!.width <= bredde + 0.5, overløp: await overløp(page) };
}
async function trykk(rad: Locator, handling: string) {
  const knapp = rad.locator(`[data-action="${handling}"]`).first();
  await knapp.waitFor({ state: "attached", timeout: 45_000 });
  const meny = knapp.locator("xpath=ancestor::details[contains(@class, 'row-more')]");
  if ((await meny.count()) > 0 && !(await meny.first().evaluate((el) => (el as HTMLDetailsElement).open))) await meny.first().locator("summary").click();
  await knapp.click();
}
/** Hvilket språk navnet i dialogen står på: titlene er «X» (nb), «X NN» og «X EN». */
const språkI = (tekst: string, nb: string) => (tekst.includes(`${nb} EN`) ? "en-GB" : tekst.includes(`${nb} NN`) ? "nn" : tekst.includes(nb) ? "nb" : "ikke funnet");

const DIALOG = "#cascadePublishDialog";
const SPERRET_TITTEL: Record<string, string> = { nb: "Kan ikke publisere ennå", nn: "Kan ikkje publisere enno", "en-GB": "Cannot publish yet" };

// ── Ryddingen ──

test.afterAll(async () => {
  test.setTimeout(600_000);
  const mislyktes: string[] = [];
  for (const id of opprettet.kurs) {
    const utkast = await admin("GET", `${kurssti(id)}/draft`);
    if (utkast.status === 200) await admin("DELETE", `${kurssti(id)}/draft?draftId=${utkast.json.draft.id}&revision=${utkast.json.draft.revision}`);
    await admin("POST", `${kurssti(id)}/unpublish`);
    const ark = await arkiverKurs(admin, id);
    const slett = await admin("DELETE", kurssti(id));
    noter(`rydding: kurs ${id.slice(-6)}`, { arkiver: ark.status, slett: slett.status, grunn: slett.json?.error });
    // Et kurs med kursbevis kan ikke slettes (med vilje); da skal det i det minste være arkivert.
    if (slett.status >= 300 && slett.status !== 404) {
      const etter = await admin("GET", kurssti(id));
      if (!etter.json.course?.archivedAt) mislyktes.push(`kurs ${id.slice(-6)}: ${ark.status}/${slett.status}`);
    }
  }
  for (const [type, ider, sti] of [["modul", opprettet.moduler, modulsti], ["seksjon", opprettet.seksjoner, seksjonssti]] as const) {
    for (const id of ider) {
      await admin("POST", `${sti(id)}/archive`, {});
      const slett = await admin("DELETE", sti(id));
      noter(`rydding: ${type} ${id.slice(-6)}`, { status: slett.status, grunn: slett.json?.error });
      // Innhold i et arkivert kurs med kursbevis (punkt 6 og 8) kan ikke slettes (med vilje); det står arkivert med kurset.
      if (slett.status >= 300 && slett.status !== 404 && slett.json?.error !== "content_in_archived_course") mislyktes.push(`${type} ${id.slice(-6)}: ${slett.status} ${slett.json?.error ?? ""}`);
    }
  }
  noter("rydding", mislyktes.length === 0 ? "ok" : mislyktes);
  expect(mislyktes, "ryddingen på stage feilet; se .tmp-stage-logs/stage-2210/funn.jsonl og rydd for hånd").toEqual([]);
});

// ── Testene ──

test("versjonen er minst 2.210.0, og kontoene finnes", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.210.0"));
  minId = await meg();
  kollegaId = await finnKollega();
  noter("kollega", kollegaId ? "satt (STAGE_KOLLEGA_EPOST)" : "ikke satt: punkt 5 og 6 hoppes over");
});

const tilstand1 = { modul: "", v1: "", v2: "", a: "", b: "" };

test("1. modulen får hovedversjon 2; kurs A tar den i bruk med «Ta i bruk» og «Publiser», kurs B ikke; deltakeren får v2 i A og v1 i B", async ({ page }) => {
  test.setTimeout(420_000);
  const m = await nyModul("modul hovedversjon");
  tilstand1.modul = m.moduleId;
  tilstand1.v1 = m.v1;
  tilstand1.a = await nyttKurs("kurs A tar i bruk", [{ type: "MODULE", moduleId: m.moduleId }]);
  tilstand1.b = await nyttKurs("kurs B blir stående", [{ type: "MODULE", moduleId: m.moduleId }]);
  for (const kurs of [tilstand1.a, tilstand1.b]) expect((await deltakerensVersjon(m.moduleId, kurs)).id).toBe(m.v1);

  // Hovedversjonen fra modulsida (3a): ingen kurs endres. Testkontoen eier begge kursene alene, så ingen får e-post (den som
  // publiserer, er unntatt); det står i release-2-210-epost.spec.ts.
  tilstand1.v2 = await nyVersjon(m.moduleId, "Spørsmål i versjon 2");
  const forhånd = await api("GET", `${modulsti(m.moduleId)}/module-versions/${tilstand1.v2}/publish-preview-versioned`);
  noter("1: forhåndsvisning på modulsida", { status: forhånd.status, coursesWithModule: forhånd.json.coursesWithModule, coursesOnLine: forhånd.json.coursesOnLine, coursesNotified: forhånd.json.coursesNotified });
  expect(forhånd.status, vis(forhånd)).toBe(200);
  expect(forhånd.json).toMatchObject({ coursesWithModule: 2, coursesNotified: 0 });
  const hoved = await api("POST", `${modulsti(m.moduleId)}/module-versions/${tilstand1.v2}/publish-versioned`, { moduleVersion: "major" });
  expect(hoved.status, vis(hoved)).toBe(200);
  const rad = await bibliotekrad(m.moduleId);
  noter("1: modulen etter hovedversjonen", { major: rad?.activeVersionMajor, minor: rad?.activeVersionMinor });
  expect([rad?.activeVersionMajor, rad?.activeVersionMinor]).toEqual([2, 0]);
  for (const kurs of [tilstand1.a, tilstand1.b]) expect((await deltakerensVersjon(m.moduleId, kurs)).id, "en hovedversjon skal ikke endre noe kurs").toBe(m.v1);
  const liste = async () => {
    const svar = await api("GET", "/api/admin/content/courses");
    const rader = svar.json.courses as Array<{ id: string; newerModuleMajors?: number }>;
    return { a: rader.find((c) => c.id === tilstand1.a)?.newerModuleMajors, b: rader.find((c) => c.id === tilstand1.b)?.newerModuleMajors };
  };
  expect(await liste()).toEqual({ a: 1, b: 1 });

  // Kurs A i kursbyggeren: raden sier at det finnes en nyere hovedversjon; «Ta i bruk», Lagre (utkastet), Publiser.
  await forberedSide(page);
  const kall: string[] = [];
  page.on("response", (res) => {
    const sti = new URL(res.url()).pathname;
    if (res.request().method() !== "GET" && sti.includes(`/courses/${tilstand1.a}`)) kall.push(`${res.request().method()} ${sti.split(tilstand1.a)[1]} ${res.status()}`);
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses/${tilstand1.a}`, { waitUntil: "domcontentloaded" });
  const modulrad = page.locator(`#moduleList [data-ref-id="${m.moduleId}"]`);
  await expect(modulrad.locator("[data-item-newer-major]")).toHaveText(/Ny hovedversjon tilgjengelig \(v2\)/, { timeout: 60_000 });
  await expect(page.locator('.form-page-actions [data-action="publish-draft"]')).toHaveCount(0);
  await bilde(page, "1a-kurs-A-ny-hovedversjon-1280");
  await modulrad.locator("[data-adopt]").click();
  await expect(modulrad.locator("[data-item-adopted]")).toHaveText(/Bytter til v2 når kurset publiseres \(nå v1\)/);
  await page.locator("#formSaveBtn").click();
  await expect(page.locator(".toast__message").first()).toHaveText("Utkast lagret.", { timeout: 45_000 });
  // Utkastet endrer ingenting deltakeren ser.
  expect((await deltakerensVersjon(m.moduleId, tilstand1.a)).id).toBe(m.v1);
  const utkast = await api("GET", `${kurssti(tilstand1.a)}/draft`);
  noter("1: utkastet etter «Ta i bruk»", { status: utkast.status, rad: utkast.json.draft?.items?.find((i: any) => i.moduleId === m.moduleId), ms: utkast.ms });
  expect(utkast.json.draft.items.find((i: any) => i.moduleId === m.moduleId)).toMatchObject({ liveShownMajor: 1, shownMajor: 2, newestMajor: 2 });

  const publiser = page.locator('.form-page-actions [data-action="publish-draft"]');
  await expect(publiser).toHaveText("Publiser", { timeout: 45_000 });
  await publiser.click();
  await expect(page.locator(DIALOG)).toBeVisible({ timeout: 45_000 });
  await expect(page.locator("#cascadePublishTitle")).toHaveText("Publisere endringene?");
  await bilde(page, "1b-kurs-A-publiser-dialog-1280");
  await page.locator("#cascadePublishConfirmBtn").click();
  await expect(page.locator(".toast__message", { hasText: "Endringene er publisert." }).first()).toBeVisible({ timeout: 60_000 });
  await expect(modulrad.locator("[data-item-newer-major], [data-item-adopted]")).toHaveCount(0, { timeout: 45_000 });
  noter("1: kall fra kursbyggeren", kall);
  expect(kall.filter((k) => k.startsWith("POST /draft/publish"))).toEqual(["POST /draft/publish 200"]);

  const iA = await deltakerensVersjon(m.moduleId, tilstand1.a);
  const iB = await deltakerensVersjon(m.moduleId, tilstand1.b);
  noter("1: deltakeren etter publiseringen", { A: iA, B: iB });
  expect(iA.id, "kurs A tok v2 i bruk").toBe(tilstand1.v2);
  expect(iB.id, "kurs B står på v1").toBe(m.v1);
  expect(await liste()).toEqual({ a: 0, b: 1 });
  expect(nettleserSpørsmål).toEqual([]);
});

test("1b. kurslista viser «Ny hovedversjon» på kurs B og ikke på A, på 1280 og 390 px", async ({ page }) => {
  test.setTimeout(240_000);
  test.skip(!tilstand1.b, "punkt 1 laget ikke kursene");
  await forberedSide(page);
  for (const bredde of [1280, 390]) {
    await page.setViewportSize({ width: bredde, height: 900 });
    await page.goto(`${BASE}/admin-content/courses`, { waitUntil: "domcontentloaded" });
    const radB = page.locator(`#coursesTableBody tr[data-row-id="${tilstand1.b}"]`);
    const merke = radB.locator("[data-newer-major]");
    await expect(merke).toBeVisible({ timeout: 60_000 });
    await expect(merke).toContainText("Ny hovedversjon");
    await expect(page.locator(`#coursesTableBody tr[data-row-id="${tilstand1.a}"] [data-newer-major]`)).toHaveCount(0);
    const tips = await merke.getAttribute("title");
    await radB.scrollIntoViewIfNeeded();
    const mål = await innenfor(page, merke, bredde);
    noter(`1b: merket på ${bredde} px`, { tips, ...mål });
    await bilde(page, `1c-kursliste-merket-${bredde}`);
    expect(mål.innenfor, `merket går utenfor skjermen på ${bredde} px`).toBe(true);
    expect(mål.overløp, `vannrett overløp på ${bredde} px`).toBeLessThanOrEqual(0);
  }
});

test("2. svartid: kursdetaljen og kursutkastet på de største kursene", async () => {
  test.setTimeout(300_000);
  const liste = await api("GET", "/api/admin/content/courses");
  noter("2: kurslista", { ms: liste.ms, kurs: (liste.json.courses ?? []).length });
  const største = (liste.json.courses as Array<{ id: string; moduleCount: number; archivedAt: string | null; lifecycle: string }>)
    .filter((c) => !c.archivedAt)
    .sort((a, b) => (b.moduleCount ?? 0) - (a.moduleCount ?? 0))
    .slice(0, 3);
  if (tilstand1.a) største.push({ id: tilstand1.a, moduleCount: 1, archivedAt: null, lifecycle: "egen" });
  const tall: Array<Record<string, unknown>> = [];
  for (const kurs of største) {
    const elementer = await api("GET", `${kurssti(kurs.id)}/items`);
    for (const som of ["fagansvarlig", "admin"] as const) {
      const d = await kall(som, "GET", kurssti(kurs.id));
      const u = await kall(som, "GET", `${kurssti(kurs.id)}/draft`);
      tall.push({ kurs: kurs.id.slice(-6), elementer: (elementer.json.items ?? []).length, moduler: kurs.moduleCount, livsløp: kurs.lifecycle, som, detalj: [d.status, d.ms], utkast: [u.status, u.ms] });
    }
  }
  noter("2: svartider (ms)", tall);
  console.log("svartider", JSON.stringify(tall));
  for (const rad of tall) {
    for (const felt of ["detalj", "utkast"] as const) {
      const [status, ms] = rad[felt] as [number, number];
      expect(status, `${felt} for ${rad.kurs} som ${rad.som}`).toBeLessThan(500);
      expect(ms, `${felt} for ${rad.kurs} som ${rad.som} er åpenbart for treg`).toBeLessThan(5000);
    }
  }
});

const tilstand3 = { kurs: "", seksjon: "", uferdig: "", uferdigV1: "", ny: "", nyV1: "" };
const UFERDIG_NAVN = navn("modul uferdig");

test("3. en egen ny modul som ikke er ferdig: raden sier det, «Publiser» viser den sperrede dialogen FØR trykket, og tjeneren sier 422", async ({ page }) => {
  test.setTimeout(420_000);
  tilstand3.seksjon = await nySeksjon("seksjon kurs C");
  tilstand3.kurs = await nyttKurs("kurs C uferdig modul", [{ type: "SECTION", sectionId: tilstand3.seksjon }]);
  // Bare bokmålstittel: porten for modulen sier at oversettelsen mangler (samme som modulsida og kaskaden).
  const u = await nyModul("modul uferdig", { tittel: { nb: UFERDIG_NAVN }, publiser: false });
  tilstand3.uferdig = u.moduleId;
  tilstand3.uferdigV1 = u.v1;
  const c = await detalj(tilstand3.kurs);
  const lagret = await api("PUT", `${kurssti(tilstand3.kurs)}/draft`, {
    loaded: { expectedRevision: c.contentRevision },
    items: [{ type: "SECTION", sectionId: tilstand3.seksjon }, { type: "MODULE", moduleId: u.moduleId }],
  });
  expect(lagret.status, vis(lagret)).toBe(200);
  const rad = lagret.json.draft.items.find((i: any) => i.moduleId === u.moduleId);
  const nye = lagret.json.draft.newVersions;
  noter("3: utkastet", { rad, publishable: nye?.publishable, blockers: nye?.items?.find((i: any) => i.id === u.moduleId)?.blockers });
  expect(rad).toMatchObject({ unpublished: true, publishesWithCourse: true, notReady: true });
  expect(nye.publishable).toBe(false);

  // Før trykket: raden og den sperrede dialogen.
  await forberedSide(page);
  const poster: string[] = [];
  page.on("request", (req) => { if (req.method() === "POST" && req.url().includes(`/courses/${tilstand3.kurs}/draft/publish`)) poster.push(req.url()); });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses/${tilstand3.kurs}`, { waitUntil: "domcontentloaded" });
  const modulrad = page.locator(`#moduleList [data-ref-id="${u.moduleId}"]`);
  await expect(modulrad.locator('[data-item-problem="notReady"]')).toHaveText(
    "Ikke ferdig til å publiseres. Kurset kan ikke publiseres før den er rettet eller tatt ut av utkastet.",
    { timeout: 60_000 },
  );
  await page.locator('.form-page-actions [data-action="publish-draft"]').click();
  const dialog = page.locator(DIALOG);
  await expect(page.locator("#cascadePublishTitle")).toHaveText("Kan ikke publisere ennå", { timeout: 45_000 });
  const sperret = dialog.locator(".cascade-publish-item.is-blocked");
  await expect(sperret).toContainText(UFERDIG_NAVN);
  await expect(sperret.locator(".cascade-publish-blocker")).toContainText("mangler oversettelse");
  await expect(sperret.locator(".cascade-publish-fix")).toHaveText("Åpne modulen");
  await expect(page.locator("#cascadePublishConfirmBtn")).toBeHidden();
  noter("3: den sperrede dialogen før trykket", (await dialog.innerText()).slice(0, 600));
  await bilde(page, "3a-sperret-for-trykket-1280");
  await page.locator("#cascadePublishCancelBtn").click();
  expect(poster, "ingenting skal sendes når dialogen er sperret").toEqual([]);

  // Sendt likevel (en fane som ikke spør først): 422 med elementet og det som mangler, og ingenting er publisert.
  const versjonFør = await versjonAv(tilstand3.kurs);
  const avvist = await api("POST", `${kurssti(tilstand3.kurs)}/draft/publish`, {
    loaded: { draftId: lagret.json.draft.id, revision: lagret.json.draft.revision },
    versionIds: nye.items.map((i: any) => i.versionId),
  });
  noter("3: 422 fra tjeneren", { status: avvist.status, error: avvist.json.error, items: avvist.json.details?.items?.map((i: any) => ({ id: i.id, title: i.title, blockers: i.blockers?.map((b: any) => b.code) })) });
  expect(avvist.status, vis(avvist)).toBe(422);
  expect(avvist.json.error).toBe("course_pending_blocked");
  expect(avvist.json.details.items.find((i: any) => i.id === u.moduleId).blockers.map((b: any) => b.code)).toContain("translation_incomplete");
  expect(await versjonAv(tilstand3.kurs)).toBe(versjonFør);
  expect(await bibliotekrad(u.moduleId)).toHaveProperty("activeVersionId", null);
});

test("3b. klientens 422-vei: en fane som så modulen som ferdig, får den sperrede dialogen fra tjenerens svar (ikke «kurset er endret»)", async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(!tilstand3.uferdig, "punkt 3 laget ikke kurset");
  await forberedSide(page);
  // Fanen ser utkastet slik det var før modulen ble uferdig: tjenerens svar på GET …/draft, med modulen merket ferdig. Alt annet,
  // også publiseringen og 422-svaret, er tjenerens eget.
  await page.route((url) => url.pathname === `${kurssti(tilstand3.kurs)}/draft`, async (r: Route) => {
    if (r.request().method() !== "GET") return r.fallback();
    await vent();
    const svar = await r.fetch({ headers: { ...r.request().headers(), ...hoder("fagansvarlig") } });
    const kropp = await svar.json();
    const nye = kropp.draft?.newVersions;
    if (nye) {
      nye.publishable = true;
      for (const i of nye.items ?? []) { i.publishable = true; i.blockers = []; }
    }
    for (const i of kropp.draft?.items ?? []) i.notReady = false;
    await r.fulfill({ response: svar, json: kropp });
  });
  const svar422: Array<{ status: number; error?: string }> = [];
  page.on("response", async (res) => {
    if (res.request().method() === "POST" && res.url().endsWith(`/courses/${tilstand3.kurs}/draft/publish`)) svar422.push({ status: res.status(), error: (await res.json().catch(() => ({})))?.error });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses/${tilstand3.kurs}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(`#moduleList [data-ref-id="${tilstand3.uferdig}"]`)).toBeVisible({ timeout: 60_000 });
  await page.locator('.form-page-actions [data-action="publish-draft"]').click();
  await expect(page.locator("#cascadePublishTitle")).toHaveText("Publisere endringene?", { timeout: 45_000 });
  await page.locator("#cascadePublishConfirmBtn").click();
  await expect(page.locator("#cascadePublishTitle")).toHaveText("Kan ikke publisere ennå", { timeout: 60_000 });
  const sperret = page.locator(`${DIALOG} .cascade-publish-item.is-blocked`);
  await expect(sperret).toContainText(UFERDIG_NAVN);
  const tekst = await page.locator(DIALOG).innerText();
  noter("3b: dialogen etter 422", { svar: svar422, tekst: tekst.slice(0, 600) });
  await bilde(page, "3b-sperret-etter-422-1280");
  expect(svar422).toEqual([{ status: 422, error: "course_pending_blocked" }]);
  await expect(page.locator(".toast__message", { hasText: "Kurset er endret" })).toHaveCount(0);
  await page.locator("#cascadePublishCancelBtn").click();
});

test("4. en egen ny modul i settet publiseres som 1.0 sammen med kurset", async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(!tilstand3.kurs, "punkt 3 laget ikke kurset");
  const ny = await nyModul("modul ny i kurset", { publiser: false });
  tilstand3.ny = ny.moduleId;
  tilstand3.nyV1 = ny.v1;
  const utkast = (await api("GET", `${kurssti(tilstand3.kurs)}/draft`)).json.draft;
  const lagret = await api("PUT", `${kurssti(tilstand3.kurs)}/draft`, {
    loaded: { draftId: utkast.id, revision: utkast.revision },
    items: [{ type: "SECTION", sectionId: tilstand3.seksjon }, { type: "MODULE", moduleId: ny.moduleId }],
  });
  expect(lagret.status, vis(lagret)).toBe(200);
  expect(lagret.json.draft.items.find((i: any) => i.moduleId === ny.moduleId)).toMatchObject({ unpublished: true, publishesWithCourse: true, notReady: false });
  const versjonFør = await versjonAv(tilstand3.kurs);

  await forberedSide(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses/${tilstand3.kurs}`, { waitUntil: "domcontentloaded" });
  const modulrad = page.locator(`#moduleList [data-ref-id="${ny.moduleId}"]`);
  await expect(modulrad.locator('[data-item-note="publishesWithCourse"]')).toHaveText("Ikke publisert ennå. Publiseres sammen med kurset.", { timeout: 60_000 });
  const sendt: unknown[] = [];
  page.on("request", (req) => { if (req.method() === "POST" && req.url().endsWith(`/courses/${tilstand3.kurs}/draft/publish`)) sendt.push(req.postDataJSON()); });
  await page.locator('.form-page-actions [data-action="publish-draft"]').click();
  const dialog = page.locator(DIALOG);
  await expect(dialog).toContainText("Dette går ut med kurset:", { timeout: 45_000 });
  const tekst = await dialog.innerText();
  noter("4: dialogen", { språkPåModulnavnet: språkI(tekst, navn("modul ny i kurset")), tekst: tekst.slice(0, 500) });
  await bilde(page, "4a-ny-modul-gaar-ut-1280");
  await page.locator("#cascadePublishConfirmBtn").click();
  await expect(page.locator(".toast__message", { hasText: "Endringene er publisert." }).first()).toBeVisible({ timeout: 60_000 });
  noter("4: sendt", sendt);
  expect(sendt).toEqual([expect.objectContaining({ versionIds: [ny.v1] })]);

  const rad = await bibliotekrad(ny.moduleId);
  noter("4: modulen etter", { activeVersionId: rad?.activeVersionId === ny.v1, major: rad?.activeVersionMajor, minor: rad?.activeVersionMinor });
  expect(rad?.activeVersionId).toBe(ny.v1);
  expect([rad?.activeVersionMajor, rad?.activeVersionMinor]).toEqual([1, 0]);
  const versjonEtter = await versjonAv(tilstand3.kurs);
  noter("4: kursversjon", { før: versjonFør, etter: versjonEtter });
  expect(versjonEtter).not.toBe(versjonFør);
  const elementer = (await api("GET", `${kurssti(tilstand3.kurs)}/items`)).json.items as Array<{ moduleId: string | null }>;
  expect(elementer.map((i) => i.moduleId).filter(Boolean)).toEqual([ny.moduleId]);
  expect((await api("GET", `${kurssti(tilstand3.kurs)}/draft`)).status).toBe(404);
});

const tilstand5 = { kurs: "", egen: "", kollegaModul: "", kollegaSeksjon: "", kurs2: "", egen2: "" };
const KOLLEGA_MODUL = navn("modul kollegas");

test("5. «Publiser kurs» som fagansvarlig med en kollegas upubliserte modul: sperret før trykket (item_not_owned) og 422 ved sending; kollegaens seksjon blir skjult", async ({ page }) => {
  test.setTimeout(420_000);
  test.skip(!KOLLEGA_EPOST, "STAGE_KOLLEGA_EPOST er ikke satt: testkontoen kan ikke opptre som to forfattere uten en annen stage-bruker å gi eierskapet til");
  const egen = await nyModul("modul egen upublisert", { publiser: false });
  const kollegas = await nyModul("modul kollegas", { tittel: L(KOLLEGA_MODUL), publiser: false });
  const seksjon = await nySeksjon("seksjon kollegas", { publiser: false });
  Object.assign(tilstand5, { egen: egen.moduleId, kollegaModul: kollegas.moduleId, kollegaSeksjon: seksjon });
  tilstand5.kurs = await nyttKurs("kurs D kaskade", [
    { type: "MODULE", moduleId: egen.moduleId },
    { type: "MODULE", moduleId: kollegas.moduleId },
    { type: "SECTION", sectionId: seksjon },
  ], { publiser: false, policy: "RESTRICTED" });
  await giTilKollega("MODULE", kollegas.moduleId);
  await giTilKollega("SECTION", seksjon);

  const forhånd = await api("GET", `${kurssti(tilstand5.kurs)}/publish-preview`);
  expect(forhånd.status, vis(forhånd)).toBe(200);
  const rad = (id: string) => (forhånd.json.unpublishedItems as Array<any>).find((i) => i.id === id);
  noter("5: forhåndsvisningen", { allPublished: forhånd.json.allPublished, publishable: forhånd.json.publishable, modul: rad(kollegas.moduleId), seksjon: rad(seksjon), egen: rad(egen.moduleId) });
  expect(rad(kollegas.moduleId)).toMatchObject({ publishable: false });
  expect(rad(kollegas.moduleId).blockers[0].code).toBe("item_not_owned");
  expect(rad(seksjon)).toMatchObject({ publishable: true, staysHidden: true });
  expect(rad(egen.moduleId)).toMatchObject({ publishable: true });
  expect(forhånd.json).toMatchObject({ allPublished: false, publishable: false });

  const avvist = await api("POST", `${kurssti(tilstand5.kurs)}/publish`, { publishItems: true });
  noter("5: sendt likevel", { status: avvist.status, error: avvist.json.error });
  expect(avvist.status, vis(avvist)).toBe(422);
  expect(avvist.json.error).toBe("course_publish_blocked_by_items");
  expect((await detalj(tilstand5.kurs)).publishedAt ?? null).toBeNull();
  expect(await bibliotekrad(egen.moduleId), "ingenting skal være publisert").toHaveProperty("activeVersionId", null);

  // Kurslista: «Publiser» viser den sperrede dialogen før noe sendes.
  await forberedSide(page);
  const poster: string[] = [];
  page.on("request", (req) => { if (req.method() === "POST" && req.url().endsWith(`/courses/${tilstand5.kurs}/publish`)) poster.push(req.url()); });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses`, { waitUntil: "domcontentloaded" });
  await trykk(page.locator(`#coursesTableBody tr[data-row-id="${tilstand5.kurs}"]`), "publish");
  const dialog = page.locator(DIALOG);
  await expect(page.locator("#cascadePublishTitle")).toHaveText("Kan ikke publisere ennå", { timeout: 45_000 });
  const sperret = dialog.locator(".cascade-publish-item.is-blocked");
  await expect(sperret.locator(".cascade-publish-blocker")).toHaveText("Ikke publisert, og eies av andre. Eieren må publisere den, eller du tar den ut av kurset før du publiserer.");
  await expect(sperret.locator(".cascade-publish-fix")).toHaveText("Åpne modulen");
  await expect(dialog.locator("[data-stays-hidden-item] [data-stays-hidden]")).toHaveText("Ikke publisert, og eies av andre. Den publiseres ikke med kurset, og deltakerne ser den ikke før eieren publiserer den.");
  await expect(page.locator("#cascadePublishConfirmBtn")).toBeHidden();
  const tekst = await dialog.innerText();
  noter("5: den sperrede dialogen", { språkPåModulnavnet: språkI(tekst, KOLLEGA_MODUL), tekst: tekst.slice(0, 700) });
  await bilde(page, "5a-kaskade-sperret-1280");
  await page.locator("#cascadePublishCancelBtn").click();
  expect(poster).toEqual([]);
});

test("5b. klientens 422-vei i kaskaden: modulen går over til kollegaen mens dialogen står åpen; tjenerens nei gir den sperrede dialogen", async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(!KOLLEGA_EPOST, "STAGE_KOLLEGA_EPOST er ikke satt");
  const egen = await nyModul("modul blir kollegas", { publiser: false });
  tilstand5.egen2 = egen.moduleId;
  tilstand5.kurs2 = await nyttKurs("kurs D2 kaskade 422", [{ type: "MODULE", moduleId: egen.moduleId }], { publiser: false, policy: "RESTRICTED" });

  await forberedSide(page);
  const svar: Array<{ status: number; error?: string }> = [];
  page.on("response", async (res) => {
    if (res.request().method() === "POST" && res.url().endsWith(`/courses/${tilstand5.kurs2}/publish`)) svar.push({ status: res.status(), error: (await res.json().catch(() => ({})))?.error });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses`, { waitUntil: "domcontentloaded" });
  await trykk(page.locator(`#coursesTableBody tr[data-row-id="${tilstand5.kurs2}"]`), "publish");
  await expect(page.locator("#cascadePublishConfirmBtn")).toBeVisible({ timeout: 45_000 });
  await expect(page.locator(DIALOG)).toContainText(navn("modul blir kollegas"));
  // Mens dialogen står: modulen blir kollegaens.
  await giTilKollega("MODULE", egen.moduleId);
  await page.locator("#cascadePublishConfirmBtn").click();
  await expect(page.locator("#cascadePublishTitle")).toHaveText("Kan ikke publisere ennå", { timeout: 60_000 });
  const tekst = await page.locator(DIALOG).innerText();
  noter("5b: dialogen etter 422", { svar, språkPåModulnavnet: språkI(tekst, navn("modul blir kollegas")), tekst: tekst.slice(0, 600) });
  await bilde(page, "5b-kaskade-sperret-etter-422-1280");
  expect(svar).toEqual([{ status: 422, error: "course_publish_blocked_by_items" }]);
  await expect(page.locator(`${DIALOG} .cascade-publish-blocker`)).toContainText("eies av andre");
  expect((await detalj(tilstand5.kurs2)).publishedAt ?? null).toBeNull();
  await page.locator("#cascadePublishCancelBtn").click();
});

test("6. bare en kollegas seksjon er upublisert: kurset publiseres rett, seksjonen blir skjult, og deltakeren fullfører uten den", async () => {
  test.setTimeout(300_000);
  test.skip(!KOLLEGA_EPOST, "STAGE_KOLLEGA_EPOST er ikke satt");
  const egen = await nySeksjon("seksjon egen kurs E");
  const kollegas = await nySeksjon("seksjon kollegas kurs E", { publiser: false });
  const kurs = await nyttKurs("kurs E kollegas seksjon", [{ type: "SECTION", sectionId: egen }, { type: "SECTION", sectionId: kollegas }], { publiser: false });
  await giTilKollega("SECTION", kollegas);

  const forhånd = await api("GET", `${kurssti(kurs)}/publish-preview`);
  noter("6: forhåndsvisningen", { allPublished: forhånd.json.allPublished, publishable: forhånd.json.publishable, items: forhånd.json.unpublishedItems });
  expect(forhånd.json).toMatchObject({ allPublished: true, publishable: true });
  expect(forhånd.json.unpublishedItems).toEqual([expect.objectContaining({ id: kollegas, staysHidden: true })]);
  const pub = await api("POST", `${kurssti(kurs)}/publish`, { publishItems: true });
  noter("6: publisert", { status: pub.status, publishedItems: pub.json.publishedItems });
  expect(pub.status, vis(pub)).toBe(200);
  const seksjonen = (await api("GET", seksjonssti(kollegas))).json.section;
  expect(seksjonen, "kollegaens seksjon skal ikke publiseres med kurset").toHaveProperty("activeVersionId", null);

  const sett = await deltaker("GET", `/api/courses/${kurs}`);
  expect(sett.status, vis(sett)).toBe(200);
  const seksjoner = (sett.json.course.items as Array<{ sectionId?: string | null }>).map((i) => i.sectionId);
  noter("6: deltakeren ser", { egen: seksjoner.includes(egen), kollegas: seksjoner.includes(kollegas), antall: seksjoner.length });
  expect(seksjoner).toContain(egen);
  expect(seksjoner, "kollegaens upubliserte seksjon skal være skjult").not.toContain(kollegas);
  await lesSeksjon(kurs, egen);
  const bevis = await kursbevis(kurs);
  noter("6: kursbevis", bevis);
  expect(bevis.map((b) => b.current)).toEqual([true]);
});

test("7. en gammel fane som kaller publish-pending eller publish-pending-versioned, får 409 client_outdated", async () => {
  test.setTimeout(120_000);
  test.skip(!tilstand3.kurs, "punkt 3 laget ikke kurset");
  const før = await versjonAv(tilstand3.kurs);
  for (const rute of ["publish-pending", "publish-pending-versioned"]) {
    const svar = await api("POST", `${kurssti(tilstand3.kurs)}/${rute}`, { versionIds: [] });
    noter(`7: ${rute}`, { status: svar.status, error: svar.json.error });
    expect([svar.status, svar.json.error]).toEqual([409, "client_outdated"]);
  }
  expect(await versjonAv(tilstand3.kurs)).toBe(før);
});

test("8. kurs med kursbevis og svaret hoved: kurset går til x+1.0, og en ny egen modul i settet blir 1.0", async ({ page }) => {
  test.setTimeout(420_000);
  const seksjon = await nySeksjon("seksjon kurs F");
  const kurs = await nyttKurs("kurs F kursbevis", [{ type: "SECTION", sectionId: seksjon }]);
  await lesSeksjon(kurs, seksjon);
  const bevisFør = await kursbevis(kurs);
  expect(bevisFør.map((b) => [b.versionMajor, b.current])).toEqual([[1, true]]);
  const før = await detalj(kurs);
  noter("8: før", { versjon: `${før.versionMajor}.${før.versionMinor}`, certificateHolders: før.certificateHolders, majorEmailRecipients: før.majorEmailRecipients });
  expect(før.certificateHolders).toBe(1);

  const ny = await nyModul("modul ny i kurs F", { publiser: false });
  const lagret = await api("PUT", `${kurssti(kurs)}/draft`, {
    loaded: { expectedRevision: før.contentRevision },
    items: [{ type: "SECTION", sectionId: seksjon }, { type: "MODULE", moduleId: ny.moduleId }],
  });
  expect(lagret.status, vis(lagret)).toBe(200);

  await forberedSide(page);
  const sendt: unknown[] = [];
  page.on("request", (req) => { if (req.method() === "POST" && req.url().endsWith(`/courses/${kurs}/draft/publish`)) sendt.push(req.postDataJSON()); });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin-content/courses/${kurs}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(`#moduleList [data-ref-id="${ny.moduleId}"] [data-item-note="publishesWithCourse"]`)).toBeVisible({ timeout: 60_000 });
  await page.locator('.form-page-actions [data-action="publish-draft"]').click();
  const dialog = page.locator("#courseVersionDialog");
  await expect(dialog).toBeVisible({ timeout: 45_000 });
  await expect(page.locator("#courseVersionTitle")).toHaveText("Hva slags endring er dette?");
  await dialog.locator('input[name="courseVersionChoice"][value="major"]').check();
  await expect(page.locator("#courseVersionSaveBtn")).toContainText(`${før.versionMajor + 1}.0`);
  noter("8: versjonsspørsmålet", (await dialog.innerText()).slice(0, 700));
  await bilde(page, "8a-versjonsdialog-hoved-1280");
  await page.setViewportSize({ width: 390, height: 844 });
  const mål = await innenfor(page, dialog, 390);
  noter("8: versjonsdialogen på 390 px", mål);
  await bilde(page, "8b-versjonsdialog-hoved-390");
  expect(mål.innenfor).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator("#courseVersionSaveBtn").click();
  await expect(page.locator(".toast__message", { hasText: "Endringene er publisert." }).first()).toBeVisible({ timeout: 60_000 });
  noter("8: sendt", sendt);
  expect(sendt).toEqual([expect.objectContaining({ versionIds: [ny.v1], version: "major" })]);

  const etter = await detalj(kurs);
  const rad = await bibliotekrad(ny.moduleId);
  noter("8: etter", { kurs: `${etter.versionMajor}.${etter.versionMinor}`, modul: `${rad?.activeVersionMajor}.${rad?.activeVersionMinor}`, certificateHolders: etter.certificateHolders });
  expect(`${etter.versionMajor}.${etter.versionMinor}`).toBe(`${før.versionMajor + 1}.0`);
  expect(rad?.activeVersionId).toBe(ny.v1);
  expect([rad?.activeVersionMajor, rad?.activeVersionMinor]).toEqual([1, 0]);
  const bevisEtter = await kursbevis(kurs);
  noter("8: kursbevis etter", bevisEtter);
  expect(bevisEtter.map((b) => [b.versionMajor, b.current])).toEqual([[1, false]]);
});

test("9. de sperrede dialogene på nb, nn og en-GB, på 390 og 360 px: ingenting flyter ut vannrett", async ({ browser }) => {
  test.setTimeout(600_000);
  test.skip(!tilstand3.uferdig, "punkt 3 laget ikke kurset med den uferdige modulen");
  // Kurs C har nå den nye modulen publisert; den uferdige legges inn igjen i et utkast, så «Publiser» er sperret før trykket.
  const utkast = await api("GET", `${kurssti(tilstand3.kurs)}/draft`);
  if (utkast.status !== 200) {
    const c = await detalj(tilstand3.kurs);
    const elementer = ((await api("GET", `${kurssti(tilstand3.kurs)}/items`)).json.items as Array<any>).map((i) => (i.type === "MODULE" ? { type: "MODULE", moduleId: i.moduleId } : { type: "SECTION", sectionId: i.sectionId }));
    const lagret = await api("PUT", `${kurssti(tilstand3.kurs)}/draft`, { loaded: { expectedRevision: c.contentRevision }, items: [...elementer, { type: "MODULE", moduleId: tilstand3.uferdig }] });
    expect(lagret.status, vis(lagret)).toBe(200);
  }
  const mål: Array<Record<string, unknown>> = [];
  const flater: Array<{ navn: string; åpne: (page: Page) => Promise<void> }> = [
    {
      navn: "kursbygger-uferdig",
      åpne: async (page) => {
        await page.goto(`${BASE}/admin-content/courses/${tilstand3.kurs}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator(`#moduleList [data-ref-id="${tilstand3.uferdig}"] [data-item-problem="notReady"]`)).toBeVisible({ timeout: 60_000 });
        await page.locator('.form-page-actions [data-action="publish-draft"]').click();
      },
    },
  ];
  if (tilstand5.kurs) {
    flater.push({
      navn: "kaskade-kollegas",
      åpne: async (page) => {
        await page.goto(`${BASE}/admin-content/courses`, { waitUntil: "domcontentloaded" });
        await trykk(page.locator(`#coursesTableBody tr[data-row-id="${tilstand5.kurs}"]`), "publish");
      },
    });
  }
  for (const flate of flater) {
    for (const locale of ["nb", "nn", "en-GB"]) {
      const page = await nySide(browser, locale, 390);
      try {
        await flate.åpne(page);
        await expect(page.locator("#cascadePublishTitle")).toHaveText(SPERRET_TITTEL[locale], { timeout: 60_000 });
        const tekst = await page.locator(DIALOG).innerText();
        for (const bredde of [390, 360]) {
          await page.setViewportSize({ width: bredde, height: 844 });
          const dialog = await innenfor(page, page.locator(DIALOG), bredde);
          const lukk = await innenfor(page, page.locator("#cascadePublishCancelBtn"), bredde);
          mål.push({ flate: flate.navn, locale, bredde, dialog, lukk, språkPåModulnavnet: språkI(tekst, flate.navn === "kaskade-kollegas" ? KOLLEGA_MODUL : UFERDIG_NAVN) });
          await bilde(page, `9-${flate.navn}-${locale}-${bredde}`);
        }
        if (locale !== "nb") noter(`9: ${flate.navn} ${locale}`, tekst.slice(0, 600));
      } finally {
        await page.context().close();
      }
    }
  }
  noter("9: mål", mål);
  for (const m of mål) {
    expect((m.dialog as { innenfor: boolean }).innenfor, `${m.flate} ${m.locale} ${m.bredde}: dialogen går utenfor`).toBe(true);
    expect((m.lukk as { innenfor: boolean }).innenfor, `${m.flate} ${m.locale} ${m.bredde}: Lukk går utenfor`).toBe(true);
    expect((m.dialog as { overløp: number }).overløp, `${m.flate} ${m.locale} ${m.bredde}: vannrett overløp`).toBeLessThanOrEqual(0);
  }
  expect(nettleserSpørsmål).toEqual([]);
});
