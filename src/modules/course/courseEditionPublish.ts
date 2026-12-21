// #1140 etappe 3b (doc/design/PLAN_1140_E3.md, punkt 4): DEN ENE «Publiser» for et publisert kurs.
//
// Utkastet og forfatterens nye versjoner i kurset går ut i én transaksjon, med ett svar og én økning av kursets versjon
// (produkteier 2026-11-30, svar 3). Denne funksjonen eier rekkefølgen (planlesingen, MÅ 1):
//   1. innholdslåsen, kursets teller og utkastets id/teller (`claimCourseEditionForPublish`), og settet av nye versjoner
//      sammenlignet med det skjemaet viste (`pending_versions_changed`);
//   2. øyeblikksbildet, FØR noe er skrevet (en seksjon som får ny versjon i samme publisering, må leses på nytt ved hovedversjon);
//   3. de nye versjonene publiseres, uten egen kursversjon (`publishEditionItems`);
//   4. utkastets felt, tema og liste skrives, uten å røre versjonen (`writeCourseEditionFields`), med «Ta i bruk»;
//   5. ÉN `applyCourseVersionChange` med kursets svar. Endret innhold = endret liste, endret hovedversjon eller minst én ny
//      versjon. `raiseModules` = modulene tatt i bruk + modulene som ble hovedversjon;
//   6. utkastet slettes, og mindre versjoner går til de ANDRE kursene på linja.
// Før 3b skrev `updateCourse` utkastet og tok øyeblikksbildet selv, og «Publiser nye versjoner» var et eget steg med egen økning.
import { runContentWrite, type ContentWriteTx } from "../../db/contentLock.js";
import { AppError, DomainRuleError } from "../../errors/AppError.js";
import {
  claimCourseEditionForPublish,
  deletePublishedCourseDraft,
  type CourseDraftRow,
  type LoadedCourseEdition,
} from "./courseDraft.js";
import {
  courseItemInputsFromRows,
  courseItemSequenceChanged,
  writeCourseEditionFields,
  type CourseFieldsInput,
  type CourseItemInput,
} from "./courseCommands.js";
import { createCourseRepository } from "./courseRepository.js";
import {
  assertEditionPublishable,
  assertSameVersionSet,
  findCourseEditionVersions,
  itemRefs,
  PENDING_PUBLISH_TX_TIMEOUT_MS,
  publishEditionItems,
  type PendingVersionsActor,
  type PublishedItemRef,
} from "./coursePublishService.js";
import {
  applyCourseVersionChange,
  applyMinorVersionToCoursesContaining,
  claimCourseRevision,
  countCertificateHolders,
  NO_SECTION_SNAPSHOT,
  resolveCourseVersionKind,
  type CourseVersionBump,
  type CourseVersionChoice,
} from "./courseVersioning.js";
import { findCourseModuleMajors } from "../adminContent/moduleVersioning.js";
import { findCourseSectionMajors } from "./sectionVersioning.js";
import { isTextOnlyChange } from "../adminContent/moduleTextOnlyChange.js";
import { assertCourseTextComplete } from "./courseTextGate.js";
import type { SupportedLocale } from "../../i18n/locale.js";

/**
 * Et element i utkastet som ikke kan publiseres ut i kurset: slettet, arkivert, eller en ny modul uten publisert versjon. Ruta finner
 * dem (courseDraft.ts tolker teksten); denne fila avgjør hvilke som stopper, fordi det avhenger av settet som går ut med kurset.
 */
export type CourseDraftItemProblem = { type: "MODULE" | "SECTION"; id: string; title: string | null; reason: "missing" | "archived" | "unpublished" };

/** Det ruta leser ut av utkastet, etter sine sjekker (slettede tema), og elementene som ikke kan brukes slik de står. */
export type PreparedCourseDraft = { fields: CourseFieldsInput; items: CourseItemInput[]; unusable: CourseDraftItemProblem[] };

export type CourseEditionResult = {
  course: Awaited<ReturnType<typeof writeCourseEditionFields>>["course"];
  publishedItems: PublishedItemRef[];
  version: CourseVersionBump | null;
};

