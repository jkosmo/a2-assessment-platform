// #1140 etappe 5a (doc/design/PLAN_1140_E5.md): tallet på en seksjonsversjon (hoved.mindre) og raden per kurs og seksjon.
// Motstykket til moduleVersioning.ts for seksjoner.
//
// Tre ting bor her, og bare her (vakt: test/section-version-guard.test.js):
//   1. `activateSectionVersion`: den ENE som setter `CourseSection.activeVersionId` til en versjon. Den gir versjonen tall i samme
//      skriving, under innholdslåsen. Et tall som er gitt, endres aldri.
//   2. `syncSectionRequirements`: den ENE skriveren av `CourseSectionRequirement`.
//   3. `findShownSectionMajors`: den ENE leseren av den.
//
// 5b: en versjon publiseres som mindre eller hovedversjon (`SectionVersionKind`). En mindre versjon går til kursene som står på
// linja (`filterCoursesOnSectionLine`); en hovedversjon endrer ingen kurs. Eldre hovedversjoner er fryst av seg selv: bare den
// nyeste versjonen kan publiseres.
//
// Historikk uten tall: en container fra før 5a publiserer uten tall under utrullingen. Slike versjoner får tall neste gang
// seksjonen publiseres (`planSectionNumbers`), i løpenummerrekkefølge. Til da tåler leserne en versjon uten tall
// (participantSectionVersion.ts: seksjonens levende versjon gjelder).
import type { ContentWriteTx } from "../../db/contentLock.js";
import type { DbTransactionClient } from "../../db/transaction.js";
import { AppError } from "../../errors/AppError.js";

export type SectionVersionNumber = { major: number; minor: number };
export type SectionVersionKind = "major" | "minor";

type NumberingRow = { id: string; versionNo: number; publishedAt: Date | null; versionMajor: number | null; versionMinor: number | null };

function isHigher(a: SectionVersionNumber, b: SectionVersionNumber) {
  return a.major > b.major || (a.major === b.major && a.minor > b.minor);
}

/**
 * Tallene versjonene skal få, uten å skrive. Ren funksjon.
 *   - En versjon som har tall, beholder det.
 *   - Versjoner uten tall som har vært ute (`publishedAt` satt), og versjonen som blir levende nå (`activatingId`), får neste
 *     mindre tall etter det høyeste, i løpenummerrekkefølge. Den aller første blir 1.0.
 *   - Utkast (ingen dato, ikke den som aktiveres) får ikke tall.
 *   - 5b: med `kind: "major"` starter versjonen som aktiveres, en ny hovedversjon (N+1.0). De andre uten tall er mindre. En
 *     seksjon som aldri har vært ute, blir 1.0 uansett.
 */
export function planSectionNumbers(rows: ReadonlyArray<NumberingRow>, activatingId: string, kind: SectionVersionKind = "minor"): Map<string, SectionVersionNumber> {
  let highest: SectionVersionNumber | null = null;
  for (const row of rows) {
    if (row.versionMajor === null || row.versionMinor === null) continue;
    const number = { major: row.versionMajor, minor: row.versionMinor };
    if (!highest || isHigher(number, highest)) highest = number;
  }
  const out = new Map<string, SectionVersionNumber>();
  const unnumbered = rows
    .filter((row) => (row.versionMajor === null || row.versionMinor === null) && (row.publishedAt !== null || row.id === activatingId))
    .sort((a, b) => a.versionNo - b.versionNo);
  for (const row of unnumbered) {
    const startsMajor = kind === "major" && row.id === activatingId;
    const next: SectionVersionNumber = !highest ? { major: 1, minor: 0 } : startsMajor ? { major: highest.major + 1, minor: 0 } : { major: highest.major, minor: highest.minor + 1 };
    out.set(row.id, next);
    highest = next;
  }
  return out;
}

/**
 * Gjør `versionId` til seksjonens levende versjon, og gir den tall hvis den mangler. Kalles under innholdslåsen fra de tre
 * stedene en seksjon blir levende: opprettet publisert (`createSection`), publisert (`publishSection`), og gjenopprettet med
 * kurset (`restoreSectionWithCourse`). Publiseringsdatoen og revisjonssporet er kallerens.
 */
