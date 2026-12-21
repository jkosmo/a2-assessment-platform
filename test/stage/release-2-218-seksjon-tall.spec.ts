import { expect, test } from "@playwright/test";
import { readAuth, stageBaseUrl } from "./stageAuth.js";
import { vent } from "./pace.js";
import { arkiverKurs } from "./arkiver.js";

// #1140 etappe 5a (2.218.0) mot stage, med ekte API og den migrerte basen. 5a endrer ingen regel, så testen viser at forløpet er
// som før etter migreringen:
//   - en deltaker leser en seksjon i et kurs og får teksten og versjonen den kom fra;
//   - «merk lest» går gjennom med den versjonen (lesingen skrives i tabellen som har fått ny nøkkel);
//   - en ny versjon publiseres: leseren gir den nye teksten og en ny versjon, en fane med den gamle versjonen får
//     `409 section_version_changed`, og den nye går gjennom;
//   - kursdetaljen viser seksjonen som lest og tittelen fra den publiserte versjonen.
// Tallene på versjonene og raden per kurs og seksjon ligger i basen og er ikke synlige gjennom API-et i 5a; de dekkes av
// test/m2-section-majors-1140-e5a.test.ts.
//
// Det testen skriver på stage: «Stage-test 2218 …», som ryddes til slutt.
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

// Bare lesing: seksjoner som fantes FØR migreringen. Det 5a lover, er at kurset viser seksjonens levende versjon, som før.
test("2.218.0: for seksjoner som fantes før migreringen, gir leseren seksjonens levende versjon", async () => {
  test.setTimeout(240_000);
  const liste = await api("GET", "/api/admin/content/courses");
  expect(liste.status, liste.tekst.slice(0, 300)).toBe(200);
  const kurs = ((liste.json.courses ?? []) as Array<{ id: string; publishedAt: string | null; archivedAt: string | null; title: unknown }>)
    .filter((c) => c.publishedAt && !c.archivedAt && !JSON.stringify(c.title).includes("Stage-test 2218"));
  let sammenlignet = 0;
  const avvik: string[] = [];
  for (const c of kurs) {
    if (sammenlignet >= 12) break;
    const elementer = await api("GET", `/api/admin/content/courses/${c.id}/items`);
    if (elementer.status !== 200) continue;
    const seksjoner = ((elementer.json.items ?? []) as Array<{ sectionId?: string | null; archivedAt?: string | null }>).filter((i) => i.sectionId && !i.archivedAt);
    for (const item of seksjoner.slice(0, 3)) {
      const leser = await api("GET", `/api/courses/${c.id}/sections/${item.sectionId}`);
      // Kurs kontoen ikke ser som deltaker (begrenset kurs), eller en seksjon uten levende versjon: ikke noe å sammenligne.
      if (leser.status !== 200) continue;
      const forfatter = await api("GET", `/api/admin/content/sections/${item.sectionId}`);
      if (forfatter.status !== 200) continue;
      sammenlignet++;
      if (leser.json.sectionVersionId !== forfatter.json.section.activeVersionId) avvik.push(`kurs ${c.id}, seksjon ${item.sectionId}`);
    }
  }
  console.log(`sammenlignet ${sammenlignet} seksjoner i eksisterende kurs`);
  expect(avvik).toEqual([]);
  expect(sammenlignet, "ingen eksisterende seksjoner å sammenligne på stage").toBeGreaterThan(0);
});

