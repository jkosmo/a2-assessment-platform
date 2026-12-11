import { prisma } from "../../db/prisma.js";
import { AppError, ConflictError, NotFoundError } from "../../errors/AppError.js";
import { publishCourse } from "./courseCommands.js";
import { publishSection, evaluateSectionTranslationGate } from "./sectionCommands.js";
import { sectionVersionTitle } from "./sectionTitle.js";
import { publishModuleVersion } from "../adminContent/adminContentCommands.js";
import { createCourseRepository } from "./courseRepository.js";
import { evaluateModulePublishGate, flattenStoredLocalized } from "../adminContent/modulePublishGate.js";
import { listManageableContentIds } from "../content/contentOwnershipService.js";
import { countCurrentModulePasses } from "./moduleCredit.js";
import type { DbTransactionClient } from "../../db/transaction.js";
import { runContentWrite, type ContentWriteTx } from "../../db/contentLock.js";
import {
  applyCourseVersionChange,
  applyMinorVersionToCoursesContaining,
  countCertificateHolders,
  countMajorVersionRecipients,
  findAffectedCourses,
  findMinorVersionReach,
  isCourseEverPublished,
  resolveCourseVersionKind,
  withVersionChoiceRights,
  type AffectedCourse,
  type CourseVersionBump,
  type CourseVersionChoice,
} from "./courseVersioning.js";
import { findCourseModuleMajors, type ModuleVersionKind } from "../adminContent/moduleVersioning.js";
import { isTextOnlyChange } from "../adminContent/moduleTextOnlyChange.js";
import { moduleVersionText } from "../content/moduleTitle.js";
import { localizeContentText } from "../../i18n/content.js";
import type { SupportedLocale } from "../../i18n/locale.js";

// #934 skive 4a (kjent hull 2 etter 2.129.0): oppslagene tar klienten som parameter. Inne i en publisering
// leser de på transaksjonen som holder innholdslåsen — de ser det låsen beskytter, og bruker ikke en forbindelse
// til i poolen mens transaksjonen holder sin. Utelatt: den globale klienten (forhåndsvisningene).
type PublishReader = DbTransactionClient | typeof prisma;

// Cascade-publish (#734): when an author publishes a COURSE, its modules/sections must already be
// published — otherwise the published course contains unavailable content (violates content-
// lifecycle invariant I1). Historically publishCourse only rejected zero-module courses; a course
// could go live with draft modules/sections and participants then hit "module not available".
//
// This service (a) inspects a course's items and reports which are unpublished + whether each is
// currently publishable, and (b) cascade-publishes the unpublished items (in the correct order —
// items first, then the course) so the go-live is atomic-ish: if any item cannot be published the
// course is never published, and if an item publish fails mid-way we stop before publishing the
// course and report what happened.
//
// Publishability differs by type (see doc/design/CONTENT_LIFECYCLE.md, guard G1):
//   - SECTION: publishSection only re-points activeVersionId to the latest version, so a section is
//     (almost) always publishable — blocked only if archived or if it has no version/content.
//   - MODULE: publishModuleVersion publishes the latest version, but the latest version may fail the
//     blueprint-aware pre-publish gate (validateModuleVersionForPublish → blocking issues). A module
//     is also un-publishable if archived or if it has no version/content.

// #896 S4: `field` and `missingLocales` ride along on translation blockers so the courses page can
// render them in the viewer's language. `message` stays as a server-side fallback — it is written
// in Norwegian like every other blocker here, which is wrong in an English or Nynorsk UI, and the
// client prefers the structured fields whenever they are present.
// #914: `params` baerer det setningen trenger, som DATA.
//
// ⚠️ Meldingene her var hardkodet NORSK, mens `contentValidationService` skrev hardkodet ENGELSK.
// Publiseringsgaten ga altsaa feil sprak til begge grupper, avhengig av hvilken gate som fyrte.
//
// ⚠️ Og `item_archived` brukes for BADE modul og seksjon, med ulik tekst. En klient som
// lokaliserer paa kode alene kan ikke skille dem — derfor baerer den `itemType`.
export type PublishBlocker = {
  code: string;
  message: string;
  field?: string;
  missingLocales?: string[];
  params?: Record<string, string | number>;
};

export type CourseUnpublishedItem = {
  type: "MODULE" | "SECTION";
  id: string;
  /** #934 skive 4a: versjonen som ville blitt publisert (den nyeste), eller null når elementet ikke kan publiseres. */
  versionId: string | null;
  title: string | null;
  /** Whether this unpublished item can be published right now (all guards satisfied). */
  publishable: boolean;
  /** Reasons the item cannot be published, when `publishable` is false. */
  blockers: PublishBlocker[];
  /** #1140 etappe 3b: en ny versjon av noe som er levende (forfatterens eget), som går ut med kurset. Utelatt: ikke publisert. */
  newVersion?: true;
  /**
   * 2.210.0: en seksjon andre eier, som ikke er publisert. Den publiseres ikke med kurset og stopper det ikke: den kommer inn
   * skjult for deltakerne til eieren publiserer den, som ved kursets «Publiser» (produkteier 2026-12-07). Ikke med i `allPublished`
   * eller i det kaskaden publiserer.
   */
  staysHidden?: true;
};

export type CoursePublishPreview = {
  courseId: string;
  /** Unpublished modules/sections among the course's items. Empty when everything is already live. */
  unpublishedItems: CourseUnpublishedItem[];
  /** True when the course has no unpublished items (the plain publish path applies). */
  allPublished: boolean;
  /** True when every unpublished item is publishable (cascade publish may proceed). */
  publishable: boolean;
  /** #934 skive 3: kursets versjon og antall kursbevis for den nåværende hovedversjonen. Dialogen spør
   *  mindre/hoved når det publiseres nytt innhold og tallet er over null. #934 skive 4b: `majorEmailRecipients`
   *  er hvor mange en hovedversjon sender e-post til (`findMajorVersionRecipients`). */
  course: CourseVersionFacts;
};

/** #934 skive 3/4b: det dialogene trenger for å spørre mindre eller hovedversjon, og vise konsekvensen. */
export type CourseVersionFacts = {
  published: boolean;
  versionMajor: number;
  versionMinor: number;
  certificateHolders: number;
  majorEmailRecipients: number;
};

