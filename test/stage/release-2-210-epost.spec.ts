import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// #1204 mot UTRULLET stage: en ny hovedversjon av en modul gir merket hos kursene som ligger bak, og ingen e-post til kurseierne.
//
// ÉN modul får hovedversjon 2, og den treffer to kurs med en medeier. Det er oppsettet som fra 2.210.0 til #1204 ga medeieren to
// e-poster. Modulsidas forhåndsvisning skal ikke lenger si hvor mange som får beskjed (`coursesNotified`), og kurslista skal ha
// merket «Ny hovedversjon» på begge kursene. Testen rydder etter seg med en gang.
//
// Medeieren er brukeren i STAGE_KOLLEGA_EPOST (en eksisterende stage-bruker; adressen står ikke her, repoet er offentlig). Uten den
// hoppes kjøringen over.
//
// For hånd (kan ikke leses herfra): at medeieren ikke får noen e-post, og at workerens helsesvar ikke har `moduleMajorNoticeMonitor`.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const KOLLEGA_EPOST = (process.env.STAGE_KOLLEGA_EPOST ?? "").trim();

test.skip(!auth, `hopper over: ${reason}`);
test.skip(!KOLLEGA_EPOST, "STAGE_KOLLEGA_EPOST er ikke satt: kursene trenger en medeier, som den gamle e-posten gikk til");
// Ingen nytt forsøk: i seriell modus kjører et nytt forsøk hele fila på nytt, med nye testdata.
test.describe.configure({ mode: "serial", retries: 0 });

