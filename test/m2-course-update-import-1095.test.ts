// #1095: et publisert kurs eksporteres med identiteter, justeres i fila, og importeres som en
// OPPDATERING av det samme kurset: eksisterende elementer får en ny, upublisert versjon, nye
// opprettes som utkast, fjernede tas ut av kurset — og kursets id, publisering, klassetildeling
// og deltakernes framdrift er urørt. Produkteier: «det bør en bevisst handling til for å publisere».
import { withRevision } from "./support/courseRevision.js";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { readSection } from "./support/participantFlow.js";

const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin" };
const deltaker = { "x-user-id": "deltaker-1095", "x-user-email": "deltaker1095@company.com", "x-user-name": "Deltaker", "x-user-roles": "PARTICIPANT" };
const smo = { "x-user-id": "smo-1095", "x-user-email": "smo1095@company.com", "x-user-name": "Fagansvarlig", "x-user-roles": "SUBJECT_MATTER_OWNER" };
const tre = (nb: string) => ({ nb, nn: nb, "en-GB": nb });
const stempel = Date.now();

// En publisert modul laget gjennom API-et, slik eksporten krever (rubrikk, prompt, flervalg, versjon).
async function publisertModul(tittel: string) {
  const post = async (path: string, body: object) => {
    const r = await request(app).post(path).set(admin).send(body);
    expect(r.status, `${path}: ${JSON.stringify(r.body).slice(0, 300)}`).toBeLessThan(300);
    return r.body;
  };
  const modul = await post("/api/admin/content/modules", { title: tre(tittel), description: tre("Beskrivelse"), certificationLevel: "basic" });
  const moduleId = modul.module.id as string;
  const rubric = await post(`/api/admin/content/modules/${moduleId}/rubric-versions`, { criteria: { relevance: "0-4", quality: "0-4" }, scalingRule: { practical_weight: 70, max_total: 20 } });
  const prompt = await post(`/api/admin/content/modules/${moduleId}/prompt-template-versions`, { systemPrompt: tre("Sys"), userPromptTemplate: tre("Eval"), examples: [{ note: "fixture" }] });
  const mcq = await post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`, { title: tre("MCQ"), questions: [{ stem: tre("Hva er 1+1?"), options: [tre("2"), tre("3")], correctAnswer: tre("2"), rationale: tre("Matte") }] });
  const versjon = await post(`/api/admin/content/modules/${moduleId}/module-versions`, {
    taskText: tre("Reflekter"),
    assessorExpectedContent: tre("Nevn QA"),
    rubricVersionId: rubric.rubricVersion.id,
    promptTemplateVersionId: prompt.promptTemplateVersion.id,
    mcqSetVersionId: mcq.mcqSetVersion.id,
  });
  await post(`/api/admin/content/modules/${moduleId}/module-versions/${versjon.moduleVersion.id}/publish`, {});
  return moduleId;
}

async function seksjon(tittel: string, tekst: string) {
  const r = await request(app).post("/api/admin/content/sections").set(admin).send({ title: tre(tittel), bodyMarkdown: tre(tekst) });
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(201);
  const id = r.body.section.id as string;
  const pub = await request(app).post(`/api/admin/content/sections/${id}/publish`).set(admin);
  expect(pub.status, JSON.stringify(pub.body).slice(0, 300)).toBe(200);
  return id;
}

describe("#1095 oppdatere et publisert kurs fra en eksportfil", () => {
  let courseId: string;
  let s1: string;
  let s2: string;
  let m1: string;
  let klasseId: string;
  let eksport: Record<string, unknown>;

  beforeAll(async () => {
    s1 = await seksjon(`Innledning ${stempel}`, "Første versjon av innledningen.");
    s2 = await seksjon(`Gammel del ${stempel}`, "Denne tas ut.");
    m1 = await publisertModul(`Test ${stempel}`);
    // #1164: et nytt kurs er begrenset som standard; fiksturen trenger et åpent kurs og sier det.
    const opprettet = await request(app).post("/api/admin/content/courses").set(admin).send({ title: tre(`Justert kurs ${stempel}`), sortOrder: 2, enrollmentPolicy: "OPEN" });
    expect(opprettet.status).toBe(201);
    courseId = opprettet.body.course.id as string;
    const elementer = await request(app).put(`/api/admin/content/courses/${courseId}/items`).set(admin).send(await withRevision(courseId, { items: [{ type: "SECTION", sectionId: s1 }, { type: "SECTION", sectionId: s2 }, { type: "MODULE", moduleId: m1 }] }));
    expect(elementer.status).toBe(204);
    const pub = await request(app).post(`/api/admin/content/courses/${courseId}/publish`).set(admin);
    expect(pub.status, JSON.stringify(pub.body).slice(0, 300)).toBe(200);

    // En klasse med kurset tildelt, og en deltaker som har lest første seksjon.
    const klasse = await prisma.class.create({ data: { name: `Klasse ${stempel}` }, select: { id: true } });
    klasseId = klasse.id;
    await prisma.courseGroupAssignment.create({ data: { classId: klasseId, courseId } });
    const lest = await readSection(app, deltaker, courseId, s1);
    expect(lest.status).toBe(204);

    const ut = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
    expect(ut.status, JSON.stringify(ut.body).slice(0, 300)).toBe(200);
    eksport = (ut.body.envelope ?? ut.body) as Record<string, unknown>;
  });

  afterAll(async () => {
    await prisma.courseGroupAssignment.deleteMany({ where: { classId: klasseId } }).catch(() => undefined);
    await prisma.class.delete({ where: { id: klasseId } }).catch(() => undefined);
  });

  const kurs = () => (eksport as any).course.course;

  it("eksporten bærer identitetene: kursets id, og hvert elements id og nummeret på versjonen fila bærer", () => {
    expect(kurs().origin).toMatchObject({ courseId });
    const items = kurs().items as Array<any>;
    expect(items.map((i) => i.origin)).toEqual([{ sectionId: s1, versionNo: 1 }, { sectionId: s2, versionNo: 1 }, { moduleId: m1, versionNo: 1 }]);
  });

  it("oppdaterer kurset: ny upublisert versjon, nytt utkast, fjernet element tatt ut — id, publisering, klasse og framdrift urørt", async () => {
    const fil = JSON.parse(JSON.stringify(eksport));
    const items = fil.course.course.items as Array<any>;
    // Justér første seksjon, ta ut den andre, legg til en ny, behold testen.
    items[0].section.bodyMarkdown = tre("Andre versjon av innledningen — justert.");
    const ny = JSON.parse(JSON.stringify(items[0]));
    delete ny.origin;
    ny.section.title = tre(`Ny del ${stempel}`);
    ny.section.bodyMarkdown = tre("Helt ny seksjon.");
    fil.course.course.items = [items[0], ny, items[2]].map((it, i) => ({ ...it, sortOrder: i }));
    fil.course.course.title = tre(`Justert kurs ${stempel} (v2)`);

    const svar = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: courseId });
    expect(svar.status, JSON.stringify(svar.body).slice(0, 400)).toBe(201);
    expect(svar.body.courseId).toBe(courseId);
    // Testen (m1) er uendret i fila: ingen ny versjon, men meldt som uendret.
    expect(svar.body.summary).toEqual({ updatedSections: 1, updatedModules: 0, createdSections: 1, createdModules: 0, removedSections: 1, removedModules: 0, unplacedModuleIds: [], replacedUnownedIds: [], keptUnownedIds: [], unchangedIds: [m1] });

    // Kurset: samme id, fortsatt publisert, ny tittel, plasseringen beholdt.
    const kursRad = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { publishedAt: true, title: true, sortOrder: true } });
    expect(kursRad.publishedAt).not.toBeNull();
    expect(JSON.parse(kursRad.title).nb).toBe(`Justert kurs ${stempel} (v2)`);
    expect(kursRad.sortOrder).toBe(2);
    // #934 skive 3: innholdet og navnet endret i samme import gir ÉN mindre versjon — en oppdatering legger
    // aldri nytt innhold inn i et publisert kurs, så den spør ikke.
    expect(await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } })).toEqual({ versionMajor: 1, versionMinor: 1 });

    // Første seksjon: to versjoner, den levende er fortsatt den første.
    const s1Rad = await prisma.courseSection.findUniqueOrThrow({ where: { id: s1 }, select: { activeVersionId: true, versions: { orderBy: { versionNo: "asc" }, select: { versionNo: true, publishedAt: true, bodyMarkdown: true } } } });
    expect(s1Rad.versions).toHaveLength(2);
    expect(s1Rad.versions[1]!.publishedAt).toBeNull();
    expect(JSON.parse(s1Rad.versions[1]!.bodyMarkdown).nb).toContain("Andre versjon");
    expect(s1Rad.activeVersionId).not.toBeNull();
    const aktiv = await prisma.courseSectionVersion.findUniqueOrThrow({ where: { id: s1Rad.activeVersionId! }, select: { versionNo: true } });
    expect(aktiv.versionNo).toBe(1);

    // Testen: ny versjon, upublisert; den aktive er fortsatt v1.
    const m1Rad = await prisma.module.findUniqueOrThrow({ where: { id: m1 }, select: { activeVersionId: true, versions: { select: { versionNo: true, publishedAt: true } } } });
    expect(m1Rad.versions.map((v) => v.versionNo)).toEqual([1]);

    // Rekkefølgen: s1, den nye (utkast), m1. Den gamle delen er ute av kurset, men finnes.
    const elementer = await prisma.courseItem.findMany({ where: { courseId }, orderBy: { sortOrder: "asc" }, select: { itemType: true, sectionId: true, moduleId: true } });
    expect(elementer.map((i) => i.itemType)).toEqual(["SECTION", "SECTION", "MODULE"]);
    expect(elementer[0]!.sectionId).toBe(s1);
    expect(elementer[2]!.moduleId).toBe(m1);
    const nySeksjon = await prisma.courseSection.findUniqueOrThrow({ where: { id: elementer[1]!.sectionId! }, select: { activeVersionId: true, archivedAt: true } });
    expect(nySeksjon.activeVersionId).toBeNull();
    expect(await prisma.courseSection.findUnique({ where: { id: s2 }, select: { archivedAt: true } })).toMatchObject({ archivedAt: null });

    // Klassen og framdriften står.
    expect(await prisma.courseGroupAssignment.count({ where: { classId: klasseId, courseId } })).toBe(1);
    // Leseraden er knyttet til brukerens interne id, ikke til identiteten i hodet.
    const bruker = await prisma.user.findUniqueOrThrow({ where: { externalId: deltaker["x-user-id"] }, select: { id: true } });
    expect(await prisma.courseSectionRead.count({ where: { courseId, sectionId: s1, userId: bruker.id } })).toBe(1);

    // Deltakeren ser kurset med den levende teksten, og den nye seksjonen er ikke tilgjengelig ennå.
    const detalj = await request(app).get(`/api/courses/${courseId}`).set(deltaker);
    expect(detalj.status).toBe(200);
    const tekst = await request(app).get(`/api/courses/${courseId}/sections/${s1}`).set(deltaker);
    expect(tekst.body.html).toContain("Første versjon");

    // Revisjonsspor PER ELEMENT, ikke bare på kurset: hvem fikk ny versjon, hva ble opprettet.
    const spor = await prisma.auditEvent.findMany({ where: { entityId: { in: [s1, m1, elementer[1]!.sectionId!] }, action: { in: ["section_imported", "module_imported"] } }, select: { entityId: true, action: true, metadataJson: true } });
    const metaFor = (id: string) => JSON.parse(spor.find((e) => e.entityId === id)!.metadataJson);
    expect(spor.map((e) => e.entityId).sort()).toEqual([s1, elementer[1]!.sectionId!].sort());
    expect(metaFor(s1)).toMatchObject({ mode: "updateExisting", courseId, sectionVersionId: expect.any(String), versionNo: 2 });
    // #1163: `titleKeptLive` er borte — tittelen ligger i versjonen, og deltakerne leser den publiserte versjonens tittel.
    expect(metaFor(s1)).not.toHaveProperty("titleKeptLive");
    expect(metaFor(elementer[1]!.sectionId!)).toMatchObject({ mode: "updateExisting", courseId, created: true });
  });

  it("en utdatert fil avvises: et element har fått nyere versjon etter eksporten — og ingenting skrives", async () => {
    // Eksporten fra beforeAll sier versjon 1 på alt; forrige test la versjon 2 på s1 og m1.
    const fil = JSON.parse(JSON.stringify(eksport));
    fil.course.course.items = [fil.course.course.items[0], fil.course.course.items[2]].map((it: any, i: number) => ({ ...it, sortOrder: i }));
    const svar = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: courseId });
    expect(svar.status, JSON.stringify(svar.body).slice(0, 400)).toBe(400);
    expect(svar.body.error).toBe("origin_stale");
    expect(svar.body.details).toMatchObject({ type: "SECTION", id: s1, exportedVersionNo: 1, currentVersionNo: 2 });
    expect(await prisma.courseSectionVersion.count({ where: { sectionId: s1 } })).toBe(2);
    expect(await prisma.moduleVersion.count({ where: { moduleId: m1 } })).toBe(1);
    expect(await prisma.courseItem.count({ where: { courseId } })).toBe(3);

    // En fil uten versjonsnummer (eldre eksport) sjekkes ikke mot versjonen — den går gjennom.
    const uten = JSON.parse(JSON.stringify(fil));
    for (const it of uten.course.course.items) delete it.origin.versionNo;
    uten.course.course.items[0].section.bodyMarkdown = tre("Tredje versjon.");
    const ok = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: uten, mode: "updateExisting", targetId: courseId });
    expect(ok.status, JSON.stringify(ok.body).slice(0, 400)).toBe(201);
    expect(await prisma.courseSectionVersion.count({ where: { sectionId: s1 } })).toBe(3);
  });

  it("runde to: fila endrer bare testen — seksjonen er uendret og får ingen versjon; samme fil igjen er utdatert", async () => {
    // Etter testene over: s1 har v1 levende og v2, v3 som utkast; m1 har bare v1 (uendret i filene).
    const ut = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
    expect(ut.status).toBe(200);
    const fil = JSON.parse(JSON.stringify(ut.body.envelope ?? ut.body));
    const modulItem = fil.course.course.items.find((i: any) => i.type === "MODULE");
    expect(modulItem.origin).toEqual({ moduleId: m1, versionNo: 1 });
    // Seksjonen eksporteres som nyeste versjon, og sier det.
    expect(fil.course.course.items[0].origin).toEqual({ sectionId: s1, versionNo: 3 });
    modulItem.module.activeVersion.taskText = tre("Reflekter — justert.");
    const versjonFør = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } });

    const svar = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: courseId });
    expect(svar.status, JSON.stringify(svar.body).slice(0, 400)).toBe(201);
    // #934 skive 3: bare en ny versjon lagt klar — navn og rekkefølge uendret, ingen ny kursversjon ennå.
    expect(await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } })).toEqual(versjonFør);

    // Bare navnet endret: én mindre versjon.
    const navnUt = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
    const navnFil = JSON.parse(JSON.stringify(navnUt.body.envelope ?? navnUt.body));
    navnFil.course.course.title = tre(`Justert kurs ${stempel} (v3)`);
    const navn = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: navnFil, mode: "updateExisting", targetId: courseId });
    expect(navn.status, JSON.stringify(navn.body).slice(0, 400)).toBe(201);
    expect(await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } })).toEqual({
      versionMajor: versjonFør.versionMajor,
      versionMinor: versjonFør.versionMinor + 1,
    });

    // En fil uten beskrivelse lar beskrivelsen stå — og er ingen endring (QA-porten, runde 3).
    await prisma.course.update({ where: { id: courseId }, data: { description: JSON.stringify(tre("Kursets beskrivelse")) } });
    const utenUt = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
    const utenFil = JSON.parse(JSON.stringify(utenUt.body.envelope ?? utenUt.body));
    delete utenFil.course.course.description;
    const versjonUten = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } });
    const uten = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: utenFil, mode: "updateExisting", targetId: courseId });
    expect(uten.status, JSON.stringify(uten.body).slice(0, 400)).toBe(201);
    expect(await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true, description: true } })).toEqual({
      ...versjonUten,
      description: JSON.stringify(tre("Kursets beskrivelse")),
    });
    expect(svar.body.summary).toMatchObject({ updatedSections: 0, updatedModules: 1, unchangedIds: [s1] });
    expect(await prisma.moduleVersion.count({ where: { moduleId: m1 } })).toBe(2);
    expect(await prisma.courseSectionVersion.count({ where: { sectionId: s1 } })).toBe(3);

    // Den samme fila en gang til: testen har nå en nyere versjon enn fila bærer; seksjonen er fortsatt lik.
    const igjen = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: courseId });
    expect(igjen.status, JSON.stringify(igjen.body).slice(0, 400)).toBe(400);
    expect(igjen.body.error).toBe("origin_stale");
    expect(igjen.body.details).toMatchObject({ type: "MODULE", id: m1, exportedVersionNo: 1, currentVersionNo: 2 });
    expect(await prisma.moduleVersion.count({ where: { moduleId: m1 } })).toBe(2);
  });

  it("et utkast reiser som utkast: importeres fila som NYTT kurs, lander modulen upublisert og kurset holdes tilbake", async () => {
    const ut = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
    const fil = JSON.parse(JSON.stringify(ut.body.envelope ?? ut.body));
    expect(fil.course.course.audit.publishedAt).not.toBeNull();
    delete fil.course.course.origin;
    for (const it of fil.course.course.items) delete it.origin;
    const svar = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "createNew" });
    expect(svar.status, JSON.stringify(svar.body).slice(0, 400)).toBe(201);
    expect(svar.body.heldBackByTranslationGate).toBe(true);
    const nytt = await prisma.course.findUniqueOrThrow({ where: { id: svar.body.courseId }, select: { publishedAt: true } });
    expect(nytt.publishedAt).toBeNull();
    const modul = await prisma.module.findUniqueOrThrow({ where: { id: svar.body.moduleIds[0] }, select: { activeVersionId: true } });
    expect(modul.activeVersionId).toBeNull();

    // Men et kurs som var UTKAST ved kilden (som skillets filer, uten publiseringsdato) er utkast
    // fordi kilden var det — ikke «holdt tilbake». Flagget skal være usant (#957 skiller de to).
    const utkast = JSON.parse(JSON.stringify(fil));
    utkast.course.course.audit.publishedAt = null;
    utkast.course.course.title = tre(`Utkastkurs ${stempel}`);
    const svar2 = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: utkast, mode: "createNew" });
    expect(svar2.status, JSON.stringify(svar2.body).slice(0, 400)).toBe(201);
    expect(svar2.body.heldBackByTranslationGate).toBe(false);
    expect((await prisma.course.findUniqueOrThrow({ where: { id: svar2.body.courseId }, select: { publishedAt: true } })).publishedAt).toBeNull();
  });

  it("en ny modul i et PUBLISERT kurs opprettes som utkast men legges ikke inn — kurset må kunne fullføres", async () => {
    // Publiser det nyeste utkastet på m1, så den publiserte og den nyeste er samme versjon.
    const nyeste = await prisma.moduleVersion.findFirstOrThrow({ where: { moduleId: m1 }, orderBy: { versionNo: "desc" }, select: { id: true, versionNo: true } });
    expect(nyeste.versionNo).toBe(2);
    const pub = await request(app).post(`/api/admin/content/modules/${m1}/module-versions/${nyeste.id}/publish`).set(admin).send({});
    expect(pub.status, JSON.stringify(pub.body).slice(0, 300)).toBeLessThan(300);
    const ut = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
    expect(ut.status).toBe(200);
    const fil = JSON.parse(JSON.stringify(ut.body.envelope ?? ut.body));
    expect(fil.course.course.items.find((i: any) => i.type === "MODULE").origin).toEqual({ moduleId: m1, versionNo: 2 });
    const items = fil.course.course.items as Array<any>;
    const nyModul = JSON.parse(JSON.stringify(items.find((i) => i.type === "MODULE")));
    delete nyModul.origin;
    nyModul.module.title = tre(`Ny test ${stempel}`);
    fil.course.course.items = [...items, nyModul].map((it, i) => ({ ...it, sortOrder: i }));
    const antallFoer = await prisma.courseItem.count({ where: { courseId } });

    const svar = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: courseId });
    expect(svar.status, JSON.stringify(svar.body).slice(0, 400)).toBe(201);
    expect(svar.body.summary).toMatchObject({ createdModules: 1 });
    expect(svar.body.summary.unplacedModuleIds).toHaveLength(1);
    const nyId = svar.body.summary.unplacedModuleIds[0] as string;

    // Utkastet finnes i Moduler, upublisert og ikke arkivert — men kurset har like mange elementer som før.
    const modul = await prisma.module.findUniqueOrThrow({ where: { id: nyId }, select: { activeVersionId: true, archivedAt: true } });
    expect(modul).toEqual({ activeVersionId: null, archivedAt: null });
    expect(await prisma.courseItem.count({ where: { courseId } })).toBe(antallFoer);
    expect(await prisma.courseItem.count({ where: { courseId, moduleId: nyId } })).toBe(0);
    const spor = await prisma.auditEvent.findFirst({ where: { entityId: nyId, action: "module_imported" }, select: { metadataJson: true } });
    expect(JSON.parse(spor!.metadataJson)).toMatchObject({ created: true, notPlacedInCourse: true, courseId });
  });

  it("eierskap per element (produkteier 2026-10-12): det forfatteren ikke eier byttes ut med egne kopier — v1 er det deltakerne ser, v2 er fila; det gamle tas ut og arkiveres når ingen andre bruker det", async () => {
    // Fagansvarlig eier kurset og én seksjon; administratoren eier en seksjon, en delt seksjon (også i
    // et annet kurs) og modulen. Fagansvarlig setter alt inn, publiserer, og en deltaker leser.
    const egenSeksjon = await request(app).post("/api/admin/content/sections").set(smo).send({ title: tre(`Egen del ${stempel}`), bodyMarkdown: tre("Fagansvarligs egen tekst.") });
    expect(egenSeksjon.status).toBe(201);
    const egenId = egenSeksjon.body.section.id as string;
    const adminsModul = await publisertModul(`Admins test ${stempel}`);
    const adminsSeksjon = await seksjon(`Admins del ${stempel}`, "Administratorens tekst.");
    const deltSeksjon = await seksjon(`Delt del ${stempel}`, "Brukes også i et annet kurs.");
    const uendretSeksjon = await seksjon(`Uendret del ${stempel}`, "Denne rører fila ikke.");
    const uendretModul = await publisertModul(`Uendret test ${stempel}`);
    const tittelSeksjon = await seksjon(`Tittel del ${stempel}`, "Bare tittelen endres i fila.");
    // Et fremmed UTKAST (ingen levende versjon) der bare tittelen endres: tittelen følger fila, så det er en endring.
    const adminsUtkast = await request(app).post("/api/admin/content/sections").set(admin).send({ title: tre(`Admins utkast ${stempel}`), bodyMarkdown: tre("Utkast fra administratoren."), draft: true });
    expect(adminsUtkast.status).toBe(201);
    const adminsUtkastId = adminsUtkast.body.section.id as string;
    // En seksjon som er levende, men som ikke ville passert dagens port (bare bokmål): lagt rett i
    // databasen, som eldre innhold fra før språkreglene. Ingen eier → ikke fagansvarligs.
    const gammel = await prisma.courseSection.create({ data: { title: JSON.stringify({ nb: `Gammel del ${stempel}` }), versions: { create: { versionNo: 1, bodyMarkdown: JSON.stringify({ nb: "Tekst bare på bokmål." }), publishedAt: new Date() } } }, select: { id: true, versions: { select: { id: true } } } });
    await prisma.courseSection.update({ where: { id: gammel.id }, data: { activeVersionId: gammel.versions[0]!.id } });
    const annet = await request(app).post("/api/admin/content/courses").set(admin).send({ title: tre(`Annet kurs ${stempel}`) });
    expect((await request(app).put(`/api/admin/content/courses/${annet.body.course.id}/items`).set(admin).send(await withRevision(annet.body.course.id, { items: [{ type: "SECTION", sectionId: deltSeksjon }] }))).status).toBe(204);

    // #1164: et nytt kurs er begrenset som standard; fiksturen trenger et åpent kurs og sier det.
    const opprettet = await request(app).post("/api/admin/content/courses").set(smo).send({ title: tre(`Fagansvarligs kurs ${stempel}`), enrollmentPolicy: "OPEN" });
    expect(opprettet.status, JSON.stringify(opprettet.body).slice(0, 300)).toBe(201);
    const smoKurs = opprettet.body.course.id as string;
    const elementer = await request(app).put(`/api/admin/content/courses/${smoKurs}/items`).set(smo).send(await withRevision(smoKurs, { items: [
      { type: "SECTION", sectionId: egenId }, { type: "SECTION", sectionId: adminsSeksjon }, { type: "SECTION", sectionId: deltSeksjon }, { type: "MODULE", moduleId: adminsModul },
      { type: "SECTION", sectionId: uendretSeksjon }, { type: "SECTION", sectionId: gammel.id }, { type: "MODULE", moduleId: uendretModul },
      { type: "SECTION", sectionId: tittelSeksjon },
    ] }));
    expect(elementer.status).toBe(204);
    expect((await request(app).post(`/api/admin/content/courses/${smoKurs}/publish`).set(smo)).status).toBe(200);
    // Utkastet legges inn etter publiseringen (et publisert kurs kan ikke publiseres med et utkast i).
    const medUtkast = await request(app).put(`/api/admin/content/courses/${smoKurs}/items`).set(smo).send(await withRevision(smoKurs, { items: [
      { type: "SECTION", sectionId: egenId }, { type: "SECTION", sectionId: adminsSeksjon }, { type: "SECTION", sectionId: deltSeksjon }, { type: "MODULE", moduleId: adminsModul },
      { type: "SECTION", sectionId: uendretSeksjon }, { type: "SECTION", sectionId: gammel.id }, { type: "MODULE", moduleId: uendretModul },
      { type: "SECTION", sectionId: tittelSeksjon }, { type: "SECTION", sectionId: adminsUtkastId },
    ] }));
    expect(medUtkast.status, JSON.stringify(medUtkast.body).slice(0, 300)).toBe(204);
    const klasse = await prisma.class.create({ data: { name: `Klasse B ${stempel}` }, select: { id: true } });
    await prisma.courseGroupAssignment.create({ data: { classId: klasse.id, courseId: smoKurs } });
    expect((await readSection(app, deltaker, smoKurs, adminsSeksjon)).status).toBe(204);

    const lagFil = async () => {
      const ut = await request(app).get(`/api/admin/content/courses/${smoKurs}/export-package`).set(smo);
      expect(ut.status, JSON.stringify(ut.body).slice(0, 300)).toBe(200);
      const fil = JSON.parse(JSON.stringify(ut.body.envelope ?? ut.body));
      const item = (sectionId: string) => fil.course.course.items.find((i: any) => i.origin?.sectionId === sectionId);
      item(egenId).section.bodyMarkdown = tre("Justert egen tekst.");
      item(adminsSeksjon).section.bodyMarkdown = tre("Justert av fagansvarlig.");
      item(deltSeksjon).section.bodyMarkdown = tre("Delt, justert av fagansvarlig.");
      item(gammel.id).section.bodyMarkdown = tre("Gammel del, justert.");
      // uendretSeksjon røres ikke.
      fil.course.course.items.find((i: any) => i.origin?.moduleId === adminsModul).module.activeVersion.taskText = tre("Justert oppgave.");
      // uendretModul røres ikke. tittelSeksjon: bare tittelen. #1163: tittelen er en del av versjonen (kopiens v2), så
      // det er en endring som byttes ut — før #1163 sto den, fordi tittelen lå på elementet og ikke ble brukt av byttet.
      item(tittelSeksjon).section.title = tre(`Tittel del ${stempel} (ny tittel)`);
      item(adminsUtkastId).section.title = tre(`Admins utkast ${stempel} (ny tittel)`);
      return fil;
    };

    // Administratoren retter sin seksjon ETTER eksporten: fila er utdatert også for et element
    // fagansvarlig ikke eier — kopiens v2 ville ellers manglet rettingen.
    const utdatert = await lagFil();
    await prisma.courseSectionVersion.create({ data: { sectionId: adminsSeksjon, versionNo: 2, bodyMarkdown: JSON.stringify(tre("Administratorens tekst, rettet.")) } });
    const stoppet = await request(app).post("/api/admin/content/courses/import").set(smo).send({ payload: utdatert, mode: "updateExisting", targetId: smoKurs });
    expect(stoppet.status, JSON.stringify(stoppet.body).slice(0, 400)).toBe(400);
    expect(stoppet.body.error).toBe("origin_stale");
    expect(stoppet.body.details).toMatchObject({ type: "SECTION", id: adminsSeksjon, exportedVersionNo: 1, currentVersionNo: 2 });
    expect(await prisma.courseItem.count({ where: { courseId: smoKurs, sectionId: adminsSeksjon } })).toBe(1);

    const fil = await lagFil();
    const svar = await request(app).post("/api/admin/content/courses/import").set(smo).send({ payload: fil, mode: "updateExisting", targetId: smoKurs });
    expect(svar.status, JSON.stringify(svar.body).slice(0, 400)).toBe(201);
    expect(svar.body.summary).toMatchObject({ updatedSections: 1, updatedModules: 0, createdSections: 0, createdModules: 0, removedSections: 0, removedModules: 0 });
    // Uendret i fila → står som det er. Levende versjon som ikke passerer porten → står, meldt.
    expect(svar.body.summary.keptUnownedIds).toEqual([{ type: "SECTION", id: uendretSeksjon, reason: "unchanged" }, { type: "SECTION", id: gammel.id, reason: "not_publishable" }, { type: "MODULE", id: uendretModul, reason: "unchanged" }]);
    expect(await prisma.courseItem.count({ where: { courseId: smoKurs, moduleId: uendretModul } })).toBe(1);
    expect(await prisma.module.findUniqueOrThrow({ where: { id: uendretModul }, select: { archivedAt: true, versions: { select: { versionNo: true } } } })).toMatchObject({ archivedAt: null, versions: [{ versionNo: 1 }] });
    for (const id of [uendretSeksjon, gammel.id]) {
      expect(await prisma.courseItem.count({ where: { courseId: smoKurs, sectionId: id } })).toBe(1);
      expect(await prisma.courseSection.findUniqueOrThrow({ where: { id }, select: { archivedAt: true, versions: { select: { versionNo: true } } } })).toMatchObject({ archivedAt: null, versions: [{ versionNo: 1 }] });
    }
    const byttet = svar.body.summary.replacedUnownedIds as Array<{ type: string; oldId: string; newId: string; oldArchived: boolean }>;
    expect(byttet.map((b) => [b.type, b.oldId, b.oldArchived])).toEqual([["SECTION", adminsSeksjon, true], ["SECTION", deltSeksjon, false], ["MODULE", adminsModul, true], ["SECTION", tittelSeksjon, true], ["SECTION", adminsUtkastId, true]]);
    // #1153 (avgjørelse 5): hver kopi som erstatter en annens element, er koblet til elementet den erstattet.
    for (const b of byttet) {
      const rad = b.type === "MODULE"
        ? await prisma.module.findUniqueOrThrow({ where: { id: b.newId }, select: { copiedFromId: true } })
        : await prisma.courseSection.findUniqueOrThrow({ where: { id: b.newId }, select: { copiedFromId: true } });
      expect(rad.copiedFromId, `${b.type} ${b.newId}`).toBe(b.oldId);
    }
    // #1163: kopien av seksjonen der bare tittelen endret seg — v1 er det deltakerne så (med den gamle tittelen, aktiv), v2 fila.
    const tittelKopi = await prisma.courseSection.findUniqueOrThrow({ where: { id: byttet[3]!.newId }, select: { activeVersion: { select: { versionNo: true, title: true } }, versions: { orderBy: { versionNo: "asc" }, select: { title: true, publishedAt: true } } } });
    expect(tittelKopi.activeVersion?.versionNo).toBe(1);
    expect(JSON.parse(tittelKopi.activeVersion!.title!).nb).toBe(`Tittel del ${stempel}`);
    expect(tittelKopi.versions.map((v) => [JSON.parse(v.title!).nb, v.publishedAt !== null])).toEqual([[`Tittel del ${stempel}`, true], [`Tittel del ${stempel} (ny tittel)`, false]]);
    // Kopien av utkastet har fila sin tittel, og bare én versjon (ingen levende å kopiere).
    const utkastKopi = await prisma.courseSection.findUniqueOrThrow({ where: { id: byttet[4]!.newId }, select: { title: true, activeVersionId: true, versions: { select: { versionNo: true } } } });
    expect(JSON.parse(utkastKopi.title).nb).toBe(`Admins utkast ${stempel} (ny tittel)`);
    expect(utkastKopi.activeVersionId).toBeNull();
    expect(utkastKopi.versions).toHaveLength(1);
    const nyAdmins = byttet[0]!.newId; const nyDelt = byttet[1]!.newId; const nyModul = byttet[2]!.newId;
    const smoBruker = await prisma.user.findUniqueOrThrow({ where: { externalId: smo["x-user-id"] }, select: { id: true } });

    // Kopien av administratorens seksjon: v1 = den levende teksten, publisert; v2 = fila, lagt klar. Eier: fagansvarlig.
    const kopi = await prisma.courseSection.findUniqueOrThrow({ where: { id: nyAdmins }, select: { activeVersionId: true, archivedAt: true, versions: { orderBy: { versionNo: "asc" }, select: { id: true, versionNo: true, publishedAt: true, bodyMarkdown: true } } } });
    // v1 = den LEVENDE (v1 hos administratoren), ikke rettingen som ligger som utkast (v2).
    expect(kopi.versions.map((v) => [v.versionNo, v.publishedAt !== null, JSON.parse(v.bodyMarkdown).nb])).toEqual([[1, true, "Administratorens tekst."], [2, false, "Justert av fagansvarlig."]]);
    expect(kopi.activeVersionId).toBe(kopi.versions[0]!.id);
    expect(await prisma.contentOwner.count({ where: { contentType: "SECTION", contentId: nyAdmins, userId: smoBruker.id } })).toBe(1);
    // «Lest» fulgte med; deltakeren ser den levende teksten på kopien.
    expect(await prisma.courseSectionRead.count({ where: { courseId: smoKurs, sectionId: nyAdmins } })).toBe(1);
    const sett = await request(app).get(`/api/courses/${smoKurs}/sections/${nyAdmins}`).set(deltaker);
    expect(sett.status).toBe(200);
    expect(sett.body.html).toContain("Administratorens tekst.");
    // Det gamle: ute av kurset og arkivert (ingen andre kurs brukte det), ikke slettet. Teksten urørt.
    const gammelAdmins = await prisma.courseSection.findUniqueOrThrow({ where: { id: adminsSeksjon }, select: { archivedAt: true, activeVersionId: true, versions: { select: { versionNo: true } } } });
    expect(gammelAdmins.archivedAt).not.toBeNull();
    expect(gammelAdmins.activeVersionId).toBeNull();
    expect(gammelAdmins.versions).toHaveLength(2);
    // Den delte seksjonen: byttet ut her, men IKKE arkivert — det andre kurset bruker den fortsatt.
    expect(await prisma.courseSection.findUniqueOrThrow({ where: { id: deltSeksjon }, select: { archivedAt: true } })).toMatchObject({ archivedAt: null });
    expect(await prisma.courseItem.count({ where: { courseId: annet.body.course.id, sectionId: deltSeksjon } })).toBe(1);
    // Modulen: kopi med v1 publisert (det deltakerne ser) og v2 lagt klar med fila sin oppgave; den gamle arkivert.
    const modulKopi = await prisma.module.findUniqueOrThrow({ where: { id: nyModul }, select: { activeVersionId: true, versions: { orderBy: { versionNo: "asc" }, select: { id: true, versionNo: true, publishedAt: true, taskText: true } } } });
    expect(modulKopi.versions.map((v) => [v.versionNo, v.publishedAt !== null])).toEqual([[1, true], [2, false]]);
    expect(modulKopi.activeVersionId).toBe(modulKopi.versions[0]!.id);
    expect(JSON.parse(modulKopi.versions[1]!.taskText!).nb).toBe("Justert oppgave.");
    expect(await prisma.contentOwner.count({ where: { contentType: "MODULE", contentId: nyModul, userId: smoBruker.id } })).toBe(1);
    expect((await prisma.module.findUniqueOrThrow({ where: { id: adminsModul }, select: { archivedAt: true } })).archivedAt).not.toBeNull();
    // Kurset: fortsatt publisert, rekkefølgen som i fila, med kopiene.
    const rekke = await prisma.courseItem.findMany({ where: { courseId: smoKurs }, orderBy: { sortOrder: "asc" }, select: { sectionId: true, moduleId: true } });
    expect(rekke.map((i) => i.sectionId ?? i.moduleId)).toEqual([egenId, nyAdmins, nyDelt, nyModul, uendretSeksjon, gammel.id, uendretModul, byttet[3]!.newId, byttet[4]!.newId]);
    expect((await prisma.course.findUniqueOrThrow({ where: { id: smoKurs }, select: { publishedAt: true } })).publishedAt).not.toBeNull();
    // Revisjonssporet på kopien peker på det den erstattet.
    const spor = await prisma.auditEvent.findFirst({ where: { entityId: nyAdmins, action: "section_imported" }, select: { metadataJson: true } });
    expect(JSON.parse(spor!.metadataJson)).toMatchObject({ replacedUnowned: adminsSeksjon, liveCopied: true, readsCopied: 1 });

    // Administratoren går forbi eierskapsvakta: ingenting byttes ut.
    const ut2 = await request(app).get(`/api/admin/content/courses/${smoKurs}/export-package`).set(admin);
    const somAdmin = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: JSON.parse(JSON.stringify(ut2.body.envelope ?? ut2.body)), mode: "updateExisting", targetId: smoKurs });
    expect(somAdmin.status, JSON.stringify(somAdmin.body).slice(0, 400)).toBe(201);
    expect(somAdmin.body.summary.replacedUnownedIds).toEqual([]);
    expect(somAdmin.body.summary.keptUnownedIds).toEqual([]);
    await prisma.courseGroupAssignment.deleteMany({ where: { classId: klasse.id } });
    await prisma.class.delete({ where: { id: klasse.id } });
  });

  it("en seksjon uten levende versjon: bare tittelen endret i fila er en endring — ny versjon og ny tittel", async () => {
    // Et upublisert kurs med en utkastseksjon (ingen aktiv versjon): tittelen følger fila (#931).
    const utkast = await request(app).post("/api/admin/content/sections").set(admin).send({ title: tre(`Utkastdel ${stempel}`), bodyMarkdown: tre("Utkasttekst."), draft: true });
    expect(utkast.status).toBe(201);
    const utkastId = utkast.body.section.id as string;
    expect((await prisma.courseSection.findUniqueOrThrow({ where: { id: utkastId }, select: { activeVersionId: true } })).activeVersionId).toBeNull();
    const kurs = await request(app).post("/api/admin/content/courses").set(admin).send({ title: tre(`Utkastkurs ${stempel}`) });
    const kursId = kurs.body.course.id as string;
    expect((await request(app).put(`/api/admin/content/courses/${kursId}/items`).set(admin).send(await withRevision(kursId, { items: [{ type: "SECTION", sectionId: utkastId }, { type: "MODULE", moduleId: m1 }] }))).status).toBe(204);
    const ut = await request(app).get(`/api/admin/content/courses/${kursId}/export-package`).set(admin);
    const fil = JSON.parse(JSON.stringify(ut.body.envelope ?? ut.body));
    fil.course.course.items[0].section.title = tre(`Utkastdel ${stempel} (ny tittel)`);
    const svar = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: kursId });
    expect(svar.status, JSON.stringify(svar.body).slice(0, 400)).toBe(201);
    expect(svar.body.summary).toMatchObject({ updatedSections: 1, unchangedIds: [m1] });
    const rad = await prisma.courseSection.findUniqueOrThrow({ where: { id: utkastId }, select: { title: true, versions: { select: { versionNo: true } } } });
    expect(JSON.parse(rad.title).nb).toBe(`Utkastdel ${stempel} (ny tittel)`);
    expect(rad.versions).toHaveLength(2);
  });

  it("etter oppdateringen: seksjonen meldes med nyere utkast, og «publiser» gjør den nye versjonen levende for deltakeren", async () => {
    const del = await seksjon(`Publiseres etterpå ${stempel}`, "Gammel tekst som deltakeren ser.");
    // #1164: et nytt kurs er begrenset som standard; fiksturen trenger et åpent kurs og sier det.
    const kurs = await request(app).post("/api/admin/content/courses").set(admin).send({ title: tre(`Publiseringskurs ${stempel}`), enrollmentPolicy: "OPEN" });
    const kursId = kurs.body.course.id as string;
    expect((await request(app).put(`/api/admin/content/courses/${kursId}/items`).set(admin).send(await withRevision(kursId, { items: [{ type: "SECTION", sectionId: del }, { type: "MODULE", moduleId: m1 }] }))).status).toBe(204);
    expect((await request(app).post(`/api/admin/content/courses/${kursId}/publish`).set(admin)).status).toBe(200);
    expect((await readSection(app, deltaker, kursId, del)).status).toBe(204);
    const ut = await request(app).get(`/api/admin/content/courses/${kursId}/export-package`).set(admin);
    const fil = JSON.parse(JSON.stringify(ut.body.envelope ?? ut.body));
    fil.course.course.items[0].section.bodyMarkdown = tre("Ny tekst lagt klar av oppdateringen.");
    expect((await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: kursId })).status).toBe(201);

    // Admin ser at en nyere versjon ligger klar; deltakeren ser fortsatt den gamle.
    const detalj = await request(app).get(`/api/admin/content/sections/${del}`).set(admin);
    expect(detalj.body.section).toMatchObject({ hasUnpublishedChanges: true });
    const liste = await request(app).get("/api/admin/content/sections").set(admin);
    expect((liste.body.sections as Array<{ id: string; lifecycle: string }>).find((x) => x.id === del)!.lifecycle).toBe("published_with_draft");
    expect((await request(app).get(`/api/courses/${kursId}/sections/${del}`).set(deltaker)).body.html).toContain("Gammel tekst");

    // «Publiser ny versjon» er det vanlige publiseringskallet: nyeste versjon blir levende.
    const pub = await request(app).post(`/api/admin/content/sections/${del}/publish`).set(admin);
    expect(pub.status, JSON.stringify(pub.body).slice(0, 300)).toBe(200);
    expect(pub.body.section).toMatchObject({ hasUnpublishedChanges: false });
    expect((await request(app).get(`/api/courses/${kursId}/sections/${del}`).set(deltaker)).body.html).toContain("Ny tekst lagt klar");
    // Kurset er fortsatt publisert, og «lest» står.
    expect((await prisma.course.findUniqueOrThrow({ where: { id: kursId }, select: { publishedAt: true } })).publishedAt).not.toBeNull();
    const bruker = await prisma.user.findUniqueOrThrow({ where: { externalId: deltaker["x-user-id"] }, select: { id: true } });
    expect(await prisma.courseSectionRead.count({ where: { courseId: kursId, sectionId: del, userId: bruker.id } })).toBe(1);
  });

  it("en fil fra et annet kurs avvises, og uten targetId avvises forespørselen", async () => {
    const annet = await request(app).post("/api/admin/content/courses").set(admin).send({ title: tre(`Annet kurs ${stempel}`) });
    const fil = JSON.parse(JSON.stringify(eksport));
    const feil = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: annet.body.course.id });
    expect(feil.status).toBe(400);
    expect(JSON.stringify(feil.body)).toContain("different course");
    const utenMaal = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting" });
    expect(utenMaal.status).toBe(400);

    // Riktig kurs, men et element som peker på en seksjon kurset ikke har: fila passer ikke.
    const versjonerFoer = await prisma.courseSectionVersion.count({ where: { sectionId: s1 } });
    const fremmed = JSON.parse(JSON.stringify(eksport));
    fremmed.course.course.items[0].origin = { sectionId: s2 + "-fremmed" };
    const passerIkke = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fremmed, mode: "updateExisting", targetId: courseId });
    expect(passerIkke.status).toBe(400);
    expect(JSON.stringify(passerIkke.body)).toContain("does not match this course");
    // Ingenting ble skrevet: like mange versjoner på første seksjon som før.
    expect(await prisma.courseSectionVersion.count({ where: { sectionId: s1 } })).toBe(versjonerFoer);
  });

  it("#1177 skive 2: bare modulens tittel endret i fila er en endring for forfatterens egen modul — ny versjon med tittelen", async () => {
    const ut = await request(app).get(`/api/admin/content/courses/${courseId}/export-package`).set(admin);
    expect(ut.status).toBe(200);
    const fil = JSON.parse(JSON.stringify(ut.body.envelope ?? ut.body));
    const modulItem = (fil.course.course.items as Array<any>).find((it) => it.type === "MODULE");
    const nyTittel = tre(`Testen omdøpt ${stempel}`);
    modulItem.module.module.title = nyTittel;
    const før = await prisma.moduleVersion.count({ where: { moduleId: m1 } });
    const svar = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "updateExisting", targetId: courseId });
    expect(svar.status, JSON.stringify(svar.body).slice(0, 400)).toBe(201);
    expect(svar.body.summary.unchangedIds).not.toContain(m1);
    expect(await prisma.moduleVersion.count({ where: { moduleId: m1 } })).toBe(før + 1);
    const nyeste = await prisma.moduleVersion.findFirstOrThrow({ where: { moduleId: m1 }, orderBy: { versionNo: "desc" }, select: { title: true } });
    expect(JSON.parse(nyeste.title ?? "null")).toEqual(nyTittel);
  });

  it("en fil uten identiteter importeres som nytt kurs, som før", async () => {
    const fil = JSON.parse(JSON.stringify(eksport));
    delete fil.course.course.origin;
    for (const it of fil.course.course.items) delete it.origin;
    const svar = await request(app).post("/api/admin/content/courses/import").set(admin).send({ payload: fil, mode: "createNew" });
    expect(svar.status, JSON.stringify(svar.body).slice(0, 300)).toBe(201);
    expect(svar.body.courseId).not.toBe(courseId);
    expect(svar.body.summary).toBeUndefined();
  });
});
