// #969: `enrolledParticipants` i kursrapporten skal telle kursets PUBLIKUM (resolveCourseAudience,
// #498), ikke distinkte brukere med innlevering på kursets moduler. Testene her dekker begge
// retninger med vilje:
//
//   - at fullføringsgraden ikke KAN overstige 100 % (scenario B i saken: 12 / 3 = 400 %)
//   - at en ekte 50 % fortsatt rapporteres som 50 %
//
// Uten det andre paret ville «alltid null» eller «alltid 1» bestått den første testen.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { warmModuleGraph } from "../support/moduleGraphWarmup.js";

const findPublishedCoursesWithModuleDetails = vi.fn();
const findCourseCompletionsForLearnerReport = vi.fn();
const countCourseCompletions = vi.fn();
const countUsersWithSubmissionsForModule = vi.fn();
// #934 skive 5a-3: den ene veien til fremdrift i kurs. Regelen måles i test/m2-module-pass-per-course-934-5a3.test.ts.
const findModuleProgress = vi.fn();
const noProgress = { passedUserIds: () => new Set<string>() };
// #996: kursets publikum er nå en UNION av tildelte, fullførere og AKTIVE — det siste dekker
// ENTRA-klasser, som ikke er oppløsbare via `resolveCourseAudience`.
const findLearnerSubmissionsForModules = vi.fn();
// #966: rapporten stiller nå SAMME krav som bevisporten, så den henter kursets seksjoner fra
// deltakerdøra og deltakernes lesing. Uten disse to i mocken faller testen på «is not a function».
const findCourseItemsForParticipant = vi.fn();
const findReadSectionIdsForCourseParticipants = vi.fn();
// #1010: fjerde kilde — den som bare har LEST i kurset (OPEN-kurs uten innmeldingsrad).
const findLearnerSectionReadersForCourse = vi.fn();

const resolveCourseAudience = vi.fn();
const findUserIdsInDepartment = vi.fn();
const findUsersByIds = vi.fn();

vi.mock("../../src/modules/course/courseRepository.js", () => ({
  courseRepository: {
    findPublishedCoursesWithModuleDetails,
    findCourseCompletionsForLearnerReport,
    countCourseCompletions,
    countUsersWithSubmissionsForModule,
    findModuleProgress,
    findLearnerSubmissionsForModules,
    findCourseItemsForParticipant,
  },
}));

// #1156: lesingene telles på tvers av kurs gjennom `findSectionReadCredit` (regelen måles i test/unit/section-read-credit-1156.test.ts
// og gjennom rutene i test/m2-section-read-across-courses-1156.test.ts). Her svarer de to gamle navnene for hver sin bruk: lista
// `all` gir «har lest i kurset» (publikummet), lista `participant` gir de leste seksjonene per deltaker.
vi.mock("../../src/modules/course/sectionReadCredit.js", () => ({
  findSectionReadCredit: async (
    _client: unknown,
    input: { courseIds: string[]; items: string; userIds?: string[]; filters?: Record<string, unknown> },
  ) => {
    const courseId = input.courseIds[0]!;
    if (input.items === "all") {
      const readers = (await findLearnerSectionReadersForCourse(courseId, input.filters)) as Array<{ userId: string }>;
      return { readerIds: () => new Set(readers.map((r) => r.userId)), readSectionIds: () => new Set(), rows: [] };
    }
    const rows = ((await findReadSectionIdsForCourseParticipants(courseId, input.userIds, input.filters)) ?? []) as Array<{ userId: string; sectionId: string; readAt: Date }>;
    return {
      readerIds: () => new Set(rows.map((r) => r.userId)),
      readSectionIds: (userId: string) => new Set(rows.filter((r) => r.userId === userId).map((r) => r.sectionId)),
      rows: rows.map((r) => ({ ...r, courseId, counts: true })),
    };
  },
}));

vi.mock("../../src/modules/course/cohortStatusService.js", () => ({
  resolveCourseAudience,
}));

// #1192 punkt 2: ingen hovedversjon er publisert i fiksturene, så ingen frist gjør et eldre kursbevis utilstrekkelig. Regelen
// måles gjennom rutene i test/m2-new-version-deadline-1192.test.ts.
const deadlineReopensCourse = vi.fn((_member: { userId: string }) => false);
vi.mock("../../src/modules/course/newVersionDeadline.js", () => ({
  findCurrentMajors: async () => new Map(),
  deadlineReopensCourse: (member: { userId: string }) => deadlineReopensCourse(member),
}));

