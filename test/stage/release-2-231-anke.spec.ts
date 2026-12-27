import { expect, test } from "@playwright/test";
import { vent } from "./pace.js";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";

// 2.231.0 mot UTRULLET stage:
//
//   A. #1212: stryk, anke og et nytt forsøk. Den gamle innleveringen settes til SUPERSEDED, og er ikke lenger «under vurdering».
//   B. Kontroll: en anke som blir avgjort, gir fortsatt COMPLETED og et nytt vedtak.
//
// At en avgjort anke lukker en manuell vurdering (#1218), krever en KI-vurdering som ender i køen, og måles i
// `test/m2-appeal-last-word-1212-1218.test.ts`.
//
// Testen lager en modul med «Stage-test 2.231.0» i navnet. Modulen får innleveringer og kan derfor ikke slettes; den arkiveres.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial", retries: 0 });

async function api(metode: string, sti: string, kropp?: unknown) {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: {
      authorization: `Bearer ${auth!.accessToken}`,
      "x-stage-test-role": "ADMINISTRATOR",
      "x-locale": "nb",
      ...(kropp === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(kropp === undefined ? {} : { body: JSON.stringify(kropp) }),
    signal: AbortSignal.timeout(60_000),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* tomt svar */ }
  return { status: svar.status, json, vis: `${svar.status} ${tekst.slice(0, 300)}` };
}

const L = (nb: string) => ({ "en-GB": `${nb} EN`, nb, nn: `${nb} NN` });
const ADMIN = "/api/admin/content/modules";
let modulId = "";
let versjonId = "";

async function stryk(): Promise<string> {
  const ny = await api("POST", "/api/submissions", { moduleId: modulId, moduleVersionId: versjonId, deliveryType: "text", responseJson: {} });
  expect(ny.status, ny.vis).toBe(201);
  const id = ny.json.submission.id as string;
  const start = await api("GET", `/api/modules/${modulId}/mcq/start?submissionId=${id}&locale=nb`);
  expect(start.status, start.vis).toBe(200);
  const responses = start.json.questions.map((q: { id: string }) => ({ questionId: q.id, selectedAnswer: "Galt" }));
  const levert = await api("POST", `/api/modules/${modulId}/mcq/submit`, { submissionId: id, attemptId: start.json.attemptId, responses });
  expect(levert.status, levert.vis).toBe(200);
  return id;
}

async function innlevering(id: string) {
  const svar = await api("GET", `/api/submissions/${id}`);
  expect(svar.status, svar.vis).toBe(200);
  return svar.json.submission as { submissionStatus: string; decisions: Array<{ passFailTotal: boolean }> };
}

async function anke(id: string): Promise<string> {
  const svar = await api("POST", `/api/submissions/${id}/appeals`, { appealReason: "Stage-test: jeg ber om en ny vurdering." });
  expect(svar.status, svar.vis).toBe(201);
  expect((await innlevering(id)).submissionStatus).toBe("UNDER_REVIEW");
  return svar.json.appeal.id as string;
}

test.afterAll(async () => {
  if (!auth || !modulId) return;
  const slettet = await api("DELETE", `${ADMIN}/${modulId}`);
  if (slettet.status < 400) return;
  const arkivert = await api("POST", `${ADMIN}/${modulId}/archive`, {});
  expect(arkivert.status, arkivert.vis).toBeLessThan(400);
});

test("versjonen er minst 2.231.0", async () => {
  await forventMinstVersjon(BASE, "2.231.0");
});

test("A: et nytt forsøk mens anken venter, avslutter den gamle innleveringen", async () => {
  test.setTimeout(120_000);
  const modul = await api("POST", ADMIN, { title: L(`Stage-test 2.231.0 ${Date.now()}`), certificationLevel: "foundation" });
  expect(modul.status, modul.vis).toBe(201);
  modulId = modul.json.module.id;
  const sett = await api("POST", `${ADMIN}/${modulId}/mcq-set-versions`, {
    title: L("Sett"),
    questions: [{ stem: L("Hva er riktig?"), options: [L("Riktig"), L("Galt")], correctAnswer: L("Riktig"), rationale: L("Fordi.") }],
  });
  expect(sett.status, sett.vis).toBe(201);
  const versjon = await api("POST", `${ADMIN}/${modulId}/module-versions`, {
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: sett.json.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 60 } },
  });
  expect(versjon.status, versjon.vis).toBe(201);
  versjonId = versjon.json.moduleVersion.id;
  const publisert = await api("POST", `${ADMIN}/${modulId}/module-versions/${versjonId}/publish`, {});
  expect(publisert.status, publisert.vis).toBeLessThan(300);

  const gammel = await stryk();
  const ankeId = await anke(gammel);
  const nyttForsøk = await stryk();

  expect((await innlevering(gammel)).submissionStatus).toBe("SUPERSEDED");
  expect((await innlevering(nyttForsøk)).submissionStatus).toBe("COMPLETED");
  const sak = await api("GET", "/api/appeals?status=OPEN,IN_REVIEW&limit=200");
  expect(sak.status, sak.vis).toBe(200);
  expect(sak.json.appeals.map((a: { id: string }) => a.id)).not.toContain(ankeId);
});

test("B: en anke som blir avgjort, gir COMPLETED og et nytt vedtak", async () => {
  test.setTimeout(120_000);
  const id = await stryk();
  const ankeId = await anke(id);
  const tatt = await api("POST", `/api/appeals/${ankeId}/claim`, {});
  expect(tatt.status, tatt.vis).toBe(200);
  const avgjort = await api("POST", `/api/appeals/${ankeId}/resolve`, { passFailTotal: true, decisionReason: "Stage-test: anken får medhold." });
  expect(avgjort.status, avgjort.vis).toBe(200);
  const etter = await innlevering(id);
  expect(etter.submissionStatus).toBe("COMPLETED");
  const resultat = await api("GET", `/api/submissions/${id}/result`);
  expect(resultat.json.decision?.passFailTotal, resultat.vis).toBe(true);
});
