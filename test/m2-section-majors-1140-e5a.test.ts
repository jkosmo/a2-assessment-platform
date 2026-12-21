// #1140 etappe 5a (doc/design/PLAN_1140_E5.md): tall på seksjonsversjoner, raden per kurs og seksjon, og versjonen på lesingen.
//
// 5a endrer ingen regel: alle kurs står på hovedversjon 1, og da viser kurset seksjonens levende versjon, som før. Testene her
// viser (a) at tallene og radene skrives på hver vei inn, (b) at lesingen får versjonen, og (c) at regelen for hvilken versjon et
// kurs viser, virker når et kurs står på en ANNEN hovedversjon enn den levende. Den tilstanden kan ingen rute lage før 5b, så den
// settes rett i databasen. Hver regel har en kontroll som viser at det riktige slipper gjennom.
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { createCourseRepository } from "../src/modules/course/courseRepository.js";
import { planSectionNumbers } from "../src/modules/course/sectionVersioning.js";
import { sectionsOnAnotherMajor } from "../src/modules/course/participantSectionVersion.js";

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin", "x-user-roles": "ADMINISTRATOR" };
const deltaker = { "x-user-id": `deltaker-e5a-${RUN}`, "x-user-email": `deltaker.e5a.${RUN}@company.test`, "x-user-name": "Deltaker", "x-user-roles": "PARTICIPANT", "x-locale": "nb" };
const tre = (text: string) => ({ nb: text, nn: text, "en-GB": text });
let seq = 0;
const tag = (name: string) => `e5a ${name} ${RUN}-${seq++}`;
const show = (res: { body: unknown }) => JSON.stringify(res.body).slice(0, 400);

afterAll(async () => {
  await prisma.$disconnect();
});

async function createSection(title: string, body: string, draft = false) {
  const res = await request(app).post("/api/admin/content/sections").set(admin).send({ title: tre(title), bodyMarkdown: tre(body), ...(draft ? { draft: true } : {}) });
  expect(res.status, show(res)).toBe(201);
  return res.body.section.id as string;
}

async function saveAndPublish(sectionId: string, title: string, body: string) {
  const tab = (await request(app).get(`/api/admin/content/sections/${sectionId}`).set(admin)).body.section as { versionNo: number; title: string };
  const saved = await request(app).put(`/api/admin/content/sections/${sectionId}`).set(admin).send({ title: tre(title), bodyMarkdown: tre(body), expectedVersionNo: tab.versionNo, expectedTitle: tab.title });
  expect(saved.status, show(saved)).toBe(200);
  const published = await request(app).post(`/api/admin/content/sections/${sectionId}/publish`).set(admin).send({});
  expect(published.status, show(published)).toBe(200);
}

const numbers = async (sectionId: string) =>
  (await prisma.courseSectionVersion.findMany({ where: { sectionId }, orderBy: { versionNo: "asc" }, select: { versionNo: true, versionMajor: true, versionMinor: true, publishedAt: true } })).map(
    (v) => `v${v.versionNo}=${v.versionMajor === null ? "-" : `${v.versionMajor}.${v.versionMinor}`}`,
  );

/** Et publisert, åpent kurs laget gjennom rutene, så elementradene og radene per seksjon skrives av koden. */
async function courseThroughRoutes(sectionIds: string[]) {
  const created = await request(app).post("/api/admin/content/courses").set(admin).send({ title: tre(tag("kurs")), enrollmentPolicy: "OPEN" });
  expect(created.status, show(created)).toBe(201);
  const courseId = created.body.course.id as string;
  const items = await request(app).put(`/api/admin/content/courses/${courseId}/items`).set(admin).send({ items: sectionIds.map((sectionId) => ({ type: "SECTION", sectionId })) });
  expect(items.status, show(items)).toBe(204);
  await prisma.course.update({ where: { id: courseId }, data: { publishedAt: new Date() } });
  return courseId;
}

const requirements = (courseId: string) =>
  prisma.courseSectionRequirement.findMany({ where: { courseId }, orderBy: { sectionId: "asc" }, select: { sectionId: true, shownSectionMajor: true, minSectionMajor: true } });

async function reader(courseId: string, sectionId: string) {
  const res = await request(app).get(`/api/courses/${courseId}/sections/${sectionId}`).set(deltaker);
  expect(res.status, show(res)).toBe(200);
  return res.body as { title: string; html: string; sectionVersionId: string };
}