export async function activateSectionVersion(locked: ContentWriteTx, sectionId: string, versionId: string, kind: SectionVersionKind = "minor"): Promise<SectionVersionNumber> {
  const rows = await locked.courseSectionVersion.findMany({
    where: { sectionId },
    select: { id: true, versionNo: true, publishedAt: true, versionMajor: true, versionMinor: true },
  });
  // Et tall som er gitt, endres ikke: en versjon som har vært ute, kan ikke bli en ny hovedversjon (som for moduler).
  if (kind === "major" && rows.some((row) => row.id === versionId && row.versionMajor !== null)) {
    throw new AppError(
      "section_version_number_fixed",
      409,
      "This version has been published before, so it cannot become a new major version. Save a new version and publish that. Nothing was published.",
    );
  }
  const planned = planSectionNumbers(rows, versionId, kind);
  for (const [id, number] of planned) {
    await locked.courseSectionVersion.update({ where: { id }, data: { versionMajor: number.major, versionMinor: number.minor } });
  }
  await locked.courseSection.update({ where: { id: sectionId }, data: { activeVersionId: versionId } });
  const own = planned.get(versionId);
  if (own) return own;
  const existing = rows.find((row) => row.id === versionId);
  // Versjonen hadde tall fra før (publisert igjen, eller gjenopprettet med kurset).
  return { major: existing?.versionMajor ?? 1, minor: existing?.versionMinor ?? 0 };
}

/** Seksjonens nåværende hovedversjon: den levende versjonens, ellers den høyeste som har vært ute, ellers 1 (aldri publisert). */
async function currentSectionMajors(client: Pick<DbTransactionClient, "courseSection" | "courseSectionVersion">, sectionIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (sectionIds.length === 0) return out;
  const sections = await client.courseSection.findMany({
    where: { id: { in: sectionIds } },
    select: { id: true, activeVersion: { select: { versionMajor: true } } },
  });
  const highest = await client.courseSectionVersion.groupBy({
    by: ["sectionId"],
    where: { sectionId: { in: sectionIds }, versionMajor: { not: null } },
    _max: { versionMajor: true },
  });
  const highestBySection = new Map(highest.map((row) => [row.sectionId, row._max.versionMajor]));
  for (const section of sections) out.set(section.id, section.activeVersion?.versionMajor ?? highestBySection.get(section.id) ?? 1);
  return out;
}

/**
 * Kursets elementer er skrevet: en ny seksjon i kurset får en rad (vist og krav = seksjonens nåværende hovedversjon), og en
 * seksjon som er tatt ut, mister raden. En seksjon som alt ligger i kurset, står urørt. Kalles der elementradene skrives
 * (`writeCourseItemRows` og `setCourseModules`), i samme transaksjon, etter at radene er på plass.
 *
 * `requirementsFrom` («Dupliser kurs»): kopien tar kildens rad for hver seksjon, som for moduler.
 */
export async function syncSectionRequirements(locked: ContentWriteTx, courseId: string, options: { requirementsFrom?: string } = {}): Promise<void> {
  const items = await locked.courseItem.findMany({
    where: { courseId, itemType: "SECTION", sectionId: { not: null } },
    select: { sectionId: true },
  });
  const sectionIds = [...new Set(items.flatMap((item) => (item.sectionId ? [item.sectionId] : [])))];
  await locked.courseSectionRequirement.deleteMany({ where: { courseId, sectionId: { notIn: sectionIds } } });
  const existing = await locked.courseSectionRequirement.findMany({ where: { courseId }, select: { sectionId: true } });
  const known = new Set(existing.map((row) => row.sectionId));
  const missing = sectionIds.filter((id) => !known.has(id));
  if (missing.length === 0) return;
  const inherited = options.requirementsFrom
    ? new Map(
        (
          await locked.courseSectionRequirement.findMany({
            where: { courseId: options.requirementsFrom, sectionId: { in: missing } },
            select: { sectionId: true, shownSectionMajor: true, minSectionMajor: true },
          })
        ).map((row) => [row.sectionId, row]),
      )
    : new Map<string, { shownSectionMajor: number; minSectionMajor: number }>();
  const current = await currentSectionMajors(locked, missing);
  await locked.courseSectionRequirement.createMany({
    data: missing.map((sectionId) => {
      const source = inherited.get(sectionId);
      const major = current.get(sectionId) ?? 1;
      const minSectionMajor = source?.minSectionMajor ?? major;
      return { courseId, sectionId, minSectionMajor, shownSectionMajor: Math.max(minSectionMajor, source?.shownSectionMajor ?? major) };
    }),
  });
}

