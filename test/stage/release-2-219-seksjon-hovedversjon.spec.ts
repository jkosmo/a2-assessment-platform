import { expect, test } from "@playwright/test";
import { readAuth, stageBaseUrl } from "./stageAuth.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// #1140 etappe 5b og 5c (2.219.0) mot stage, med ekte API: et kurs står på en hovedversjon av hver seksjon.
//   - en seksjon publisert som HOVEDVERSJON endrer ingen kurs: kurset viser den gamle teksten, og får ingen ny versjon;
//   - et kurs som får seksjonen etterpå, viser den nye;
//   - kursbyggerens rad sier at det finnes en nyere hovedversjon, og kurslista har merket;
//   - kursfila fra kurset på den eldre linja bærer den gamle teksten (5c);
//   - «Ta i bruk» (`shownMajor` på seksjonen): kurset viser den nye teksten, og «merk lest» virker i begge kurs;
//   - en mindre versjon etterpå går til kursene på linja.
// Reglene for hvilke lesinger som teller, dekkes av test/m2-section-majors-1140-e5b.test.ts (de trenger kursbevis og flere deltakere).
//
// Det testen skriver på stage: «Stage-test 2219 …», som ryddes til slutt.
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
    headers: { ...hoder(), "x-locale": "nb", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const tekst = await svar.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(tekst) as Record<string, any>; } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst };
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

async function kurs(navn: string, sectionId: string) {
  const opprettet = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: tre(`Stage-test 2219 kurs ${navn} ${stempel}`) });
  expect(opprettet.status, opprettet.tekst.slice(0, 300)).toBe(201);
  const courseId = opprettet.json.course.id as string;
  kursIder.push(courseId);
  expect((await api("PUT", `/api/admin/content/courses/${courseId}/items`, { items: [{ type: "SECTION", sectionId }] })).status).toBe(204);
  expect((await api("POST", `/api/admin/content/courses/${courseId}/publish`)).status).toBe(200);
  return courseId;
}

async function lagreOgPubliser(sectionId: string, tekst: string, versionKind: "minor" | "major") {
  const fane = await api("GET", `/api/admin/content/sections/${sectionId}`);
  expect(fane.status, fane.tekst.slice(0, 300)).toBe(200);
  const lagret = await api("PUT", `/api/admin/content/sections/${sectionId}`, {
    title: JSON.parse(fane.json.section.title),
    bodyMarkdown: tre(tekst),
    expectedVersionNo: fane.json.section.versionNo,
    expectedTitle: fane.json.section.title,
  });
  expect(lagret.status, lagret.tekst.slice(0, 300)).toBe(200);
  const publisert = await api("POST", `/api/admin/content/sections/${sectionId}/publish-versioned`, { versionKind, expectedVersionNo: lagret.json.section.versionNo });
  expect(publisert.status, publisert.tekst.slice(0, 300)).toBe(200);
}

const leser = async (courseId: string, sectionId: string) => {
  const svar = await api("GET", `/api/courses/${courseId}/sections/${sectionId}`);
  expect(svar.status, svar.tekst.slice(0, 300)).toBe(200);
  return svar.json as { html: string; sectionVersionId: string };
};
const versjon = async (courseId: string) => {
  const svar = await api("GET", `/api/admin/content/courses/${courseId}`);
  expect(svar.status, svar.tekst.slice(0, 300)).toBe(200);
  return { tall: `${svar.json.course.versionMajor}.${svar.json.course.versionMinor}`, revision: svar.json.course.contentRevision as number };
};