vi.mock("../../src/repositories/userRepository.js", () => ({
  findUserIdsInDepartment,
  findUsersByIds,
}));

function course(id: string, moduleIds: string[] = []) {
  return {
    id,
    title: `Course ${id}`,
    modules: moduleIds.map((moduleId, index) => ({
      moduleId,
      sortOrder: index,
      module: { id: moduleId, title: `Module ${moduleId}`, description: null, versions: [] },
    })),
  };
}

function audience(...userIds: string[]) {
  return userIds.map((userId) => ({
    userId,
    dueAt: null,
    source: "individual" as const,
    classId: null,
    className: null,
  }));
}

function completions(...userIds: string[]) {
  return userIds.map((userId) => ({
    userId,
    completedAt: new Date("2026-08-01T00:00:00Z"),
    certificateId: `cert-${userId}`,
    user: { id: userId, name: userId, email: `${userId}@example.com`, department: "Legal" },
  }));
}

// #994: modulgrafen leses her, ikke i første test. Se test/support/moduleGraphWarmup.ts.
warmModuleGraph(() => import("../../src/modules/course/courseReport.js"));

describe("#969 course report — enrolledParticipants is the course audience", () => {
  beforeEach(() => {
    findCourseItemsForParticipant.mockResolvedValue([]);
    findReadSectionIdsForCourseParticipants.mockResolvedValue([]);
    findLearnerSectionReadersForCourse.mockReset().mockResolvedValue([]);
    findPublishedCoursesWithModuleDetails.mockReset();
    findCourseCompletionsForLearnerReport.mockReset().mockResolvedValue([]);
    countCourseCompletions.mockReset().mockResolvedValue(0);
    countUsersWithSubmissionsForModule.mockReset().mockResolvedValue(0);
    findModuleProgress.mockReset().mockResolvedValue(noProgress);
    findLearnerSubmissionsForModules.mockReset().mockResolvedValue([]);
    resolveCourseAudience.mockReset().mockResolvedValue([]);
    findUserIdsInDepartment.mockReset().mockResolvedValue([]);
    findUsersByIds.mockReset().mockResolvedValue([]);
  });

  // Scenario B i #969: datofilteret slipper fullføringene inn og innleveringene ut.
  it("never reports a completion rate above 100 % when completions outnumber recent submissions", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("course-1", ["module-1"])]);
    // (Den gamle nevneren — 3 brukere med innlevering — finnes ikke lenger som funksjon; #995.)
    // ...men 12 fullførte i vinduet, og alle 12 er fortsatt i kursets publikum.
    const learners = Array.from({ length: 12 }, (_, i) => `user-${i}`);
    resolveCourseAudience.mockResolvedValue(audience(...learners));
    findCourseCompletionsForLearnerReport.mockResolvedValue(completions(...learners));

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport({ dateFrom: new Date("2026-07-22T00:00:00Z") });

    // Med den gamle nevneren ble dette 12 / 3 = 4 — 400 % i CSV-en til ledelsen.
    expect(rows[0].completionRate).toBe(1);
    expect(rows[0].enrolledParticipants).toBe(12);
    expect(rows[0].completedParticipants).toBe(12);
  });

  // Kontrollcase: fiksen må ikke bare ha gjort graden null/1 overalt.
  it("still reports a genuine 50 % as 0.5", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("course-1", ["module-1"])]);
    resolveCourseAudience.mockResolvedValue(
      audience("user-0", "user-1", "user-2", "user-3", "user-4", "user-5", "user-6", "user-7", "user-8", "user-9"),
    );
    findCourseCompletionsForLearnerReport.mockResolvedValue(
      completions("user-0", "user-1", "user-2", "user-3", "user-4"),
    );

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport();

    expect(rows[0].enrolledParticipants).toBe(10);
    expect(rows[0].completedParticipants).toBe(5);
    expect(rows[0].completionRate).toBe(0.5);
  });

  // Scenario A i #969: et rent lesekurs har ingen moduler, så den gamle nevneren var 0 per
  // kortslutning i countDistinctEnrolledUsersForModules — completionRate ble null selv med 25
  // fullføringer. Publikummet finnes uansett om kurset har moduler eller ikke.
  it("reports a completion rate for a module-free reading course", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("course-1", [])]);
    const learners = Array.from({ length: 25 }, (_, i) => `user-${i}`);
    resolveCourseAudience.mockResolvedValue(audience(...learners));
    findCourseCompletionsForLearnerReport.mockResolvedValue(completions(...learners));

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport();

    expect(rows[0].enrolledParticipants).toBe(25);
    expect(rows[0].completedParticipants).toBe(25);
    expect(rows[0].completionRate).toBe(1);
    expect(rows[0].moduleBreakdown).toEqual([]);
  });

  // Den som fullførte og SIDEN mistet innmeldingen må fortsatt telle i nevneren, ellers er
  // 1 / 0 tilbake.
  it("counts a completer who has left the audience", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("course-1", ["module-1"])]);
    resolveCourseAudience.mockResolvedValue(audience("still-enrolled"));
    findCourseCompletionsForLearnerReport.mockResolvedValue(completions("revoked-user"));

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport();

    expect(rows[0].enrolledParticipants).toBe(2);
    expect(rows[0].completedParticipants).toBe(1);
    expect(rows[0].completionRate).toBe(0.5);
  });

  // orgUnit-filteret gjelder telleren (buildCompletionWhere), så det må gjelde nevneren også —
  // ellers blir graden systematisk for lav.
  it("narrows the audience to the requested org unit", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("course-1", ["module-1"])]);
    resolveCourseAudience.mockResolvedValue(audience("legal-1", "legal-2", "sales-1", "sales-2"));
    findUserIdsInDepartment.mockResolvedValue(["legal-1", "legal-2"]);
    findCourseCompletionsForLearnerReport.mockResolvedValue(completions("legal-1"));

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport({ orgUnit: "Legal" });

    // Uten innsnevringen ville nevneren vært alle fire og graden 0.25.
    expect(rows[0].enrolledParticipants).toBe(2);
    expect(rows[0].completionRate).toBe(0.5);
    expect(findUserIdsInDepartment).toHaveBeenCalledWith(
      ["legal-1", "legal-2", "sales-1", "sales-2"],
      "Legal",
    );
  });

  it("leaves the completion rate null when nobody is in the course at all", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("course-1", ["module-1"])]);

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport();

    expect(rows[0].enrolledParticipants).toBe(0);
    expect(rows[0].completionRate).toBeNull();
  });

  // Den gamle kilden må være ute av kallveien — ellers kunne fiksen vært «riktig tall, feil grunn».
  it("no longer counts distinct users with submissions as the course audience", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("course-1", ["module-1"])]);
    resolveCourseAudience.mockResolvedValue(audience("user-0", "user-1"));

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport();

    // #995: den gamle telleren (`countDistinctEnrolledUsersForModules`) er slettet fra repositoryet,
    // så den KAN ikke kalles. Det som måles nå er svaret: publikummet, ikke innleverere.
    expect(rows[0].enrolledParticipants).toBe(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// #996: to rapportflater, ÉN definisjon av «hvem er med i kurset».
//
// ⚠️ #969 alene gjorde ett tall riktigere og et annet galere. Da nevneren ble publikummet, forsvant
// Entra-tildelte deltakere som ikke hadde fullført — `resolveCourseAudience` kan ikke løse opp
// ENTRA-klasser, og de talte før via innlevering.
//
// Unionen dekker nå tre kilder, og hver test under fjerner én av dem for å vise at den trengs.
// ─────────────────────────────────────────────────────────────────────────────
describe("#996: publikummet dekker også dem som bare har vært aktive", () => {
  beforeEach(() => {
    findPublishedCoursesWithModuleDetails.mockReset();
    findCourseCompletionsForLearnerReport.mockReset().mockResolvedValue([]);
    findModuleProgress.mockReset().mockResolvedValue(noProgress);
    findLearnerSubmissionsForModules.mockReset().mockResolvedValue([]);
    resolveCourseAudience.mockReset().mockResolvedValue([]);
    findUserIdsInDepartment.mockReset().mockResolvedValue([]);
    findUsersByIds.mockReset().mockResolvedValue([]);
  });

  const submission = (userId: string, moduleId: string) => ({
    userId,
    moduleId,
    submittedAt: new Date("2026-08-01T00:00:00Z"),
    submissionStatus: "COMPLETED",
    decisions: [],
    user: { id: userId, name: userId, email: `${userId}@example.com`, department: "Legal" },
  });

  it("en Entra-tildelt deltaker med innlevering teller, selv om publikumsoppslaget er tomt", async () => {
    // ENTRA-klasser er ikke oppløsbare: `resolveCourseAudience` gir tom liste for et slikt kurs.
    // Uten innleverings-kilden ville denne deltakeren vært usynlig — og det var regresjonen.
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("c1", ["m1"])]);
    findLearnerSubmissionsForModules.mockResolvedValue([submission("entra-user", "m1")]);

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport({});

    expect(rows[0].enrolledParticipants, "deltakeren finnes, selv om tildelingen ikke kan slås opp").toBe(1);
  });

  it("KONTROLLCASE: uten aktivitet OG uten tildeling er kurset tomt", async () => {
    // Uten denne ville «tell alltid minst én» bestått testen over.
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("c1", ["m1"])]);

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport({});

    expect(rows[0].enrolledParticipants).toBe(0);
    expect(rows[0].completionRate, "ingen i kurset — ingen grad å regne ut").toBeNull();
  });

  it("samme person teller ÉN gang selv om hen både er tildelt, aktiv og fullført", async () => {
    // Unionen er et sett. Var det en liste, ville en aktiv fullfører talt tre ganger og nevneren
    // blitt større enn antall mennesker.
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("c1", ["m1"])]);
    resolveCourseAudience.mockResolvedValue(audience("u1"));
    findLearnerSubmissionsForModules.mockResolvedValue([submission("u1", "m1")]);
    findCourseCompletionsForLearnerReport.mockResolvedValue(completions("u1"));

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport({});

    expect(rows[0].enrolledParticipants).toBe(1);
    expect(rows[0].completionRate, "én av én").toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// #996: drilldownen viser de samme menneskene som kursraden teller.
