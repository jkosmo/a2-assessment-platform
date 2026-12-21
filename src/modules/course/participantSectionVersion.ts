// #1140 etappe 5a (doc/design/PLAN_1140_E5.md): hvilken versjon av en seksjon et KURS viser. Motstykket til
// participantModuleVersion.ts, men enklere: deltakeren åpner alltid en seksjon fra et kurs (kurset står i adressen), så det
// finnes ingen «ukjent kurs».
//
// Regelen:
//   1. En seksjon uten levende versjon (avpublisert, arkivert, aldri publisert) vises ikke i noe kurs. Det avgjøres som før av
//      `sectionAvailableWhere`; denne fila svarer da `null`.
//   2. Kurset står på en hovedversjon av seksjonen (`CourseSectionRequirement.shownSectionMajor`). Er det den levende versjonens
//      hovedversjon, vises den levende.
//   3. Står kurset på en ANNEN hovedversjon, vises den nyeste versjonen med tall i den (tall gis bare til versjoner som har vært
//      ute; publiseringsdatoen kan mangle på eldre rader). Finnes ingen, vises den levende
//      (aldri «ingen versjon» for en seksjon som er tilgjengelig).
//   4. Uten rad for kurset og seksjonen, eller når den levende versjonen mangler tall (publisert av en container fra før 5a):
//      den levende.
//
// I 5a står alle kurs på hovedversjon 1 og ingen kode kan lage en høyere, så svaret er alltid den levende versjonen. Punkt 3
// blir virksomt i 5b. Leserne i deltakerflyten (seksjonsteksten, «merk lest», tittelen i kursets elementliste) og øyeblikksbildet
// ved kursversjon går hit i stedet for å lese `activeVersion` selv (vakt: test/section-version-guard.test.js).
import type { DbTransactionClient } from "../../db/transaction.js";
import { findShownSectionMajors } from "./sectionVersioning.js";

type Client = Pick<DbTransactionClient, "courseSectionRequirement" | "courseSectionVersion">;

/** Det regelen trenger å vite om seksjonen: den levende versjonen og hovedversjonen dens. */
export type SectionLiveVersion = { id: string; activeVersion: { id: string; versionMajor: number | null } | null };

/** Utvalget en spørring må ha med for å kunne spørre regelen. */
export const sectionLiveVersionSelect = { id: true, activeVersion: { select: { id: true, versionMajor: true } } } as const;

export type ShownSectionVersion = { versionId: string; versionMajor: number | null };

/**
 * Seksjonene der kurset står på en annen hovedversjon enn den levende. Ren funksjon: resten vises med den levende versjonen.
 */
export function sectionsOnAnotherMajor(
  sections: ReadonlyArray<SectionLiveVersion>,
  shownMajors: ReadonlyMap<string, number>,
): Array<{ sectionId: string; major: number }> {
  return sections.flatMap((section) => {
    const major = shownMajors.get(section.id);
    const live = section.activeVersion;
    if (major === undefined || !live || live.versionMajor === null || live.versionMajor === major) return [];
    return [{ sectionId: section.id, major }];
  });
}

/**
 * Versjonen kurset viser av hver seksjon. `null` for en seksjon uten levende versjon. Tre spørringer på det meste, og bare én
 * (radene per kurs og seksjon) når kurset står på de levende hovedversjonene.
 */
export async function findShownSectionVersions(
  client: Client,
  courseId: string,
  sections: ReadonlyArray<SectionLiveVersion>,
): Promise<Map<string, ShownSectionVersion | null>> {
  const out = new Map<string, ShownSectionVersion | null>();
  for (const section of sections) {
    out.set(section.id, section.activeVersion ? { versionId: section.activeVersion.id, versionMajor: section.activeVersion.versionMajor } : null);
  }
  const live = sections.filter((section) => section.activeVersion);
  if (live.length === 0) return out;
  const rows = await findShownSectionMajors(client, { courseIds: [courseId], sectionIds: live.map((section) => section.id) });
  const others = sectionsOnAnotherMajor(live, new Map(rows.map((row) => [row.sectionId, row.shownSectionMajor])));
  if (others.length === 0) return out;
  const versions = await client.courseSectionVersion.findMany({
    // Tallet er beviset på at versjonen har vært ute (`activateSectionVersion` og tilbakefyllingen gir det bare da). Ikke
    // `publishedAt`: eldre rader kan mangle datoen, og da ville kurset fått den levende versjonen i stedet for sin egen.
    where: { OR: others.map((entry) => ({ sectionId: entry.sectionId, versionMajor: entry.major })) },
    orderBy: [{ versionMinor: "desc" }, { versionNo: "desc" }],
    select: { id: true, sectionId: true, versionMajor: true },
  });
  for (const entry of others) {
    // Den nyeste i hovedversjonen kommer først (sorteringen over).
    const newest = versions.find((version) => version.sectionId === entry.sectionId);
    if (newest) out.set(entry.sectionId, { versionId: newest.id, versionMajor: newest.versionMajor });
  }
  return out;
}

/**
 * Leseren: seksjonen slik kurset viser den, med teksten og tittelen i versjonen. `null` når seksjonen ikke finnes; `version` er
 * `null` når den ikke har noen levende versjon (kalleren har da alt svart 404 gjennom deltakerdøra). `sectionTitle` er
 * arbeidstittelen, reserven for en versjon uten tittel (`sectionVersionTitle`).
 */
export async function findSectionShownInCourse(
  client: Client & Pick<DbTransactionClient, "courseSection">,
  courseId: string,
  sectionId: string,
): Promise<{ sectionTitle: string; version: { id: string; title: string | null; bodyMarkdown: string } | null } | null> {
  const section = await client.courseSection.findUnique({
    where: { id: sectionId },
    select: { id: true, title: true, activeVersion: { select: { id: true, versionMajor: true, title: true, bodyMarkdown: true } } },
  });
  if (!section) return null;
  const live = section.activeVersion;
  if (!live) return { sectionTitle: section.title, version: null };
  const shown = await findShownSectionVersion(client, courseId, { id: section.id, activeVersion: { id: live.id, versionMajor: live.versionMajor } });
  if (!shown || shown.versionId === live.id) return { sectionTitle: section.title, version: { id: live.id, title: live.title, bodyMarkdown: live.bodyMarkdown } };
  const other = await client.courseSectionVersion.findUnique({ where: { id: shown.versionId }, select: { id: true, title: true, bodyMarkdown: true } });
  return { sectionTitle: section.title, version: other ?? { id: live.id, title: live.title, bodyMarkdown: live.bodyMarkdown } };
}

/** Versjonen kurset viser av én seksjon; `null` når seksjonen ikke har noen levende versjon. */
export async function findShownSectionVersion(client: Client, courseId: string, section: SectionLiveVersion): Promise<ShownSectionVersion | null> {
  return (await findShownSectionVersions(client, courseId, [section])).get(section.id) ?? null;
}