async function courseVersionFacts(
  reader: PublishReader,
  course: { id: string; publishedAt: Date | null; versionMajor: number; versionMinor: number },
): Promise<CourseVersionFacts> {
  return {
    published: course.publishedAt != null,
    versionMajor: course.versionMajor,
    versionMinor: course.versionMinor,
    certificateHolders: await countCertificateHolders(reader, course.id, course.versionMajor),
    majorEmailRecipients: await countMajorVersionRecipients(reader, course.id),
  };
}

export type PublishedItemRef = { type: "MODULE" | "SECTION"; id: string };

/** #934 skive 3: elementene som referanser for `applyMinorVersionToCoursesContaining`. */
export function itemRefs(items: PublishedItemRef[]): Array<{ sectionId: string } | { moduleId: string }> {
  return items.map((item) => (item.type === "SECTION" ? { sectionId: item.id } : { moduleId: item.id }));
}

export type CoursePublishResult = {
  course: Awaited<ReturnType<typeof publishCourse>>;
  publishedItems: PublishedItemRef[];
  /** #934 skive 3: kursets nye versjon, eller `null` (ingen endring, eller kurset har aldri vært ute). */
  version?: CourseVersionBump | null;
};

// #956: tittelen til visning i dialogene. Selve gaten (lengde, blueprint, oversettelse) ligger i `evaluateModulePublishGate`,
// felles for alle tre dørene; den gamle no-op-utflatingen her gjorde at lengde- og blueprint-sjekkene målte på rå JSON.
// 2.210.1: med leserens språk (`locale`, fra ruta) lokaliseres tittelen som resten av tjeneren (`localizeContentText`). Før ga
// `flattenStoredLocalized` engelsk først også for norske lesere: den er laget for MÅLING (finn noe å måle på), ikke for visning.
// Uten språk (en kaller uten forespørsel) står den gamle utflatingen.
function displayTitle(value: string | null | undefined, locale?: SupportedLocale): string | null {
  return locale ? localizeContentText(locale, value) : flattenStoredLocalized(value);
}

// The cascade preview is server-rendered text (the courses page prints `blocker.message` as-is),
// so the field labels live here rather than in the client i18n bundle. Norwegian only, matching
// every other blocker message in this service.
const TRANSLATION_FIELD_LABELS: Record<string, string> = {
  title: "tittel",
  description: "beskrivelse",
  taskText: "oppgavetekst",
  assessorExpectedContent: "fasit",
  modelAnswer: "eksempelsvar",
  candidateTaskConstraints: "rammer for kandidaten",
  // #916: the section gate's second field. A section's body IS the section.
  bodyMarkdown: "innhold",
};

function translationFieldLabel(field: string): string {
  const mcq = /^mcq\.question(\d+)$/.exec(field);
  if (mcq) return `MCQ-spørsmål ${mcq[1]}`;
  return TRANSLATION_FIELD_LABELS[field] ?? field;
}

type ModuleEvaluation = {
  unpublished: boolean;
  /** 2.101.0: the newest version is not the live one — never published, or a newer version laid ready. */
  pending: boolean;
  publishable: boolean;
  blockers: PublishBlocker[];
  title: string | null;
  latestVersionId: string | null;
};

async function evaluateModule(moduleId: string, reader: PublishReader, locale?: SupportedLocale): Promise<ModuleEvaluation> {
  const module = await reader.module.findUnique({
    where: { id: moduleId },
    select: {
      title: true,
      description: true,
      archivedAt: true,
      activeVersionId: true,
      versions: {
        orderBy: { versionNo: "desc" },
        take: 1,
        select: {
          id: true,
          // #1177 skive 2: porten sjekker teksten i versjonen som publiseres.
          title: true,
          description: true,
          taskText: true,
          assessorExpectedContent: true,
          modelAnswer: true,
          candidateTaskConstraints: true,
          assessmentBlueprint: true,
          mcqSetVersionId: true,
        },
      },
    },
  });

  if (!module) {
    // A course item may reference a deleted module in pathological states; treat as un-publishable.
    return {
      unpublished: true,
      pending: true,
      publishable: false,
      blockers: [{ code: "module_not_found", message: "Modulen finnes ikke lenger.", params: {} }],
      title: null,
      latestVersionId: null,
    };
  }

  const title = displayTitle(module.title, locale);
  const unpublished = module.activeVersionId === null;
  const latest = module.versions[0];
  // 2.101.0: en publisert modul med en nyere versjon lagt klar (kursoppdatering, #1095) skal gjennom
  // samme port som en upublisert — det er den nyere versjonen som publiseres.
  const pending = unpublished || (latest !== undefined && latest.id !== module.activeVersionId);

  if (!pending) {
    return { unpublished: false, pending: false, publishable: true, blockers: [], title, latestVersionId: null };
  }

  if (module.archivedAt) {
    return {
      unpublished,
      pending,
      publishable: false,
      blockers: [{ code: "item_archived", message: "Modulen er arkivert. Gjenopprett den før du publiserer.", params: { itemType: "module" } }],
      title,
      latestVersionId: null,
    };
  }

  if (!latest) {
    return {
      unpublished,
      pending,
      publishable: false,
      blockers: [{ code: "module_no_content", message: "Modulen har ingen versjon med innhold å publisere.", params: {} }],
      title,
      latestVersionId: null,
    };
  }

  // #896 S4: the question rows themselves — the shared gate reads their stored text and counts them.
  let mcqQuestions: Array<{
    stem: string | null;
    optionsJson: string | null;
    correctAnswer: string | null;
    rationale: string | null;
  }> = [];
  if (latest.mcqSetVersionId) {
    const set = await reader.mCQSetVersion.findUnique({
      where: { id: latest.mcqSetVersionId },
      select: {
        _count: { select: { questions: true } },
        // Samme rekkefølge som de andre lesestedene (porten nummererer spørsmålene i meldingene).
        questions: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { stem: true, optionsJson: true, correctAnswer: true, rationale: true } },
      },
    });
    mcqQuestions = set?.questions ?? [];
  }

  // #896 S4 / #956: the cascade is a second door into publishing. It runs the SAME gate as the
  // module-publish button and the import — one function, one field set, one normalisation. Before,
  // this door had its own copy with a no-op flatten, and the author got a different answer here
  // than from the button for the same module. The archived case is handled above and never reaches
  // this point, so `archivedAt` is passed as null.
  const validation = evaluateModulePublishGate({
    module: { ...moduleVersionText(latest, module), archivedAt: null },
    version: {
      taskText: latest.taskText,
      candidateTaskConstraints: latest.candidateTaskConstraints,
      assessorExpectedContent: latest.assessorExpectedContent,
      modelAnswer: latest.modelAnswer,
      assessmentBlueprint: latest.assessmentBlueprint,
    },
    mcqQuestions,
  });

  if (!validation.valid) {
    const blockers = validation.issues
      .filter((issue) => issue.severity === "blocking")
      // The cascade dialog prints `message` verbatim next to blockers like "Modulen er arkivert.
      // Gjenopprett den før du publiserer." A raw "taskText: missing nn" would read as a leaked
      // internal string beside them, so translation issues get a sentence in the same voice.
      .map((issue) =>
        issue.code === "translation_incomplete" && issue.field && issue.missingLocales
          ? {
              code: issue.code,
              message: `Modulen mangler oversettelse av «${translationFieldLabel(issue.field)}» på ${issue.missingLocales.join(", ")}. Åpne modulen og bruk «Oversett det som mangler».`,
              field: issue.field,
              missingLocales: issue.missingLocales,
            }
          : { code: issue.code, message: issue.message },
      );
    return { unpublished, pending, publishable: false, blockers, title, latestVersionId: latest.id };
  }

  return { unpublished, pending, publishable: true, blockers: [], title, latestVersionId: latest.id };
}

