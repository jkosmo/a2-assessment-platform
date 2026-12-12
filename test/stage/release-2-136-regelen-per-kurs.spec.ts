import { expect, test } from "@playwright/test";
import { readAuth, stageBaseUrl } from "./stageAuth.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.136.0 mot UTRULLET stage MED BRYTEREN PÅ: regelen om beståtte per kurs, på ekte database og worker. Én modul i to kurs.
// 2.211.0 (#1140 3d): skrevet om. Svar per kurs på modulsida finnes ikke etter vendingen (2.207.0): en hovedversjon av modulen endrer
// ingen kurs. At kurs A tar den i bruk og krever nytt forsøk mens B ikke gjør det, måles i release-2-210-kursversjoner.spec.ts (punkt 1).
//   - hovedversjon av modulen: begge kursene beholder beståtten;
//   - en gammel avkrysning gir 409, og ingenting endres.
// Hopper over hvis bryteren er av. Det testen skriver på stage: en modul, to kurs («Stage-test regel …») og kursbevis for testkontoen. Kursene og
// modulen arkiveres etterpå. E-posten om hovedversjon er på på stage, så testkontoens adresse kan få en.
// ⚠️ Tokenet skal ALDRI logges.

const { auth, reason } = readAuth();
const BASE = stageBaseUrl(auth);

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

async function api(metode: string, sti: string, body?: unknown): Promise<{ status: number; json: any; tekst: string }> {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { authorization: `Bearer ${auth!.accessToken}`, "x-locale": "nb", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst };
}

const L = (nb: string) => ({ "en-GB": nb, nb, nn: nb });
const stempel = Date.now();
const t: { moduleId?: string; a?: string; b?: string; v1?: string; v2?: string } = {};
let bryterenPå = false;

async function nyVersjon(navn: string) {
  const sett = await api("POST", `/api/admin/content/modules/${t.moduleId}/mcq-set-versions`, {
    title: L("Sett"),
    questions: [{ stem: L(`Hva er riktig i ${navn}?`), options: [L("Riktig"), L("Galt")], correctAnswer: L("Riktig"), rationale: L("Fordi.") }],
  });
  expect(sett.status, sett.tekst.slice(0, 300)).toBe(201);
  const versjon = await api("POST", `/api/admin/content/modules/${t.moduleId}/module-versions`, {
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: sett.json.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { shuffleQuestions: false } },
  });
  expect(versjon.status, versjon.tekst.slice(0, 300)).toBe(201);
  return versjon.json.moduleVersion.id as string;
}

async function nyttKurs(navn: string) {
  const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: L(`Stage-test regel ${navn} ${stempel}`), certificationLevel: "basic" });
  expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
  const id = kurs.json.course.id as string;
  expect((await api("PUT", `/api/admin/content/courses/${id}/items`, { items: [{ type: "MODULE", moduleId: t.moduleId }] })).status).toBe(204);
  expect((await api("POST", `/api/admin/content/courses/${id}/publish`)).status).toBe(200);
  return id;
}

async function taModulen() {
  const vist = await api("GET", `/api/modules/${t.moduleId}`);
  const levert = await api("POST", "/api/submissions", { moduleId: t.moduleId, moduleVersionId: vist.json.module.activeVersion.id, deliveryType: "text", responseJson: {} });
  expect(levert.status, levert.tekst.slice(0, 300)).toBe(201);
  const submissionId = levert.json.submission.id as string;
  const start = await api("GET", `/api/modules/${t.moduleId}/mcq/start?submissionId=${submissionId}&locale=nb`);
  expect(start.status, start.tekst.slice(0, 300)).toBe(200);
  const spm = start.json.questions as Array<{ id: string; options: string[] }>;
  const svar = await api("POST", `/api/modules/${t.moduleId}/mcq/submit`, {
    submissionId,
    attemptId: start.json.attemptId,
    responses: spm.map((q) => ({ questionId: q.id, selectedAnswer: q.options.find((o) => o === "Riktig") ?? q.options[0] })),
  });
  expect(svar.status, svar.tekst.slice(0, 300)).toBeLessThan(300);
  return submissionId;
}

async function modulen(courseId: string) {
  const detalj = await api("GET", `/api/courses/${courseId}`);
  expect(detalj.status, detalj.tekst.slice(0, 300)).toBe(200);
  return (detalj.json.course.items as Array<{ moduleId?: string; moduleStatus?: string; retakeRequired?: boolean }>).find((item) => item.moduleId === t.moduleId);
}