//
// ⚠️ Feilen var stille og tydelig på én gang: kursraden sa «10 innmeldte», og detaljvisningen under
// samme klikk viste 0 personer. To tall som motsier hverandre er verre enn ett upresist — brukeren
// vet ikke hvilket å tro på, og begge ser autoritative ut.
// ─────────────────────────────────────────────────────────────────────────────
describe("#996: kursdrilldownen bruker samme publikum som sammendraget", () => {
  beforeEach(() => {
    findPublishedCoursesWithModuleDetails.mockReset();
    findCourseCompletionsForLearnerReport.mockReset().mockResolvedValue([]);
    findLearnerSubmissionsForModules.mockReset().mockResolvedValue([]);
    findModuleProgress.mockReset().mockResolvedValue(noProgress);
    resolveCourseAudience.mockReset().mockResolvedValue([]);
    findUserIdsInDepartment.mockReset().mockResolvedValue([]);
    findUsersByIds.mockReset().mockResolvedValue([]);
  });

  it("en tildelt deltaker uten aktivitet får en NOT_STARTED-rad", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("c1", ["m1"])]);
    resolveCourseAudience.mockResolvedValue(audience("venter"));
    findUsersByIds.mockResolvedValue([
      { id: "venter", name: "Venter Ventesen", email: "venter@example.com", department: "Legal" },
    ]);

    const { getCourseLearnerReport } = await import("../../src/modules/course/courseReport.js");
    const report = await getCourseLearnerReport("c1");

    expect(report.rows, "raden fantes ikke i det hele tatt før fiksen").toHaveLength(1);
    expect(report.rows[0].participantId).toBe("venter");
    expect(report.rows[0].status).toBe("NOT_STARTED");
    expect(report.totals.learners).toBe(1);
  });

  it("rekkefølgen: status med Fullført øverst, så nyeste aktivitet, og den uten aktivitet sist", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([{ ...course("c1", ["m1", "m2"]), versionMajor: 2 }]);
    const person = (id: string) => ({ id, name: id, email: `${id}@example.com`, department: null });
    const levert = (id: string, dag: string) => ({
      userId: id,
      moduleId: "m1",
      submittedAt: new Date(`2026-08-${dag}T00:00:00Z`),
      submissionStatus: "COMPLETED",
      decisions: [],
      user: person(id),
    });
    const bevis = (id: string, dag: string, versionMajor: number) => ({
      userId: id,
      versionMajor,
      completedAt: new Date(`2026-08-${dag}T00:00:00Z`),
      certificateId: `bevis-${id}`,
      user: person(id),
    });
    findLearnerSubmissionsForModules.mockResolvedValue([levert("pågår-ny", "20"), levert("pågår-gammel", "10")]);
    findCourseCompletionsForLearnerReport.mockResolvedValue([
      bevis("fullført-gammel", "01", 2),
      bevis("eldre-versjon", "28", 1),
      bevis("fullført-ny", "05", 2),
    ]);
    // #1192 punkt 2: «må ta ny versjon» krever en frist satt etter den nye hovedversjonen; den har «eldre-versjon» her.
    resolveCourseAudience.mockResolvedValue(audience("venter-b", "venter-a", "eldre-versjon"));
    deadlineReopensCourse.mockImplementation((member) => member.userId === "eldre-versjon");
    findUsersByIds.mockResolvedValue([person("venter-b"), person("venter-a")]);

    const { getCourseLearnerReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseLearnerReport("c1");

    expect(rows.map((row) => row.participantId)).toEqual([
      "fullført-ny",
      "fullført-gammel",
      "eldre-versjon",
      "pågår-ny",
      "pågår-gammel",
      "venter-a",
      "venter-b",
    ]);
  });

  it("KONTROLLCASE: en deltaker med aktivitet får radene sine fra innleveringen, ikke fra oppslaget", async () => {
    // Uten denne kunne fiksen ha slått ut de ekte radene og erstattet dem med tomme oppslag.
    // `findUsersByIds` skal bare kalles for dem som MANGLER — ikke for alle.
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("c1", ["m1"])]);
    resolveCourseAudience.mockResolvedValue(audience("aktiv"));
    findLearnerSubmissionsForModules.mockResolvedValue([
      {
        userId: "aktiv",
        moduleId: "m1",
        submittedAt: new Date("2026-08-01T00:00:00Z"),
        submissionStatus: "COMPLETED",
        decisions: [],
        user: { id: "aktiv", name: "Aktiv Aktivsen", email: "aktiv@example.com", department: "Legal" },
      },
    ]);

    const { getCourseLearnerReport } = await import("../../src/modules/course/courseReport.js");
    const report = await getCourseLearnerReport("c1");

    expect(report.rows).toHaveLength(1);
    expect(report.rows[0].participantName).toBe("Aktiv Aktivsen");
    expect(findUsersByIds, "ingen mangler — da skal oppslaget ikke gjøres").not.toHaveBeenCalled();
  });

  // #1010: et rent lesekurs (0 moduler) på OPEN-policy. Ingen er tildelt, ingen har levert — men
  // 20 har lest og 2 er ferdige. Før: «2 innmeldte, 2 fullførte, 100 %». De 20 fantes ikke.
  it("⚠️ #1010: den som bare har LEST teller i nevneren — et rent lesekurs viser ikke 100 %", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("lesekurs", [])]);
    const lesere = Array.from({ length: 20 }, (_, i) => `leser-${i}`);
    findLearnerSectionReadersForCourse.mockResolvedValue(lesere.map((userId) => ({ userId })));
    findCourseCompletionsForLearnerReport.mockResolvedValue(completions("leser-0", "leser-1"));

    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const { rows } = await getCourseReport();
    expect(rows[0].enrolledParticipants).toBe(20);
    expect(rows[0].completedParticipants).toBe(2);
    expect(rows[0].completionRate).toBe(0.1);
    // Kontroll: lesere som alt er tildelt telles ikke dobbelt.
    resolveCourseAudience.mockResolvedValue(audience("leser-0", "leser-5"));
    const igjen = await getCourseReport();
    expect(igjen.rows[0].enrolledParticipants).toBe(20);
  });

  it("#1010: leserne hentes med rapportens vindu og avdelingsfilter — ikke all-time", async () => {
    findPublishedCoursesWithModuleDetails.mockResolvedValue([course("lesekurs", [])]);
    const { getCourseReport } = await import("../../src/modules/course/courseReport.js");
    const filters = { dateFrom: new Date("2026-08-01T00:00:00Z"), dateTo: new Date("2026-08-31T00:00:00Z"), orgUnit: "Legal" };
    await getCourseReport(filters);
    expect(findLearnerSectionReadersForCourse).toHaveBeenCalledWith("lesekurs", expect.objectContaining(filters));
  });
});
