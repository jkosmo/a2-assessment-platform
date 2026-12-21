import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { runContentWrite } from "../src/db/contentLock.js";
import { withRevision } from "./support/courseRevision.js";
import { applyCourseVersionChange, NO_SECTION_SNAPSHOT } from "../src/modules/course/courseVersioning.js";
import { runCourseMajorEmailSchedule } from "../src/modules/course/courseMajorVersionEmail.js";

// #1201 skive B (doc/design/PLAN_1201.md): en hovedversjon av et kurs kan angres innen én time, før e-posten går ut. Angringen
// gjør hovedversjonen om til en mindre versjon: innholdet blir stående, og nummeret, kravene, e-postene og kursbevisene settes
// tilbake. Gjennom ruta eieren bruker (`POST …/undo-major-version`); hovedversjonen lages gjennom kursskjemaets kall, eller
// rett gjennom `applyCourseVersionChange` der testen trenger hevede krav.

const admin = {
  "x-user-id": "v1201b-admin",
  "x-user-email": "v1201b.admin@x.test",
  "x-user-name": "Admin",
  "x-user-roles": "ADMINISTRATOR",
  "x-locale": "nb",
};
const annenFagansvarlig = {
  "x-user-id": "v1201b-annen",
  "x-user-email": "v1201b.annen@x.test",
  "x-user-name": "Annen fagansvarlig",
  "x-user-roles": "SUBJECT_MATTER_OWNER",
  "x-locale": "nb",
};
const L = (text: string) => ({ "en-GB": text, nb: text, nn: text });
const stamp = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const MINUTT = 60_000;

afterAll(async () => {
  await prisma.$disconnect();
});

async function createUsers(tag: string, count: number) {
  const s = stamp();
  const data = Array.from({ length: count }, (_, i) => ({ externalId: `v1201b-${tag}-${s}-${i}`, email: `v1201b.${tag}.${s}.${i}@company.com`, name: `Deltaker ${i}` }));
  await prisma.user.createMany({ data });
  const users = await prisma.user.findMany({ where: { externalId: { in: data.map((d) => d.externalId) } }, select: { id: true }, orderBy: { externalId: "asc" } });
  return users.map((u) => u.id);
}

async function giveCertificates(courseId: string, userIds: string[], versionMajor = 1) {
  await prisma.courseCompletion.createMany({
    data: userIds.map((userId) => ({ userId, courseId, moduleSnapshotJson: "[]", sectionSnapshotJson: "[]", versionMajor })),
  });
}

async function createPublishedSection(tag: string) {
  const section = await prisma.courseSection.create({ data: { title: JSON.stringify(L(`1201b seksjon ${tag} ${stamp()}`)) }, select: { id: true } });
  const v1 = await prisma.courseSectionVersion.create({
    data: { sectionId: section.id, versionNo: 1, bodyMarkdown: JSON.stringify(L("Første tekst.")), publishedAt: new Date() },
    select: { id: true },
  });
  await prisma.courseSection.update({ where: { id: section.id }, data: { activeVersionId: v1.id } });
  return section.id;
}

/** Et publisert kurs med én seksjon og `holders` aktive deltakere med kursbevis for 1.0. */
async function courseWithHolders(tag: string, holders: number) {
  const sectionId = await createPublishedSection(tag);
  const course = await prisma.course.create({
    data: {
      title: JSON.stringify(L(`1201b ${tag} ${stamp()}`)),
      publishedAt: new Date(),
      slug: `v1201b-${tag}-${stamp()}`,
      items: { create: [{ itemType: "SECTION", sectionId, sortOrder: 0 }] },
    },
    select: { id: true },
  });
  const active = await createUsers(tag, holders);
  await giveCertificates(course.id, active);
  return { courseId: course.id, sectionId, active };
}

/** En ny versjon gjennom kursskjemaets ene kall: en ny seksjon lagt til, med svaret `version`. */
async function newVersionViaForm(courseId: string, version: "major" | "minor") {
  const items = await prisma.courseItem.findMany({ where: { courseId }, orderBy: { sortOrder: "asc" } });
  const ny = await createPublishedSection("form");
  const body = await withRevision(courseId, {
    items: [...items.map((i) => ({ type: "SECTION", sectionId: i.sectionId })), { type: "SECTION", sectionId: ny }],
    version,
  });
  return request(app).put(`/api/admin/content/courses/${courseId}/content`).set(admin).send(body);
}

