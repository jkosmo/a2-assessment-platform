// #1140 etappe 5b (doc/design/PLAN_1140_E5.md): seksjoner følger modulene. Det deltakerne ser i et kurs, endres bare når noen
// publiserer kurset, eller når en rettelse (mindre versjon) går ut til kursene som står på linja.
//   - En seksjon publiseres som mindre eller hovedversjon (`publish-versioned`). Mindre går til kursene på linja; hoved endrer ingen.
//   - «Ta i bruk»: kurset går opp på en nyere hovedversjon (`shownMajor` i elementlista). Bare opp, ikke høyere enn den nyeste.
//   - Lesinger telles etter hovedversjonen som ble lest, mot kursets krav. Kravet heves bare når kurset får hovedversjon og har tatt
//     en ny hovedversjon i bruk; det står gjennom mindre versjoner og senere hovedversjoner. En nyere lesing teller i et kurs med
//     lavere krav (terskel).
//   - Krav om ny lesing som ble stilt før 5b (tidsregelen), står, og en senere hovedversjon fjerner dem ikke.
//   - Kursets «Publiser» tar bare med et seksjonsutkast når kurset står på seksjonens nyeste linje, og seksjonen blir
//     hovedversjon når kurset blir det.
// Gjennom rutene (supertest), som kursbyggeren, seksjonssida og deltakersiden. Hver regel har en kontroll.
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import { courseRevision, withRevision } from "./support/courseRevision.js";

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const T = (text: string) => ({ "en-GB": text, nb: text, nn: text });
let adminCalls = 0;
function admin() {
  const n = Math.floor(adminCalls++ / 80);
  return { "x-user-id": `e5b-admin-${RUN}-${n}`, "x-user-email": `e5b.admin.${RUN}.${n}@x.test`, "x-user-name": "Admin", "x-user-roles": "ADMINISTRATOR", "x-locale": "nb" };
}
let seq = 0;
const tag = (name: string) => `1140e5b ${name} ${RUN}-${seq++}`;
const show = (body: unknown) => JSON.stringify(body).slice(0, 400);
const C = "/api/admin/content/courses";
const S = "/api/admin/content/sections";
type Headers = Record<string, string>;
type Item = { type: "MODULE"; moduleId: string } | { type: "SECTION"; sectionId: string; shownMajor?: number };