/** 5b: seksjonens nyeste hovedversjon som har vært ute (den høyeste med tall). En seksjon som aldri har vært ute, mangler i svaret. */
export async function findNewestSectionMajors(client: Pick<DbTransactionClient, "courseSectionVersion">, sectionIds: string[]): Promise<Map<string, number>> {
  if (sectionIds.length === 0) return new Map();
  const rows = await client.courseSectionVersion.groupBy({
    by: ["sectionId"],
    where: { sectionId: { in: [...new Set(sectionIds)] }, versionMajor: { not: null } },
    _max: { versionMajor: true },
  });
  return new Map(rows.flatMap((row) => (row._max.versionMajor === null ? [] : [[row.sectionId, row._max.versionMajor] as const])));
}

/**
 * 5b: for hver seksjon, kursene som står på en ELDRE hovedversjon enn seksjonens nyeste. En mindre versjon går ikke til dem.
 * For publiseringsdialogen på seksjonssida. Seksjoner uten slike kurs er ikke med.
 */
export async function findCoursesOnOlderSectionLine(
  client: Pick<DbTransactionClient, "courseSectionRequirement" | "courseSectionVersion">,
  sectionIds: string[],
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (sectionIds.length === 0) return out;
  const newest = await findNewestSectionMajors(client, sectionIds);
  const rows = await client.courseSectionRequirement.findMany({
    where: { sectionId: { in: [...new Set(sectionIds)] } },
    select: { courseId: true, sectionId: true, shownSectionMajor: true },
  });
  for (const row of rows) {
    const top = newest.get(row.sectionId);
    if (top !== undefined && row.shownSectionMajor < top) out.set(row.sectionId, (out.get(row.sectionId) ?? new Set()).add(row.courseId));
  }
  return out;
}

/**
 * 5b: per kurs, antall seksjoner der kurset står på en eldre hovedversjon enn seksjonens nyeste. For merket «Ny hovedversjon» i
 * kurslista, som `countModulesBehindPerCourse` for moduler. Kurs uten noen er ikke med.
 */
export async function countSectionsBehindPerCourse(
  client: Pick<DbTransactionClient, "courseSectionRequirement" | "courseSectionVersion">,
  courseIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (courseIds.length === 0) return out;
  const rows = await findShownSectionMajors(client, { courseIds: [...courseIds] });
  if (rows.length === 0) return out;
  const newest = await findNewestSectionMajors(client, rows.map((row) => row.sectionId));
  for (const { courseId, sectionId, shownSectionMajor } of rows) {
    const top = newest.get(sectionId);
    if (top !== undefined && top > shownSectionMajor) out.set(courseId, (out.get(courseId) ?? 0) + 1);
  }
  return out;
}

/** Hovedversjonen kurset står på av seksjonen (`null`: ingen rad, følger den levende), og den nyeste som finnes. */
export type CourseSectionMajor = { shownMajor: number | null; newestMajor: number | null };

/** 5b: for kursbyggerens rader, «Ta i bruk» og settet av nye versjoner som går ut med kurset. */
export async function findCourseSectionMajors(
  client: Pick<DbTransactionClient, "courseSectionRequirement" | "courseSectionVersion">,
  courseId: string,
  sectionIds: string[],
): Promise<Map<string, CourseSectionMajor>> {
  const out = new Map<string, CourseSectionMajor>();
  if (sectionIds.length === 0) return out;
  const shown = new Map((await findShownSectionMajors(client, { courseIds: [courseId], sectionIds })).map((row) => [row.sectionId, row.shownSectionMajor]));
  const newest = await findNewestSectionMajors(client, sectionIds);
  for (const sectionId of sectionIds) out.set(sectionId, { shownMajor: shown.get(sectionId) ?? null, newestMajor: newest.get(sectionId) ?? null });
  return out;
}

/** «Ta i bruk» som ikke kan gjøres: lavere enn kurset står på, eller høyere enn den nyeste publiserte. */
export type SectionMajorProblem = { sectionId: string; title: string | null; major: number; shownMajor: number; newestMajor: number; reason: "lower" | "too_high" };