const markRead = (courseId: string, sectionId: string, sectionVersionId: string) =>
  request(app).post(`/api/courses/${courseId}/sections/${sectionId}/read`).set(deltaker).send({ sectionVersionId });

const userId = async () => (await prisma.user.findFirstOrThrow({ where: { email: deltaker["x-user-email"] }, select: { id: true } })).id;

/**
 * Tilstanden 5b vil lage: seksjonen har en hovedversjon 2 som er levende, og versjonene fra før er hovedversjon 1. Settes rett i
 * databasen, fordi ingen rute kan lage en hovedversjon i 5a.
 */
async function makeNewestVersionMajorTwo(sectionId: string) {
  const live = await prisma.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersionId: true } });
  await prisma.courseSectionVersion.update({ where: { id: live.activeVersionId as string }, data: { versionMajor: 2, versionMinor: 0 } });
}

describe("#1140 etappe 5a: seksjonsversjoner får tall der de blir levende", () => {
  it("opprettet publisert blir 1.0, hver publisering etterpå neste mindre, og et utkast får ikke tall", async () => {
    const sectionId = await createSection(tag("tall"), "Første.");
    expect(await numbers(sectionId)).toEqual(["v1=1.0"]);
    await saveAndPublish(sectionId, tag("tall to"), "Andre.");
    expect(await numbers(sectionId)).toEqual(["v1=1.0", "v2=1.1"]);

    // Et lagret utkast over den publiserte: ingen tall før det publiseres.
    const tab = (await request(app).get(`/api/admin/content/sections/${sectionId}`).set(admin)).body.section as { versionNo: number; title: string };
    const saved = await request(app).put(`/api/admin/content/sections/${sectionId}`).set(admin).send({ title: tre(tag("utkast")), bodyMarkdown: tre("Utkast."), expectedVersionNo: tab.versionNo, expectedTitle: tab.title });
    expect(saved.status, show(saved)).toBe(200);
    expect(await numbers(sectionId)).toEqual(["v1=1.0", "v2=1.1", "v3=-"]);
  });

  it("en seksjon opprettet som utkast blir 1.0 først ved den første publiseringen, uansett hvor mange utkast som kom før", async () => {
    const sectionId = await createSection(tag("utkast først"), "Utkast.", true);
    expect(await numbers(sectionId)).toEqual(["v1=-"]);
    await saveAndPublish(sectionId, tag("utkast først to"), "Publisert.");
    // v1 var aldri ute: den står uten tall, og den første som publiseres, er 1.0.
    expect(await numbers(sectionId)).toEqual(["v1=-", "v2=1.0"]);
  });

  it("publiseres samme versjon på nytt, beholder den tallet (kontroll: ingen ny rad, ingen økning)", async () => {
    const sectionId = await createSection(tag("på nytt"), "Tekst.");
    const again = await request(app).post(`/api/admin/content/sections/${sectionId}/publish`).set(admin).send({});
    expect(again.status, show(again)).toBe(200);
    expect(await numbers(sectionId)).toEqual(["v1=1.0"]);
  });

  it("en versjon en gammel container publiserte uten tall, får tall før den neste (i løpenummerrekkefølge)", async () => {
    const sectionId = await createSection(tag("gammel container"), "Første.");
    // Gammel kode: ny versjon, publiseringsdato og pekeren flyttet, uten tall.
    const old = await prisma.courseSectionVersion.create({ data: { sectionId, versionNo: 2, title: JSON.stringify(tre("Gammel")), bodyMarkdown: JSON.stringify(tre("Gammel.")), publishedAt: new Date() } });
    await prisma.courseSection.update({ where: { id: sectionId }, data: { activeVersionId: old.id } });
    expect(await numbers(sectionId)).toEqual(["v1=1.0", "v2=-"]);
    await saveAndPublish(sectionId, tag("ny kode"), "Tredje.");
    expect(await numbers(sectionId)).toEqual(["v1=1.0", "v2=1.1", "v3=1.2"]);
  });

  it("planSectionNumbers: ren regel (første er 1.0, tall som er gitt står, utkast hoppes over)", () => {
    const row = (id: string, versionNo: number, publishedAt: Date | null, number: [number, number] | null) => ({ id, versionNo, publishedAt, versionMajor: number?.[0] ?? null, versionMinor: number?.[1] ?? null });
    const now = new Date();
    expect([...planSectionNumbers([row("a", 1, null, null)], "a")]).toEqual([["a", { major: 1, minor: 0 }]]);
    expect([...planSectionNumbers([row("a", 1, now, [1, 0]), row("b", 2, null, null), row("c", 3, null, null)], "c")]).toEqual([["c", { major: 1, minor: 1 }]]);
    // Høyeste er 2.3: neste er 2.4, ikke 1.x.
    expect([...planSectionNumbers([row("a", 1, now, [1, 0]), row("b", 2, now, [2, 3]), row("c", 3, null, null)], "c")]).toEqual([["c", { major: 2, minor: 4 }]]);
    // Versjonen som aktiveres, har tall: ingenting nytt gis.
    expect([...planSectionNumbers([row("a", 1, now, [1, 0])], "a")]).toEqual([]);
  });
});