beforeEach(async () => {
  for (const ip of ["::ffff:127.0.0.1", "127.0.0.1", "::1"]) preBodyApiLimiter.resetKey(ip);
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function learner() {
  const suffix = `${RUN}-${seq++}`;
  const headers = { "x-user-id": `e5b-p-${suffix}`, "x-user-email": `e5b.p.${suffix}@x.test`, "x-user-name": "Deltaker", "x-user-roles": "PARTICIPANT", "x-locale": "nb" };
  const user = await prisma.user.create({ data: { externalId: headers["x-user-id"], email: headers["x-user-email"], name: "Deltaker" }, select: { id: true } });
  return { headers, userId: user.id };
}

/** En publisert modul: et kurs må ha én for å kunne publiseres. */
async function publishedModule() {
  const created = await request(app).post("/api/admin/content/modules").set(admin()).send({ title: T(tag("modul")), certificationLevel: "basic" });
  expect(created.status, show(created.body)).toBe(201);
  const moduleId = created.body.module.id as string;
  const set = await request(app).post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`).set(admin()).send({
    title: T("Sett"),
    questions: [{ stem: T("Hva er riktig?"), options: [T("Riktig"), T("Galt")], correctAnswer: T("Riktig"), rationale: T("Fordi.") }],
  });
  expect(set.status, show(set.body)).toBe(201);
  const version = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions`).set(admin()).send({
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: set.body.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(version.status, show(version.body)).toBe(201);
  const published = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${version.body.moduleVersion.id}/publish`).set(admin()).send({});
  expect(published.status, show(published.body)).toBe(200);
  return moduleId;
}

/** En seksjon publisert gjennom API-et: 1.0. */
async function newSection(body: string) {
  const res = await request(app).post(S).set(admin()).send({ title: T(tag("seksjon")), bodyMarkdown: T(body) });
  expect(res.status, show(res.body)).toBe(201);
  return res.body.section.id as string;
}

/** «Lagre»: et utkast over den publiserte versjonen. */
async function saveDraftOf(sectionId: string, body: string) {
  const tab = (await request(app).get(`${S}/${sectionId}`).set(admin())).body.section as { versionNo: number; title: string };
  const saved = await request(app).put(`${S}/${sectionId}`).set(admin()).send({ title: JSON.parse(tab.title), bodyMarkdown: T(body), expectedVersionNo: tab.versionNo, expectedTitle: tab.title });
  expect(saved.status, show(saved.body)).toBe(200);
}

const publishVersioned = (sectionId: string, versionKind: "minor" | "major") => request(app).post(`${S}/${sectionId}/publish-versioned`).set(admin()).send({ versionKind });

async function publishAs(sectionId: string, body: string, versionKind: "minor" | "major") {
  await saveDraftOf(sectionId, body);
  const res = await publishVersioned(sectionId, versionKind);
  expect(res.status, show(res.body)).toBe(200);
}

async function liveNumber(sectionId: string) {
  const row = await prisma.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersion: { select: { versionMajor: true, versionMinor: true } } } });
  return `${row.activeVersion?.versionMajor}.${row.activeVersion?.versionMinor}`;
}

/** Et publisert, åpent kurs med en modul og seksjonene, laget gjennom rutene. */
async function newCourse(sectionIds: string[]) {
  const moduleId = await publishedModule();
  const created = await request(app).post(C).set(admin()).send({ title: T(tag("kurs")), certificationLevel: "basic", enrollmentPolicy: "OPEN" });
  expect(created.status, show(created.body)).toBe(201);
  const courseId = created.body.course.id as string;
  const items: Item[] = [{ type: "MODULE", moduleId }, ...sectionIds.map((sectionId) => ({ type: "SECTION" as const, sectionId }))];
  const set = await request(app).put(`${C}/${courseId}/items`).set(admin()).send(await withRevision(courseId, { items, version: "minor" }));
  expect(set.status, show(set.body)).toBe(204);
  const published = await request(app).post(`${C}/${courseId}/publish`).set(admin());
  expect(published.status, show(published.body)).toBe(200);
  return { courseId, moduleId };
}

/** Et kursbevis for kursets nåværende hovedversjon: da gir svaret «hoved» en hovedversjon av kurset. */
async function giveCertificate(courseId: string) {
  const holder = await learner();
  const course = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true } });
  await prisma.courseCompletion.create({ data: { userId: holder.userId, courseId, versionMajor: course.versionMajor, versionMinor: 0, moduleSnapshotJson: "[]" } });
}

const versionOf = async (courseId: string) => {
  const row = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } });
  return `${row.versionMajor}.${row.versionMinor}`;
};
const rowOf = (courseId: string, sectionId: string) =>
  prisma.courseSectionRequirement.findUniqueOrThrow({ where: { courseId_sectionId: { courseId, sectionId } }, select: { shownSectionMajor: true, minSectionMajor: true } });

async function reader(headers: Headers, courseId: string, sectionId: string) {
  const res = await request(app).get(`/api/courses/${courseId}/sections/${sectionId}`).set(headers);
  expect(res.status, show(res.body)).toBe(200);
  return res.body as { html: string; sectionVersionId: string };
}

/** Deltakeren åpner seksjonen fra kurset og merker den lest, som deltakersiden gjør. */
async function read(headers: Headers, courseId: string, sectionId: string) {
  const seen = await reader(headers, courseId, sectionId);
  const res = await request(app).post(`/api/courses/${courseId}/sections/${sectionId}/read`).set(headers).send({ sectionVersionId: seen.sectionVersionId });
  expect(res.status, show(res.body)).toBe(204);
  return seen;
}

/** Står seksjonen som lest i kurset, slik kursdetaljen sier det? */
async function isRead(headers: Headers, courseId: string, sectionId: string) {
  const res = await request(app).get(`/api/courses/${courseId}`).set(headers);
  expect(res.status, show(res.body)).toBe(200);
  return Boolean((res.body.course.items as Array<{ sectionId?: string; read?: boolean }>).find((item) => item.sectionId === sectionId)?.read);
}

async function putItems(courseId: string, moduleId: string, sectionItems: Array<{ sectionId: string; shownMajor?: number }>, version: "minor" | "major") {
  const items: Item[] = [{ type: "MODULE", moduleId }, ...sectionItems.map((entry) => ({ type: "SECTION" as const, ...entry }))];
  return request(app).put(`${C}/${courseId}/items`).set(admin()).send(await withRevision(courseId, { items, version }));
}

describe("#1140 etappe 5b: en seksjon publiseres som mindre eller hovedversjon", () => {
  it("mindre går til kursene på linja med mindre kursversjon; hoved endrer ingen kurs; et kurs på en eldre linje får ikke senere rettelser", async () => {
    const p = await learner();
    const sectionId = await newSection("Tekst 1.0.");
    const a = await newCourse([sectionId]);
    expect(await versionOf(a.courseId)).toBe("1.0");

    await publishAs(sectionId, "Tekst 1.1.", "minor");
    expect(await liveNumber(sectionId)).toBe("1.1");
    expect(await versionOf(a.courseId)).toBe("1.1");
    expect((await reader(p.headers, a.courseId, sectionId)).html).toContain("Tekst 1.1.");

    // Hovedversjon: kurset viser det samme, og får ingen ny kursversjon.
    await publishAs(sectionId, "Tekst 2.0.", "major");
    expect(await liveNumber(sectionId)).toBe("2.0");
    expect(await versionOf(a.courseId)).toBe("1.1");
    expect((await reader(p.headers, a.courseId, sectionId)).html).toContain("Tekst 1.1.");
    expect(await rowOf(a.courseId, sectionId)).toEqual({ shownSectionMajor: 1, minSectionMajor: 1 });

    // Et kurs som får seksjonen nå, står på 2.
    const b = await newCourse([sectionId]);
    expect(await rowOf(b.courseId, sectionId)).toEqual({ shownSectionMajor: 2, minSectionMajor: 2 });
    expect((await reader(p.headers, b.courseId, sectionId)).html).toContain("Tekst 2.0.");

    // En rettelse i 2: bare kurset på linje 2.
    await publishAs(sectionId, "Tekst 2.1.", "minor");
    expect(await liveNumber(sectionId)).toBe("2.1");
    expect(await versionOf(b.courseId)).toBe("1.1");
    expect(await versionOf(a.courseId)).toBe("1.1");
    expect((await reader(p.headers, b.courseId, sectionId)).html).toContain("Tekst 2.1.");
    expect((await reader(p.headers, a.courseId, sectionId)).html).toContain("Tekst 1.1.");

    // Den gamle ruta (faner fra før 5b, importen) publiserer en mindre versjon.
    await saveDraftOf(sectionId, "Tekst 2.2.");
    const old = await request(app).post(`${S}/${sectionId}/publish`).set(admin()).send({});
    expect(old.status, show(old.body)).toBe(200);
    expect(await liveNumber(sectionId)).toBe("2.2");
  });

  it("en versjon som har vært ute, kan ikke bli hovedversjon (et tall som er gitt, endres ikke); ugyldig valg avvises", async () => {
    const sectionId = await newSection("Tekst.");
    const again = await publishVersioned(sectionId, "major");
    expect(again.status, show(again.body)).toBe(409);
    expect(again.body.error).toBe("section_version_number_fixed");
    expect(await liveNumber(sectionId)).toBe("1.0");
    // Kontroll: som mindre går det (ingenting endres, tallet står).
    expect((await publishVersioned(sectionId, "minor")).status).toBe(200);
    expect(await liveNumber(sectionId)).toBe("1.0");
    const invalid = await request(app).post(`${S}/${sectionId}/publish-versioned`).set(admin()).send({ versionKind: "patch" });
    expect(invalid.status).toBe(400);
    const missing = await request(app).post(`${S}/${sectionId}/publish-versioned`).set(admin()).send({});
    expect(missing.status).toBe(400);
  });

  it("seksjonens detalj og liste sier hvilke kurs som står på en eldre hovedversjon (dialogen viser hvem en mindre versjon går til)", async () => {
    const sectionId = await newSection("Tekst 1.0.");
    const a = await newCourse([sectionId]);
    await publishAs(sectionId, "Tekst 2.0.", "major");
    const b = await newCourse([sectionId]);
    const detail = await request(app).get(`${S}/${sectionId}`).set(admin());
    expect(detail.status, show(detail.body)).toBe(200);
    const courses = Object.fromEntries((detail.body.section.courses as Array<{ id: string; olderMajor: boolean }>).map((course) => [course.id, course.olderMajor]));
    expect(courses).toEqual({ [a.courseId]: true, [b.courseId]: false });
    const list = await request(app).get(S).set(admin());
    const row = (list.body.sections as Array<{ id: string; courses: Array<{ id: string; olderMajor: boolean }> }>).find((entry) => entry.id === sectionId);
    expect(Object.fromEntries((row?.courses ?? []).map((course) => [course.id, course.olderMajor]))).toEqual({ [a.courseId]: true, [b.courseId]: false });
  });
});

describe("#1140 etappe 5b: «Ta i bruk» for en seksjon", () => {
  it("bare opp, og ikke høyere enn den nyeste publiserte; med mindre kursversjon står kravet, og gamle lesinger teller", async () => {
    const p = await learner();
    const sectionId = await newSection("Tekst 1.0.");
    const a = await newCourse([sectionId]);
    await read(p.headers, a.courseId, sectionId);
    expect(await isRead(p.headers, a.courseId, sectionId)).toBe(true);
    await publishAs(sectionId, "Tekst 2.0.", "major");

    // Kursbyggerens rad: kurset står på 1, den nyeste er 2.
    const items = await request(app).get(`${C}/${a.courseId}/items`).set(admin());
    const sectionRow = (items.body.items as Array<{ sectionId: string | null; liveShownMajor?: number | null; shownMajor?: number | null; newestMajor?: number | null }>).find((item) => item.sectionId === sectionId);
    expect(sectionRow).toMatchObject({ liveShownMajor: 1, shownMajor: 1, newestMajor: 2 });
    // Merket i kurslista.
    const list = await request(app).get(C).set(admin());
    expect((list.body.courses as Array<{ id: string; newerSectionMajors: number }>).find((course) => course.id === a.courseId)?.newerSectionMajors).toBe(1);

    const tooHigh = await putItems(a.courseId, a.moduleId, [{ sectionId, shownMajor: 3 }], "minor");
    expect(tooHigh.status, show(tooHigh.body)).toBe(400);
    expect(tooHigh.body.error).toBe("course_item_major_invalid");
    expect(tooHigh.body.details?.items?.[0] ?? tooHigh.body.items?.[0]).toMatchObject({ sectionId, reason: "too_high" });
    expect(await rowOf(a.courseId, sectionId)).toEqual({ shownSectionMajor: 1, minSectionMajor: 1 });

    const before = await versionOf(a.courseId);
    const adopted = await putItems(a.courseId, a.moduleId, [{ sectionId, shownMajor: 2 }], "minor");
    expect(adopted.status, show(adopted.body)).toBe(204);
    expect(await rowOf(a.courseId, sectionId)).toEqual({ shownSectionMajor: 2, minSectionMajor: 1 });
    // Tatt i bruk er endret innhold: kurset får en ny (mindre) versjon.
    expect(await versionOf(a.courseId)).not.toBe(before);
    expect((await reader(p.headers, a.courseId, sectionId)).html).toContain("Tekst 2.0.");
    // Mindre kursversjon: lesingen av 1.0 teller fortsatt.
    expect(await isRead(p.headers, a.courseId, sectionId)).toBe(true);
    expect((await request(app).get(C).set(admin())).body.courses.find((course: { id: string }) => course.id === a.courseId).newerSectionMajors).toBe(0);

    // Ned igjen går ikke.
    const lower = await putItems(a.courseId, a.moduleId, [{ sectionId, shownMajor: 1 }], "minor");
    expect(lower.status, show(lower.body)).toBe(400);
    expect(lower.body.error).toBe("course_item_major_invalid");
    // Kontroll: uten `shownMajor` («som nå») står kurset der det står.
    const asNow = await putItems(a.courseId, a.moduleId, [{ sectionId }], "minor");
    expect(asNow.status, show(asNow.body)).toBe(204);
    expect(await rowOf(a.courseId, sectionId)).toEqual({ shownSectionMajor: 2, minSectionMajor: 1 });
  });

  it("med hovedversjon av kurset heves kravet: lesingen av den eldre teller ikke lenger; en lesing av den nye teller, også når den er gjort i et annet kurs", async () => {
    const p = await learner();
    const q = await learner();
    const sectionId = await newSection("Tekst 1.0.");
    const c = await newCourse([sectionId]);
    await read(p.headers, c.courseId, sectionId);
    await publishAs(sectionId, "Tekst 2.0.", "major");
    // Et annet kurs som står på 2, der Q leser den nye.
    const b = await newCourse([sectionId]);
    await read(q.headers, b.courseId, sectionId);
    // … og etterpå den gamle i dette kurset: Q sin SENESTE lesing er av hovedversjon 1.
    await read(q.headers, c.courseId, sectionId);

    await giveCertificate(c.courseId);
    const adopted = await putItems(c.courseId, c.moduleId, [{ sectionId, shownMajor: 2 }], "major");
    expect(adopted.status, show(adopted.body)).toBe(204);
    expect(await versionOf(c.courseId)).toBe("2.0");
    expect(await rowOf(c.courseId, sectionId)).toEqual({ shownSectionMajor: 2, minSectionMajor: 2 });

    // P leste 1.0: må lese på nytt. Q leste 2.0 i det andre kurset: teller her (terskelen, og lest på tvers).
    expect(await isRead(p.headers, c.courseId, sectionId)).toBe(false);
    expect(await isRead(q.headers, c.courseId, sectionId)).toBe(true);
    await read(p.headers, c.courseId, sectionId);
    expect(await isRead(p.headers, c.courseId, sectionId)).toBe(true);
    // Lesingen av 1.0 står som egen rad, med versjonen.
    expect((await prisma.courseSectionRead.findMany({ where: { userId: p.userId, courseId: c.courseId, sectionId }, orderBy: { readMajor: "asc" }, select: { readMajor: true } })).map((row) => row.readMajor)).toEqual([1, 2]);

    // Kravet står gjennom en senere hovedversjon av kurset der seksjonen er uendret (planlesingen, MÅ 1): en som bare har lest
    // 1.0, er fortsatt ulest.
    const r = await learner();
    await prisma.courseSectionRead.create({ data: { userId: r.userId, courseId: c.courseId, sectionId, readMajor: 1 } });
    expect(await isRead(r.headers, c.courseId, sectionId)).toBe(false);
    await giveCertificate(c.courseId);
    const extra = await newSection("En seksjon til.");
    const again = await putItems(c.courseId, c.moduleId, [{ sectionId }, { sectionId: extra }], "major");
    expect(again.status, show(again.body)).toBe(204);
    expect(await versionOf(c.courseId)).toBe("3.0");
    expect(await rowOf(c.courseId, sectionId)).toEqual({ shownSectionMajor: 2, minSectionMajor: 2 });
    expect(await isRead(r.headers, c.courseId, sectionId)).toBe(false);
    // Kontroll: P, som leste 2.0, står fortsatt som lest.
    expect(await isRead(p.headers, c.courseId, sectionId)).toBe(true);
  });

  it("en lesing fra før 5a (uten kjent hovedversjon) står urørt når deltakeren leser en nyere hovedversjon: ny rad, gammelt tidspunkt bevart", async () => {
    const p = await learner();
    const sectionId = await newSection("Tekst 1.0.");
    const a = await newCourse([sectionId]);
    const longAgo = new Date(Date.now() - 30 * 86_400_000);
    // Slik raden var før 5a: ingen versjon, `readMajor` 0.
    const legacy = await prisma.courseSectionRead.create({ data: { userId: p.userId, courseId: a.courseId, sectionId, readAt: longAgo }, select: { id: true } });
    await publishAs(sectionId, "Tekst 2.0.", "major");
    const adopted = await putItems(a.courseId, a.moduleId, [{ sectionId, shownMajor: 2 }], "minor");
    expect(adopted.status, show(adopted.body)).toBe(204);
    const seen = await read(p.headers, a.courseId, sectionId);
    expect(seen.html).toContain("Tekst 2.0.");
    const rows = await prisma.courseSectionRead.findMany({ where: { userId: p.userId, courseId: a.courseId, sectionId }, orderBy: { readMajor: "asc" }, select: { id: true, readMajor: true, readAt: true, sectionVersionId: true } });
    expect(rows.map((row) => row.readMajor)).toEqual([0, 2]);
    // Den gamle raden: samme rad, samme tidspunkt, fortsatt uten versjon.
    expect(rows[0]).toEqual({ id: legacy.id, readMajor: 0, readAt: longAgo, sectionVersionId: null });
    expect(rows[1]?.sectionVersionId).toBe(seen.sectionVersionId);
    expect(rows[1]!.readAt.getTime()).toBeGreaterThan(longAgo.getTime());
  });

  it("en lesing av en NYERE hovedversjon teller i et kurs som viser en eldre (terskel, som bestått modul)", async () => {
    const p = await learner();
    const sectionId = await newSection("Tekst 1.0.");
    const older = await newCourse([sectionId]);
    await publishAs(sectionId, "Tekst 2.0.", "major");
    const newer = await newCourse([sectionId]);
    await read(p.headers, newer.courseId, sectionId);
    expect(await isRead(p.headers, older.courseId, sectionId)).toBe(true);
    // Kontroll: en som ikke har lest noe, er ulest i begge.
    const nobody = await learner();
    expect(await isRead(nobody.headers, older.courseId, sectionId)).toBe(false);
    expect(await isRead(nobody.headers, newer.courseId, sectionId)).toBe(false);
  });
});

describe("#1140 etappe 5b: krav om ny lesing fra før 5b står", () => {
  it("en lesing fra før kursets siste hovedversjon (tidsregelen) teller ikke, og en senere hovedversjon fjerner ikke kravet; ny lesing teller", async () => {
    const p = await learner();
    const fresh = await learner();
    const sectionId = await newSection("Tekst.");
    const e = await newCourse([sectionId]);
    const live = await prisma.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersionId: true } });
    const since = new Date(Date.now() - 3_600_000);
    // Tilstanden fra før 5b: kurset fikk hovedversjon 2 for en time siden, og seksjonen var endret da.
    await prisma.courseVersion.createMany({
      data: [
        { courseId: e.courseId, versionMajor: 1, publishedAt: new Date(Date.now() - 86_400_000), sectionVersionsJson: JSON.stringify({ [sectionId]: "en-eldre-versjon" }), legacyReadRule: true },
        { courseId: e.courseId, versionMajor: 2, publishedAt: since, sectionVersionsJson: JSON.stringify({ [sectionId]: live.activeVersionId }), legacyReadRule: true },
      ],
    });
    await prisma.course.update({ where: { id: e.courseId }, data: { versionMajor: 2, versionMinor: 0 } });
    // P leste før hovedversjonen (uten kjent versjon, som alle lesinger fra før 5a). `fresh` leste etter.
    await prisma.courseSectionRead.create({ data: { userId: p.userId, courseId: e.courseId, sectionId, readAt: new Date(since.getTime() - 60_000) } });
    await prisma.courseSectionRead.create({ data: { userId: fresh.userId, courseId: e.courseId, sectionId, readAt: new Date(since.getTime() + 60_000) } });
    expect(await isRead(p.headers, e.courseId, sectionId)).toBe(false);
    expect(await isRead(fresh.headers, e.courseId, sectionId)).toBe(true);

    // Seksjonen får en rettelse (mindre versjon): den krever ingen ny lesing, men kurset viser nå en annen versjon enn raden
    // for hovedversjon 2 husker. Skrives raden over ved neste hovedversjon, ser testen det under.
    await publishAs(sectionId, "Rettet tekst.", "minor");
    expect(await isRead(fresh.headers, e.courseId, sectionId)).toBe(true);
    expect(await isRead(p.headers, e.courseId, sectionId)).toBe(false);

    // Kurset får en ny hovedversjon etter 5b, uten ny hovedversjon av seksjonen. Før 5b ville kravet da forsvunnet («uendret → teller»).
    await giveCertificate(e.courseId);
    const extra = await newSection("En seksjon til.");
    const major = await putItems(e.courseId, e.moduleId, [{ sectionId }, { sectionId: extra }], "major");
    expect(major.status, show(major.body)).toBe(204);
    expect(await versionOf(e.courseId)).toBe("3.0");
    expect(await prisma.courseVersion.findFirstOrThrow({ where: { courseId: e.courseId, versionMajor: 3 }, select: { legacyReadRule: true } })).toEqual({ legacyReadRule: false });
    // Raden for 2 er ikke skrevet over av den nye hovedversjonen.
    expect(JSON.parse((await prisma.courseVersion.findFirstOrThrow({ where: { courseId: e.courseId, versionMajor: 2 }, select: { sectionVersionsJson: true } })).sectionVersionsJson)).toEqual({ [sectionId]: live.activeVersionId });
    expect(await isRead(p.headers, e.courseId, sectionId)).toBe(false);
    expect(await isRead(fresh.headers, e.courseId, sectionId)).toBe(true);

    // P leser på nytt: da teller den.
    await read(p.headers, e.courseId, sectionId);
    expect(await isRead(p.headers, e.courseId, sectionId)).toBe(true);
  });
});

describe("#1140 etappe 5b: kursets «Publiser» og seksjonens linje", () => {
  const newVersionsOf = async (courseId: string) => {
    const res = await request(app).get(`${C}/${courseId}`).set(admin());
    expect(res.status, show(res.body)).toBe(200);
    return res.body.course.newVersions as { items: Array<{ id: string; versionId: string }>; leftOut: Array<{ id: string; reason: string; shownMajor?: number; newestMajor?: number }> };
  };
  const publishEdition = async (courseId: string, body: Record<string, unknown>) =>
    request(app).post(`${C}/${courseId}/draft/publish`).set(admin()).send({ loaded: { expectedRevision: await courseRevision(courseId) }, ...body });

  it("et utkast på seksjonens nyeste linje går ikke ut med et kurs som står på en eldre (`older_line`); kontroll: med et kurs på linja går det ut", async () => {
    const p = await learner();
    const sectionId = await newSection("Tekst 1.0.");
    const older = await newCourse([sectionId]);
    await publishAs(sectionId, "Tekst 2.0.", "major");
    const onLine = await newCourse([sectionId]);
    await saveDraftOf(sectionId, "Utkast over 2.0.");

    const left = await newVersionsOf(older.courseId);
    expect(left.items).toEqual([]);
    expect(left.leftOut).toEqual([expect.objectContaining({ id: sectionId, reason: "older_line", shownMajor: 1, newestMajor: 2 })]);
    const versions = await newVersionsOf(onLine.courseId);
    expect(versions.items.map((item) => item.id)).toEqual([sectionId]);

    // Kurset på linja publiserer (mindre): seksjonen blir 2.1, og kurset på den eldre linja er urørt.
    const out = await publishEdition(onLine.courseId, { versionIds: versions.items.map((item) => item.versionId), version: "minor" });
    expect(out.status, show(out.body)).toBe(200);
    expect(await liveNumber(sectionId)).toBe("2.1");
    expect((await reader(p.headers, onLine.courseId, sectionId)).html).toContain("Utkast over 2.0.");
    expect((await reader(p.headers, older.courseId, sectionId)).html).toContain("Tekst 1.0.");
    expect(await versionOf(older.courseId)).toBe("1.0");
  });

  it("seksjonen blir hovedversjon når kurset får hovedversjon: kurset tar den i bruk og hever kravet; et annet kurs på linja endres ikke", async () => {
    const p = await learner();
    const sectionId = await newSection("Tekst 1.0.");
    const main = await newCourse([sectionId]);
    const other = await newCourse([sectionId]);
    await read(p.headers, main.courseId, sectionId);
    await saveDraftOf(sectionId, "Ny tekst med kurset.");
    await giveCertificate(main.courseId);

    const versions = await newVersionsOf(main.courseId);
    const out = await publishEdition(main.courseId, { versionIds: versions.items.map((item) => item.versionId), version: "major" });
    expect(out.status, show(out.body)).toBe(200);
    expect(await versionOf(main.courseId)).toBe("2.0");
    expect(await liveNumber(sectionId)).toBe("2.0");
    expect(await rowOf(main.courseId, sectionId)).toEqual({ shownSectionMajor: 2, minSectionMajor: 2 });
    // E-posten om ny hovedversjon sier hvor mange elementer som er endret: seksjonen telles (QA-porten: tallet var 0).
    expect(await prisma.courseVersion.findFirstOrThrow({ where: { courseId: main.courseId, versionMajor: 2 }, select: { changedItemCount: true } })).toEqual({ changedItemCount: 1 });
    expect((await reader(p.headers, main.courseId, sectionId)).html).toContain("Ny tekst med kurset.");
    // Lesingen av 1.0 teller ikke lenger i kurset som fikk hovedversjon.
    expect(await isRead(p.headers, main.courseId, sectionId)).toBe(false);
    // Det andre kurset: samme tekst som før, ingen ny versjon, og raden står.
    expect((await reader(p.headers, other.courseId, sectionId)).html).toContain("Tekst 1.0.");
    expect(await versionOf(other.courseId)).toBe("1.0");
    expect(await rowOf(other.courseId, sectionId)).toEqual({ shownSectionMajor: 1, minSectionMajor: 1 });
  });

  it("kontroll: med mindre kursversjon blir seksjonen mindre, og det andre kurset på linja får den med en mindre kursversjon", async () => {
    const p = await learner();
    const sectionId = await newSection("Tekst 1.0.");
    const main = await newCourse([sectionId]);
    const other = await newCourse([sectionId]);
    await saveDraftOf(sectionId, "Rettet tekst.");
    const versions = await newVersionsOf(main.courseId);
    const out = await publishEdition(main.courseId, { versionIds: versions.items.map((item) => item.versionId), version: "minor" });
    expect(out.status, show(out.body)).toBe(200);
    expect(await liveNumber(sectionId)).toBe("1.1");
    expect((await reader(p.headers, other.courseId, sectionId)).html).toContain("Rettet tekst.");
    expect(await versionOf(other.courseId)).toBe("1.1");
    expect(await rowOf(main.courseId, sectionId)).toEqual({ shownSectionMajor: 1, minSectionMajor: 1 });
  });
});
