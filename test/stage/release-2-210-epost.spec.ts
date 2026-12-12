import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.210.0 mot UTRULLET stage: e-posten til kursets eiere om en ny hovedversjon av en modul (`module_major_notice`, #1140 3c).
//
// To kjøringer, fordi jobben sender høyst én e-post per 20 minutter og ryddingen ikke må komme før den har sendt:
//   1. Uten flagg: ÉN modul får hovedversjon 2, og den treffer to kurs. Modulsidas forhåndsvisning skal si `coursesNotified: 2`, og
//      kurslista merket «Ny hovedversjon» på begge. Det som er laget, skrives til .tmp-stage-logs/epost-2210.json.
//   2. STAGE_2210_RYDD=1, NÅR E-POSTENE ER SETT (eller tidligst 45 minutter etter): arkiverer og sletter alt.
//      ⚠️ Rydder du før, sendes e-posten ikke (sjekken før sending hopper over et arkivert kurs). Ryddingen nekter yngre enn
//      45 minutter, med mindre STAGE_2210_RYDD_NÅ=1.
//
// Hvem får e-posten: kursets eiere UTENOM den som publiserte (`findModuleMajorNoticeTargets`). Testkontoen publiserer, så den får
// ingen selv om den eier kursene. Kursene får derfor en medeier: brukeren i STAGE_KOLLEGA_EPOST (en eksisterende stage-bruker;
// adressen står ikke her, repoet er offentlig). Den brukeren får to e-poster, én per kurs, med omtrent 20 minutters mellomrom (én
// per kurs og eier; kvoten er 10 i timen for hele abonnementet). Uten STAGE_KOLLEGA_EPOST hoppes kjøringen over.
//
// For hånd (kan ikke leses herfra): at e-postene kommer, emnefeltet, teksten på mottakerens språk, bildet, og at lenken går til
// kurset i kursbyggeren (/admin-content/courses/<id>).
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
const KOLLEGA_EPOST = (process.env.STAGE_KOLLEGA_EPOST ?? "").trim();
const RYDD = process.env.STAGE_2210_RYDD === "1";
const MINSTE_ALDER_FØR_RYDDING_MS = 45 * 60_000;
const LAGER = path.resolve(process.cwd(), ".tmp-stage-logs", "epost-2210.json");

test.skip(!auth, `hopper over: ${reason}`);
// Ingen nytt forsøk: det ville laget en hovedversjon til, og flere e-poster.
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

type Lager = { lagret: string; modul: string; kurs: string[] };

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

test.describe("oppsett (uten STAGE_2210_RYDD)", () => {
  test.skip(RYDD, "rydder denne gangen");
  test.skip(!KOLLEGA_EPOST, "STAGE_KOLLEGA_EPOST er ikke satt: testkontoen publiserer og får selv ingen e-post, så kursene trenger en medeier");

  test("versjonen er minst 2.210.0", async () => {
    noter("versjon", await forventMinstVersjon(BASE, "2.210.0"));
  });

  test("én modul får hovedversjon 2 og treffer to kurs med en medeier: coursesNotified er 2, og begge kursene får merket", async () => {
    test.setTimeout(300_000);
    expect(fs.existsSync(LAGER), `${LAGER} finnes: forrige kjøring er ikke ryddet (kjør med STAGE_2210_RYDD=1 først)`).toBe(false);
    const søk = await api("GET", `/api/admin/content/users/search?q=${encodeURIComponent(KOLLEGA_EPOST)}`);
    const kollegaId = (søk.json.users as Array<{ id: string; email: string }>).find((u) => u.email?.toLowerCase() === KOLLEGA_EPOST.toLowerCase())?.id;
    expect(kollegaId, "STAGE_KOLLEGA_EPOST finnes ikke som bruker på stage").toBeTruthy();

    const lager: Lager = { lagret: new Date().toISOString(), modul: "", kurs: [] };
    const skriv = () => { fs.mkdirSync(path.dirname(LAGER), { recursive: true }); fs.writeFileSync(LAGER, JSON.stringify(lager, null, 2), "utf8"); };
    const m = await api("POST", "/api/admin/content/modules", { title: L(`Stage-test 2.210.0 e-post modul ${stempel}`), certificationLevel: "basic" });
    expect(m.status, vis(m)).toBe(201);
    lager.modul = m.json.module.id;
    skriv();
    const v1 = await nyVersjon(lager.modul, "Spørsmål i versjon 1");
    expect((await api("POST", `/api/admin/content/modules/${lager.modul}/module-versions/${v1}/publish`, {})).status).toBe(200);
    for (const hva of ["kurs 1", "kurs 2"]) {
      const k = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "RESTRICTED", title: L(`Stage-test 2.210.0 e-post ${hva} ${stempel}`), certificationLevel: "basic" });
      expect(k.status, vis(k)).toBe(201);
      const id = k.json.course.id as string;
      lager.kurs.push(id);
      skriv();
      expect((await api("PUT", `/api/admin/content/courses/${id}/items`, { items: [{ type: "MODULE", moduleId: lager.modul }] })).status).toBe(204);
      const pub = await api("POST", `/api/admin/content/courses/${id}/publish`, {});
      expect(pub.status, vis(pub)).toBe(200);
      const eier = await api("POST", `/api/admin/content-owners/COURSE/${id}`, { userId: kollegaId });
      expect(eier.status, vis(eier)).toBe(201);
    }

    const v2 = await nyVersjon(lager.modul, "Spørsmål i versjon 2");
    const forhånd = await api("GET", `/api/admin/content/modules/${lager.modul}/module-versions/${v2}/publish-preview-versioned`);
    noter("e-post: forhåndsvisning", { status: forhånd.status, coursesWithModule: forhånd.json.coursesWithModule, coursesOnLine: forhånd.json.coursesOnLine, coursesNotified: forhånd.json.coursesNotified });
    expect(forhånd.status, vis(forhånd)).toBe(200);
    expect(forhånd.json).toMatchObject({ coursesWithModule: 2, coursesNotified: 2 });
    const hoved = await api("POST", `/api/admin/content/modules/${lager.modul}/module-versions/${v2}/publish-versioned`, { moduleVersion: "major" });
    expect(hoved.status, vis(hoved)).toBe(200);
    lager.lagret = new Date().toISOString();
    skriv();
    noter("e-post: publisert som hovedversjon", { tid: lager.lagret, kurs: lager.kurs });

    const liste = (await api("GET", "/api/admin/content/courses")).json.courses as Array<{ id: string; newerModuleMajors?: number }>;
    const merker = lager.kurs.map((id) => liste.find((c) => c.id === id)?.newerModuleMajors);
    noter("e-post: merket i kurslista", merker);
    expect(merker).toEqual([1, 1]);
    console.log(`Publisert ${lager.lagret}. Medeieren skal få to e-poster, omtrent 20 minutter fra hverandre. Rydd tidligst 45 minutter etter: STAGE_2210_RYDD=1.`);
  });
});