type SectionEvaluation = {
  unpublished: boolean;
  pending: boolean;
  publishable: boolean;
  blockers: PublishBlocker[];
  title: string | null;
  latestVersionId: string | null;
};

async function evaluateSection(sectionId: string, reader: PublishReader, locale?: SupportedLocale): Promise<SectionEvaluation> {
  const section = await reader.courseSection.findUnique({
    where: { id: sectionId },
    select: { title: true, archivedAt: true, activeVersionId: true },
  });

  if (!section) {
    return {
      unpublished: true,
      pending: true,
      publishable: false,
      blockers: [{ code: "section_not_found", message: "Seksjonen finnes ikke lenger.", params: {} }],
      title: null,
      latestVersionId: null,
    };
  }

  const title = displayTitle(section.title, locale);
  const unpublished = section.activeVersionId === null;
  const latest = await reader.courseSectionVersion.findFirst({
    where: { sectionId },
    orderBy: { versionNo: "desc" },
    select: { id: true, title: true, bodyMarkdown: true },
  });
  // 2.101.0: som for moduler — en nyere versjon enn den levende er også «ikke publisert ennå».
  const pending = unpublished || (latest !== null && latest.id !== section.activeVersionId);

  if (!pending) {
    return { unpublished: false, pending: false, publishable: true, blockers: [], title, latestVersionId: null };
  }

  if (section.archivedAt) {
    return {
      unpublished,
      pending,
      publishable: false,
      blockers: [{ code: "item_archived", message: "Seksjonen er arkivert. Gjenopprett den før du publiserer.", params: { itemType: "section" } }],
      title,
      latestVersionId: null,
    };
  }

  if (!latest) {
    return {
      unpublished,
      pending,
      publishable: false,
      blockers: [{ code: "section_no_content", message: "Seksjonen har ikke noe innhold å publisere.", params: {} }],
      title,
      latestVersionId: null,
    };
  }

  // #916: the cascade is a door into publishing a SECTION too, and it must agree with the section's
  // own publish route about what "complete" means — otherwise the author is told different things
  // depending on which button they pressed. `publishSection` throws on the same condition; reporting
  // it here means the cascade refuses up front and publishes NOTHING, rather than failing mid-way.
  const gate = evaluateSectionTranslationGate({ title: sectionVersionTitle(latest, section.title), bodyMarkdown: latest.bodyMarkdown }); // #1163: versjonen som publiseres
  if (!gate.ok) {
    return {
      unpublished,
      pending,
      latestVersionId: latest.id,
      publishable: false,
      blockers: gate.issues.map((issue) => ({
        code: issue.code,
        message:
          issue.field && issue.missingLocales
            ? `Seksjonen mangler oversettelse av «${translationFieldLabel(issue.field)}» på ${issue.missingLocales.join(", ")}. Åpne seksjonen og oversett det som mangler.`
            : issue.message,
        field: issue.field,
        missingLocales: issue.missingLocales,
      })),
      title,
    };
  }

  return { unpublished, pending, publishable: true, blockers: [], title, latestVersionId: latest.id };
}

// (a) Inspect a course's items and report which modules/sections are unpublished and whether each is
// currently publishable. Only unpublished items are returned; already-live items are omitted.
// #1140 etappe 3b: med `actor` er også forfatterens nye versjoner av levende innhold med (`newVersion: true`), etter samme regel
// som kursets «Publiser» (`findCourseEditionVersions`): de går ut med kurset. Stoppen for moduler som har vært ute
// (`course_publish_has_republished_modules`) er borte; den fantes bare fordi det måtte spørres per kurs.
// 2.210.1: `locale` er leserens språk for titlene (`displayTitle`). Ruta sender det; uten står den gamle utflatingen.
export async function getCoursePublishPreview(
  courseId: string,
  reader: PublishReader = prisma,
  actor?: PendingVersionsActor,
  locale?: SupportedLocale,
): Promise<CoursePublishPreview> {
  const courseRepository = createCourseRepository(reader);
  const course = await reader.course.findUnique({ where: { id: courseId }, select: { id: true } });
  if (!course) throw new NotFoundError("Course", "course_not_found", "Course not found.");

  // #958: gaten må se ALT — dens spørsmål er «hva er ikke publisert ennå», og den døra som skjuler
  // det upubliserte ville gitt den ingenting å rapportere. Hva som er publiserbart avgjøres i
  // `evaluateModule`/`evaluateSection`, som henter versjonsradene de uansett trenger. Det er en
  // ANNEN regel enn deltakerens, og skal ikke kunne forveksles med den.
  const items = await courseRepository.findAllCourseItems(courseId);
  const unpublishedItems: CourseUnpublishedItem[] = [];

  for (const item of items) {
    if (item.itemType === "MODULE" && item.moduleId) {
      const evaluation = await evaluateModule(item.moduleId, reader, locale);
      if (evaluation.unpublished) {
        unpublishedItems.push({
          type: "MODULE",
          id: item.moduleId,
          title: evaluation.title,
          versionId: evaluation.latestVersionId,
          publishable: evaluation.publishable,
          blockers: evaluation.blockers,
        });
      }
    } else if (item.itemType === "SECTION" && item.sectionId) {
      const evaluation = await evaluateSection(item.sectionId, reader, locale);
      if (evaluation.unpublished) {
        unpublishedItems.push({
          type: "SECTION",
          id: item.sectionId,
          title: evaluation.title,
          versionId: evaluation.latestVersionId,
          publishable: evaluation.publishable,
          blockers: evaluation.blockers,
        });
      }
    }
  }

  if (actor) {
    await applyCascadeOwnership(reader, unpublishedItems, actor);
    const listed = new Set(unpublishedItems.map((item) => item.id));
    const versions = await findCourseEditionVersions(reader, courseId, courseItemInputsOf(items), actor, { skipIds: listed, locale });
    for (const item of versions.items) {
      unpublishedItems.push({ type: item.type, id: item.id, title: item.title, versionId: item.versionId, publishable: item.publishable, blockers: item.blockers, newVersion: true });
    }
  }

  const versionRow = await reader.course.findUniqueOrThrow({
    where: { id: courseId },
    select: { id: true, publishedAt: true, versionMajor: true, versionMinor: true },
  });
  return {
    courseId,
    unpublishedItems,
    // 2.210.0: en seksjon som blir stående skjult, publiseres ikke; kurset kan publiseres «rett», uten kaskaden, når bare slike står.
    allPublished: cascadePlanItems(unpublishedItems).length === 0,
    publishable: unpublishedItems.every((item) => item.publishable),
    course: await courseVersionFacts(reader, versionRow),
  };
}

