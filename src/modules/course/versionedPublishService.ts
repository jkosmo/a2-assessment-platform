// #934 skive 5a-3 (doc/DESIGN_934.md, «5a-3»): modulsidas publisering med valget mindre eller hoved. #1140 etappe 3a: modulsida spør
// ikke lenger per kurs (`publishModuleVersioned`, under). #1140 etappe 3b: «Publiser nye versjoner» med svar per kurs
// (`publishCoursePendingVersioned`) er fjernet; nye versjoner går ut med kursets «Publiser» (courseEditionPublish.ts), og ruta svarer
// `409 client_outdated` til 3d.
import { runContentWrite } from "../../db/contentLock.js";
import { assertNotArchived } from "../content/archivedGuard.js";
import { NotFoundError } from "../../errors/AppError.js";
import { publishModuleVersion } from "../adminContent/adminContentCommands.js";
import type { ModuleVersionKind } from "../adminContent/moduleVersioning.js";
import { PENDING_PUBLISH_TX_TIMEOUT_MS, type PendingVersionsActor } from "./coursePublishService.js";
import { applyMinorVersionToCoursesContaining, type CourseVersionBump, type CourseVersionChoice } from "./courseVersioning.js";
import { clientOutdatedForVersionChoice } from "./modulePassSwitch.js";
import { isTextOnlyChange } from "../adminContent/moduleTextOnlyChange.js";

export type CourseVersionAnswers = Record<string, CourseVersionChoice>;
export type EmailConfirmations = Record<string, number>;

export type CoursePublishOutcome = { courseId: string; version: CourseVersionBump | null };

/**
 * `POST …/module-versions/:id/publish-versioned`. #1140 etappe 3, vendingen (doc/design/PLAN_1140_E3.md, punkt 2): det deltakerne
 * ser i et kurs, endres bare når noen publiserer kurset.
 *   - Mindre for modulen: en mindre versjon til kursene som står på modulens nyeste hovedversjon, gjennom den ene veien
 *     (`applyMinorVersionToCoursesContaining`). Kurs på en eldre hovedversjon er fryst og røres ikke.
 *   - Hoved for modulen: modulen publiseres, og INGEN kurs endres: ingen kursversjon, intet krav hevet, ingen e-post. Kurseierne tar
 *     den nye hovedversjonen i bruk selv (3b), og får beskjed (3c).
 * Svarene per kurs fra før vendingen (`courseVersions`, `expectedCourseIds`, `confirmEmailRecipients`) kommer bare fra en gammel
 * fane: `409 client_outdated`, og ingenting er skrevet. Uten den ville en forfatter trodd at hen hadde valgt for kursene.
 */
export async function publishModuleVersioned(
  moduleId: string,
  moduleVersionId: string,
  actor: PendingVersionsActor,
  input: {
    moduleVersion: ModuleVersionKind;
    courseVersions?: CourseVersionAnswers;
    expectedCourseIds?: string[];
    confirmEmailRecipients?: EmailConfirmations;
  },
): Promise<{ moduleVersion: Awaited<ReturnType<typeof publishModuleVersion>>; courses: CoursePublishOutcome[] }> {
  if (input.courseVersions !== undefined || input.expectedCourseIds !== undefined || input.confirmEmailRecipients !== undefined) {
    throw clientOutdatedForVersionChoice({ moduleId });
  }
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
