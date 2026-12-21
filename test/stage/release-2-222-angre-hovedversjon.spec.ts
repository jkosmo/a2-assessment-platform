import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { readAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// 2.222.0 mot UTRULLET stage: #1201 — en hovedversjon av et kurs kan angres innen én time (doc/design/PLAN_1201.md).
//   - etter en hovedversjon tilbyr kursdetaljen angringen (`majorUndo`), med frist én time etter publiseringen;
//   - deltakeren som hadde kursbevis, ser kurset igjen (det er her et nytt bevis kan bli utstedt automatisk; testen fører hva
//     som faktisk skjedde, for det var ikke verifisert da angringen ble bygget);
//   - `POST …/undo-major-version` gjør 2.0 om til 1.1, stopper e-posten og lar ett bevis stå igjen, på hovedversjon 1;
//   - etterpå utstedes ingenting på nytt, tilbudet er borte, og en ny angring avvises;
//   - en ny hovedversjon får samme nummer (2.0) og et nytt tilbud.
//
// Hva testen IKKE kan se: e-postradene (ingen rute viser dem) og at ingen e-post går. Det er dekket av integrasjonstesten
// (`m2-course-major-undo-1201b`). Står COURSE_MAJOR_EMAIL_ENABLED på på stage-workeren, får testkontoen én e-post om den SISTE
// hovedversjonen en time etter testen, og ingen om den som ble angret.
//
// Det testen skriver på stage: fire seksjoner og ett kurs («Stage-test 2.222 …»), og et kursbevis for testkontoen. Kurset
// arkiveres etterpå.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-auth.json` (eller `.stage-service-auth.json`) og skal ALDRI logges.

const { auth, reason } = readAuth();
const BASE = stageBaseUrl(auth);
const hoder = (): Record<string, string> => ({ authorization: `Bearer ${auth!.accessToken}` });

test.skip(!auth, `hopper over: ${reason}`);
test.describe.configure({ mode: "serial" });

const RAPPORT = path.resolve(process.cwd(), "test-results", "stage-rapport");
const noter = (hva: string, verdi: unknown) => {
  fs.mkdirSync(RAPPORT, { recursive: true });
  fs.appendFileSync(path.join(RAPPORT, "funn.jsonl"), `${JSON.stringify({ test: "2.222.0", hva, verdi: typeof verdi === "string" ? verdi : JSON.stringify(verdi) })}\n`, "utf8");
};

async function api(metode: string, sti: string, body?: unknown): Promise<{ status: number; json: any; tekst: string }> {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { ...hoder(), "x-locale": "nb", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst };
}

const L = (nb: string) => ({ "en-GB": nb, nb, nn: nb });
const stempel = Date.now();
const tilstand: { kursId?: string; seksjoner: string[] } = { seksjoner: [] };

async function lagSeksjon(navn: string) {
  const seksjon = await api("POST", "/api/admin/content/sections", { title: L(`Stage-test 2.222 ${navn} ${stempel}`), bodyMarkdown: L(`Innhold ${navn}.`) });
  expect(seksjon.status, seksjon.tekst.slice(0, 300)).toBe(201);
  const id = seksjon.json.section.id as string;
  expect((await api("POST", `/api/admin/content/sections/${id}/publish`)).status).toBe(200);
  tilstand.seksjoner.push(id);
  return id;
}

type Detalj = {
  contentRevision: number;
  versionMajor: number;
  versionMinor: number;
  majorEmailRecipients: number;
  majorUndo: { version: string; backTo: string; publishedAt: string; until: string; emailRecipients: number } | null;
};

async function detalj() {
  const svar = await api("GET", `/api/admin/content/courses/${tilstand.kursId}`);
  expect(svar.status, svar.tekst.slice(0, 300)).toBe(200);
  return svar.json.course as Detalj;
}

async function mineBevis() {
  const bevis = await api("GET", "/api/courses/completions");
  expect(bevis.status).toBe(200);
  return (bevis.json.completions as Array<{ courseId: string; versionMajor?: number; current?: boolean }>).filter((c) => c.courseId === tilstand.kursId);
}

async function hovedversjon(seksjoner: string[]) {
  const lastet = await detalj();
  return api("PUT", `/api/admin/content/courses/${tilstand.kursId}/content`, {
    items: seksjoner.map((sectionId) => ({ type: "SECTION", sectionId })),
    version: "major",
    confirmEmailRecipients: lastet.majorEmailRecipients,
    expectedRevision: lastet.contentRevision,
  });
}

const angre = () => api("POST", `/api/admin/content/courses/${tilstand.kursId}/undo-major-version`);

test.afterAll(async () => {
  if (tilstand.kursId) {
    await api("POST", `/api/admin/content/courses/${tilstand.kursId}/unpublish`);
    noter("arkiver testkurs", (await arkiverKurs(api, tilstand.kursId)).status);
  }
});

test("versjonen er minst 2.222.0", async () => {
  noter("versjon", await forventMinstVersjon(BASE, "2.222.0"));
});

test("et lesekurs med kursbevis for testkontoen; en hovedversjon gir tilbud om angring med én times frist", async () => {
  test.setTimeout(180_000);
  const a = await lagSeksjon("A");
  const b = await lagSeksjon("B");
  const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: L(`Stage-test 2.222 kurs ${stempel}`), certificationLevel: "basic" });
  expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
  tilstand.kursId = kurs.json.course.id;
  expect((await api("PUT", `/api/admin/content/courses/${tilstand.kursId}/items`, { items: [{ type: "SECTION", sectionId: a }, { type: "SECTION", sectionId: b }] })).status).toBe(204);
  expect((await api("POST", `/api/admin/content/courses/${tilstand.kursId}/publish`)).status).toBe(200);
  // Før noen hovedversjon finnes det ingenting å angre.
  expect((await detalj()).majorUndo).toBeNull();

  for (const id of [a, b]) {
    const versjon = (await api("GET", `/api/courses/${tilstand.kursId}/sections/${id}`)).json.sectionVersionId;
    expect([200, 201, 204]).toContain((await api("POST", `/api/courses/${tilstand.kursId}/sections/${id}/read`, { sectionVersionId: versjon })).status);
  }
  expect(await mineBevis()).toHaveLength(1);

  const c = await lagSeksjon("C");
  const lagret = await hovedversjon([a, b, c]);
  expect(lagret.status, lagret.tekst.slice(0, 300)).toBe(200);
  const nå = await detalj();
  noter("tilbud etter hovedversjon", nå.majorUndo);
  expect(nå).toMatchObject({ versionMajor: 2, versionMinor: 0 });
  expect(nå.majorUndo).toMatchObject({ version: "2.0", backTo: "1.1", emailRecipients: 1 });
  expect(Date.parse(nå.majorUndo!.until) - Date.parse(nå.majorUndo!.publishedAt)).toBe(60 * 60_000);
});