/** Det kaskaden publiserer: alt i forhåndsvisningen utenom seksjonene som blir stående skjult (`staysHidden`). */
function cascadePlanItems(items: CourseUnpublishedItem[]): CourseUnpublishedItem[] {
  return items.filter((item) => !item.staysHidden);
}

/**
 * 2.210.0 (produkteier 2026-12-07, «OK» på anbefalingen): «Publiser kurs» følger SAMME regel for andres innhold som kursets
 * «Publiser» (`assertDraftItemsUsable` i courseEditionPublish.ts):
 *   - en modul andre eier og som ikke er publisert, stopper for en fagansvarlig: eieren bestemmer når modulen går ut. Den kan ikke
 *     publiseres herfra (`publishable: false`, `item_not_owned` først blant grunnene), og tjeneren sier nei med
 *     `422 course_publish_blocked_by_items` om noen sender likevel;
 *   - en seksjon andre eier og som ikke er publisert, publiseres ikke og stopper ikke: den kommer inn skjult (`staysHidden`). Er den
 *     arkivert eller borte, stopper den som før (kursets «Publiser» stopper også da).
 * En administrator eier alt (`listManageableContentIds`) og tar dem med, som før.
 */
async function applyCascadeOwnership(reader: PublishReader, items: CourseUnpublishedItem[], actor: PendingVersionsActor): Promise<void> {
  if (items.length === 0) return;
  const idsOf = (type: "MODULE" | "SECTION") => items.filter((item) => item.type === type).map((item) => item.id);
  const [ownedModules, ownedSections] = await Promise.all([
    listManageableContentIds({ contentType: "MODULE", contentIds: idsOf("MODULE"), actorUserId: actor.userId, roles: actor.roles, reader }),
    listManageableContentIds({ contentType: "SECTION", contentIds: idsOf("SECTION"), actorUserId: actor.userId, roles: actor.roles, reader }),
  ]);
  // Arkivert eller borte stopper uansett eier, med sin egen grunn (som `course_draft_item_unusable` ved kursets «Publiser»).
  const gone = (item: CourseUnpublishedItem) =>
    item.blockers.some((blocker) => ["item_archived", "module_not_found", "section_not_found"].includes(blocker.code));
  for (const item of items) {
    if (gone(item)) continue;
    if (item.type === "MODULE" && !ownedModules.has(item.id)) {
      item.publishable = false;
      item.blockers = [
        { code: "item_not_owned", message: "Modulen er ikke publisert, og eies av andre. Eieren må publisere den, eller ta den ut av kurset.", params: {} },
        ...item.blockers,
      ];
    } else if (item.type === "SECTION" && !ownedSections.has(item.id)) {
      item.publishable = true;
      item.blockers = [];
      item.staysHidden = true;
    }
  }
}

/**
 * #934 skive 4a: «Publiser kurs» når ingenting er upublisert. Ruta så det i en forhåndsvisning FØR låsen; her ses
 * det på nytt etter den. Har noen lagt et upublisert element inn i kurset i mellomtiden, publiseres ikke kurset —
 * det ville stått levende med noe deltakeren ikke kan åpne (I1). Samme svar som ruta gir når det er upubliserte
 * elementer: `409 course_has_unpublished_items` med forhåndsvisningen, så dialogen kan spørre.
 */
export async function publishCourseChecked(courseId: string, actor: PendingVersionsActor, locale?: SupportedLocale) {
  const actorId = actor.userId || undefined;
  return runContentWrite(async (tx) => {
    const fresh = await getCoursePublishPreview(courseId, tx, actor, locale);
    if (!fresh.allPublished) {
      throw new ConflictError(
        "course_has_unpublished_items",
        "The course has unpublished items. Confirm cascade publish with { publishItems: true }.",
        { unpublishedItems: fresh.unpublishedItems, publishable: fresh.publishable },
      );
    }
    return publishCourse(courseId, actorId, tx);
  });
}