const noter = (hva: string, verdi: unknown) => {
  const mappe = path.resolve(process.cwd(), ".tmp-stage-logs", "stage-2210");
  fs.mkdirSync(mappe, { recursive: true });
  fs.appendFileSync(path.join(mappe, "funn-epost.jsonl"), `${JSON.stringify({ tid: new Date().toISOString(), hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
};

type Svar = { status: number; json: any; tekst: string };
async function kall(rolle: "fagansvarlig" | "admin", metode: string, sti: string, body?: unknown): Promise<Svar> {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: {
      authorization: `Bearer ${auth!.accessToken}`,
      "x-locale": "nb",
      ...(rolle === "admin" ? { "x-stage-test-role": "ADMINISTRATOR" } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst };
}
const api = (metode: string, sti: string, body?: unknown) => kall("fagansvarlig", metode, sti, body);
const admin = (metode: string, sti: string, body?: unknown) => kall("admin", metode, sti, body);
const vis = (svar: Svar) => `${svar.status} ${svar.tekst.slice(0, 400)}`;

const stempel = Date.now();
const L = (nb: string) => ({ "en-GB": `${nb} EN`, nb, nn: `${nb} NN` });
const sett = (spørsmål: string) => ({
  title: L("Sett"),
  questions: [{ stem: L(spørsmål), options: [L("Riktig"), L("Galt")], correctAnswer: L("Riktig"), rationale: L("Fordi.") }],
});

const opprettet = { modul: "", kurs: [] as string[] };

async function nyVersjon(moduleId: string, spørsmål: string): Promise<string> {
  const s = await api("POST", `/api/admin/content/modules/${moduleId}/mcq-set-versions`, sett(spørsmål));
  expect(s.status, vis(s)).toBe(201);
  const v = await api("POST", `/api/admin/content/modules/${moduleId}/module-versions`, {
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: s.json.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(v.status, vis(v)).toBe(201);
  return v.json.moduleVersion.id as string;
}

test.afterAll(async () => {
  test.setTimeout(300_000);
  const mislyktes: string[] = [];
  for (const id of opprettet.kurs) {
    await admin("POST", `/api/admin/content/courses/${id}/unpublish`);
    await arkiverKurs(admin, id);
    const s = await admin("DELETE", `/api/admin/content/courses/${id}`);
    noter(`rydding kurs ${id.slice(-6)}`, s.status);
    if (s.status >= 300 && s.status !== 404) mislyktes.push(`kurs ${id.slice(-6)} ${s.status}`);
  }
  if (opprettet.modul) {
    await admin("POST", `/api/admin/content/modules/${opprettet.modul}/archive`, {});
    const s = await admin("DELETE", `/api/admin/content/modules/${opprettet.modul}`);
    noter("rydding modul", s.status);
    if (s.status >= 300 && s.status !== 404) mislyktes.push(`modul ${s.status}`);
  }
  expect(mislyktes, "ryddingen feilet; rydd for hånd").toEqual([]);
});

test("versjonen er minst 2.227.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.227.0"));
});

test("én modul får hovedversjon 2 og treffer to kurs med en medeier: ingen får beskjed, og begge kursene får merket", async () => {
  test.setTimeout(300_000);
  const søk = await api("GET", `/api/admin/content/users/search?q=${encodeURIComponent(KOLLEGA_EPOST)}`);
  const kollegaId = (søk.json.users as Array<{ id: string; email: string }>).find((u) => u.email?.toLowerCase() === KOLLEGA_EPOST.toLowerCase())?.id;
  expect(kollegaId, "STAGE_KOLLEGA_EPOST finnes ikke som bruker på stage").toBeTruthy();

  const m = await api("POST", "/api/admin/content/modules", { title: L(`Stage-test #1204 modul ${stempel}`), certificationLevel: "basic" });
  expect(m.status, vis(m)).toBe(201);
  opprettet.modul = m.json.module.id;
  const v1 = await nyVersjon(opprettet.modul, "Spørsmål i versjon 1");
  expect((await api("POST", `/api/admin/content/modules/${opprettet.modul}/module-versions/${v1}/publish`, {})).status).toBe(200);
  for (const hva of ["kurs 1", "kurs 2"]) {
    const k = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "RESTRICTED", title: L(`Stage-test #1204 ${hva} ${stempel}`), certificationLevel: "basic" });
    expect(k.status, vis(k)).toBe(201);
    const id = k.json.course.id as string;
    opprettet.kurs.push(id);
    expect((await api("PUT", `/api/admin/content/courses/${id}/items`, { items: [{ type: "MODULE", moduleId: opprettet.modul }] })).status).toBe(204);
    const pub = await api("POST", `/api/admin/content/courses/${id}/publish`, {});
    expect(pub.status, vis(pub)).toBe(200);
    const eier = await api("POST", `/api/admin/content-owners/COURSE/${id}`, { userId: kollegaId });
    expect(eier.status, vis(eier)).toBe(201);
  }

  const v2 = await nyVersjon(opprettet.modul, "Spørsmål i versjon 2");
  const forhånd = await api("GET", `/api/admin/content/modules/${opprettet.modul}/module-versions/${v2}/publish-preview-versioned`);
  noter("forhåndsvisning", { status: forhånd.status, coursesWithModule: forhånd.json.coursesWithModule, coursesOnLine: forhånd.json.coursesOnLine });
  expect(forhånd.status, vis(forhånd)).toBe(200);
  expect(forhånd.json).toMatchObject({ coursesWithModule: 2, coursesOnLine: 2 });
  expect(forhånd.json).not.toHaveProperty("coursesNotified");
  const hoved = await api("POST", `/api/admin/content/modules/${opprettet.modul}/module-versions/${v2}/publish-versioned`, { moduleVersion: "major" });
  expect(hoved.status, vis(hoved)).toBe(200);
  noter("publisert som hovedversjon", { kurs: opprettet.kurs });

  const liste = (await api("GET", "/api/admin/content/courses")).json.courses as Array<{ id: string; newerModuleMajors?: number }>;
  const merker = opprettet.kurs.map((id) => liste.find((c) => c.id === id)?.newerModuleMajors);
  noter("merket i kurslista", merker);
  expect(merker).toEqual([1, 1]);
});