const undo = (courseId: string, as = admin) => request(app).post(`/api/admin/content/courses/${courseId}/undo-major-version`).set(as);
const detail = async (courseId: string) => (await request(app).get(`/api/admin/content/courses/${courseId}`).set(admin)).body.course;
const version = (courseId: string) => prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true, versionMinor: true } });
const notices = (courseId: string) => prisma.courseVersionNotice.findMany({ where: { courseId }, orderBy: { userId: "asc" } });
const versionRows = async (courseId: string) =>
  (await prisma.courseVersion.findMany({ where: { courseId }, orderBy: { versionMajor: "asc" }, select: { versionMajor: true } })).map((r) => r.versionMajor);
const certificates = async (courseId: string) =>
  (await prisma.courseCompletion.findMany({ where: { courseId }, orderBy: [{ userId: "asc" }, { versionMajor: "asc" }], select: { userId: true, versionMajor: true, versionMinor: true } }));

describe("#1201 skive B — angre en hovedversjon", () => {
  it("angring innen timen: kurset blir en mindre versjon, e-postene stoppes, og sporet føres", async () => {
    const f = await courseWithHolders("enkel", 3);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    expect(await version(f.courseId)).toEqual({ versionMajor: 2, versionMinor: 0 });
    expect(await notices(f.courseId)).toHaveLength(3);
    const innholdFor = await prisma.courseItem.count({ where: { courseId: f.courseId } });

    // Kursdetaljen tilbyr angringen, med fristen og tallet på e-poster som venter.
    const tilbud = (await detail(f.courseId)).majorUndo;
    expect(tilbud).toMatchObject({ version: "2.0", backTo: "1.1", emailRecipients: 3 });
    expect(Date.parse(tilbud.until) - Date.parse(tilbud.publishedAt)).toBe(60 * MINUTT);

    const svar = await undo(f.courseId);
    expect(svar.status, JSON.stringify(svar.body).slice(0, 300)).toBe(200);
    expect(svar.body.undone).toEqual({ from: "2.0", to: "1.1", emailsStopped: 3, certificatesDeleted: 0, certificatesMoved: 0 });

    expect(await version(f.courseId)).toEqual({ versionMajor: 1, versionMinor: 1 });
    expect(await notices(f.courseId)).toHaveLength(0);
    // Raden for 2 er borte, og raden for 1 (laget ved publiseringen) også: kurset er tilbake til «aldri hatt en hovedversjon».
    expect(await versionRows(f.courseId)).toEqual([]);
    // Innholdet som ble publisert, blir stående.
    expect(await prisma.courseItem.count({ where: { courseId: f.courseId } })).toBe(innholdFor);
    // De gamle kursbevisene er urørt, og gjelder kursets hovedversjon igjen.
    expect((await certificates(f.courseId)).map((c) => c.versionMajor)).toEqual([1, 1, 1]);
    expect((await detail(f.courseId)).majorUndo).toBeNull();

    const spor = await prisma.auditEvent.findFirst({ where: { entityId: f.courseId, action: "course_major_version_undone" }, orderBy: { timestamp: "desc" } });
    expect(spor).not.toBeNull();
    expect(JSON.parse(spor!.metadataJson ?? "{}")).toMatchObject({ from: "2.0", to: "1.1", emailsStopped: 3 });
  });

  it("en ny hovedversjon etter angringen får samme nummer og nye e-postrader", async () => {
    const f = await courseWithHolders("igjen", 2);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    expect((await undo(f.courseId)).status).toBe(200);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    expect(await version(f.courseId)).toEqual({ versionMajor: 2, versionMinor: 0 });
    expect((await notices(f.courseId)).map((n) => [n.versionMajor, n.status])).toEqual([[2, "waiting"], [2, "waiting"]]);
    expect(await versionRows(f.courseId)).toEqual([1, 2]);
  });

  it("kursbevis utstedt på den angrede versjonen: slettes for den som har det gamle, flyttes for den som ikke har", async () => {
    const f = await courseWithHolders("bevis", 3);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    // To innehavere har fått nytt bevis automatisk på 2.0, og én ny deltaker har fullført på 2.0 uten bevis fra før.
    const [ny] = await createUsers("bevis-ny", 1);
    await giveCertificates(f.courseId, [f.active[0], f.active[1], ny], 2);

    const svar = await undo(f.courseId);
    expect(svar.status, JSON.stringify(svar.body).slice(0, 300)).toBe(200);
    expect(svar.body.undone).toMatchObject({ to: "1.1", certificatesDeleted: 2, certificatesMoved: 1 });
    const etter = await certificates(f.courseId);
    // Ingen bevis står igjen på 2; alle fire personene har ett bevis på 1.
    expect(etter.map((c) => c.versionMajor)).toEqual([1, 1, 1, 1]);
    expect(new Set(etter.map((c) => c.userId))).toEqual(new Set([...f.active, ny]));
    // Det flyttede beviset bærer den nye mindre versjonen; de gamle står som de sto.
    expect(etter.find((c) => c.userId === ny)).toMatchObject({ versionMajor: 1, versionMinor: 1 });
    expect(etter.filter((c) => c.userId !== ny).every((c) => c.versionMinor === 0)).toBe(true);
    // Sporet sier hvem det gjaldt: dette er det ene stedet et kursbevis slettes.
    const spor = await prisma.auditEvent.findFirst({ where: { entityId: f.courseId, action: "course_major_version_undone" } });
    const meta = JSON.parse(spor!.metadataJson ?? "{}") as { deletedCertificates: Array<{ userId: string; certificateId: string }>; movedCertificates: Array<{ userId: string }> };
    expect(new Set(meta.deletedCertificates.map((c) => c.userId))).toEqual(new Set([f.active[0], f.active[1]]));
    expect(meta.deletedCertificates.every((c) => typeof c.certificateId === "string" && c.certificateId.length > 0)).toBe(true);
    expect(meta.movedCertificates.map((c) => c.userId)).toEqual([ny]);
  });

  it("en rad som er hoppet over (personen sluttet i timen), hindrer ikke angring, og slettes med de andre", async () => {
    const f = await courseWithHolders("hoppet", 2);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    await prisma.user.update({ where: { id: f.active[0] }, data: { activeStatus: false } });
    expect(await runCourseMajorEmailSchedule({ onlyCourseIds: [f.courseId] })).toMatchObject({ queued: 0, skipped: 1 });
    expect((await detail(f.courseId)).majorUndo).toMatchObject({ emailRecipients: 1 });
    const svar = await undo(f.courseId);
    expect(svar.status, JSON.stringify(svar.body).slice(0, 300)).toBe(200);
    expect(svar.body.undone).toMatchObject({ emailsStopped: 1 });
    expect(await notices(f.courseId)).toHaveLength(0);
  });

  it("en mindre versjon publisert i timen telles med: 2.1 blir 1.2", async () => {
    const f = await courseWithHolders("mindre", 1);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    expect((await newVersionViaForm(f.courseId, "minor")).status).toBe(200);
    expect(await version(f.courseId)).toEqual({ versionMajor: 2, versionMinor: 1 });
    expect((await detail(f.courseId)).majorUndo).toMatchObject({ version: "2.1", backTo: "1.2" });
    const svar = await undo(f.courseId);
    expect(svar.status, JSON.stringify(svar.body).slice(0, 300)).toBe(200);
    expect(await version(f.courseId)).toEqual({ versionMajor: 1, versionMinor: 2 });
  });
});