// (b) Publish a course, cascade-publishing its unpublished items first (items → course).
//
// Edge-case policy: if ANY unpublished item cannot be published, the course is NOT published — a 422
// AppError carries the blocked items so the UI can tell the author to fix them first. Only when every
// unpublished item is publishable does the cascade proceed. Publishing is atomic-ish: items are
// published in sequence and the course is published only after ALL items succeed. If an item publish
// throws mid-way we stop immediately (a 500 AppError reports what was published and which item failed)
// and never publish the course — so a published-with-broken-content course can never result.
// #934 skive 3: `courseVersion` er forfatterens svar når kurset har vært ute og noen har kursbevis — nytt
// innhold går live, og det er samme spørsmål som i skjemaet (produkteier 2026-11-02).
// #934 skive 4b: `options.confirmEmailRecipients` — tallet dialogen viste da forfatteren sa ja til e-post til mange.
// #1140 etappe 3b: `actor` (id og roller) avgjør hvilke nye versjoner av levende innhold som går ut med kurset (forfatterens egne,
// `findCourseEditionVersions`). En modul blir hovedversjon når kurset blir det, og kurset tar den da i bruk (kravet heves).
export async function publishCourseCascade(
  courseId: string,
  actor: PendingVersionsActor,
  courseVersion?: CourseVersionChoice,
  // 2.210.1: `locale` er leserens språk for titlene i feilene (`course_publish_blocked_by_items`, `course_has_unpublished_items`).
  options?: { confirmEmailRecipients?: number; locale?: SupportedLocale },
): Promise<CoursePublishResult> {
  const actorId = actor.userId || undefined;
  const locale = options?.locale;
  const preview = await getCoursePublishPreview(courseId, prisma, actor, locale);

  if (preview.allPublished) {
    // Nothing to cascade — plain publish (still enforces G1: at least one module). #934 skive 4a: sjekket på nytt
    // etter låsen.
    const course = await publishCourseChecked(courseId, actor, locale);
    return { course, publishedItems: [] };
  }

  const blockedByItems = (items: CourseUnpublishedItem[]) =>
    new AppError(
      "course_publish_blocked_by_items",
      422,
      "One or more course items cannot be published. Fix them before publishing the course.",
      { unpublishedItems: items },
    );
  if (!preview.publishable) {
    throw blockedByItems(preview.unpublishedItems);
  }

  // #960: ALT som kan avvise, avvises FØR første skriving.
  //
  // ⚠️ Her lå to vakter INNE i løkka, etter at tidligere elementer alt var publisert: «modulen har
  // ingen versjon» og «mangler aktør» (401). Begge var i praksis unåbare — forhåndsvisningen over
  // avviser versjonsløse moduler, og ruta står bak `requireContentOwnership`, som 403-er uten
  // aktør — men skulle en av dem likevel fyre (en kappestrid mot forhåndsvisningen, eller en
  // framtidig kaller uten HTTP-laget), ville seksjonene alt vært publisert og kurset stått
  // halvpublisert: nøyaktig tilstanden I1 lover aldri kan oppstå.
  //
  // Nå slås versjonene opp og aktøren kreves i ett forberedelsessteg. Feiler noe her, er ingenting
  // skrevet. Vakter som leser som vakter, men står for sent, er verre enn ingen vakter
  // (`adminSections.ts`-regelen).
  // #934 skive 4a: forberedelsen står nå ETTER innholdslåsen, inne i transaksjonen (under). Forhåndsvisningen
  // over er det forfatteren svarte på; stemmer den ikke med det som regnes ut etter låsen, er svaret gitt på noe
  // annet (409), og ingenting er publisert.
  // Med versjonen: lagrer noen en ny versjon av et element mens publiseringen venter på låsen, er det ikke den
  // forhåndsvisningen viste (QA-porten 2.131.0, runde 1) — 409 i stedet for å publisere den.
  // 2.210.0: uten seksjonene som blir stående skjult (`staysHidden`): de publiseres ikke.
  const planIds = cascadePlanItems(preview.unpublishedItems).map((item) => `${item.type}:${item.id}:${item.versionId ?? "-"}`).sort();

  // Publisering tilskrives en aktør. Ruta garanterer én; en kaller uten HTTP-laget som ikke gjør
  // det, er en programmeringsfeil — og den skal stoppe her, ikke halvveis i en kaskade.
  // (planen er aldri tom her: vi er forbi `preview.allPublished`.)
  if (!actorId) {
    throw new AppError("internal_error", 500, "Publishing course items requires an actor; the caller passed none.");
  }

  // #934 skive 3: alt i ÉN transaksjon — øyeblikksbildet FØR, elementene, kursets versjon, og så selve
  // publiseringen. Versjonen avgjøres FØR `publishCourse`: et kurs som aldri har vært ute, er da fortsatt uten
  // delingslenke og blir 1.0; et som har vært ute, får spørsmålet. Stopper noe, er ingenting publisert (I1, og
  // ingen ny tekst uten versjon). #934 skive 4a: innholdslåsen er det første transaksjonen gjør.
  try {
    return await runContentWrite(async (tx) => {
      // #1151: et arkivert kurs publiseres ikke. Ruta har forhåndssjekken; etter låsen avviser `publishCourse` under, og
      // elementene som alt er publisert i transaksjonen, rulles tilbake.
      // To samtidige «Publiser kurs» kan begge ha sett forhåndsvisningen. Den andre venter på låsen; så leses det
      // upubliserte på nytt, og har den første publisert det, er svaret gitt på noe annet (409).
      const fresh = await getCoursePublishPreview(courseId, tx, actor, locale);
      const toPublish = cascadePlanItems(fresh.unpublishedItems);
      const freshIds = toPublish.map((item) => `${item.type}:${item.id}:${item.versionId ?? "-"}`).sort();
      if (freshIds.length !== planIds.length || freshIds.some((id, index) => id !== planIds[index])) {
        throw new AppError("course_publish_items_changed", 409, "The course changed since publishing was requested. Reload and try again.");
      }
      if (!fresh.publishable) throw blockedByItems(fresh.unpublishedItems);
      // #1140 etappe 3b: stoppen for moduler som har vært ute (`course_publish_has_republished_modules`, #934 5a-3) er borte. Den
      // fantes fordi en slik modul kunne ha beståtte i andre kurs, og det måtte spørres per kurs. Etter vendingen endrer en ny
      // hovedversjon ingen andre kurs, så kursets eget svar er nok.
      const plan: Array<{ type: "SECTION"; id: string } | { type: "MODULE"; id: string; versionId: string }> = [];
      for (const item of toPublish) {
        if (item.type === "SECTION") {
          plan.push({ type: "SECTION", id: item.id });
          continue;
        }
        // Versjonen forhåndsvisningen viste og som ble sammenlignet over — ikke en ny oppslag.
        if (!item.versionId) {
          throw new AppError("module_no_content", 422, `Module ${item.id} has no version to publish.`, { moduleId: item.id });
        }
        plan.push({ type: "MODULE", id: item.id, versionId: item.versionId });
      }
      // Kursets versjon avgjøres med samme regel som `applyCourseVersionChange` under, før modulene publiseres: en modul blir
      // hovedversjon bare når kurset blir det. Ingen endrer kursbevis mens vi holder den eksklusive låsen.
      const courseRow = await tx.course.findUniqueOrThrow({ where: { id: courseId }, select: { versionMajor: true } });
      const everPublished = await isCourseEverPublished(tx, courseId);
      const courseKind: CourseVersionChoice = everPublished
        ? resolveCourseVersionKind(courseVersion, await countCertificateHolders(tx, courseId, courseRow.versionMajor))
        : "minor";
      const repo = createCourseRepository(tx);
      const snapshot = await repo.snapshotContent(courseId);
      const published = await publishEditionItems(tx, plan, actorId, courseKind, courseId);
      await applyMinorVersionToCoursesContaining(tx, itemRefs(published.minorItems), actorId, { exceptCourseId: courseId });
      const version = await applyCourseVersionChange(
        tx,
        courseId,
        { kind: "question", answer: courseVersion, confirmEmailRecipients: options?.confirmEmailRecipients, raiseModules: published.madeMajor },
        snapshot,
        actorId,
      );
      const publishedItems = published.publishedItems;
      const course = await publishCourse(courseId, actorId, tx);
      return { course, publishedItems, version };
    }, { timeout: PENDING_PUBLISH_TX_TIMEOUT_MS });
  } catch (error) {
    if (error instanceof AppError) throw error;
    const message = error instanceof Error ? error.message : "Unknown error";
    throw new AppError("course_publish_failed", 500, `Publishing the course failed; nothing was published: ${message}`);
  }
}