export async function publishCourseEdition(input: {
  courseId: string;
  actor: PendingVersionsActor;
  loaded: LoadedCourseEdition;
  /**
   * De nye versjonene skjemaet viste (`newVersions` fra kursdetaljen eller utkastet). Utelatt: en fane fra før 3b, som bare
   * publiserer utkastet, som før. Da går ingen nye versjoner ut.
   */
  versionIds?: string[];
  version?: CourseVersionChoice;
  confirmEmailRecipients?: number;
  /** Ruta leser utkastet gjennom skjemaet og sjekker det (courseDraft.ts tolker teksten). Kalles under låsen. */
  prepareDraft: (tx: ContentWriteTx, draft: CourseDraftRow) => Promise<PreparedCourseDraft>;
  /** 2.210.1: leserens språk for titlene i `422 course_pending_blocked`. */
  locale?: SupportedLocale;
}): Promise<CourseEditionResult> {
  const { courseId, actor } = input;
  const actorId = actor.userId || undefined;
  return runContentWrite(async (tx) => {
    // 1. Låsen er tatt (runContentWrite). Det fana lastet, må være det som ligger.
    const draft = await claimCourseEditionForPublish(tx, courseId, input.loaded);
    if (!draft && input.versionIds === undefined) {
      throw new AppError("course_nothing_to_publish", 409, "The course has no draft and no new versions to publish. Reload the page; nothing was published.");
    }
    const prepared = draft ? await input.prepareDraft(tx, draft) : null;
    const repo = createCourseRepository(tx);
    const rows = await repo.findAllCourseItems(courseId);
    const items: CourseItemInput[] = prepared?.items ?? courseItemInputsFromRows(rows);
    const versions = input.versionIds === undefined
      ? { items: [], leftOut: [], publishable: true }
      : await findCourseEditionVersions(tx, courseId, items, actor, { locale: input.locale });
    if (prepared) assertDraftItemsUsable(prepared.unusable, versions.items);
    if (input.versionIds !== undefined) assertSameVersionSet(versions.items, input.versionIds);
    assertEditionPublishable(versions);

    // Hva som endres i innholdet: lista, «Ta i bruk», og de nye versjonene. Regnet ut før noe skrives, for modulenes versjon
    // avhenger av kursets (en modul blir hovedversjon bare når kurset blir det).
    const sequenceChanged = courseItemSequenceChanged(rows, items);
    const adopting = await willAdopt(tx, courseId, items);
    const contentChanged = sequenceChanged || adopting || versions.items.length > 0;
    if (!draft && !contentChanged) {
      throw new AppError("course_nothing_to_publish", 409, "The course has no draft and no new versions to publish. Reload the page; nothing was published.");
    }
    // #1177 skive 3: er ALT som går ut moduler der bare tittelen eller beskrivelsen er endret, blir kurset mindre uansett svaret.
    let onlyText = !sequenceChanged && !adopting && versions.items.length > 0;
    for (const item of versions.items) {
      if (!onlyText) break;
      onlyText = item.type === "MODULE" && item.versionId != null && (await isTextOnlyChange(tx, item.id, item.versionId));
    }
    const answer: CourseVersionChoice | undefined = onlyText ? "minor" : input.version;
    const course = await tx.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true } });
    const holders = await countCertificateHolders(tx, courseId, course.versionMajor);
    if (contentChanged && !answer && holders > 0) {
      throw new AppError(
        "course_version_required",
        400,
        'Participants have a course certificate for this course: say whether this is a minor or a major version (version: "minor" | "major").',
        { certificateHolders: holders },
      );
    }
    const courseKind = contentChanged ? resolveCourseVersionKind(answer, holders) : "minor";

    // 2. Øyeblikksbildet, før noe er skrevet.
    const snapshot = await repo.snapshotContent(courseId);

    // 3. De nye versjonene, uten egen kursversjon.
    const plan = versions.items.map((item) => (item.type === "SECTION"
      ? { type: "SECTION" as const, id: item.id }
      : { type: "MODULE" as const, id: item.id, versionId: item.versionId as string }));
    const published = await publishEditionItems(tx, plan, actorId, courseKind, courseId);

    // 4. Utkastets felt, tema og liste (med «Ta i bruk»), uten å røre versjonen. Uten utkast tas bare telleren.
    let written: Awaited<ReturnType<typeof writeCourseEditionFields>> | null = null;
    if (prepared) {
      written = await writeCourseEditionFields(tx, courseId, prepared.fields, actorId, { items: prepared.items, publishingDraft: true });
    } else {
      await claimCourseRevision(tx, courseId, "expectedRevision" in input.loaded ? input.loaded.expectedRevision : undefined);
    }

    // 5. Én økning, med kursets svar.
    let version: CourseVersionBump | null = null;
    if (contentChanged) {
      const raiseModules = [...(written?.items?.adopted ?? []), ...published.madeMajor];
      const raiseSections = [...(written?.items?.adoptedSections ?? []), ...published.madeMajorSections];
      version = await applyCourseVersionChange(
        tx,
        courseId,
        { kind: "question", answer, confirmEmailRecipients: input.confirmEmailRecipients, raiseModules, raiseSections },
        snapshot,
        actorId,
      );
    } else if (written?.textChanged) {
      // #934 skive 3: bare navn eller beskrivelse endret er en mindre versjon, uten spørsmål.
      version = await applyCourseVersionChange(tx, courseId, { kind: "minor" }, NO_SECTION_SNAPSHOT, actorId);
    }

    // 6. Utkastet slettes, og de andre kursene på linja får en mindre versjon av det som gikk ut som mindre.
    if (draft) await deletePublishedCourseDraft(tx, draft, actorId);
    await applyMinorVersionToCoursesContaining(tx, itemRefs(published.minorItems), actorId, { exceptCourseId: courseId });

    const after = await tx.course.findUniqueOrThrow({ where: { id: courseId } });
    // #1178 skive 2: det som nå går ut (utkastet kan utelate navnet, «som publisert»), på alle tre språk. Avviser porten, rulles
    // transaksjonen tilbake, og både kurset og utkastet står som før.
    assertCourseTextComplete(after);
    return { course: after, publishedItems: published.publishedItems, version };
  }, { timeout: PENDING_PUBLISH_TX_TIMEOUT_MS });
}

