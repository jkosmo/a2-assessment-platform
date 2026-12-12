import { readFileSync } from "node:fs";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { runContentWrite } from "../src/db/contentLock.js";
import { restoreModuleWithCourse } from "../src/modules/adminContent/adminContentCommands.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import { courseRevision, withRevision } from "./support/courseRevision.js";

// #1140 etappe 3a (doc/design/PLAN_1140_E3.md, punkt 1 og 2): vendingen og modulpubliseringen.
//   - Hvert kurs står på en hovedversjon av hver modul (`shownModuleMajor`): tilbakefyllingen, den ene skriveren, nye rader fra hver
//     vei inn, og kursets «Publiser» (#1140 etappe 3b; var «Publiser nye versjoner») som løfter den viste sammen med kravet (MÅ 2).
//   - En mindre versjon fra modulsida går bare til kursene på linja (eller uten lås). En hovedversjon endrer ingen kurs.
//   - En eldre versjon i samme hovedversjon settes ikke live igjen fra kommandoen; gjenopprettingen med kurset virker som før.
// Testene går gjennom rutene (supertest), som klienten. Tilstander gammel kode kan lage (ingen rad), lages direkte. Et tomt felt kan
// ikke lages lenger (påkrevd fra 2.212.0, #1140 3e); testen av 3e-migreringen slipper kravet midlertidig for å lage det.

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const T = (text: string) => ({ "en-GB": text, nb: text, nn: text });
let adminCalls = 0;
function admin() {
  const n = Math.floor(adminCalls++ / 80);
  return { "x-user-id": `e3-admin-${RUN}-${n}`, "x-user-email": `e3.admin.${RUN}.${n}@x.test`, "x-user-name": "Admin", "x-user-roles": "ADMINISTRATOR", "x-locale": "nb" };
}
let seq = 0;
const tag = (name: string) => `1140e3 ${name} ${RUN}-${seq++}`;

beforeEach(async () => {
  for (const ip of ["::ffff:127.0.0.1", "127.0.0.1", "::1"]) preBodyApiLimiter.resetKey(ip);
});
afterAll(async () => {
  await prisma.$disconnect();
});

type Headers = Record<string, string>;

async function learner() {
  const suffix = `${RUN}-${seq++}`;
  const headers = { "x-user-id": `e3-p-${suffix}`, "x-user-email": `e3.p.${suffix}@x.test`, "x-user-name": "Deltaker", "x-user-roles": "PARTICIPANT", "x-locale": "nb" };
  const user = await prisma.user.create({ data: { externalId: headers["x-user-id"], email: headers["x-user-email"], name: "Deltaker" }, select: { id: true } });
  return { headers, userId: user.id };
}

