// #1140 etappe 4a (doc/design/PLAN_1140_E4.md, punkt 3): hvilken versjon av hver modul kursfila bærer. ÉN regel, brukt av
// eksporten (`buildCourseExportEnvelope`) og av importens sjekk av utdatert fil (`importCourseFromEnvelope`): fila er utdatert når
// eksporten NÅ ville gitt en annen versjon enn den fila bærer. Før denne regelen bar eksporten modulens nyeste versjon, også andres
// upubliserte utkast og versjoner på en hovedversjon kurset ikke viser.
//
// Regelen, per modul:
//   - Linja er hovedversjonen kurset står på, etter «Ta i bruk» i utkastet (`max`, som `findCourseEditionVersions`). Uten kravrad
//     (modulen er ny i lista) følger kurset den nyeste.
//   - Står kurset på den nyeste linja, og den som eksporterer kan forvalte modulen: den nyeste versjonen, også et upublisert utkast.
//     Det går ut med kursets «Publiser» (etappe 3b), så det er det kurset sender ut.
//   - Ellers: versjonen kurset viser på linja (`findShownVersion`). Andres upubliserte utkast reiser ikke med fila, og en eldre linje
//     gir den eldre linjas versjon.
//   - En modul som aldri har vært publisert, har ingen linje og ingen versjon kurset viser: den nyeste, som før.
//
// Svaret avhenger av hvem som spør (en administrator forvalter alt). Eksporten og sjekken regnes derfor for den samme personen: den
// som eksporterer, og den som importerer. Er det to ulike personer, kan svaret bli et annet, og da er fila utdatert for den som
// importerer.
import { prisma } from "../../db/prisma.js";
import { listManageableContentIds } from "../content/contentOwnershipService.js";
import { findShownVersion } from "../module/participantModuleVersion.js";
import { findCourseModuleMajors } from "./moduleVersioning.js";

export type CourseModuleExportVersion = {
  versionId: string;
  versionNo: number;
  /** Kurset står på en eldre hovedversjon enn modulens nyeste publiserte. */
  olderLine: boolean;
};

const VERSION_SELECT = { id: true, versionNo: true, versionMajor: true } as const;

export async function findCourseModuleExportVersions(
  courseId: string,
  items: ReadonlyArray<{ moduleId: string; shownMajor?: number }>,
  actor: { userId: string | null | undefined; roles: readonly string[] },
): Promise<Map<string, CourseModuleExportVersion>> {
  const out = new Map<string, CourseModuleExportVersion>();
  const moduleIds = [...new Set(items.map((item) => item.moduleId))];
  if (moduleIds.length === 0) return out;
  const [majors, manageable] = await Promise.all([
    findCourseModuleMajors(prisma, courseId, moduleIds),
    listManageableContentIds({ contentType: "MODULE", contentIds: moduleIds, actorUserId: actor.userId ?? "", roles: [...actor.roles] }),
  ]);
  for (const item of items) {
    const known = majors.get(item.moduleId);
    const newest = known?.newestMajor ?? null;
    const line = newest === null ? null : Math.max(known?.shownMajor ?? newest, item.shownMajor ?? 0);
    const onNewestLine = line === null || newest === null || line >= newest;
    const newestRow = await prisma.moduleVersion.findFirst({ where: { moduleId: item.moduleId }, orderBy: { versionNo: "desc" }, select: VERSION_SELECT });
    if (!newestRow) continue;
    let chosen: { id: string; versionNo: number } | null = null;
    if (onNewestLine && manageable.has(item.moduleId)) {
      chosen = newestRow;
    } else if (line !== null) {
      const module = await prisma.module.findUnique({ where: { id: item.moduleId }, select: { activeVersion: { select: VERSION_SELECT } } });
      chosen = await findShownVersion(prisma, item.moduleId, line, module?.activeVersion ?? null, VERSION_SELECT);
    }
    const version = chosen ?? newestRow;
    out.set(item.moduleId, { versionId: version.id, versionNo: version.versionNo, olderLine: !onNewestLine });
  }
  return out;
}