/**
 * 5b: regelen for `shownMajor` på en seksjon i elementlista, som for moduler (`findModuleMajorProblems`): bare opp, og ikke
 * høyere enn seksjonens nyeste hovedversjon som har vært ute. En seksjon uten rad (ny i kurset) følger nyeste. Ren lesing:
 * lagringen av utkastet sjekker med denne, og skrivingen (`adoptSectionMajorsInCourse`) sjekker det samme på nytt under låsen.
 */
export async function findSectionMajorProblems(
  client: Pick<DbTransactionClient, "courseSectionRequirement" | "courseSectionVersion" | "courseSection">,
  courseId: string,
  entries: Array<{ sectionId: string; major: number }>,
): Promise<SectionMajorProblem[]> {
  if (entries.length === 0) return [];
  const majors = await findCourseSectionMajors(client, courseId, entries.map((entry) => entry.sectionId));
  const problems: Array<Omit<SectionMajorProblem, "title">> = [];
  for (const { sectionId, major } of entries) {
    const known = majors.get(sectionId);
    const newestMajor = known?.newestMajor ?? 1;
    const shownMajor = known?.shownMajor ?? newestMajor;
    if (major < shownMajor) problems.push({ sectionId, major, shownMajor, newestMajor, reason: "lower" });
    else if (major > newestMajor) problems.push({ sectionId, major, shownMajor, newestMajor, reason: "too_high" });
  }
  if (problems.length === 0) return [];
  const titles = new Map((await client.courseSection.findMany({ where: { id: { in: problems.map((p) => p.sectionId) } }, select: { id: true, title: true } })).map((row) => [row.id, row.title]));
  return problems.map((problem) => ({ ...problem, title: titles.get(problem.sectionId) ?? null }));
}

/** `400 course_item_major_invalid`, samme kode som for moduler, med navnene. */
export function sectionMajorInvalidError(problems: SectionMajorProblem[]) {
  return new AppError(
    "course_item_major_invalid",
    400,
    "A course can only take a newer major version of a section into use, and only one that has been published. Nothing was saved.",
    { items: problems },
  );
}

/** Skriveren av `shownSectionMajor` for rader som finnes. Løfter bare: en lavere verdi settes til `major`; en høyere står. */
async function setShownSectionMajor(locked: ContentWriteTx, courseId: string, entries: Array<{ sectionId: string; major: number }>): Promise<void> {
  for (const { sectionId, major } of entries) {
    await locked.courseSectionRequirement.updateMany({ where: { courseId, sectionId, shownSectionMajor: { lt: major } }, data: { shownSectionMajor: major } });
  }
}

/**
 * 5b: «Ta i bruk». Kurset går over til en nyere hovedversjon av seksjonene. Kalles der elementene skrives (`writeCourseItemRows`,
 * etter `syncSectionRequirements`), og når en egen seksjon blir hovedversjon sammen med kurset (`publishEditionItems`), under
 * innholdslåsen. Regelen sjekkes her på nytt. Svarer med seksjonene kurset faktisk gikk opp på.
 */
export async function adoptSectionMajorsInCourse(
  locked: ContentWriteTx,
  courseId: string,
  entries: Array<{ sectionId: string; major: number }>,
): Promise<Array<{ sectionId: string; major: number }>> {
  if (entries.length === 0) return [];
  const problems = await findSectionMajorProblems(locked, courseId, entries);
  if (problems.length > 0) throw sectionMajorInvalidError(problems);
  const before = await findCourseSectionMajors(locked, courseId, entries.map((entry) => entry.sectionId));
  const adopted = entries.filter(({ sectionId, major }) => {
    const shown = before.get(sectionId)?.shownMajor ?? null;
    return shown !== null && major > shown;
  });
  await setShownSectionMajor(locked, courseId, entries);
  return adopted;
}

/**
 * 5b: kurset fikk hovedversjon og har tatt en ny hovedversjon av seksjonen i bruk. Kravet (hvilke lesinger som teller) heves i
 * dette kurset, og bare her. Det senkes aldri (ett unntak: `lowerSectionRequirementAfterUndo`, #1201). Den viste løftes først (CHECK-en: vist er minst kravet). Kalles fra
 * `applyCourseVersionChange`, i transaksjonen som lager hovedversjonen. Svarer om kravet faktisk ble hevet.
 */
