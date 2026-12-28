import { expect, test, type Route } from "@playwright/test";
import { vent } from "./pace.js";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";

// 2.232.0 mot UTRULLET stage, gjennom den ekte siden (#1220): to anker i køen, et søk som skjuler den valgte, og en avgjørelse. Saken på
// skjermen skal være saken som blir avgjort, og den andre anken skal stå urørt.
//
// Avviste påminnelser og de samtidige tilfellene kan ikke lages på stage. De måles i `test/unit/course-reminder-monitor.test.ts`,
// `test/m2-course-reminders.test.ts` og `test/m2-appeal-last-word-1212-1218.test.ts`.
//
// Testen lager to moduler med «Stage-test 2.232.0» i navnet. De får innleveringer og arkiveres etterpå. Begge ankene avgjøres.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial", retries: 0 });

const HODER = () => ({ authorization: `Bearer ${auth!.accessToken}`, "x-stage-test-role": "ADMINISTRATOR" });

async function api(metode: string, sti: string, kropp?: unknown) {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { ...HODER(), "x-locale": "nb", ...(kropp === undefined ? {} : { "content-type": "application/json" }) },
    ...(kropp === undefined ? {} : { body: JSON.stringify(kropp) }),
    signal: AbortSignal.timeout(60_000),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* tomt svar */ }
  return { status: svar.status, json, vis: `${svar.status} ${tekst.slice(0, 300)}` };
}

const L = (nb: string) => ({ "en-GB": nb, nb, nn: nb });
const ADMIN = "/api/admin/content/modules";
const STEMPEL = Date.now();
type Sak = { modulId: string; navn: string; ankeId: string };
const saker: Sak[] = [];

async function lagAnke(navn: string): Promise<void> {
  const modul = await api("POST", ADMIN, { title: L(navn), certificationLevel: "foundation" });
  expect(modul.status, modul.vis).toBe(201);
  const sak: Sak = { modulId: modul.json.module.id, navn, ankeId: "" };
  saker.push(sak);
  const sett = await api("POST", `${ADMIN}/${sak.modulId}/mcq-set-versions`, {
    title: L("Sett"),
    questions: [{ stem: L("Hva er riktig?"), options: [L("Riktig"), L("Galt")], correctAnswer: L("Riktig"), rationale: L("Fordi.") }],
  });
  expect(sett.status, sett.vis).toBe(201);
  const versjon = await api("POST", `${ADMIN}/${sak.modulId}/module-versions`, {
    assessmentMode: "MCQ_ONLY", mcqSetVersionId: sett.json.mcqSetVersion.id, assessmentPolicy: { passRules: { mcqMinPercent: 60 } },
  });
  expect(versjon.status, versjon.vis).toBe(201);
  const versjonId = versjon.json.moduleVersion.id as string;
  const publisert = await api("POST", `${ADMIN}/${sak.modulId}/module-versions/${versjonId}/publish`, {});
  expect(publisert.status, publisert.vis).toBeLessThan(300);

  const ny = await api("POST", "/api/submissions", { moduleId: sak.modulId, moduleVersionId: versjonId, deliveryType: "text", responseJson: {} });
  expect(ny.status, ny.vis).toBe(201);
  const innlevering = ny.json.submission.id as string;
  const start = await api("GET", `/api/modules/${sak.modulId}/mcq/start?submissionId=${innlevering}&locale=nb`);
  expect(start.status, start.vis).toBe(200);
  const responses = start.json.questions.map((q: { id: string }) => ({ questionId: q.id, selectedAnswer: "Galt" }));
  const levert = await api("POST", `/api/modules/${sak.modulId}/mcq/submit`, { submissionId: innlevering, attemptId: start.json.attemptId, responses });
  expect(levert.status, levert.vis).toBe(200);
  const anke = await api("POST", `/api/submissions/${innlevering}/appeals`, { appealReason: `Stage-test: anke for ${navn}.` });
  expect(anke.status, anke.vis).toBe(201);
  sak.ankeId = anke.json.appeal.id;
}

const statusFor = async (sak: Sak) => {
  const svar = await api("GET", `/api/appeals/${sak.ankeId}`);
  expect(svar.status, svar.vis).toBe(200);
  return (svar.json.appeal ?? svar.json).appealStatus as string;
};

test.afterAll(async () => {
  if (!auth) return;
  for (const sak of saker) {
    if (sak.ankeId && (await statusFor(sak)) !== "RESOLVED") {
      await api("POST", `/api/appeals/${sak.ankeId}/resolve`, { passFailTotal: false, decisionReason: "Stage-test: ryddes." });
    }
    const arkivert = await api("POST", `${ADMIN}/${sak.modulId}/archive`, {});
    expect(arkivert.status, arkivert.vis).toBeLessThan(400);
  }
});

test("versjonen er minst 2.232.0", async () => {
  await forventMinstVersjon(BASE, "2.232.0");
});

test("et søk som skjuler den valgte anken: den nye hentes og vises, og det er den som blir avgjort", async ({ page }) => {
  test.setTimeout(180_000);
  await lagAnke(`Stage-test 2.232.0 A ${STEMPEL}`);
  await lagAnke(`Stage-test 2.232.0 B ${STEMPEL}`);
  const [a, b] = saker;

  await page.route("**/api/**", async (r: Route) => {
    await vent();
    await r.continue({ headers: { ...r.request().headers(), ...HODER() } });
  });
  const config = await (await fetch(`${BASE}/participant/config`)).json();
  await page.route("**/participant/config", (r: Route) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      ...config, authMode: "mock",
      identityDefaults: { ...config.identityDefaults, reviewer: { userId: "stage", email: "stage@x.no", name: "Stage", roles: ["ADMINISTRATOR"] } },
    }) }));
  await page.addInitScript(() => { try { localStorage.setItem("participant.locale", "nb"); } catch { /* standardspråk */ } });
  await page.goto(`${BASE}/review`);
  await page.locator("#reviewTabAppeal").click();

  const rader = page.locator("#appealQueueBody tr");
  await rader.filter({ hasText: a.navn }).click();
  const besvarelse = page.locator("#appealSubmissionView");
  await expect(besvarelse).toContainText(a.navn, { timeout: 30_000 });

  await page.locator("#appealQueueSearch").fill(b.navn);
  await expect(rader).toHaveCount(1);
  await expect(besvarelse).toContainText(b.navn, { timeout: 30_000 });
  await expect(page.locator("#appealDetailsSection")).not.toContainText(a.navn);

  await page.locator("#appealDetailsSection textarea").fill("Stage-test: anken er behandlet.");
  await page.locator("#handlerPassFailTotal").selectOption("false");
  await page.locator("#resolveAppeal").click();
  await expect.poll(() => statusFor(b), { timeout: 30_000 }).toBe("RESOLVED");
  expect(await statusFor(a)).toBe("OPEN");
});