async function ventPåStatus(courseId: string, status: string) {
  for (let forsøk = 0; forsøk < 40; forsøk += 1) {
    if ((await modulen(courseId))?.moduleStatus === status) return;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  expect((await modulen(courseId))?.moduleStatus).toBe(status);
}

const bevis = async (courseId: string) =>
  ((await api("GET", "/api/courses/completions")).json.completions as Array<{ courseId: string; versionMajor: number }>).filter((c) => c.courseId === courseId);

test.afterAll(async () => {
  for (const id of [t.a, t.b]) {
    if (!id) continue;
    await api("POST", `/api/admin/content/courses/${id}/unpublish`);
    await arkiverKurs(api, id);
  }
  if (t.moduleId) await api("POST", `/api/admin/content/modules/${t.moduleId}/archive`);
});

test("bestått i to kurs, så hovedversjon av modulen: ingen kurs endres, og begge beholder beståtten", async () => {
  test.setTimeout(240_000);
  const modul = await api("POST", "/api/admin/content/modules", { title: L(`Stage-test regel modul ${stempel}`), certificationLevel: "basic" });
  expect(modul.status, modul.tekst.slice(0, 300)).toBe(201);
  t.moduleId = modul.json.module.id;
  t.v1 = await nyVersjon("første");
  const første = await api("POST", `/api/admin/content/modules/${t.moduleId}/module-versions/${t.v1}/publish-versioned`, { moduleVersion: "minor" });
  test.skip(første.status === 409 && første.json.error === "module_versioning_not_active", "bryteren er av");
  expect(første.status, første.tekst.slice(0, 300)).toBe(200);
  t.a = await nyttKurs("A");
  t.b = await nyttKurs("B");

  await taModulen();
  await ventPåStatus(t.a, "PASSED");
  await ventPåStatus(t.b, "PASSED");
  expect(await bevis(t.a)).toHaveLength(1);
  expect(await bevis(t.b)).toHaveLength(1);

  t.v2 = await nyVersjon("andre");
  const forhånd = await api("GET", `/api/admin/content/modules/${t.moduleId}/module-versions/${t.v2}/publish-preview-versioned`);
  expect(forhånd.status, forhånd.tekst.slice(0, 300)).toBe(200);
  expect(forhånd.json.anyonePassed).toBe(true);
  expect(forhånd.json).toMatchObject({ coursesWithModule: 2 });

  const publisert = await api("POST", `/api/admin/content/modules/${t.moduleId}/module-versions/${t.v2}/publish-versioned`, { moduleVersion: "major" });
  expect(publisert.status, publisert.tekst.slice(0, 400)).toBe(200);
  expect(publisert.json.moduleVersion).toMatchObject({ versionMajor: 2, versionMinor: 0 });
  bryterenPå = true;

  expect(await modulen(t.a)).toMatchObject({ moduleStatus: "PASSED" });
  expect(await modulen(t.b)).toMatchObject({ moduleStatus: "PASSED" });
});

test("den gamle avkrysningen gir 409, og ingenting endres", async () => {
  test.skip(!bryterenPå, "bryteren er av");
  test.setTimeout(60_000);
  const v3 = await nyVersjon("tredje");
  const gammel = await api("POST", `/api/admin/content/modules/${t.moduleId}/module-versions/${v3}/publish`, { supersedesEarlierPasses: true });
  expect(gammel.status, gammel.tekst.slice(0, 300)).toBe(409);
  expect(gammel.json.error).toBe("client_outdated");
  // Deltakeren får det kursene viser (v1, begge står på hovedversjon 1), aldri den tredje.
  expect((await api("GET", `/api/modules/${t.moduleId}`)).json.module.activeVersion.id).not.toBe(v3);
  expect(await modulen(t.a!)).toMatchObject({ moduleStatus: "PASSED" });
  expect(await modulen(t.b!)).toMatchObject({ moduleStatus: "PASSED" });
});

// 2.211.0 (#1140 3d): «består på nytt: A er ferdig, med kursbevis for versjon 2» er tatt ut. Kurs A krever ikke lenger nytt forsøk
// av en hovedversjon på modulsida; veien dit («Ta i bruk» og kursets «Publiser» som hoved) står i release-2-210-kursversjoner.spec.ts.