test("2.218.0: en seksjon leses, merkes lest og får ny versjon som før, etter migreringen", async () => {
  test.setTimeout(180_000);
  const forsteTittel = `Stage-test 2218 seksjon ${stempel}`;
  const s = await api("POST", "/api/admin/content/sections", { title: tre(forsteTittel), bodyMarkdown: tre("Første tekst.") });
  expect(s.status, s.tekst.slice(0, 300)).toBe(201);
  const sectionId = s.json.section.id as string;
  seksjonIder.push(sectionId);
  expect((await api("POST", `/api/admin/content/sections/${sectionId}/publish`)).status).toBe(200);

  const kurs = await api("POST", "/api/admin/content/courses", { enrollmentPolicy: "OPEN", title: tre(`Stage-test 2218 kurs ${stempel}`) });
  expect(kurs.status, kurs.tekst.slice(0, 300)).toBe(201);
  const courseId = kurs.json.course.id as string;
  kursIder.push(courseId);
  expect((await api("PUT", `/api/admin/content/courses/${courseId}/items`, { items: [{ type: "SECTION", sectionId }] })).status).toBe(204);
  expect((await api("POST", `/api/admin/content/courses/${courseId}/publish`)).status).toBe(200);

  // Leseren: teksten og versjonen den kom fra.
  const forste = await api("GET", `/api/courses/${courseId}/sections/${sectionId}`);
  expect(forste.status, forste.tekst.slice(0, 300)).toBe(200);
  expect(forste.json.html).toContain("Første tekst.");
  expect(forste.json.title).toBe(forsteTittel);
  expect(forste.json.sectionVersionId).toEqual(expect.any(String));

  // «Merk lest» med versjonen deltakeren så.
  expect((await api("POST", `/api/courses/${courseId}/sections/${sectionId}/read`, { sectionVersionId: forste.json.sectionVersionId })).status).toBe(204);
  const detalj = await api("GET", `/api/courses/${courseId}`);
  expect(detalj.status, detalj.tekst.slice(0, 300)).toBe(200);
  const element = (detalj.json.course.items as Array<{ sectionId?: string; title: string; read?: boolean }>).find((i) => i.sectionId === sectionId);
  expect(element).toMatchObject({ title: forsteTittel, read: true });

  // Ny versjon: lagret som utkast, så publisert.
  const fane = await api("GET", `/api/admin/content/sections/${sectionId}`);
  expect(fane.status, fane.tekst.slice(0, 300)).toBe(200);
  const nyTittel = `Stage-test 2218 seksjon ny ${stempel}`;
  const lagret = await api("PUT", `/api/admin/content/sections/${sectionId}`, {
    title: tre(nyTittel),
    bodyMarkdown: tre("Andre tekst."),
    expectedVersionNo: fane.json.section.versionNo,
    expectedTitle: fane.json.section.title,
  });
  expect(lagret.status, lagret.tekst.slice(0, 300)).toBe(200);
  // Utkastet er ikke ute: deltakeren ser den første, fra samme versjon.
  const underUtkast = await api("GET", `/api/courses/${courseId}/sections/${sectionId}`);
  expect(underUtkast.json.html).toContain("Første tekst.");
  expect(underUtkast.json.sectionVersionId).toBe(forste.json.sectionVersionId);

  expect((await api("POST", `/api/admin/content/sections/${sectionId}/publish`)).status).toBe(200);
  const andre = await api("GET", `/api/courses/${courseId}/sections/${sectionId}`);
  expect(andre.status, andre.tekst.slice(0, 300)).toBe(200);
  expect(andre.json.html).toContain("Andre tekst.");
  expect(andre.json.title).toBe(nyTittel);
  expect(andre.json.sectionVersionId).not.toBe(forste.json.sectionVersionId);

  // En fane med den gamle versjonen kan ikke registrere lesingen; den nye går gjennom.
  const gammelFane = await api("POST", `/api/courses/${courseId}/sections/${sectionId}/read`, { sectionVersionId: forste.json.sectionVersionId });
  expect(gammelFane.status).toBe(409);
  expect(gammelFane.json.error).toBe("section_version_changed");
  expect((await api("POST", `/api/courses/${courseId}/sections/${sectionId}/read`, { sectionVersionId: andre.json.sectionVersionId })).status).toBe(204);

  const etter = await api("GET", `/api/courses/${courseId}`);
  const elementEtter = (etter.json.course.items as Array<{ sectionId?: string; title: string; read?: boolean }>).find((i) => i.sectionId === sectionId);
  expect(elementEtter).toMatchObject({ title: nyTittel, read: true });
});