describe("#1201 skive B — når angring avvises, er ingenting endret", () => {
  async function uendret(courseId: string, forventetRader: number) {
    expect(await version(courseId)).toEqual({ versionMajor: 2, versionMinor: 0 });
    expect(await notices(courseId)).toHaveLength(forventetRader);
    expect(await versionRows(courseId)).toEqual([1, 2]);
  }

  it("fristen er ute: 409 major_undo_window_closed — kontrollcase: ett minutt før går det", async () => {
    const f = await courseWithHolders("frist", 2);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    const rad = { courseId_versionMajor: { courseId: f.courseId, versionMajor: 2 } };

    await prisma.courseVersion.update({ where: rad, data: { publishedAt: new Date(Date.now() - 61 * MINUTT) } });
    expect((await detail(f.courseId)).majorUndo).toBeNull();
    const svar = await undo(f.courseId);
    expect(svar.status).toBe(409);
    expect(svar.body.error).toBe("major_undo_window_closed");
    await uendret(f.courseId, 2);

    await prisma.courseVersion.update({ where: rad, data: { publishedAt: new Date(Date.now() - 59 * MINUTT) } });
    expect((await undo(f.courseId)).status).toBe(200);
  });

  it("en e-post er alt lagt i kø: 409 major_undo_email_sent, og radene som ventet, står fortsatt", async () => {
    const f = await courseWithHolders("ko", 25);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    // Jobben tar 20 per runde: 20 står i køen, 5 venter. Angringen sletter de 5 først, teller 20 igjen, og ruller alt tilbake.
    expect(await runCourseMajorEmailSchedule({ delayMs: 0, onlyCourseIds: [f.courseId] })).toMatchObject({ queued: 20, deferred: 5 });
    expect((await detail(f.courseId)).majorUndo).toBeNull();
    const svar = await undo(f.courseId);
    expect(svar.status).toBe(409);
    expect(svar.body.error).toBe("major_undo_email_sent");
    await uendret(f.courseId, 25);
    expect((await notices(f.courseId)).filter((n) => n.status === "waiting")).toHaveLength(5);
  });

  it("en hovedversjon fra før angring fantes (ingen lagret tilstand) kan ikke angres", async () => {
    const f = await courseWithHolders("gammel", 1);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    await prisma.courseVersion.update({ where: { courseId_versionMajor: { courseId: f.courseId, versionMajor: 2 } }, data: { undoJson: null } });
    expect((await detail(f.courseId)).majorUndo).toBeNull();
    const svar = await undo(f.courseId);
    expect(svar.status).toBe(409);
    expect(svar.body.error).toBe("major_undo_window_closed");
    await uendret(f.courseId, 1);
  });

  it("angring to ganger: den andre avvises, og nummeret flyttes ikke en gang til", async () => {
    const f = await courseWithHolders("to-ganger", 1);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    expect((await undo(f.courseId)).status).toBe(200);
    const svar = await undo(f.courseId);
    expect(svar.status).toBe(409);
    expect(svar.body.error).toBe("major_undo_window_closed");
    expect(await version(f.courseId)).toEqual({ versionMajor: 1, versionMinor: 1 });
  });

  it("et arkivert kurs kan ikke angres", async () => {
    const f = await courseWithHolders("arkivert", 1);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    await prisma.course.update({ where: { id: f.courseId }, data: { archivedAt: new Date(), publishedAt: null } });
    expect((await detail(f.courseId)).majorUndo).toBeNull();
    const svar = await undo(f.courseId);
    // Den felles sperren for arkivert innhold svarer (400), før angringen ser på fristen.
    expect(svar.status).toBe(400);
    expect(String(svar.body.error)).toMatch(/archived/);
    await uendret(f.courseId, 1);
  });

  it("en fagansvarlig som ikke eier kurset, får ikke angre — kontrollcase: administrator får", async () => {
    const f = await courseWithHolders("eier", 1);
    expect((await newVersionViaForm(f.courseId, "major")).status).toBe(200);
    const svar = await undo(f.courseId, annenFagansvarlig);
    expect(svar.status).toBe(403);
    await uendret(f.courseId, 1);
    expect((await undo(f.courseId)).status).toBe(200);
  });
});