test.describe("rydding (STAGE_2210_RYDD=1)", () => {
  test.skip(!RYDD, "rydder bare med STAGE_2210_RYDD=1");

  test("arkiverer og sletter kursene og modulen", async () => {
    test.setTimeout(300_000);
    test.skip(!fs.existsSync(LAGER), "ingenting å rydde");
    const lager = JSON.parse(fs.readFileSync(LAGER, "utf8")) as Lager;
    const alder = Date.now() - Date.parse(lager.lagret);
    if (alder < MINSTE_ALDER_FØR_RYDDING_MS && process.env.STAGE_2210_RYDD_NÅ !== "1") {
      throw new Error(`publisert for ${Math.round(alder / 60_000)} min siden; vent til ${MINSTE_ALDER_FØR_RYDDING_MS / 60_000} min, ellers sendes ikke e-posten (eller sett STAGE_2210_RYDD_NÅ=1)`);
    }
    const mislyktes: string[] = [];
    for (const id of lager.kurs) {
      await admin("POST", `/api/admin/content/courses/${id}/unpublish`);
      await arkiverKurs(admin, id);
      const s = await admin("DELETE", `/api/admin/content/courses/${id}`);
      noter(`e-post: rydding kurs ${id.slice(-6)}`, s.status);
      if (s.status >= 300 && s.status !== 404) mislyktes.push(`kurs ${id.slice(-6)} ${s.status}`);
    }
    if (lager.modul) {
      await admin("POST", `/api/admin/content/modules/${lager.modul}/archive`, {});
      const s = await admin("DELETE", `/api/admin/content/modules/${lager.modul}`);
      noter("e-post: rydding modul", s.status);
      if (s.status >= 300 && s.status !== 404) mislyktes.push(`modul ${s.status}`);
    }
    expect(mislyktes, "ryddingen feilet; rydd for hånd").toEqual([]);
    fs.unlinkSync(LAGER);
  });
});