test("deltakeren åpner kurset i timen, så angres hovedversjonen: 1.1, ett bevis på hovedversjon 1, og ingenting utstedes på nytt", async () => {
  test.setTimeout(180_000);
  // Deltakeren ser kurset og «Mine kurs» mens 2.0 gjelder. Her kan et nytt bevis bli utstedt automatisk (den nye seksjonen er
  // ikke lest, så trolig ikke); testen fører hva som skjedde.
  await api("GET", "/api/courses");
  await api("GET", `/api/courses/${tilstand.kursId}`);
  const iTimen = await mineBevis();
  noter("bevis mens 2.0 gjelder", iTimen);

  const svar = await angre();
  noter("angring", { status: svar.status, body: svar.json });
  expect(svar.status, svar.tekst.slice(0, 300)).toBe(200);
  expect(svar.json.undone).toMatchObject({ from: "2.0", to: "1.1", emailsStopped: 1 });

  const nå = await detalj();
  expect(nå).toMatchObject({ versionMajor: 1, versionMinor: 1 });
  expect(nå.majorUndo).toBeNull();

  // Deltakeren ser kurset igjen: fortsatt ett bevis, og det gjelder (kursets hovedversjon er 1 igjen).
  await api("GET", "/api/courses");
  await api("GET", `/api/courses/${tilstand.kursId}`);
  const etter = await mineBevis();
  noter("bevis etter angring", etter);
  expect(etter).toHaveLength(1);
  if (etter[0].current !== undefined) expect(etter[0].current).toBe(true);

  // En angring til avvises, og ingenting flytter seg.
  const igjen = await angre();
  expect(igjen.status).toBe(409);
  expect(igjen.json.error).toBe("major_undo_window_closed");
  expect(await detalj()).toMatchObject({ versionMajor: 1, versionMinor: 1 });
});

test("en ny hovedversjon etter angringen får samme nummer (2.0) og et nytt tilbud", async () => {
  test.setTimeout(150_000);
  const [a, b, c] = tilstand.seksjoner;
  const d = await lagSeksjon("D");
  const lagret = await hovedversjon([a, b, c, d]);
  expect(lagret.status, lagret.tekst.slice(0, 300)).toBe(200);
  const nå = await detalj();
  expect(nå).toMatchObject({ versionMajor: 2, versionMinor: 0 });
  expect(nå.majorUndo).toMatchObject({ version: "2.0", backTo: "1.2", emailRecipients: 1 });
});
