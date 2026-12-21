// #1140 etappe 5c (doc/design/PLAN_1140_E5.md): hvilken versjon av en seksjon kursfila bærer når kurset står på en ELDRE
// hovedversjon enn seksjonens nyeste. Motstykket til courseModuleExportVersions.ts, og brukt av de samme to: eksporten
// (`buildCourseExportEnvelope`) og importens sjekk av utdatert fil (`importCourseFromEnvelope`).
//
// Regelen, per seksjon:
//   - Linja er hovedversjonen kurset står på, etter «Ta i bruk» i utkastet (`max`). Uten rad følger kurset seksjonens nyeste.
//   - Står kurset på seksjonens nyeste linje (eller har seksjonen aldri vært ute): seksjonen er IKKE med i svaret, og fila bærer
//     det den alltid har båret (den nyeste versjonen, med den levende i `publishedVersion` når et utkast ligger over).
//   - Står kurset på en eldre linje: den nyeste versjonen i den linja, det kurset viser. Et utkast (som alltid ligger på
//     seksjonens nyeste linje) reiser ikke med: importert ville det gitt kurset en tekst det ikke har tatt i bruk.
import { prisma } from "../../db/prisma.js";
import { findCourseSectionMajors } from "../course/sectionVersioning.js";

export type CourseSectionExportVersion = { versionId: string; versionNo: number };

/** Bare seksjonene kurset står på en eldre hovedversjon av. */
export async function findCourseSectionExportVersions(
  courseId: string,
  items: ReadonlyArray<{ sectionId: string; shownMajor?: number }>,
): Promise<Map<string, CourseSectionExportVersion>> {
  const out = new Map<string, CourseSectionExportVersion>();
  const sectionIds = [...new Set(items.map((item) => item.sectionId))];
  if (sectionIds.length === 0) return out;
  const majors = await findCourseSectionMajors(prisma, courseId, sectionIds);
  for (const item of items) {
    const known = majors.get(item.sectionId);
    const newest = known?.newestMajor ?? null;
    if (newest === null) continue;
    const line = Math.max(known?.shownMajor ?? newest, item.shownMajor ?? 0);
    if (line >= newest) continue;
    // Tallet er beviset på at versjonen har vært ute (se participantSectionVersion.ts).
    const version = await prisma.courseSectionVersion.findFirst({
      where: { sectionId: item.sectionId, versionMajor: line },
      orderBy: [{ versionMinor: "desc" }, { versionNo: "desc" }],
      select: { id: true, versionNo: true },
    });
    if (version) out.set(item.sectionId, { versionId: version.id, versionNo: version.versionNo });
  }
  return out;
}