async function newVersion(moduleId: string) {
  const set = await request(app).post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`).set(admin()).send({
    title: T("Sett"),
    questions: [{ stem: T("Hva er riktig?"), options: [T("Riktig"), T("Galt")], correctAnswer: T("Riktig"), rationale: T("Fordi.") }],
  });
  expect(set.status, JSON.stringify(set.body).slice(0, 300)).toBe(201);
  const version = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions`).set(admin()).send({
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: set.body.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(version.status, JSON.stringify(version.body).slice(0, 300)).toBe(201);
  return version.body.moduleVersion.id as string;
}

const publishOld = (moduleId: string, versionId: string, body: Record<string, unknown> = {}) =>
  request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${versionId}/publish`).set(admin()).send(body);
const publishVersioned = (moduleId: string, versionId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${versionId}/publish-versioned`).set(admin()).send(body);
/** #1140 etappe 3b: kursets ene «Publiser», uten utkast, med de nye versjonene skjemaet viste og kursets svar. */
const publishEdition = async (courseId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/admin/content/courses/${courseId}/draft/publish`).set(admin())
    .send({ loaded: { expectedRevision: await courseRevision(courseId) }, ...body });
const preview = (moduleId: string, versionId: string) =>
  request(app).get(`/api/admin/content/modules/${moduleId}/module-versions/${versionId}/publish-preview-versioned`).set(admin());

async function publishedModule() {
  const created = await request(app).post("/api/admin/content/modules").set(admin()).send({ title: T(tag("modul")), certificationLevel: "basic" });
  expect(created.status, JSON.stringify(created.body).slice(0, 300)).toBe(201);
  const moduleId = created.body.module.id as string;
  const versionId = await newVersion(moduleId);
  const published = await publishOld(moduleId, versionId);
  expect(published.status, JSON.stringify(published.body).slice(0, 300)).toBe(200);
  return { moduleId, versionId };
}

async function setItems(courseId: string, moduleIds: string[]) {
  const response = await request(app).put(`/api/admin/content/courses/${courseId}/items`).set(admin())
    .send(await withRevision(courseId, { items: moduleIds.map((moduleId) => ({ type: "MODULE", moduleId })), version: "minor" }));
  expect(response.status, JSON.stringify(response.body).slice(0, 300)).toBe(204);
}

async function newCourse(moduleIds: string[], options: { publish?: boolean } = {}) {
  const created = await request(app).post("/api/admin/content/courses").set(admin()).send({ title: T(tag("kurs")), certificationLevel: "basic", sortOrder: 2, enrollmentPolicy: "OPEN" });
  expect(created.status, JSON.stringify(created.body).slice(0, 300)).toBe(201);
  const courseId = created.body.course.id as string;
  await setItems(courseId, moduleIds);
  if (options.publish !== false) {
    const published = await request(app).post(`/api/admin/content/courses/${courseId}/publish`).set(admin());
    expect(published.status, JSON.stringify(published.body).slice(0, 300)).toBe(200);
  }
  return courseId;
}

const rowOf = (courseId: string, moduleId: string) =>
  prisma.courseModuleRequirement.findUnique({ where: { courseId_moduleId: { courseId, moduleId } }, select: { minModuleMajor: true, shownModuleMajor: true } });
const versionOf = async (courseId: string) => {
  const row = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } });
  return `${row.versionMajor}.${row.versionMinor}`;
};
const numberOf = async (moduleVersionId: string) => {
  const row = await prisma.moduleVersion.findUniqueOrThrow({ where: { id: moduleVersionId }, select: { versionMajor: true, versionMinor: true } });
  return row.versionMajor === null ? null : `${row.versionMajor}.${row.versionMinor}`;
};
const activeVersionOf = async (moduleId: string) => (await prisma.module.findUniqueOrThrow({ where: { id: moduleId }, select: { activeVersionId: true } })).activeVersionId;

/** Versjonen deltakeren får når hen åpner modulen fra kurset (som deltakersiden gjør). */
async function shownInCourse(headers: Headers, moduleId: string, courseId: string) {
  const response = await request(app).get(`/api/modules/${moduleId}`).query({ courseId }).set(headers);
  expect(response.status, JSON.stringify(response.body).slice(0, 300)).toBe(200);
  return response.body.module?.activeVersion?.id as string | undefined;
}

/** Et kurs med kursbevis, så «Publiser» med «hoved» gir kurset hovedversjon. */
async function giveCertificate(courseId: string) {
  const holder = await learner();
  await prisma.courseCompletion.create({ data: { userId: holder.userId, courseId, versionMajor: 1, versionMinor: 0, moduleSnapshotJson: "[]" } });
}

const FILL_3A = "20261204120000_course_module_shown_major_fill";
const REQUIRED_3E = "20261211120000_course_module_shown_major_required";

/** Setningene i en migrering, slik `prisma migrate` kjører dem (kommentarene ute). */
function migrationStatements(folder: string) {
  const sql = readFileSync(new URL(`../prisma/migrations/${folder}/migration.sql`, import.meta.url), "utf8");
  return sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
}

/** 3e-migreringen kjørt på nytt: utfyllingen (de to setningene fra 3a), NOT NULL og CHECK-en uten `IS NULL OR`. */
async function runRequiredMigration() {
  const statements = migrationStatements(REQUIRED_3E);
  expect(statements, "migreringen har fire setninger").toHaveLength(4);
  for (const statement of statements) await prisma.$executeRawUnsafe(statement);
}

/** Det databasen sier om feltet: påkrevd, og CHECK-en slik den står. */
async function shownColumnFacts() {
  const [column] = await prisma.$queryRawUnsafe<Array<{ is_nullable: string }>>(
    `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'CourseModuleRequirement' AND column_name = 'shownModuleMajor'`,
  );
  const [check] = await prisma.$queryRawUnsafe<Array<{ def: string }>>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'CourseModuleRequirement_shown_not_below_min'`,
  );
  return { nullable: column?.is_nullable, check: check?.def };
}

