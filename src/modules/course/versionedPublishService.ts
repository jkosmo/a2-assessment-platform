// #934 skive 5a-3 (doc/DESIGN_934.md, «5a-3»): modulsidas publisering med valget mindre eller hoved. #1140 etappe 3a: modulsida spør
// ikke lenger per kurs (`publishModuleVersioned`, under). #1140 etappe 3b: «Publiser nye versjoner» med svar per kurs er fjernet;
// nye versjoner går ut med kursets «Publiser» (courseEditionPublish.ts). Rutene for det gamle steget ble fjernet i 2.211.0 (3d).
import { runContentWrite } from "../../db/contentLock.js";
import { assertNotArchived } from "../content/archivedGuard.js";
import { NotFoundError } from "../../errors/AppError.js";
import { publishModuleVersion } from "../adminContent/adminContentCommands.js";
import type { ModuleVersionKind } from "../adminContent/moduleVersioning.js";
import { PENDING_PUBLISH_TX_TIMEOUT_MS, type PendingVersionsActor } from "./coursePublishService.js";
import { applyMinorVersionToCoursesContaining, type CourseVersionBump } from "./courseVersioning.js";
import { isTextOnlyChange } from "../adminContent/moduleTextOnlyChange.js";

export type CoursePublishOutcome = { courseId: string; version: CourseVersionBump | null };

/**
 * `POST …/module-versions/:id/publish-versioned`. #1140 etappe 3, vendingen (doc/design/PLAN_1140_E3.md, punkt 2): det deltakerne
 * ser i et kurs, endres bare når noen publiserer kurset.
 *   - Mindre for modulen: en mindre versjon til kursene som står på modulens nyeste hovedversjon, gjennom den ene veien
 *     (`applyMinorVersionToCoursesContaining`). Kurs på en eldre hovedversjon er fryst og røres ikke.
 *   - Hoved for modulen: modulen publiseres, og INGEN kurs endres: ingen kursversjon, intet krav hevet, ingen e-post. Kurseierne ser
 *     merket i kurslista og på modulraden, og tar den nye hovedversjonen i bruk selv (3b).
 * Svarene per kurs fra før vendingen (`courseVersions`, `expectedCourseIds`, `confirmEmailRecipients`) ga `409 client_outdated` til
 * 2.212.0 (#1140 3e). Nå avvises de av det strenge skjemaet i ruta (`400 validation_error`), og ingenting er skrevet.
 */
export async function publishModuleVersioned(
  moduleId: string,
  moduleVersionId: string,
  actor: PendingVersionsActor,
  input: { moduleVersion: ModuleVersionKind },
): Promise<{ moduleVersion: Awaited<ReturnType<typeof publishModuleVersion>>; courses: CoursePublishOutcome[] }> {
  return runContentWrite(async (tx) => {
    const module = await tx.module.findUnique({ where: { id: moduleId }, select: { activeVersionId: true } });
    if (!module) throw new NotFoundError("Module", "module_not_found", "Module not found.");
    // #1151: en arkivert modul publiseres ikke. Ruta har sjekket det før låsen (`item_archived`); dette er svaret som gjelder.
    await assertNotArchived(tx, { type: "MODULE", id: moduleId });
    // #1177 skive 3 (spørsmål 2): bare tittelen eller beskrivelsen endret → alltid mindre, uansett hva som ble sendt.
    const textOnly = input.moduleVersion === "major" && (await isTextOnlyChange(tx, moduleId, moduleVersionId));
    const kind: ModuleVersionKind = textOnly ? "minor" : input.moduleVersion;

    const published = await publishModuleVersion(moduleId, moduleVersionId, actor.userId, tx, { moduleVersionKind: kind });

    // Et nytt forsøk på en versjon som alt er aktiv, setter ingenting live, så ingen kursversjon endres. Som hovedversjon når den
    // aldri hit: nummeret er gitt, og `publishModuleVersion` har avvist den.
    if (module.activeVersionId === moduleVersionId) return { moduleVersion: published, courses: [] };
    // En ny hovedversjon (2.0 og opp) endrer ingen kurs. Første publisering blir 1.0 uansett valget, og går til kursene som har
    // modulen (de står på 1), som en mindre versjon.
    if (kind === "major" && (published.versionMajor ?? 1) > 1) return { moduleVersion: published, courses: [] };
    const courses = await applyMinorVersionToCoursesContaining(tx, { moduleId }, actor.userId);
    return { moduleVersion: published, courses };
  }, { timeout: PENDING_PUBLISH_TX_TIMEOUT_MS });
}