// ---------------------------------------------------------------------------
// 2.101.0: publiser alle nye versjoner i et kurs på én gang.
//
// Produkteier, 2026-10-25: «Ved import av kurs blir nye versjoner av moduler importert som under
// arbeid, så må man manuelt inn i hver modul og publisere. Vi trenger et samlet spørsmål om å
// publisere alle, [og] spørsmålet om "Er dette en revisjon" der svar gis samlet for alle moduler.»
//
// Kaskaden over dekker bare elementer som ALDRI er publisert. En kursoppdatering (#1095) legger en
// nyere versjon på elementer som er levende — de er «publisert» for kaskaden og kom aldri med.
//
// Reglene:
//   - Alt eller ingenting, som kaskaden (#734): mangler ett element et språk, publiseres ingenting.
//     Ellers kan en ny test stå bak den gamle seksjonen den prøver.
//   - Bare elementer forfatteren eier. Et kurs kan inneholde andres moduler og seksjoner (#903);
//     dem publiserer eieren. De listes for seg og stopper ikke resten.
//   - Revisjonsspørsmålet (#997) er borte (2026-11-08). Avkrysningen gir 409; «Publiser nye versjoner» spør per kurs (5a-3).
//   - Fasiten er det forfatteren så: klienten sender versjonene fra dialogen, og har settet endret
//     seg i mellomtiden, publiseres ingenting (409).
// ---------------------------------------------------------------------------

export type CoursePendingItem = {
  type: "MODULE" | "SECTION";
  id: string;
  title: string | null;
  /** The version that would be published — the newest one. */
  versionId: string | null;
  /** Never published before (a new element), as opposed to a newer version of a live one. */
  isNew: boolean;
  publishable: boolean;
  blockers: PublishBlocker[];
  /** Participants who have passed the module now. Always 0 for sections. */
  passedCount: number;
};

export type CoursePendingVersions = {
  courseId: string;
  /** Pending items the actor may publish. */
  items: CoursePendingItem[];
  /** Pending items owned by someone else; not published from here. */
  notOwnedItems: Array<{ type: "MODULE" | "SECTION"; id: string; title: string | null }>;
  /** True when every item in `items` can be published. */
  publishable: boolean;
  /** Sum of `passedCount` over `items`. */
  passedTotal: number;
  /** How many modules in `items` someone has passed. */
  modulesWithPasses: number;
  /** #934 skive 3: kursets versjon nå, og hvor mange som har kursbevis for den nåværende hovedversjonen.
   *  Dialogen spør «mindre eller hovedversjon?» bare når kurset er publisert og tallet er over null.
   *  #934 skive 4b: og hvor mange en hovedversjon sender e-post til. */
  course: CourseVersionFacts;
  /** #934 skive 5a-3: kursene `publish-pending-versioned` vil ha svar for. */
  affectedCourses: AffectedCourse[];
};

export type PendingVersionsActor = { userId: string; roles: string[] };

export async function getCoursePendingVersions(
  courseId: string,
  actor: PendingVersionsActor,
  reader: PublishReader = prisma,
  locale?: SupportedLocale,
): Promise<CoursePendingVersions> {
  const courseRepository = createCourseRepository(reader);
  const course = await reader.course.findUnique({
    where: { id: courseId },
    select: { id: true, publishedAt: true, versionMajor: true, versionMinor: true },
  });
  if (!course) throw new NotFoundError("Course", "course_not_found", "Course not found.");

  const courseItems = await courseRepository.findAllCourseItems(courseId);
  const moduleIds = courseItems.flatMap((item) => (item.itemType === "MODULE" && item.moduleId ? [item.moduleId] : []));
  const sectionIds = courseItems.flatMap((item) => (item.itemType === "SECTION" && item.sectionId ? [item.sectionId] : []));
  const [ownedModules, ownedSections] = await Promise.all([
    listManageableContentIds({ contentType: "MODULE", contentIds: moduleIds, actorUserId: actor.userId, roles: actor.roles, reader }),
    listManageableContentIds({ contentType: "SECTION", contentIds: sectionIds, actorUserId: actor.userId, roles: actor.roles, reader }),
  ]);

  const items: CoursePendingItem[] = [];
  const notOwnedItems: CoursePendingVersions["notOwnedItems"] = [];
  for (const item of courseItems) {
    if (item.itemType === "MODULE" && item.moduleId) {
      const evaluation = await evaluateModule(item.moduleId, reader, locale);
      if (!evaluation.pending) continue;
      if (!ownedModules.has(item.moduleId)) {
        notOwnedItems.push({ type: "MODULE", id: item.moduleId, title: evaluation.title });
        continue;
      }
      // #1192 punkt 1: de som har bestått modulen nå (gjeldende pass på modulnivå), ikke `CertificationStatus`.
      const passedCount = await countCurrentModulePasses(reader, item.moduleId);
      items.push({
        type: "MODULE",
        id: item.moduleId,
        title: evaluation.title,
        versionId: evaluation.latestVersionId,
        isNew: evaluation.unpublished,
        publishable: evaluation.publishable,
        blockers: evaluation.blockers,
        passedCount,
      });
    } else if (item.itemType === "SECTION" && item.sectionId) {
      const evaluation = await evaluateSection(item.sectionId, reader, locale);
      if (!evaluation.pending) continue;
      if (!ownedSections.has(item.sectionId)) {
        notOwnedItems.push({ type: "SECTION", id: item.sectionId, title: evaluation.title });
        continue;
      }
      items.push({
        type: "SECTION",
        id: item.sectionId,
        title: evaluation.title,
        versionId: evaluation.latestVersionId,
        isNew: evaluation.unpublished,
        publishable: evaluation.publishable,
        blockers: evaluation.blockers,
        passedCount: 0,
      });
    }
  }

  return {
    courseId,
    items,
    notOwnedItems,
    publishable: items.every((item) => item.publishable),
    passedTotal: items.reduce((sum, item) => sum + item.passedCount, 0),
    modulesWithPasses: items.filter((item) => item.passedCount > 0).length,
    course: await courseVersionFacts(reader, course),
    affectedCourses: await withVersionChoiceRights(reader, await findAffectedCourses(reader, itemRefs(items)), actor),
  };
}