/** Feltet lest uten Prisma-klienten (den regner feltet som påkrevd, og kan ikke lese et tomt). */
async function rawShown(courseId: string, moduleId: string) {
  const rows = await prisma.$queryRawUnsafe<Array<{ shownModuleMajor: number | null }>>(
    `SELECT "shownModuleMajor" FROM "CourseModuleRequirement" WHERE "courseId" = $1 AND "moduleId" = $2`,
    courseId,
    moduleId,
  );
  return rows.length === 0 ? undefined : rows[0].shownModuleMajor;
}

describe("2.212.0 (#1140 3e): feltet er påkrevd", () => {
  it("utfyllingen i 3e er de samme to setningene som i 3a, tegn for tegn", () => {
    const fill3a = migrationStatements(FILL_3A);
    expect(fill3a).toHaveLength(2);
    expect(migrationStatements(REQUIRED_3E).slice(0, 2)).toEqual(fill3a);
  });

  it("databasen avviser en rad uten feltet, og en rad der det er under kravet. KONTROLL: en gyldig rad går inn", async () => {
    expect(await shownColumnFacts()).toEqual({ nullable: "NO", check: 'CHECK (("shownModuleMajor" >= "minModuleMajor"))' });
    const m = await publishedModule();
    const course = await newCourse([m.moduleId], { publish: false });
    await prisma.courseModuleRequirement.delete({ where: { courseId_moduleId: { courseId: course, moduleId: m.moduleId } } });
    const insert = (columns: string, values: string) => prisma.$executeRawUnsafe(
      `INSERT INTO "CourseModuleRequirement" ("id", "courseId", "moduleId", "minModuleMajor"${columns}, "updatedAt") VALUES (gen_random_uuid()::text, $1, $2, 2${values}, now())`,
      course,
      m.moduleId,
    );
    // 23502 = not_null_violation, 23514 = check_violation. Koden, ikke teksten: Postgres kan svare på norsk.
    await expect(insert("", "")).rejects.toMatchObject({ meta: { code: "23502" } });
    await expect(insert(', "shownModuleMajor"', ", 1")).rejects.toMatchObject({ meta: { code: "23514" } });
    expect(await rawShown(course, m.moduleId)).toBeUndefined();
    expect(await insert(', "shownModuleMajor"', ", 2")).toBe(1);
    expect(await rowOf(course, m.moduleId)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
  });

  it("migreringen fyller tomme felt etter den aktive, den arkiverte, den høyeste publiserte eller kravet, lager manglende rader, og gjør feltet påkrevd. Kan kjøres på nytt", async () => {
    // Aktiv 2.0, kurset krever 1 (lagt inn på 1.0): viser 2 (det deltakerne får i dag).
    const active = await publishedModule();
    const activeCourse = await newCourse([active.moduleId], { publish: false });
    // Krav høyere enn den aktive (3 mot 2.0): aldri under kravet.
    const highCourse = await newCourse([active.moduleId], { publish: false });
    // Ingen rad (kode fra før kravene): lages med krav og vist = nåværende hovedversjon.
    const noRowCourse = await newCourse([active.moduleId], { publish: false });
    // Allerede satt: røres ikke, selv om den er lavere enn den aktive.
    const setCourse = await newCourse([active.moduleId], { publish: false });
    const v2 = await newVersion(active.moduleId);
    expect((await publishVersioned(active.moduleId, v2, { moduleVersion: "major" })).status).toBe(200);

    // Bare publisert (avpublisert etter 2.0), krav 1: den høyeste publiserte, ikke kravet.
    const unpublished = await publishedModule();
    const u2 = await newVersion(unpublished.moduleId);
    expect((await publishVersioned(unpublished.moduleId, u2, { moduleVersion: "major" })).status).toBe(200);
    expect((await request(app).post(`/api/admin/content/modules/${unpublished.moduleId}/unpublish`).set(admin())).status).toBe(200);
    const unpublishedCourse = await newCourse([unpublished.moduleId], { publish: false });
    await prisma.courseModuleRequirement.update({ where: { courseId_moduleId: { courseId: unpublishedCourse, moduleId: unpublished.moduleId } }, data: { shownModuleMajor: 1, minModuleMajor: 1 } });

    // Aldri publisert: kravet.
    const created = await request(app).post("/api/admin/content/modules").set(admin()).send({ title: T(tag("aldri")), certificationLevel: "basic" });
    const neverId = created.body.module.id as string;
    await newVersion(neverId);
    const neverCourse = await newCourse([neverId], { publish: false });

    // Arkivert med kurset: versjonen den kommer tilbake med.
    const archived = await publishedModule();
    const archivedCourse = await newCourse([archived.moduleId], { publish: false });
    await prisma.module.update({
      where: { id: archived.moduleId },
      data: { activeVersionId: null, activeVersionIdBeforeArchive: archived.versionId, archivedAt: new Date(), archivedWithCourseId: archivedCourse },
    });

    const courses = [activeCourse, highCourse, noRowCourse, unpublishedCourse, neverCourse, archivedCourse];
    await prisma.courseModuleRequirement.update({ where: { courseId_moduleId: { courseId: highCourse, moduleId: active.moduleId } }, data: { minModuleMajor: 3, shownModuleMajor: 3 } });
    await prisma.courseModuleRequirement.delete({ where: { courseId_moduleId: { courseId: noRowCourse, moduleId: active.moduleId } } });

    // Tilstanden en container fra før 2.211.0 kan ha etterlatt: tomt felt. Kravet slippes for å lage den, og migreringen setter det
    // tilbake. `finally` setter det tilbake også om testen feiler, så resten av kjøringen har skjemaet fra migreringene.
    await prisma.$executeRawUnsafe(`ALTER TABLE "CourseModuleRequirement" ALTER COLUMN "shownModuleMajor" DROP NOT NULL`);
    try {
      expect((await shownColumnFacts()).nullable, "KONTROLL: kravet er sluppet").toBe("YES");
      await prisma.$executeRawUnsafe(`UPDATE "CourseModuleRequirement" SET "shownModuleMajor" = NULL WHERE "courseId" = ANY($1::text[])`, courses);
      // KONTROLL: tilstanden er den vi tror. `setCourse` står på 1 (en ny hovedversjon fra modulsida endret ingen kurs).
      expect(await rawShown(noRowCourse, active.moduleId)).toBeUndefined();
      expect(await rawShown(activeCourse, active.moduleId)).toBeNull();
      expect(await rawShown(highCourse, active.moduleId)).toBeNull();
      expect(await rawShown(setCourse, active.moduleId)).toBe(1);

      await runRequiredMigration();
    } finally {
      await prisma.$executeRawUnsafe(`UPDATE "CourseModuleRequirement" SET "shownModuleMajor" = "minModuleMajor" WHERE "shownModuleMajor" IS NULL`);
      await prisma.$executeRawUnsafe(`ALTER TABLE "CourseModuleRequirement" ALTER COLUMN "shownModuleMajor" SET NOT NULL`);
    }
    expect(await shownColumnFacts()).toEqual({ nullable: "NO", check: 'CHECK (("shownModuleMajor" >= "minModuleMajor"))' });
    const expected = {
      [activeCourse]: { minModuleMajor: 1, shownModuleMajor: 2 },
      [highCourse]: { minModuleMajor: 3, shownModuleMajor: 3 },
      [noRowCourse]: { minModuleMajor: 2, shownModuleMajor: 2 },
      [setCourse]: { minModuleMajor: 1, shownModuleMajor: 1 },
    };
    for (const [courseId, row] of Object.entries(expected)) expect(await rowOf(courseId, active.moduleId), courseId).toEqual(row);
    expect(await rowOf(unpublishedCourse, unpublished.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 2 });
    expect(await rowOf(neverCourse, neverId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    expect(await rowOf(archivedCourse, archived.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });

    // En gang til, på et påkrevd felt: ingenting endres, og ingen rad til.
    const before = await prisma.courseModuleRequirement.count({ where: { courseId: { in: [...courses, setCourse] } } });
    await runRequiredMigration();
    expect(await prisma.courseModuleRequirement.count({ where: { courseId: { in: [...courses, setCourse] } } })).toBe(before);
    for (const [courseId, row] of Object.entries(expected)) expect(await rowOf(courseId, active.moduleId), courseId).toEqual(row);
    expect(await shownColumnFacts()).toEqual({ nullable: "NO", check: 'CHECK (("shownModuleMajor" >= "minModuleMajor"))' });
  });
});

describe("#1140 3a: den ene skriveren, fra hver vei inn", () => {
  it("en ny modul i kurset (PUT /items) viser modulens nåværende hovedversjon, også i et kurs som aldri er publisert", async () => {
    const m = await publishedModule();
    const v2 = await newVersion(m.moduleId);
    expect((await publishVersioned(m.moduleId, v2, { moduleVersion: "major" })).status).toBe(200);
    const course = await newCourse([m.moduleId], { publish: false });
    expect(await rowOf(course, m.moduleId)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
    // En modul som aldri er publisert, står på 1: første publisering gir 1.0.
    const created = await request(app).post("/api/admin/content/modules").set(admin()).send({ title: T(tag("ny")), certificationLevel: "basic" });
    await setItems(course, [m.moduleId, created.body.module.id]);
    expect(await rowOf(course, created.body.module.id)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    // Raden for modulen som alt lå der, er urørt.
    expect(await rowOf(course, m.moduleId)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
  });

  it("«Dupliser kurs» tar kildens viste hovedversjon, som kravet; en kilde uten kravrad for modulen gir den nåværende", async () => {
    const m = await publishedModule();
    const other = await publishedModule();
    const source = await newCourse([m.moduleId, other.moduleId]);
    const v2 = await newVersion(m.moduleId);
    expect((await publishVersioned(m.moduleId, v2, { moduleVersion: "major" })).status).toBe(200);
    // Kilden står på 1 av m (ny hovedversjon fra modulsida endrer ingen kurs). `other` har ingen kravrad i kilden (kode fra før
    // kravene; til 2.212.0 var tilfellet her et tomt felt).
    expect(await rowOf(source, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    await prisma.courseModuleRequirement.delete({ where: { courseId_moduleId: { courseId: source, moduleId: other.moduleId } } });
    const copy = await request(app).post(`/api/admin/content/courses/${source}/duplicate`).set(admin()).send({});
    expect(copy.status, JSON.stringify(copy.body).slice(0, 300)).toBe(201);
    const copyId = copy.body.course.id as string;
    expect(await rowOf(copyId, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    expect(await rowOf(copyId, other.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
  });

  it("«Publiser» i A med hoved løfter den viste sammen med kravet (MÅ 2), og bare i kurset som fikk hovedversjon", async () => {
    const m = await publishedModule();
    const a = await newCourse([m.moduleId]);
    const b = await newCourse([m.moduleId]);
    await giveCertificate(a);
    await giveCertificate(b);
    const v2 = await newVersion(m.moduleId);
    const response = await publishEdition(a, { versionIds: [v2], version: "major" });
    expect(response.status, JSON.stringify(response.body).slice(0, 300)).toBe(200);
    expect(await numberOf(v2)).toBe("2.0");
    expect(await rowOf(a, m.moduleId)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
    expect(await rowOf(b, m.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
  });

  it("2.211.0 (#1140 3d): «Publiser» med hoved i et kurs uten rad (kode fra før kravene) lager raden med den viste i selve innsettingen", async () => {
    const m = await publishedModule();
    const a = await newCourse([m.moduleId]);
    await giveCertificate(a);
    await prisma.courseModuleRequirement.delete({ where: { courseId_moduleId: { courseId: a, moduleId: m.moduleId } } });
    // KONTROLL: raden mangler, så hevingen må lage den.
    expect(await rowOf(a, m.moduleId)).toBeNull();
    const v2 = await newVersion(m.moduleId);
    const response = await publishEdition(a, { versionIds: [v2], version: "major" });
    expect(response.status, JSON.stringify(response.body).slice(0, 300)).toBe(200);
    expect(await numberOf(v2)).toBe("2.0");
    expect(await rowOf(a, m.moduleId)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
  });
});

describe("#1140 3a: modulsida publiserer en mindre versjon bare til kursene på linja", () => {
  /**
   * M i fire kurs: A på 2 (tatt i bruk med kursversjon), B på 1 (eldre linje), C på 2 (satt direkte), D uten rad. M er på 2.0.
   * Til 2.212.0 (#1140 3e) hadde C et tomt felt; det finnes ikke lenger, og C er nå et kurs på linja uten egen kursversjon.
   */
  async function fourCourses() {
    const m = await publishedModule();
    const [a, b, c, d] = [await newCourse([m.moduleId]), await newCourse([m.moduleId]), await newCourse([m.moduleId]), await newCourse([m.moduleId])];
    await giveCertificate(a);
    const v2 = await newVersion(m.moduleId);
    const raised = await publishEdition(a, { versionIds: [v2], version: "major" });
    expect(raised.status, JSON.stringify(raised.body).slice(0, 300)).toBe(200);
    expect(await numberOf(v2)).toBe("2.0");
    await prisma.courseModuleRequirement.update({ where: { courseId_moduleId: { courseId: c, moduleId: m.moduleId } }, data: { shownModuleMajor: 2 } });
    await prisma.courseModuleRequirement.delete({ where: { courseId_moduleId: { courseId: d, moduleId: m.moduleId } } });
    // KONTROLL: linjene er de vi tror.
    expect((await rowOf(a, m.moduleId))?.shownModuleMajor).toBe(2);
    expect((await rowOf(b, m.moduleId))?.shownModuleMajor).toBe(1);
    expect((await rowOf(c, m.moduleId))?.shownModuleMajor).toBe(2);
    expect(await rowOf(d, m.moduleId)).toBeNull();
    return { ...m, v2, a, b, c, d };
  }

  it("mindre (2.1): A, C og D får en mindre kursversjon; B på 1 er fryst, og deltakeren der får fortsatt 1.0", async () => {
    const { moduleId, versionId, a, b, c, d } = await fourCourses();
    const u = await learner();
    expect(await shownInCourse(u.headers, moduleId, b)).toBe(versionId);
    const before = { a: await versionOf(a), b: await versionOf(b), c: await versionOf(c), d: await versionOf(d) };
    const preview21 = await preview(moduleId, versionId);
    // Forhåndsvisningen sier det samme som publiseringen gjør: fire kurs har modulen, tre står på linja. Lista per kurs er ute
    // (2.212.0, #1140 3e).
    expect(preview21.body).toMatchObject({ coursesWithModule: 4, coursesOnLine: 3 });
    expect(preview21.body).not.toHaveProperty("courses");

    const v21 = await newVersion(moduleId);
    const response = await publishVersioned(moduleId, v21, { moduleVersion: "minor" });
    expect(response.status, JSON.stringify(response.body).slice(0, 300)).toBe(200);
    expect(await numberOf(v21)).toBe("2.1");
    const plusOne = (v: string) => `${v.split(".")[0]}.${Number(v.split(".")[1]) + 1}`;
    expect(await versionOf(a)).toBe(plusOne(before.a));
    expect(await versionOf(c)).toBe(plusOne(before.c));
    expect(await versionOf(d)).toBe(plusOne(before.d));
    expect(await versionOf(b)).toBe(before.b);
    expect((response.body.courses as Array<{ courseId: string }>).map((row) => row.courseId).sort()).toEqual([a, c, d].sort());
    // Det deltakerne ser: A får 2.1, B fortsatt 1.0.
    expect(await shownInCourse(u.headers, moduleId, a)).toBe(v21);
    expect(await shownInCourse(u.headers, moduleId, b)).toBe(versionId);
  });

  it("samme vei fra det gamle endepunktet og kalibreringen: bare kursene på linja", async () => {
    const { moduleId, a, b } = await fourCourses();
    const before = { a: await versionOf(a), b: await versionOf(b) };
    const v21 = await newVersion(moduleId);
    expect((await publishOld(moduleId, v21)).status).toBe(200);
    expect(await numberOf(v21)).toBe("2.1");
    expect(await versionOf(b)).toBe(before.b);
    expect(await versionOf(a)).not.toBe(before.a);
    const afterOld = await versionOf(a);
    const calibrated = await request(app).post("/api/calibration/workspace/publish-thresholds").set(admin()).send({ moduleId, totalMin: 70 });
    expect(calibrated.status, JSON.stringify(calibrated.body).slice(0, 300)).toBe(200);
    expect(await versionOf(b)).toBe(before.b);
    expect(await versionOf(a)).not.toBe(afterOld);
  });

  it("hovedversjon (3.0): ingen kurs endres. Versjon, krav, vist og det deltakeren får står, også i kurset uten rad", async () => {
    const { moduleId, versionId, v2, a, b, c, d } = await fourCourses();
    const u = await learner();
    const before = {
      versions: [await versionOf(a), await versionOf(b), await versionOf(c), await versionOf(d)],
      rows: [await rowOf(a, moduleId), await rowOf(b, moduleId), await rowOf(c, moduleId)],
      seenA: await shownInCourse(u.headers, moduleId, a),
      seenB: await shownInCourse(u.headers, moduleId, b),
    };
    expect([before.seenA, before.seenB]).toEqual([v2, versionId]);
    const p = await preview(moduleId, v2);
    expect(p.body).toMatchObject({ coursesWithModule: 4 });
    expect(p.body).not.toHaveProperty("courses");

    const v3 = await newVersion(moduleId);
    const response = await publishVersioned(moduleId, v3, { moduleVersion: "major" });
    expect(response.status, JSON.stringify(response.body).slice(0, 300)).toBe(200);
    expect(response.body.courses).toEqual([]);
    expect(await numberOf(v3)).toBe("3.0");
    expect(await activeVersionOf(moduleId)).toBe(v3);
    expect([await versionOf(a), await versionOf(b), await versionOf(c), await versionOf(d)]).toEqual(before.versions);
    expect([await rowOf(a, moduleId), await rowOf(b, moduleId), await rowOf(c, moduleId)]).toEqual(before.rows);
    expect(await rowOf(d, moduleId)).toBeNull();
    expect(await prisma.courseVersionNotice.count({ where: { courseId: { in: [a, b, c, d] }, versionMajor: { gt: 1 } } })).toBe(1); // bare A, fra «Publiser nye versjoner» i fiksturen
    expect(await shownInCourse(u.headers, moduleId, a)).toBe(v2);
    expect(await shownInCourse(u.headers, moduleId, b)).toBe(versionId);
  });

  it("første publisering valgt som hoved blir 1.0 og går til kursene som har modulen (de står på 1)", async () => {
    const created = await request(app).post("/api/admin/content/modules").set(admin()).send({ title: T(tag("første")), certificationLevel: "basic" });
    const moduleId = created.body.module.id as string;
    const v1 = await newVersion(moduleId);
    const course = await newCourse([moduleId], { publish: false });
    expect(await rowOf(course, moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 1 });
    const response = await publishVersioned(moduleId, v1, { moduleVersion: "major" });
    expect(response.status, JSON.stringify(response.body).slice(0, 300)).toBe(200);
    expect(await numberOf(v1)).toBe("1.0");
    // Kurset har aldri vært ute og får ingen versjon (`null`), men det er med: det viser 1.0.
    expect(response.body.courses).toEqual([{ courseId: course, version: null }]);
  });
});

describe("#1140 3a: en eldre versjon i samme hovedversjon settes ikke live igjen (avgjørelse 2)", () => {
  it("1.0 etter 1.1: 409 module_version_older_minor fra begge endepunktene, og ingenting er skrevet. Den aktive kan prøves på nytt", async () => {
    const { moduleId, versionId } = await publishedModule();
    const course = await newCourse([moduleId]);
    const v11 = await newVersion(moduleId);
    expect((await publishVersioned(moduleId, v11, { moduleVersion: "minor" })).status).toBe(200);
    const before = await versionOf(course);
    for (const response of [await publishVersioned(moduleId, versionId, { moduleVersion: "minor" }), await publishOld(moduleId, versionId)]) {
      expect(response.status, JSON.stringify(response.body).slice(0, 300)).toBe(409);
      expect(response.body.error).toBe("module_version_older_minor");
    }
    expect(await activeVersionOf(moduleId)).toBe(v11);
    expect(await versionOf(course)).toBe(before);
    // KONTROLL: den aktive kan publiseres på nytt (setter ingenting live), og en gjenopprettet kopi blir 1.2.
    expect((await publishVersioned(moduleId, v11, { moduleVersion: "minor" })).status).toBe(200);
    const restored = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions/${versionId}/restore`).set(admin()).send({});
    expect(restored.status, JSON.stringify(restored.body).slice(0, 300)).toBe(201);
    const copy = restored.body.moduleVersion.id as string;
    expect((await publishVersioned(moduleId, copy, { moduleVersion: "minor" })).status).toBe(200);
    expect(await numberOf(copy)).toBe("1.2");
  });

  it("KONTROLL: avpublisert og publisert igjen med den høyeste er lov", async () => {
    const { moduleId } = await publishedModule();
    const v11 = await newVersion(moduleId);
    expect((await publishVersioned(moduleId, v11, { moduleVersion: "minor" })).status).toBe(200);
    expect((await request(app).post(`/api/admin/content/modules/${moduleId}/unpublish`).set(admin())).status).toBe(200);
    const again = await publishVersioned(moduleId, v11, { moduleVersion: "minor" });
    expect(again.status, JSON.stringify(again.body).slice(0, 300)).toBe(200);
    expect(await activeVersionOf(moduleId)).toBe(v11);
  });

  it("gjenopprettingen med kurset bruker skriveren og virker som før, også for en eldre versjon i hovedversjonen", async () => {
    const { moduleId, versionId } = await publishedModule();
    const course = await newCourse([moduleId], { publish: false });
    const v11 = await newVersion(moduleId);
    expect((await publishVersioned(moduleId, v11, { moduleVersion: "minor" })).status).toBe(200);
    // Modulen arkivert med kurset mens 1.0 var aktiv (tilstanden fra før forbudet).
    await prisma.module.update({
      where: { id: moduleId },
      data: { activeVersionId: null, activeVersionIdBeforeArchive: versionId, archivedAt: new Date(), archivedWithCourseId: course },
    });
    const actor = await learner();
    const restored = await runContentWrite((tx) => restoreModuleWithCourse(tx, moduleId, course, actor.userId, new Date()));
    expect(restored.activeVersionId).toBe(versionId);
    expect(await activeVersionOf(moduleId)).toBe(versionId);
  });
});