describe("#1140 etappe 5a: raden per kurs og seksjon følger elementlista", () => {
  it("en seksjon som legges i et kurs, får rad (vist 1, krav 1); raden overlever at lista lagres på nytt, og går når seksjonen tas ut", async () => {
    const a = await createSection(tag("rad a"), "A.");
    const b = await createSection(tag("rad b"), "B.");
    const courseId = await courseThroughRoutes([a]);
    expect(await requirements(courseId)).toEqual([{ sectionId: a, shownSectionMajor: 1, minSectionMajor: 1 }]);
    const first = await prisma.courseSectionRequirement.findFirstOrThrow({ where: { courseId, sectionId: a }, select: { id: true } });

    // Lista lagres på nytt med en seksjon til: elementradene slettes og lages på nytt, raden for A er den samme.
    const revision = (await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { contentRevision: true } })).contentRevision;
    const both = await request(app).put(`/api/admin/content/courses/${courseId}/items`).set(admin).send({ items: [{ type: "SECTION", sectionId: b }, { type: "SECTION", sectionId: a }], expectedRevision: revision, courseVersion: "minor" });
    expect(both.status, show(both)).toBe(204);
    expect((await requirements(courseId)).map((r) => r.sectionId).sort()).toEqual([a, b].sort());
    expect((await prisma.courseSectionRequirement.findFirstOrThrow({ where: { courseId, sectionId: a }, select: { id: true } })).id).toBe(first.id);

    // A tas ut: raden går, B står.
    const revision2 = (await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { contentRevision: true } })).contentRevision;
    const onlyB = await request(app).put(`/api/admin/content/courses/${courseId}/items`).set(admin).send({ items: [{ type: "SECTION", sectionId: b }], expectedRevision: revision2, courseVersion: "minor" });
    expect(onlyB.status, show(onlyB)).toBe(204);
    expect((await requirements(courseId)).map((r) => r.sectionId)).toEqual([b]);
  });

  it("«Dupliser kurs» tar kildens rad, ikke seksjonens nåværende hovedversjon", async () => {
    const sectionId = await createSection(tag("dupliser"), "Tekst.");
    const source = await courseThroughRoutes([sectionId]);
    // Kilden står på 1 mens seksjonen har fått hovedversjon 2 (tilstanden 5b lager).
    await makeNewestVersionMajorTwo(sectionId);
    const copy = await request(app).post(`/api/admin/content/courses/${source}/duplicate`).set(admin);
    expect(copy.status, show(copy)).toBe(201);
    const copyId = (copy.body.course?.id ?? copy.body.courseId) as string;
    const rows = await prisma.courseSectionRequirement.findMany({ where: { courseId: copyId }, select: { shownSectionMajor: true, minSectionMajor: true } });
    // «Dupliser» kopierer seksjonen eller peker på den samme, avhengig av eierskap; har kopien seksjonen, står den som kilden.
    const sameSection = await prisma.courseItem.count({ where: { courseId: copyId, sectionId } });
    if (sameSection > 0) expect(rows).toEqual([{ shownSectionMajor: 1, minSectionMajor: 1 }]);
    else expect(rows.length).toBe(1);

    // Kontroll: et NYTT kurs med samme seksjon får seksjonens nåværende hovedversjon.
    const fresh = await courseThroughRoutes([sectionId]);
    expect(await requirements(fresh)).toEqual([{ sectionId, shownSectionMajor: 2, minSectionMajor: 2 }]);
  });
});

