// #1140 etappe 5a (doc/design/PLAN_1140_E5.md): tallet på en seksjonsversjon (hoved.mindre) og raden per kurs og seksjon.
// Motstykket til moduleVersioning.ts for seksjoner.
//
// Tre ting bor her, og bare her (vakt: test/section-version-guard.test.js):
//   1. `activateSectionVersion`: den ENE som setter `CourseSection.activeVersionId` til en versjon. Den gir versjonen tall i samme
//      skriving, under innholdslåsen. Et tall som er gitt, endres aldri.
//   2. `syncSectionRequirements`: den ENE skriveren av `CourseSectionRequirement`.
//   3. `findShownSectionMajors`: den ENE leseren av den.
//
// I 5a finnes bare hovedversjon 1: alt som publiseres, er en mindre versjon. Valget mindre eller hoved kommer i 5b.
//
// Historikk uten tall: en container fra før 5a publiserer uten tall under utrullingen. Slike versjoner får tall før den neste
// gis noe (`numberSectionHistory`), i løpenummerrekkefølge. Til da tåler leserne en versjon uten tall
// (participantSectionVersion.ts: seksjonens levende versjon gjelder).
import type { ContentWriteTx } from "../../db/contentLock.js";
import type { DbTransactionClient } from "../../db/transaction.js";

export type SectionVersionNumber = { major: number; minor: number };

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
 */
export function planSectionNumbers(rows: ReadonlyArray<NumberingRow>, activatingId: string): Map<string, SectionVersionNumber> {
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
    const next: SectionVersionNumber = highest ? { major: highest.major, minor: highest.minor + 1 } : { major: 1, minor: 0 };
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
export async function activateSectionVersion(locked: ContentWriteTx, sectionId: string, versionId: string): Promise<SectionVersionNumber> {
  const rows = await locked.courseSectionVersion.findMany({
    where: { sectionId },
    select: { id: true, versionNo: true, publishedAt: true, versionMajor: true, versionMinor: true },
  });
  const planned = planSectionNumbers(rows, versionId);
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