/**
 * 2.209.0 (planen, punkt 4, og produkteier 2026-12-07: «er ikke de underliggende elementene ferdig så bør ikke et kurs kunne
 * publiseres, det må eventuelt være et valg om at underliggende element publiseres samtidig»): en ny modul uten publisert versjon
 * stopper ikke når den står i settet som går ut med kurset (`goesOut`: forfatterens egen, eller alt for en administrator). Den
 * publiseres da (1.0) i samme transaksjon, og settet er det forfatteren bekreftet i dialogen (`versionIds`). Andres upubliserte
 * modul, og alt som er slettet eller arkivert, stopper som før (`400 course_draft_item_unusable`, med navnene). En fane uten
 * `versionIds` har ikke bekreftet noe sett: da stopper modulen også, som før 2.209.0. Er den nye modulen ikke ferdig, stopper
 * `assertEditionPublishable` hele publiseringen (`422 course_pending_blocked`, med det som mangler).
 */
function assertDraftItemsUsable(unusable: readonly CourseDraftItemProblem[], goesOut: ReadonlyArray<{ type: "MODULE" | "SECTION"; id: string }>) {
  const out = new Set(goesOut.map((item) => `${item.type}:${item.id}`));
  const left = unusable.filter((item) => !(item.reason === "unpublished" && out.has(`${item.type}:${item.id}`)));
  if (left.length > 0) {
    throw new DomainRuleError(
      "course_draft_item_unusable",
      "One or more items in the draft are archived, deleted or not published. Publish them or take them out of the draft, and publish again; nothing was published.",
      { items: left },
    );
  }
}

/** Tar lista en nyere hovedversjon i bruk enn kurset står på? (Regelen selv sjekkes når lista skrives, steg 4.) */
async function willAdopt(tx: ContentWriteTx, courseId: string, items: CourseItemInput[]): Promise<boolean> {
  const asked = items.flatMap((item) => (item.type === "MODULE" && item.shownMajor !== undefined ? [{ moduleId: item.moduleId, major: item.shownMajor }] : []));
  const majors = await findCourseModuleMajors(tx, courseId, asked.map((entry) => entry.moduleId));
  const modules = asked.some(({ moduleId, major }) => {
    const shown = majors.get(moduleId)?.shownMajor ?? null;
    return shown !== null && major > shown;
  });
  if (modules) return true;
  // #1140 etappe 5b: det samme for seksjoner.
  const askedSections = items.flatMap((item) => (item.type === "SECTION" && item.shownMajor !== undefined ? [{ sectionId: item.sectionId, major: item.shownMajor }] : []));
  const sectionMajors = await findCourseSectionMajors(tx, courseId, askedSections.map((entry) => entry.sectionId));
  return askedSections.some(({ sectionId, major }) => {
    const shown = sectionMajors.get(sectionId)?.shownMajor ?? null;
    return shown !== null && major > shown;
  });
}