describe("#1140 etappe 5a: kurset viser sin hovedversjon av seksjonen", () => {
  it("alle står på 1: leseren gir den levende versjonen, som før (det 5a lover)", async () => {
    const sectionId = await createSection(tag("som før"), "Første tekst.");
    const courseId = await courseThroughRoutes([sectionId]);
    await saveAndPublish(sectionId, tag("som før to"), "Andre tekst.");
    const live = await prisma.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersionId: true } });
    const seen = await reader(courseId, sectionId);
    expect(seen.sectionVersionId).toBe(live.activeVersionId);
    expect(seen.html).toContain("Andre tekst.");
    // Øyeblikksbildet ved kursversjon sier det samme.
    expect(await createCourseRepository(prisma).findSectionVersions(courseId)).toEqual({ [sectionId]: live.activeVersionId });
  });

  it("et kurs på hovedversjon 1 viser den nyeste 1.x mens den levende er 2.0: tekst, tittel i leseren og i kurslista, øyeblikksbilde og «merk lest»", async () => {
    const gammel = tag("eldre linje");
    const ny = tag("nyere linje");
    const sectionId = await createSection(tag("start"), "Start.");
    await saveAndPublish(sectionId, gammel, "Tekst i 1.1.");
    const kursPaaEn = await courseThroughRoutes([sectionId]);
    await saveAndPublish(sectionId, ny, "Tekst i 2.0.");
    await makeNewestVersionMajorTwo(sectionId);
    // Kontrollkurset legges til ETTER at seksjonen fikk hovedversjon 2: det står på 2.
    const kursPaaTo = await courseThroughRoutes([sectionId]);
    expect(await requirements(kursPaaEn)).toEqual([{ sectionId, shownSectionMajor: 1, minSectionMajor: 1 }]);
    expect(await requirements(kursPaaTo)).toEqual([{ sectionId, shownSectionMajor: 2, minSectionMajor: 2 }]);

    const v11 = await prisma.courseSectionVersion.findFirstOrThrow({ where: { sectionId, versionMajor: 1, versionMinor: 1 }, select: { id: true } });
    const v20 = await prisma.courseSectionVersion.findFirstOrThrow({ where: { sectionId, versionMajor: 2 }, select: { id: true } });

    const paaEn = await reader(kursPaaEn, sectionId);
    expect(paaEn.sectionVersionId).toBe(v11.id);
    expect(paaEn.html).toContain("Tekst i 1.1.");
    expect(paaEn.title).toBe(gammel);
    const paaTo = await reader(kursPaaTo, sectionId);
    expect(paaTo.sectionVersionId).toBe(v20.id);
    expect(paaTo.html).toContain("Tekst i 2.0.");
    expect(paaTo.title).toBe(ny);

    // Tittelen i kursets elementliste følger samme regel.
    const titleIn = async (courseId: string) => {
      const res = await request(app).get(`/api/courses/${courseId}`).set(deltaker);
      expect(res.status, show(res)).toBe(200);
      return (res.body.course.items as Array<{ sectionId?: string; title: string }>).find((i) => i.sectionId === sectionId)?.title;
    };
    expect(await titleIn(kursPaaEn)).toBe(gammel);
    expect(await titleIn(kursPaaTo)).toBe(ny);

    // Øyeblikksbildet: det kurset viser, ikke den felles levende.
    expect(await createCourseRepository(prisma).findSectionVersions(kursPaaEn)).toEqual({ [sectionId]: v11.id });
    expect(await createCourseRepository(prisma).findSectionVersions(kursPaaTo)).toEqual({ [sectionId]: v20.id });

    // «Merk lest»: kurset på 1 godtar sin versjon og avviser den levende; kurset på 2 omvendt.
    const feil = await markRead(kursPaaEn, sectionId, v20.id);
    expect(feil.status).toBe(409);
    expect(feil.body.error).toBe("section_version_changed");
    expect((await markRead(kursPaaEn, sectionId, v11.id)).status).toBe(204);
    expect((await markRead(kursPaaTo, sectionId, v11.id)).status).toBe(409);
    expect((await markRead(kursPaaTo, sectionId, v20.id)).status).toBe(204);

    // Lesingene husker versjonen og hovedversjonen.
    const reads = await prisma.courseSectionRead.findMany({ where: { userId: await userId(), sectionId }, orderBy: { readMajor: "asc" }, select: { courseId: true, sectionVersionId: true, readMajor: true } });
    expect(reads).toEqual([
      { courseId: kursPaaEn, sectionVersionId: v11.id, readMajor: 1 },
      { courseId: kursPaaTo, sectionVersionId: v20.id, readMajor: 2 },
    ]);
  });

  it("uten rad for kurset og seksjonen (kurs skrevet av gammel kode), og for en levende versjon uten tall: den levende vises", async () => {
    const sectionId = await createSection(tag("uten rad"), "Første.");
    await saveAndPublish(sectionId, tag("uten rad to"), "Levende.");
    await makeNewestVersionMajorTwo(sectionId);
    // Kurset lages rett i databasen, uten rad.
    const utenRad = await prisma.course.create({
      data: { title: JSON.stringify(tre(tag("kurs uten rad"))), publishedAt: new Date(), enrollmentPolicy: "OPEN", items: { create: [{ itemType: "SECTION", sectionId, sortOrder: 0 }] } },
      select: { id: true },
    });
    expect((await reader(utenRad.id, sectionId)).html).toContain("Levende.");

    // En levende versjon uten tall (gammel container): kurset har rad (1), men den levende gjelder.
    const other = await createSection(tag("uten tall"), "Første.");
    const courseId = await courseThroughRoutes([other]);
    const old = await prisma.courseSectionVersion.create({ data: { sectionId: other, versionNo: 2, title: JSON.stringify(tre("Uten tall")), bodyMarkdown: JSON.stringify(tre("Publisert av gammel kode.")), publishedAt: new Date() } });
    await prisma.courseSection.update({ where: { id: other }, data: { activeVersionId: old.id } });
    const seen = await reader(courseId, other);
    expect(seen.sectionVersionId).toBe(old.id);
    expect(seen.html).toContain("Publisert av gammel kode.");
    expect((await markRead(courseId, other, old.id)).status).toBe(204);
    // Versjonen har ikke tall: lesingen står som «ukjent hovedversjon», men med versjonen.
    expect(await prisma.courseSectionRead.findFirstOrThrow({ where: { userId: await userId(), courseId, sectionId: other }, select: { sectionVersionId: true, readMajor: true } })).toEqual({ sectionVersionId: old.id, readMajor: 0 });
  });

  it("en eldre versjon med tall, men uten publiseringsdato (rader fra før 2.101.0), vises fortsatt i kurset som står på den", async () => {
    const sectionId = await createSection(tag("uten dato"), "Tekst i 1.0.");
    const courseId = await courseThroughRoutes([sectionId]);
    const v10 = await prisma.courseSectionVersion.findFirstOrThrow({ where: { sectionId, versionMajor: 1 }, select: { id: true } });
    await saveAndPublish(sectionId, tag("uten dato to"), "Tekst i 2.0.");
    await makeNewestVersionMajorTwo(sectionId);
    // Slik eldre rader kan se ut: tallet er der (tilbakefyllingen), datoen mangler.
    await prisma.courseSectionVersion.update({ where: { id: v10.id }, data: { publishedAt: null } });
    const seen = await reader(courseId, sectionId);
    expect(seen.sectionVersionId).toBe(v10.id);
    expect(seen.html).toContain("Tekst i 1.0.");
  });

  it("sectionsOnAnotherMajor: ren regel (bare en kjent, annen hovedversjon enn den levende gir et oppslag)", () => {
    const live = (id: string, versionMajor: number | null) => ({ id, activeVersion: { id: `${id}-v`, versionMajor } });
    const shown = new Map([["a", 1], ["b", 2], ["c", 1], ["e", 1]]);
    expect(sectionsOnAnotherMajor([live("a", 2), live("b", 2), live("c", null), live("d", 2), { id: "e", activeVersion: null }], shown)).toEqual([{ sectionId: "a", major: 1 }]);
  });
});