export async function raiseSectionRequirementInCourse(locked: ContentWriteTx, courseId: string, sectionId: string, major: number): Promise<boolean> {
  const created = await locked.courseSectionRequirement.createMany({
    data: [{ courseId, sectionId, minSectionMajor: major, shownSectionMajor: major }],
    skipDuplicates: true,
  });
  if (created.count > 0) return true;
  await setShownSectionMajor(locked, courseId, [{ sectionId, major }]);
  const raised = await locked.courseSectionRequirement.updateMany({ where: { courseId, sectionId, minSectionMajor: { lt: major } }, data: { minSectionMajor: major } });
  return raised.count > 0;
}

/** #1201: kravet slik det står i kurset nå (`null`: ingen rad). Leses rett før hevingen, så en angret hovedversjon kan sette det tilbake. */
export async function findSectionRequirementInCourse(locked: ContentWriteTx, courseId: string, sectionId: string): Promise<number | null> {
  const row = await locked.courseSectionRequirement.findFirst({ where: { courseId, sectionId }, select: { minSectionMajor: true } });
  return row?.minSectionMajor ?? null;
}

/**
 * #1201 (doc/design/PLAN_1201.md): DET ENE UNNTAKET fra «kravet senkes aldri», som `lowerModuleRequirementAfterUndo`. Betinget på
 * at raden finnes og fortsatt har kravet hevingen satte; den viste hovedversjonen røres ikke. Kalles bare fra
 * `undoCourseMajorVersion`. Svarer om kravet ble senket.
 */
export async function lowerSectionRequirementAfterUndo(locked: ContentWriteTx, courseId: string, sectionId: string, raisedTo: number, backTo: number): Promise<boolean> {
  if (backTo >= raisedTo) return false;
  const lowered = await locked.courseSectionRequirement.updateMany({ where: { courseId, sectionId, minSectionMajor: raisedTo }, data: { minSectionMajor: backTo } });
  return lowered.count > 0;
}

/**
 * 5b: kursene som står på linja `major` av seksjonen: de viser versjonene i den hovedversjonen, og en mindre versjon i den går
 * til dem. Et kurs uten rad følger seksjonens levende versjon og er med.
 */
export async function filterCoursesOnSectionLine(
  client: Pick<DbTransactionClient, "courseSectionRequirement">,
  sectionId: string,
  major: number,
  courseIds: string[],
): Promise<string[]> {
  if (courseIds.length === 0) return [];
  const rows = await findShownSectionMajors(client, { courseIds, sectionIds: [sectionId] });
  const shown = new Map(rows.map((row) => [row.courseId, row.shownSectionMajor]));
  return courseIds.filter((courseId) => (shown.get(courseId) ?? major) === major);
}

/**
 * 5b: den laveste hovedversjonen en lesing må være av for å telle i kurset, per kurs og seksjon. Et par som mangler, har ingen
 * rad: kravet er 1. Leses av regelen for lesinger (sectionReadCredit.ts).
 */
export async function findSectionReadRequirements(
  client: Pick<DbTransactionClient, "courseSectionRequirement">,
  courseIds: string[],
): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (courseIds.length === 0) return out;
  const rows = await client.courseSectionRequirement.findMany({
    where: { courseId: { in: courseIds } },
    select: { courseId: true, sectionId: true, minSectionMajor: true },
  });
  for (const row of rows) {
    const own = out.get(row.courseId) ?? new Map<string, number>();
    own.set(row.sectionId, row.minSectionMajor);
    out.set(row.courseId, own);
  }
  return out;
}

/**
 * Hovedversjonen kursene VISER av seksjonene. Et par (kurs, seksjon) som mangler i svaret, har ingen rad og følger seksjonens
 * levende versjon. Den ENE leseren av `CourseSectionRequirement`. Regelen for hvilken versjon det gir, bor i
 * participantSectionVersion.ts.
 */
export async function findShownSectionMajors(
  client: Pick<DbTransactionClient, "courseSectionRequirement">,
  where: { courseIds: string[]; sectionIds?: string[] },
): Promise<Array<{ courseId: string; sectionId: string; shownSectionMajor: number }>> {
  if (where.courseIds.length === 0 || where.sectionIds?.length === 0) return [];
  return client.courseSectionRequirement.findMany({
    where: { courseId: { in: where.courseIds }, ...(where.sectionIds ? { sectionId: { in: where.sectionIds } } : {}) },
    select: { courseId: true, sectionId: true, shownSectionMajor: true },
  });
}