// ---------------------------------------------------------------------------
// #1140 etappe 3b (doc/design/PLAN_1140_E3.md, punkt 4): nye versjoner går ut med kurset.
//
// «Publiser nye versjoner» som eget steg er borte (`publishCoursePendingVersions` og `publishCoursePendingVersioned` er fjernet;
// rutene svarer `409 client_outdated` til 3d). Nye versjoner av eget innhold går ut med kursets «Publiser» (`publishCourseEdition`)
// og med «Publiser kurs» (kaskaden). Settet regnes ut her, ETT sted, av forhåndsvisningene og av publiseringen under låsen.
// ---------------------------------------------------------------------------

/** Et element med en ny versjon som IKKE går ut med kurset, og hvorfor. */
export type CourseEditionLeftOut = {
  type: "MODULE" | "SECTION";
  id: string;
  title: string | null;
  /** `not_owned`: en annen eier publiserer den. `older_line`: kurset står på en eldre hovedversjon av modulen («Ta i bruk» først). */
  reason: "not_owned" | "older_line";
  /** For `older_line`: hovedversjonen kurset står på, og den nyeste. */
  shownMajor?: number;
  newestMajor?: number;
};

/** Nye versjoner som går ut med kurset, og de som står igjen. Samme form fra kursdetaljen, utkastet og forhåndsvisningen. */
export type CourseEditionVersions = {
  items: CoursePendingItem[];
  leftOut: CourseEditionLeftOut[];
  publishable: boolean;
};

/**
 * #1140 etappe 3b: de nye versjonene av forfatterens eget innhold i lista `items` (utkastets, eller kursets egen), som går ut når
 * kurset publiseres (produkteier 2026-11-30, svar 3). Reglene (planen, punkt 4):
 *   - fra lista som publiseres, ikke den publiserte: et element som er tatt ut, publiseres ikke;
 *   - bare forfatterens egne (`listManageableContentIds`); andres står igjen (`not_owned`);
 *   - bare moduler kurset står på den nyeste hovedversjonen av, etter «Ta i bruk» i samme liste (MÅ 3). Står kurset på en eldre,
 *     står modulens nye versjon igjen (`older_line`): den ville blitt en versjon kurset ikke viser;
 *   - et eget element uten aktiv versjon (aldri publisert, eller avpublisert) er med uten linjesjekk: det er ikke levende noe sted.
 *     Kaskaden har dem alt i sin liste over upubliserte (`skipIds`), uansett eier (I1).
 * Hva som kan publiseres, avgjøres av de samme portene som kaskaden (`evaluateModule`, `evaluateSection`).
 */
export async function findCourseEditionVersions(
  reader: PublishReader,
  courseId: string,
  items: ReadonlyArray<{ type: "MODULE"; moduleId: string; shownMajor?: number } | { type: "SECTION"; sectionId: string }>,
  actor: PendingVersionsActor,
  // 2.210.1: `locale` er leserens språk for titlene (`displayTitle`).
  options: { skipIds?: ReadonlySet<string>; locale?: SupportedLocale } = {},
): Promise<CourseEditionVersions> {
  const moduleIds = items.flatMap((item) => (item.type === "MODULE" ? [item.moduleId] : []));
  const sectionIds = items.flatMap((item) => (item.type === "SECTION" ? [item.sectionId] : []));
  const [ownedModules, ownedSections, majors] = await Promise.all([
    listManageableContentIds({ contentType: "MODULE", contentIds: moduleIds, actorUserId: actor.userId, roles: actor.roles, reader }),
    listManageableContentIds({ contentType: "SECTION", contentIds: sectionIds, actorUserId: actor.userId, roles: actor.roles, reader }),
    findCourseModuleMajors(reader, courseId, moduleIds),
  ]);
  const out: CourseEditionVersions = { items: [], leftOut: [], publishable: true };
  for (const item of items) {
    const id = item.type === "MODULE" ? item.moduleId : item.sectionId;
    if (options.skipIds?.has(id)) continue;
    if (item.type === "MODULE") {
      const evaluation = await evaluateModule(id, reader, options.locale);
      if (!evaluation.pending) continue;
      if (!ownedModules.has(id)) {
        out.leftOut.push({ type: "MODULE", id, title: evaluation.title, reason: "not_owned" });
        continue;
      }
      // Linja: den nyeste hovedversjonen modulen har (en ny versjon får nummer der), mot det kurset står på etter «Ta i bruk».
      // Uten lås, eller ny i lista, følger kurset nyeste.
      const known = majors.get(id);
      const newest = known?.newestMajor ?? null;
      const shown = Math.max(known?.shownMajor ?? newest ?? 1, item.shownMajor ?? 0);
      if (!evaluation.unpublished && newest !== null && shown < newest) {
        out.leftOut.push({ type: "MODULE", id, title: evaluation.title, reason: "older_line", shownMajor: shown, newestMajor: newest });
        continue;
      }
      out.items.push({
        type: "MODULE",
        id,
        title: evaluation.title,
        versionId: evaluation.latestVersionId,
        isNew: evaluation.unpublished,
        publishable: evaluation.publishable,
        blockers: evaluation.blockers,
        passedCount: 0,
      });
    } else {
      const evaluation = await evaluateSection(id, reader, options.locale);
      if (!evaluation.pending) continue;
      if (!ownedSections.has(id)) {
        out.leftOut.push({ type: "SECTION", id, title: evaluation.title, reason: "not_owned" });
        continue;
      }
      out.items.push({
        type: "SECTION",
        id,
        title: evaluation.title,
        versionId: evaluation.latestVersionId,
        isNew: evaluation.unpublished,
        publishable: evaluation.publishable,
        blockers: evaluation.blockers,
        passedCount: 0,
      });
    }
  }
  out.publishable = out.items.every((item) => item.publishable);
  return out;
}