test("2.219.0: en hovedversjon av en seksjon endrer ingen kurs før kurset tar den i bruk", async () => {
  test.setTimeout(300_000);
  const s = await api("POST", "/api/admin/content/sections", { title: tre(`Stage-test 2219 seksjon ${stempel}`), bodyMarkdown: tre("Tekst i hovedversjon 1.") });
  expect(s.status, s.tekst.slice(0, 300)).toBe(201);
  const sectionId = s.json.section.id as string;
  seksjonIder.push(sectionId);
  expect((await api("POST", `/api/admin/content/sections/${sectionId}/publish`)).status).toBe(200);

  const A = await kurs("A", sectionId);
  const versjonFør = (await versjon(A)).tall;

  // Hovedversjon: kurset viser det samme, og får ingen ny versjon.
  await lagreOgPubliser(sectionId, "Tekst i hovedversjon 2.", "major");
  expect((await leser(A, sectionId)).html).toContain("Tekst i hovedversjon 1.");
  expect((await versjon(A)).tall).toBe(versjonFør);

  // En versjon som har vært ute, kan ikke bli hovedversjon.
  const igjen = await api("POST", `/api/admin/content/sections/${sectionId}/publish-versioned`, { versionKind: "major" });
  expect(igjen.status).toBe(409);
  expect(igjen.json.error).toBe("section_version_number_fixed");

  // Et kurs som får seksjonen nå, viser den nye.
  const B = await kurs("B", sectionId);
  expect((await leser(B, sectionId)).html).toContain("Tekst i hovedversjon 2.");

  // Kursbyggerens rad for A, merket i kurslista, og seksjonens detalj (dialogen).
  const rader = await api("GET", `/api/admin/content/courses/${A}/items`);
  expect((rader.json.items as Array<{ sectionId: string | null }>).find((item) => item.sectionId === sectionId)).toMatchObject({ liveShownMajor: 1, shownMajor: 1, newestMajor: 2 });
  const liste = await api("GET", "/api/admin/content/courses");
  const iListe = (liste.json.courses as Array<{ id: string; newerSectionMajors?: number }>).find((course) => course.id === A);
  expect(iListe?.newerSectionMajors).toBe(1);
  const detalj = await api("GET", `/api/admin/content/sections/${sectionId}`);
  const linjer = Object.fromEntries((detalj.json.section.courses as Array<{ id: string; olderMajor: boolean }>).map((course) => [course.id, course.olderMajor]));
  expect(linjer).toMatchObject({ [A]: true, [B]: false });

  // Kursfila fra A bærer versjonen A viser (5c).
  const fil = await api("GET", `/api/admin/content/courses/${A}/export-package`);
  expect(fil.status, fil.tekst.slice(0, 300)).toBe(200);
  const iFil = (fil.json.envelope.course.course.items as Array<{ origin?: { sectionId?: string }; section?: { bodyMarkdown: Record<string, string> } }>).find((item) => item.origin?.sectionId === sectionId);
  expect(iFil?.section?.bodyMarkdown.nb).toBe("Tekst i hovedversjon 1.");

  // En for høy hovedversjon avvises; «Ta i bruk» av 2 går.
  const forHøy = await api("PUT", `/api/admin/content/courses/${A}/items`, { items: [{ type: "SECTION", sectionId, shownMajor: 3 }], expectedRevision: (await versjon(A)).revision, version: "minor" });
  expect(forHøy.status).toBe(400);
  expect(forHøy.json.error).toBe("course_item_major_invalid");
  const tattIBruk = await api("PUT", `/api/admin/content/courses/${A}/items`, { items: [{ type: "SECTION", sectionId, shownMajor: 2 }], expectedRevision: (await versjon(A)).revision, version: "minor" });
  expect(tattIBruk.status, tattIBruk.tekst.slice(0, 300)).toBe(204);
  const iA = await leser(A, sectionId);
  expect(iA.html).toContain("Tekst i hovedversjon 2.");
  expect((await versjon(A)).tall).not.toBe(versjonFør);

  // «Merk lest» i begge kurs, med versjonen hvert kurs viste.
  const iB = await leser(B, sectionId);
  expect((await api("POST", `/api/courses/${A}/sections/${sectionId}/read`, { sectionVersionId: iA.sectionVersionId })).status).toBe(204);
  expect((await api("POST", `/api/courses/${B}/sections/${sectionId}/read`, { sectionVersionId: iB.sectionVersionId })).status).toBe(204);

  // En mindre versjon (rettelse) går til begge: de står nå på samme linje.
  await lagreOgPubliser(sectionId, "Rettet tekst i hovedversjon 2.", "minor");
  expect((await leser(A, sectionId)).html).toContain("Rettet tekst i hovedversjon 2.");
  expect((await leser(B, sectionId)).html).toContain("Rettet tekst i hovedversjon 2.");
});