describe("#1140 etappe 5a: lesingen husker versjonen", () => {
  it("en ny lesing får versjonen og hovedversjonen; en lesing fra før 5a (uten versjon) får den når deltakeren leser på nytt, uten ny rad og uten nytt tidspunkt", async () => {
    const sectionId = await createSection(tag("lesing"), "Tekst.");
    const courseId = await courseThroughRoutes([sectionId]);
    const seen = await reader(courseId, sectionId);
    expect((await markRead(courseId, sectionId, seen.sectionVersionId)).status).toBe(204);
    const id = await userId();
    expect(await prisma.courseSectionRead.findMany({ where: { userId: id, sectionId }, select: { sectionVersionId: true, readMajor: true } })).toEqual([{ sectionVersionId: seen.sectionVersionId, readMajor: 1 }]);

    // En rad slik den var før 5a: ingen versjon, `readMajor` 0, og et gammelt tidspunkt.
    const other = await createSection(tag("gammel lesing"), "Tekst.");
    const otherCourse = await courseThroughRoutes([other]);
    const before = new Date(Date.now() - 86_400_000);
    await prisma.courseSectionRead.create({ data: { userId: id, courseId: otherCourse, sectionId: other, readAt: before } });
    const otherSeen = await reader(otherCourse, other);
    expect((await markRead(otherCourse, other, otherSeen.sectionVersionId)).status).toBe(204);
    const rows = await prisma.courseSectionRead.findMany({ where: { userId: id, sectionId: other }, select: { sectionVersionId: true, readMajor: true, readAt: true } });
    expect(rows).toEqual([{ sectionVersionId: otherSeen.sectionVersionId, readMajor: 1, readAt: before }]);
  });

  it("en lesing av en NYERE hovedversjon i samme kurs blir en ny rad; den gamle står med versjonen og tidspunktet sitt", async () => {
    const sectionId = await createSection(tag("ny rad"), "Tekst i 1.0.");
    const courseId = await courseThroughRoutes([sectionId]);
    const first = await reader(courseId, sectionId);
    expect((await markRead(courseId, sectionId, first.sectionVersionId)).status).toBe(204);
    const id = await userId();
    const firstRow = await prisma.courseSectionRead.findFirstOrThrow({ where: { userId: id, courseId, sectionId }, select: { id: true, readAt: true } });

    // Tilstanden 5b lager: seksjonen får 2.0, og kurset tar den i bruk.
    await saveAndPublish(sectionId, tag("ny rad to"), "Tekst i 2.0.");
    await makeNewestVersionMajorTwo(sectionId);
    await prisma.courseSectionRequirement.updateMany({ where: { courseId, sectionId }, data: { shownSectionMajor: 2 } });
    const second = await reader(courseId, sectionId);
    expect(second.html).toContain("Tekst i 2.0.");
    expect((await markRead(courseId, sectionId, second.sectionVersionId)).status).toBe(204);

    const rows = await prisma.courseSectionRead.findMany({ where: { userId: id, courseId, sectionId }, orderBy: { readMajor: "asc" }, select: { id: true, sectionVersionId: true, readMajor: true, readAt: true } });
    expect(rows.map((row) => [row.sectionVersionId, row.readMajor])).toEqual([[first.sectionVersionId, 1], [second.sectionVersionId, 2]]);
    expect(rows[0]).toMatchObject({ id: firstRow.id, readAt: firstRow.readAt });

    // En versjon uten tall (gammel container publiserer under utrullingen) leses over raden med hovedversjon 2: raden får
    // versjonen, og hovedversjonen senkes ikke.
    const old = await prisma.courseSectionVersion.create({ data: { sectionId, versionNo: 3, title: JSON.stringify(tre("Uten tall")), bodyMarkdown: JSON.stringify(tre("Uten tall.")), publishedAt: new Date() } });
    await prisma.courseSection.update({ where: { id: sectionId }, data: { activeVersionId: old.id } });
    expect((await markRead(courseId, sectionId, old.id)).status).toBe(204);
    expect(await prisma.courseSectionRead.findFirstOrThrow({ where: { userId: id, courseId, sectionId, readMajor: 2 }, select: { sectionVersionId: true } })).toEqual({ sectionVersionId: old.id });
    await prisma.courseSection.update({ where: { id: sectionId }, data: { activeVersionId: second.sectionVersionId } });

    // Kontroll: leses 2.0 en gang til, blir det ingen tredje rad.
    expect((await markRead(courseId, sectionId, second.sectionVersionId)).status).toBe(204);
    expect(await prisma.courseSectionRead.count({ where: { userId: id, courseId, sectionId } })).toBe(2);
  });
});