describe("#1201 skive B — kravene og raden for versjonen før settes tilbake", () => {
  /** Et kurs på 1.0 med en seksjon og en modul, begge med krav 1 og vist 1, og én innehaver. */
  async function courseWithRequirements(tag: string) {
    const f = await courseWithHolders(tag, 1);
    const modul = await prisma.module.create({ data: { title: JSON.stringify(L(`1201b modul ${tag} ${stamp()}`)) }, select: { id: true } });
    await prisma.courseModuleRequirement.create({ data: { courseId: f.courseId, moduleId: modul.id, minModuleMajor: 1, shownModuleMajor: 1 } });
    await prisma.courseSectionRequirement.create({ data: { courseId: f.courseId, sectionId: f.sectionId, minSectionMajor: 1, shownSectionMajor: 1 } });
    return { ...f, moduleId: modul.id };
  }
  const kravModul = (courseId: string, moduleId: string) =>
    prisma.courseModuleRequirement.findFirstOrThrow({ where: { courseId, moduleId }, select: { minModuleMajor: true, shownModuleMajor: true } });
  const kravSeksjon = (courseId: string, sectionId: string) =>
    prisma.courseSectionRequirement.findFirstOrThrow({ where: { courseId, sectionId }, select: { minSectionMajor: true, shownSectionMajor: true } });
  /** Hovedversjon der kurset tok hovedversjon 2 av modulen og seksjonen i bruk: kravene heves til 2. */
  const majorMedHeving = (f: { courseId: string; moduleId: string; sectionId: string }) =>
    runContentWrite((tx) =>
      applyCourseVersionChange(
        tx,
        f.courseId,
        { kind: "question", answer: "major", raiseModules: [{ moduleId: f.moduleId, major: 2 }], raiseSections: [{ sectionId: f.sectionId, major: 2 }] },
        NO_SECTION_SNAPSHOT,
      ),
    );

  it("hevede krav senkes til det de var; det kurset VISER, blir stående", async () => {
    const f = await courseWithRequirements("krav");
    expect(await majorMedHeving(f)).toMatchObject({ kind: "major", to: { major: 2, minor: 0 } });
    expect(await kravModul(f.courseId, f.moduleId)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
    expect(await kravSeksjon(f.courseId, f.sectionId)).toEqual({ minSectionMajor: 2, shownSectionMajor: 2 });

    expect((await undo(f.courseId)).status).toBe(200);
    expect(await kravModul(f.courseId, f.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 2 });
    expect(await kravSeksjon(f.courseId, f.sectionId)).toEqual({ minSectionMajor: 1, shownSectionMajor: 2 });
    const spor = await prisma.auditEvent.findFirst({ where: { entityId: f.courseId, action: "course_major_version_undone" } });
    expect(JSON.parse(spor!.metadataJson ?? "{}")).toMatchObject({ loweredModuleIds: [f.moduleId], loweredSectionIds: [f.sectionId] });
  });

  it("et krav som er endret i timen, røres ikke — kontrollcase: det urørte kravet senkes", async () => {
    const f = await courseWithRequirements("endret");
    await majorMedHeving(f);
    // Modulens krav er hevet en gang til etter hovedversjonen (det er ikke lenger det hevingen satte).
    await prisma.courseModuleRequirement.updateMany({ where: { courseId: f.courseId, moduleId: f.moduleId }, data: { minModuleMajor: 3, shownModuleMajor: 3 } });
    expect((await undo(f.courseId)).status).toBe(200);
    expect(await kravModul(f.courseId, f.moduleId)).toEqual({ minModuleMajor: 3, shownModuleMajor: 3 });
    expect(await kravSeksjon(f.courseId, f.sectionId)).toEqual({ minSectionMajor: 1, shownSectionMajor: 2 });
  });

  it("samme modul og seksjon hevet to ganger i én hovedversjon (1→2 og 2→3): kravet går helt tilbake til 1", async () => {
    const f = await courseWithRequirements("to-hevinger");
    // «Ta i bruk» av hovedversjon 2 og en egen ny hovedversjon 3 i samme publisering.
    await runContentWrite((tx) =>
      applyCourseVersionChange(
        tx,
        f.courseId,
        {
          kind: "question",
          answer: "major",
          raiseModules: [{ moduleId: f.moduleId, major: 2 }, { moduleId: f.moduleId, major: 3 }],
          raiseSections: [{ sectionId: f.sectionId, major: 2 }, { sectionId: f.sectionId, major: 3 }],
        },
        NO_SECTION_SNAPSHOT,
      ),
    );
    expect(await kravModul(f.courseId, f.moduleId)).toEqual({ minModuleMajor: 3, shownModuleMajor: 3 });
    expect((await undo(f.courseId)).status).toBe(200);
    expect(await kravModul(f.courseId, f.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 3 });
    expect(await kravSeksjon(f.courseId, f.sectionId)).toEqual({ minSectionMajor: 1, shownSectionMajor: 3 });
    const spor = await prisma.auditEvent.findFirst({ where: { entityId: f.courseId, action: "course_major_version_undone" } });
    expect(JSON.parse(spor!.metadataJson ?? "{}")).toMatchObject({ loweredModuleIds: [f.moduleId], loweredSectionIds: [f.sectionId] });
  });

  it("det samme for en seksjon: kravet som er endret i timen, røres ikke, og modulens senkes", async () => {
    const f = await courseWithRequirements("endret-seksjon");
    await majorMedHeving(f);
    await prisma.courseSectionRequirement.updateMany({ where: { courseId: f.courseId, sectionId: f.sectionId }, data: { minSectionMajor: 3, shownSectionMajor: 3 } });
    expect((await undo(f.courseId)).status).toBe(200);
    expect(await kravSeksjon(f.courseId, f.sectionId)).toEqual({ minSectionMajor: 3, shownSectionMajor: 3 });
    expect(await kravModul(f.courseId, f.moduleId)).toEqual({ minModuleMajor: 1, shownModuleMajor: 2 });
  });

  it("en kravrad hevingen laget: modulens blir stående, seksjonens får kravet 1 — ingen rad slettes", async () => {
    const f = await courseWithHolders("laget", 1);
    const modul = await prisma.module.create({ data: { title: JSON.stringify(L(`1201b modul laget ${stamp()}`)) }, select: { id: true } });
    await majorMedHeving({ courseId: f.courseId, moduleId: modul.id, sectionId: f.sectionId });
    expect(await kravModul(f.courseId, modul.id)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
    expect((await undo(f.courseId)).status).toBe(200);
    expect(await kravModul(f.courseId, modul.id)).toEqual({ minModuleMajor: 2, shownModuleMajor: 2 });
    expect(await kravSeksjon(f.courseId, f.sectionId)).toEqual({ minSectionMajor: 1, shownSectionMajor: 2 });
  });

  it("raden for versjonen før får tilbake teksten den hadde; en rad fra før 5b røres ikke", async () => {
    const f = await courseWithHolders("rad", 1);
    // Kurset står alt på 2.3, med en rad for 2 som har sitt eget innhold.
    await prisma.course.update({ where: { id: f.courseId }, data: { versionMajor: 2, versionMinor: 3 } });
    await prisma.courseCompletion.updateMany({ where: { courseId: f.courseId }, data: { versionMajor: 2 } });
    const rad2 = await prisma.courseVersion.create({ data: { courseId: f.courseId, versionMajor: 2, publishedAt: new Date(Date.now() - 1000 * MINUTT), sectionVersionsJson: '{"start":"av-2"}' } });

    await runContentWrite((tx) => applyCourseVersionChange(tx, f.courseId, { kind: "question", answer: "major" }, { ...NO_SECTION_SNAPSHOT, before: { slutt: "av-2" } }));
    expect((await prisma.courseVersion.findUniqueOrThrow({ where: { id: rad2.id } })).sectionVersionsJson).toBe('{"slutt":"av-2"}');
    expect((await undo(f.courseId)).status).toBe(200);
    expect(await version(f.courseId)).toEqual({ versionMajor: 2, versionMinor: 4 });
    expect((await prisma.courseVersion.findUniqueOrThrow({ where: { id: rad2.id } })).sectionVersionsJson).toBe('{"start":"av-2"}');
    expect(await versionRows(f.courseId)).toEqual([2]);

    // Samme løp med en rad fra før 5b: den ble ikke skrevet over ved publiseringen, og angringen rører den heller ikke.
    await prisma.courseVersion.update({ where: { id: rad2.id }, data: { legacyReadRule: true, sectionVersionsJson: '{"fryst":"ja"}' } });
    await runContentWrite((tx) => applyCourseVersionChange(tx, f.courseId, { kind: "question", answer: "major" }, { ...NO_SECTION_SNAPSHOT, before: { slutt: "ny" } }));
    expect((await undo(f.courseId)).status).toBe(200);
    expect((await prisma.courseVersion.findUniqueOrThrow({ where: { id: rad2.id } })).sectionVersionsJson).toBe('{"fryst":"ja"}');
    expect(await versionRows(f.courseId)).toEqual([2]);
  });
});