/**
 * 2.209.0 (QA-porten 2026-12-05, funn 3): hvor mange ANDRE kurs de nye versjonene når når de går ut som mindre versjon. SAMME utvalg
 * som publiseringen (`findMinorVersionReach`, som `applyMinorVersionToCoursesContaining` bruker): en seksjon når alle kurs den står i,
 * en modul kursene på linja til den aktive versjonen. Modulsida sier det samme («til N kurs»). Svaret hoved gjør modulene til
 * hovedversjon, og da endres ingen andre kurs av dem; derfor sier dialogen «som mindre versjon». Kjent forskjell: en modul som aldri
 * er publisert, har ingen linje ennå, og telles mot alle kurs den står i (etter publiseringen er linja 1).
 */
export async function countEditionOtherCourses(
  reader: PublishReader,
  courseId: string,
  items: ReadonlyArray<{ type: "MODULE" | "SECTION"; id: string }>,
): Promise<number> {
  if (items.length === 0) return 0;
  return (await findMinorVersionReach(reader, itemRefs([...items]), courseId)).length;
}

/** Settet klienten sendte (`versionIds`) mot settet under låsen. Et annet sett: svaret er gitt på noe annet, og ingenting publiseres. */
export function assertSameVersionSet(fresh: ReadonlyArray<{ versionId: string | null }>, seenIds: readonly string[]) {
  const now = fresh.map((item) => item.versionId ?? "").sort();
  const seen = [...new Set(seenIds)].sort();
  if (now.length !== seen.length || now.some((id, index) => id !== seen[index])) {
    throw new AppError("pending_versions_changed", 409, "The versions ready to publish changed since they were shown. Reload and try again.", {
      currentVersionIds: now,
    });
  }
}

/** Alt eller ingenting (#734): kan én av de nye versjonene ikke publiseres, publiseres ingenting. */
export function assertEditionPublishable(versions: CourseEditionVersions) {
  if (!versions.publishable) {
    throw new AppError("course_pending_blocked", 422, "One or more new versions cannot be published. Fix them before publishing.", { items: versions.items });
  }
}

/**
 * Hovedversjon eller mindre for en ny modulversjon som går ut med kurset (planen, punkt 4, «Modulens versjon»; svar 3): hoved når
 * kurset får hovedversjon, ellers mindre. Bare tittel eller beskrivelse endret: alltid mindre (#1177). En versjon som alt har
 * nummer (en modul som publiseres igjen), beholder det, og en modul som aldri har vært ute, blir 1.0 uansett.
 */
export async function editionModuleKind(tx: ContentWriteTx, moduleId: string, versionId: string, courseKind: CourseVersionChoice): Promise<ModuleVersionKind> {
  if (courseKind !== "major") return "minor";
  const own = await tx.moduleVersion.findUnique({ where: { id: versionId }, select: { versionMajor: true } });
  if (own?.versionMajor != null) return "minor";
  if (await isTextOnlyChange(tx, moduleId, versionId)) return "minor";
  return "major";
}

/**
 * #1140 etappe 3b: publiserer de nye versjonene som går ut med kurset, uten kursversjon (kalleren avgjør den én gang). Modulene blir
 * hovedversjon når kurset blir det (`editionModuleKind`). Svarer med hva som ble publisert, modulene som ble hovedversjon (kurset tar
 * dem i bruk: `raiseModules`), og det som gikk ut som mindre (de ANDRE kursene på linja får en mindre versjon av dem).
 */
export async function publishEditionItems(
  tx: ContentWriteTx,
  plan: ReadonlyArray<{ type: "SECTION"; id: string } | { type: "MODULE"; id: string; versionId: string }>,
  actorId: string | undefined,
  courseKind: CourseVersionChoice,
  // #1140 etappe 3c: kurset som publiseres. Det tar en modul som blir hovedversjon i bruk selv, og eierne får ingen beskjed om den.
  courseId: string,
): Promise<{ publishedItems: PublishedItemRef[]; madeMajor: Array<{ moduleId: string; major: number }>; minorItems: PublishedItemRef[] }> {
  if (plan.length > 0 && !actorId) {
    throw new AppError("internal_error", 500, "Publishing course items requires an actor; the caller passed none.");
  }
  const publishedItems: PublishedItemRef[] = [];
  const madeMajor: Array<{ moduleId: string; major: number }> = [];
  const minorItems: PublishedItemRef[] = [];
  for (const item of plan) {
    if (item.type === "SECTION") {
      await publishSection(item.id, actorId as string, tx, { courseVersionHandledByCaller: true });
      minorItems.push({ type: "SECTION", id: item.id });
    } else {
      const kind = await editionModuleKind(tx, item.id, item.versionId, courseKind);
      const before = await tx.moduleVersion.aggregate({ where: { moduleId: item.id }, _max: { versionMajor: true } });
      const result = await publishModuleVersion(item.id, item.versionId, actorId as string, tx, { courseVersionHandledByCaller: true, moduleVersionKind: kind, adoptedByCourseId: courseId });
      const major = result.versionMajor ?? null;
      if (kind === "major" && major !== null && major > (before._max.versionMajor ?? 0)) madeMajor.push({ moduleId: item.id, major });
      else minorItems.push({ type: "MODULE", id: item.id });
    }
    publishedItems.push({ type: item.type, id: item.id });
  }
  return { publishedItems, madeMajor, minorItems };
}

function courseItemInputsOf(
  rows: ReadonlyArray<{ itemType: string; moduleId: string | null; sectionId: string | null }>,
): Array<{ type: "MODULE"; moduleId: string } | { type: "SECTION"; sectionId: string }> {
  const out: Array<{ type: "MODULE"; moduleId: string } | { type: "SECTION"; sectionId: string }> = [];
  for (const row of rows) {
    if (row.itemType === "MODULE" && row.moduleId) out.push({ type: "MODULE", moduleId: row.moduleId });
    else if (row.itemType === "SECTION" && row.sectionId) out.push({ type: "SECTION", sectionId: row.sectionId });
  }
  return out;
}

// Som importen (#796): mange elementer i én transaksjon kan ta lenger tid enn Prismas 5 sekunder.
export const PENDING_PUBLISH_TX_TIMEOUT_MS = 30_000;
