import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db/prisma.js";
import {
  runCourseReminderSchedule,
  type CourseReminderSendInput,
  type CourseReminderSendResult,
} from "../src/modules/course/courseReminderService.js";
import { SYSTEM_ALL_PARTICIPANTS_CLASS_ID } from "../src/modules/course/classRepository.js";
import { auditActions, auditEntityTypes } from "../src/observability/auditEvents.js";

// #497 — course due-date reminders. Runs the orchestrator against native Postgres with an injected
// capturing sendImpl (no real email). Covers both sources: individual CourseEnrollment.dueAt (v1) and
// class-assigned CourseGroupAssignment.dueAt (fase 2 — MANUAL + system "Alle deltakere"; ENTRA skipped).
// Assertions are filtered to each test's own user IDs so they are robust against unrelated rows in the
// shared test DB; each test cleans up in afterEach.

const T = new Date("2026-03-01T12:00:00.000Z"); // fixed "asOf"

function daysFromT(days: number): Date {
  const d = new Date(T);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

function makeCapture() {
  const sent: CourseReminderSendInput[] = [];
  const sendImpl = async (input: CourseReminderSendInput): Promise<CourseReminderSendResult> => {
    sent.push(input);
    return { delivered: true, channel: "log" };
  };
  return { sent, sendImpl };
}

// Only the sends addressed to user IDs this test created — ignores unrelated shared-DB rows.
function ownedSends(sent: CourseReminderSendInput[], ownedUserIds: string[]) {
  const owned = new Set(ownedUserIds);
  return new Map(sent.filter((s) => owned.has(s.userId)).map((s) => [s.userId, s]));
}

describe("Course due-date reminders (#497)", () => {
  const stamp = `${Date.now()}-${Math.round(performance.now())}`;
  let seq = 0;
  const courseIds: string[] = [];
  const userIds: string[] = [];
  const classIds: string[] = [];
  const sectionIds: string[] = [];

  async function makeCourse(): Promise<string> {
    const course = await prisma.course.create({
      data: {
        title: JSON.stringify({ "en-GB": "Reminder course", nb: "Påminnelseskurs", nn: "Påminningskurs" }),
        publishedAt: new Date(),
      },
      select: { id: true },
    });
    courseIds.push(course.id);
    return course.id;
  }

  async function makeUser(tag: string, opts: { activeStatus?: boolean; participant?: boolean; preferredLocale?: string | null } = {}): Promise<string> {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        externalId: `cr-${tag}-${stamp}-${seq}`,
        name: `CR ${tag}`,
        email: `cr-${tag}-${stamp}-${seq}@x.test`,
        activeStatus: opts.activeStatus ?? true,
        preferredLocale: opts.preferredLocale ?? null,
        ...(opts.participant
          ? { roleAssignments: { create: { appRole: "PARTICIPANT", validFrom: new Date("2020-01-01T00:00:00.000Z") } } }
          : {}),
      },
      select: { id: true },
    });
    userIds.push(user.id);
    return user.id;
  }

  async function enrol(userId: string, courseId: string, dueAt: Date | null, opts: { revoked?: boolean } = {}) {
    await prisma.courseEnrollment.create({
      data: { userId, courseId, source: "INDIVIDUAL", dueAt, revokedAt: opts.revoked ? new Date() : null },
    });
  }

  /**
   * Hvor mange frist-rader peker på et kurs deltakeren ikke kan åpne? Utledet fra databasen, slik
   * at påstanden om telleren er eksakt og ikke bare «minst én».
   *
   * Én rad = én undertrykkelse: individuelle innmeldinger telles per rad, klasse-tildelinger per
   * TILDELING (ikke per medlem) — samme enhet som tjenesten bruker.
   */
  async function countSuppressibleDueRows(): Promise<number> {
    const unreachable = { OR: [{ publishedAt: null }, { archivedAt: { not: null } }] };
    const [individual, classAssigned] = await Promise.all([
      prisma.courseEnrollment.count({
        where: { revokedAt: null, dueAt: { not: null }, course: unreachable },
      }),
      prisma.courseGroupAssignment.count({
        where: { dueAt: { not: null }, class: { archivedAt: null }, course: unreachable },
      }),
    ]);
    return individual + classAssigned;
  }

  /** #967: et kurs deltakeren IKKE kan åpne — upublisert eller arkivert. */
  async function makeUnreachableCourse(how: "unpublished" | "archived"): Promise<string> {
    const course = await prisma.course.create({
      data: {
        title: JSON.stringify({ "en-GB": "Unreachable course", nb: "Utilgjengelig kurs", nn: "Utilgjengeleg kurs" }),
        publishedAt: how === "archived" ? new Date() : null,
        archivedAt: how === "archived" ? new Date() : null,
      },
      select: { id: true },
    });
    courseIds.push(course.id);
    return course.id;
  }

  async function makeClass(kind: "MANUAL" | "ENTRA", memberUserIds: string[]): Promise<string> {
    seq += 1;
    const cls = await prisma.class.create({
      data: {
        name: `CR class ${stamp}-${seq}`,
        kind,
        ...(kind === "ENTRA" ? { entraGroupId: `grp-${stamp}-${seq}` } : {}),
        members: { create: memberUserIds.map((userId) => ({ userId })) },
      },
      select: { id: true },
    });
    classIds.push(cls.id);
    return cls.id;
  }

  async function assignClass(courseId: string, classId: string, dueAt: Date | null) {
    await prisma.courseGroupAssignment.create({ data: { courseId, classId, dueAt } });
  }

  /**
   * #966: et kurs som FAKTISK kan fullføres — én publisert seksjon. Fikstur-kurset over har ingen
   * elementer, og et tomt kurs er aldri fullførbart (`courseCompletionService`), så det kunne ikke
   * brukes til å vise scenariet.
   */
  async function makeCompletableCourse(): Promise<{ courseId: string; sectionId: string }> {
    const courseId = await makeCourse();
    seq += 1;
    const section = await prisma.courseSection.create({
      data: { title: JSON.stringify({ "en-GB": `Reminder section ${stamp}-${seq}` }) },
      select: { id: true },
    });
    const version = await prisma.courseSectionVersion.create({
      data: {
        sectionId: section.id,
        versionNo: 1,
        bodyMarkdown: JSON.stringify({ "en-GB": "Body." }),
        publishedAt: new Date(),
      },
      select: { id: true },
    });
    await prisma.courseSection.update({ where: { id: section.id }, data: { activeVersionId: version.id } });
    await prisma.courseItem.create({
      data: { courseId, itemType: "SECTION", sectionId: section.id, sortOrder: 0 },
    });
    sectionIds.push(section.id);
    return { courseId, sectionId: section.id };
  }

  afterEach(async () => {
    await prisma.auditEvent.deleteMany({
      where: { entityType: auditEntityTypes.course, entityId: { in: courseIds } },
    });
    await prisma.courseCompletion.deleteMany({ where: { courseId: { in: courseIds } } });
    await prisma.courseSectionRead.deleteMany({ where: { sectionId: { in: sectionIds } } });
    await prisma.courseEnrollment.deleteMany({ where: { courseId: { in: courseIds } } });
    await prisma.courseGroupAssignment.deleteMany({
      where: { OR: [{ courseId: { in: courseIds } }, { classId: { in: classIds } }] },
    });
    await prisma.classMember.deleteMany({ where: { classId: { in: classIds } } });
    await prisma.roleAssignment.deleteMany({ where: { userId: { in: userIds } } });
    if (classIds.length) await prisma.class.deleteMany({ where: { id: { in: classIds } } });
    if (courseIds.length) await prisma.course.deleteMany({ where: { id: { in: courseIds } } });
    if (sectionIds.length) {
      await prisma.courseSection.updateMany({ where: { id: { in: sectionIds } }, data: { activeVersionId: null } });
      await prisma.courseSectionVersion.deleteMany({ where: { sectionId: { in: sectionIds } } });
      await prisma.courseSection.deleteMany({ where: { id: { in: sectionIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    courseIds.length = 0;
    userIds.length = 0;
    classIds.length = 0;
    sectionIds.length = 0;
  });



  it("individual: sends due-soon + overdue to the right participants and is idempotent", async () => {
    const courseId = await makeCourse();
    // #970: språket er mottakerens «sist sett». Tre mottakere, tre språk — og én uten (aldri logget
    // inn) som får den konfigurerte standarden, ikke bokmål.
    const dueSoon7 = await makeUser("due7", { preferredLocale: "nb" });
    const dueSoon1 = await makeUser("due1", { preferredLocale: "nn" });
    const overdue = await makeUser("overdue");
    const notYet = await makeUser("notyet");
    const completed = await makeUser("completed");
    const inactive = await makeUser("inactive", { activeStatus: false });
    const revoked = await makeUser("revoked");
    const noDue = await makeUser("nodue");

    await enrol(dueSoon7, courseId, daysFromT(7));
    await enrol(dueSoon1, courseId, daysFromT(1));
    await enrol(overdue, courseId, daysFromT(-3));
    await enrol(notYet, courseId, daysFromT(3)); // no offset match, not overdue
    await enrol(completed, courseId, daysFromT(7));
    await enrol(inactive, courseId, daysFromT(-3));
    await enrol(revoked, courseId, daysFromT(7), { revoked: true });
    await enrol(noDue, courseId, null);
    await prisma.courseCompletion.create({ data: { userId: completed, courseId, moduleSnapshotJson: "[]" } });

    const owned = [dueSoon7, dueSoon1, overdue, notYet, completed, inactive, revoked, noDue];
    const first = makeCapture();
    await runCourseReminderSchedule({ asOf: T, sendImpl: first.sendImpl });
    const sentTo = ownedSends(first.sent, owned);

    expect(new Set(sentTo.keys())).toEqual(new Set([dueSoon7, dueSoon1, overdue]));
    expect(sentTo.get(dueSoon7)?.kind).toBe("due_soon");
    expect(sentTo.get(dueSoon7)?.daysBefore).toBe(7);
    expect(sentTo.get(dueSoon7)?.courseTitle).toBe("Påminnelseskurs"); // #970: mottakerens språk (nb)
    expect(sentTo.get(dueSoon7)?.locale).toBe("nb");
    expect(sentTo.get(dueSoon1)?.daysBefore).toBe(1);
    expect(sentTo.get(dueSoon1)?.courseTitle).toBe("Påminningskurs"); // nn
    expect(sentTo.get(dueSoon1)?.locale).toBe("nn");
    // ⚠️ Aldri logget inn → env.DEFAULT_LOCALE (en-GB i test), IKKE bokmål. Det var bokmål før, hardkodet.
    expect(sentTo.get(overdue)?.locale).toBe("en-GB");
    expect(sentTo.get(overdue)?.courseTitle).toBe("Reminder course");
    expect(sentTo.get(overdue)?.kind).toBe("overdue");
    expect(sentTo.get(overdue)?.daysBefore).toBeUndefined();

    // Idempotent: same-asOf re-run sends nothing new for our users (audit dedup).
    const second = makeCapture();
    await runCourseReminderSchedule({ asOf: T, sendImpl: second.sendImpl });
    expect(ownedSends(second.sent, owned).size).toBe(0);

    const auditRows = await prisma.auditEvent.findMany({
      where: { entityType: auditEntityTypes.course, entityId: courseId, action: auditActions.course.reminderSent },
    });
    expect(auditRows).toHaveLength(3);
  });

  // #1220: et nytt forsøk i samme kjøring. Den som ble avvist, får e-posten; den som kan ha fått den, og den som har fått den, får den ikke igjen.
  it("nytt forsøk: bare den som ble avvist, får e-posten på nytt, og neste døgn prøves den usikre igjen", async () => {
    const courseId = await makeCourse();
    const delivered = await makeUser("levert");
    const rejected = await makeUser("avvist");
    const cutOff = await makeUser("avbrutt");
    for (const user of [delivered, rejected, cutOff]) await enrol(user, courseId, daysFromT(-3));
    const owned = [delivered, rejected, cutOff];

    const uncertain = new Set<string>();
    const attempts: string[] = [];
    const flaky = async (input: CourseReminderSendInput): Promise<CourseReminderSendResult> => {
      if (owned.includes(input.userId)) attempts.push(input.userId);
      if (input.userId === rejected) return { delivered: false, channel: "acs_email", failureReason: "429" };
      if (input.userId === cutOff) return { delivered: false, channel: "acs_email", failureReason: "timeout", ambiguous: true };
      return { delivered: true, channel: "acs_email" };
    };
    const first = await runCourseReminderSchedule({ asOf: T, sendImpl: flaky, uncertain });
    expect(new Set(attempts)).toEqual(new Set(owned));
    expect(first).toMatchObject({ failed: 2, failedRetryable: 1 });

    const second = makeCapture();
    const retry = await runCourseReminderSchedule({ asOf: T, sendImpl: second.sendImpl, uncertain });
    expect([...ownedSends(second.sent, owned).keys()]).toEqual([rejected]);
    expect(retry).toMatchObject({ failed: 0, failedRetryable: 0 });

    // En ny ordinær kjøring har et tomt sett: forfalt-varselet er for viktig til å gis opp for alltid.
    const nextDay = makeCapture();
    await runCourseReminderSchedule({ asOf: new Date(T.getTime() + 86_400_000), sendImpl: nextDay.sendImpl });
    expect([...ownedSends(nextDay.sent, owned).keys()]).toEqual([cutOff]);
  });

  it("class: expands MANUAL membership, applies precedence (individual > class, earliest class wins), skips ENTRA", async () => {
    const courseId = await makeCourse();

    const onlyClass = await makeUser("onlyclass"); // member of a class due in 7 days
    const bothIndOverdue = await makeUser("both"); // individual overdue + class due-soon → individual wins
    const twoClasses = await makeUser("twoclass"); // in two classes (due 7 and due 1) → earliest (1) wins
    const entraOnly = await makeUser("entra"); // only in an ENTRA class → skipped

    const m1 = await makeClass("MANUAL", [onlyClass, bothIndOverdue, twoClasses]);
    const m2 = await makeClass("MANUAL", [twoClasses]);
    const entra = await makeClass("ENTRA", [entraOnly]);

    await assignClass(courseId, m1, daysFromT(7));
    await assignClass(courseId, m2, daysFromT(1));
    await assignClass(courseId, entra, daysFromT(7));
    await enrol(bothIndOverdue, courseId, daysFromT(-3)); // individual overdue

    const owned = [onlyClass, bothIndOverdue, twoClasses, entraOnly];
    const cap = makeCapture();
    const summary = await runCourseReminderSchedule({ asOf: T, sendImpl: cap.sendImpl });
    const sentTo = ownedSends(cap.sent, owned);

    expect(new Set(sentTo.keys())).toEqual(new Set([onlyClass, bothIndOverdue, twoClasses]));
    expect(sentTo.get(onlyClass)?.kind).toBe("due_soon");
    expect(sentTo.get(onlyClass)?.daysBefore).toBe(7);
    // individual due date (overdue) wins over the class due-soon:
    expect(sentTo.get(bothIndOverdue)?.kind).toBe("overdue");
    // earliest of the two class due dates (1 day) wins → single reminder:
    expect(sentTo.get(twoClasses)?.kind).toBe("due_soon");
    expect(sentTo.get(twoClasses)?.daysBefore).toBe(1);
    // ENTRA class is not resolvable in a background job → skipped, no send:
    expect(sentTo.has(entraOnly)).toBe(false);
    expect(summary.skippedEntraClass).toBeGreaterThanOrEqual(1);
  });

  it("class: the system 'Alle deltakere' class reaches active participants", async () => {
    const courseId = await makeCourse();
    const participant = await makeUser("sysparticipant", { participant: true });

    await assignClass(courseId, SYSTEM_ALL_PARTICIPANTS_CLASS_ID, daysFromT(1));

    const cap = makeCapture();
    await runCourseReminderSchedule({ asOf: T, sendImpl: cap.sendImpl });
    const sentTo = ownedSends(cap.sent, [participant]);

    expect(sentTo.get(participant)?.kind).toBe("due_soon");
    expect(sentTo.get(participant)?.daysBefore).toBe(1);
  });

  // ── #967: et kurs deltakeren ikke kan åpne, skal ikke sende påminnelser ────────────────────────
  //
  // Scenarioet fra saken: kurset avpubliseres midt i en kullkjøring. Deltakeren ser det ikke lenger
  // under «Mine kurs» og kan ikke fullføre det — men fikk «7 dager til frist», deretter «forfalt»,
  // og ble stående som OVERDUE for alltid. For et kurs som ikke lenger fantes for hen.
  //
  // ⚠️ Hver test har en KONTROLLDELTAKER på et publisert kurs med samme frist. Uten den ville
  // «ikke send noe i det hele tatt» også vært grønt — og da hadde ingen fått påminnelser lenger.
  it("#967: upublisert kurs gir ingen påminnelse, og undertrykkelsen telles", async () => {
    const hiddenCourse = await makeUnreachableCourse("unpublished");
    const openCourse = await makeCourse();
    const onHidden = await makeUser("hidden");
    const control = await makeUser("control");

    await enrol(onHidden, hiddenCourse, daysFromT(7));
    await enrol(control, openCourse, daysFromT(7));

    // ⚠️ Forventet antall utledes fra DATABASEN, ikke gjettes. En `>= 1`-påstand ville vært
    // tilfredsstilt av en hvilken som helst fremmed rad i den delte test-databasen — og da måler
    // testen at noe ble undertrykt, ikke at MITT kurs ble det.
    const expectedSuppressed = await countSuppressibleDueRows();

    const capture = makeCapture();
    const summary = await runCourseReminderSchedule({ asOf: T, sendImpl: capture.sendImpl });
    const sentTo = ownedSends(capture.sent, [onHidden, control]);

    expect(sentTo.has(onHidden)).toBe(false);
    expect(sentTo.has(control)).toBe(true);
    // Et stille undertrykt varsel er like vanskelig å oppdage som et feilsendt. Det skal telles.
    expect(expectedSuppressed).toBeGreaterThanOrEqual(1);
    expect(summary.skippedCourseUnavailable).toBe(expectedSuppressed);
  });

  it("#967: arkivert kurs gir ingen påminnelse", async () => {
    const retired = await makeUnreachableCourse("archived");
    const openCourse = await makeCourse();
    const onRetired = await makeUser("retired");
    const control = await makeUser("control2");

    await enrol(onRetired, retired, daysFromT(-3));
    await enrol(control, openCourse, daysFromT(-3));

    const capture = makeCapture();
    await runCourseReminderSchedule({ asOf: T, sendImpl: capture.sendImpl });
    const sentTo = ownedSends(capture.sent, [onRetired, control]);

    expect(sentTo.has(onRetired)).toBe(false);
    expect(sentTo.get(control)?.kind).toBe("overdue");
  });

  it("#967: klasse-tildelt frist på et upublisert kurs når ingen av medlemmene", async () => {
    const hiddenCourse = await makeUnreachableCourse("unpublished");
    const openCourse = await makeCourse();
    const memberA = await makeUser("cls-a");
    const memberB = await makeUser("cls-b");
    const control = await makeUser("cls-control");

    const cls = await makeClass("MANUAL", [memberA, memberB]);
    await assignClass(hiddenCourse, cls, daysFromT(7));

    const openCls = await makeClass("MANUAL", [control]);
    await assignClass(openCourse, openCls, daysFromT(7));

    const expectedSuppressed = await countSuppressibleDueRows();

    const capture = makeCapture();
    const summary = await runCourseReminderSchedule({ asOf: T, sendImpl: capture.sendImpl });
    const sentTo = ownedSends(capture.sent, [memberA, memberB, control]);

    expect(sentTo.has(memberA)).toBe(false);
    expect(sentTo.has(memberB)).toBe(false);
    expect(sentTo.has(control)).toBe(true);
    // ⚠️ ÉN tildeling = ÉN undertrykkelse, ikke én per medlem. Klassen har to medlemmer, så en
    // teller som løp per medlem ville gitt 2 her og blandet to ulike enheter i samme tall.
    expect(summary.skippedCourseUnavailable).toBe(expectedSuppressed);
  });
});
