import { runContentWrite, type ContentWriteTx } from "../../db/contentLock.js";
import { mcqQuestionTypeFields } from "./adminContentSchemas.js";
import type { McqQuestionType } from "../assessment/mcqQuestionTypes.js";
import {
  createRubricVersion,
  createPromptTemplateVersion,
  createMcqSetVersion,
  createModuleVersion,
  updateModuleTitle,
  assertModuleRevision,
  type ModuleRevisionCheck,
} from "./adminContentCommands.js";
import type { LocalizedText } from "../../codecs/localizedTextCodec.js";
import { localizedTextCodec } from "../../codecs/localizedTextCodec.js";
import { createAdminContentRepository, createAdminContentWriter } from "./adminContentRepository.js";

/**
 * #906: compose a complete module version in ONE transaction.
 *
 * Saving used to be five independent HTTP calls — title PATCH, rubric, prompt template, MCQ set,
 * then the module version that ties them together. Each committed on its own, so a failure on the
 * last one left the module with a new title and orphaned component versions but no version
 * pointing at them; pressing "save" again produced a second set. #896 S2 merged the author-facing
 * steps into one button, which made that fragility easier to hit and impossible to see.
 *
 * The pieces were always composable — `importModuleFromEnvelope` has done exactly this since #796,
 * because every command already accepts a transaction client. This is that same composition,
 * exposed for ordinary authoring rather than only for import.
 *
 * All-or-nothing: either a new version exists with everything it references, or the module is
 * untouched.
 */

export interface ComposeModuleVersionInput {
  moduleId: string;
  actorId: string;
  /** Renames the module inside the same transaction as the version. */
  title?: LocalizedText;
  /**
   * Module-level fields, applied in the same transaction. They belong to the module rather than
   * the version, but an author changes them in the same breath as the rest — and until #896 S3b
   * they could not be changed at all after creation.
   */
  description?: LocalizedText | null;
  certificationLevel?: LocalizedText;
  // #1049: rene tall, ikke lokalisert tekst — et ordantall har ikke et språk.
  scopeMinWords?: number | null;
  scopeMaxWords?: number | null;
  validFrom?: Date | null;
  validTo?: Date | null;
  assessmentMode?: "FREETEXT_PLUS_MCQ" | "MCQ_ONLY" | "FREETEXT_ONLY";
  taskText?: LocalizedText;
  assessorExpectedContent?: LocalizedText;
  /** #1124 del 2: eksempelsvaret, vist deltakeren etter vurderingen når modulen slår det på. Utelatt =
   *  som forrige versjon (en eldre fane kjenner ikke feltet og skal ikke slette det); `null` = tøm det. */
  modelAnswer?: LocalizedText | null;
  candidateTaskConstraints?: LocalizedText;
  assessmentBlueprint?: string;
  /** Creates a new RubricVersion. Omit to reuse the module's active rubric. */
  rubric?: { criteria: Record<string, unknown>; scalingRule: Record<string, unknown> };
  /** Creates a new PromptTemplateVersion. Omit to reuse the active one. */
  promptTemplate?: { systemPrompt: LocalizedText; userPromptTemplate: LocalizedText; examples?: Array<Record<string, unknown>> };
  /** Creates a new MCQSetVersion. Omit to reuse the active one. */
  mcqSet?: { title: LocalizedText; questions: Array<Record<string, unknown>> };
  /** Reuse existing component versions instead of creating new ones. */
  rubricVersionId?: string;
  promptTemplateVersionId?: string;
  mcqSetVersionId?: string;
  submissionSchema?: unknown;
  assessmentPolicy?: unknown;
  /** #1177 skive 3: det fanen så (`expectedVersionNo`, `expectedTitle`). */
  revision?: ModuleRevisionCheck;
  /**
   * #1177 skive 4 (spørsmål 5): tittelen og beskrivelsen er HELE kartet, ikke en endring av noen språk. Et språk som mangler, står tomt
   * (oversettingen feilet), i stedet for å beholde den gamle teksten. Uten flagget slås de sammen som før (faner fra før utrullingen).
   */
  replaceText?: boolean;
}

function serialize(value: LocalizedText | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  return localizedTextCodec.serialize(value);
}

function serializeRequired(value: LocalizedText): string {
  return localizedTextCodec.serialize(value);
}

/**
 * Merge a localized patch onto what is stored.
 *
 * A plain string means "this is the whole value in one language, not translated yet" (#892/#905)
 * and replaces outright. A locale object is a patch: the named locales change, the rest survive.
 * Anything else — no stored value, or stored as a plain string being patched per locale — falls
 * back to the patch itself, since there is nothing coherent to merge onto.
 */
function mergeLocalized(storedRaw: string | null, patch: LocalizedText): LocalizedText {
  if (typeof patch === "string") return patch;
  const stored = localizedTextCodec.parse(storedRaw);
  if (!stored || typeof stored === "string") return patch;
  return { ...stored, ...patch };
}

/** #1177 skive 4: et helt kart, uten tomme språk; `null` når ingen språk har tekst (beskrivelsen er tømt). */
function wholeLocalizedOrNull(value: LocalizedText): string | null {
  if (typeof value === "string") return value.trim() ? localizedTextCodec.serialize(value) : null;
  const entries = Object.entries(value).filter(([, text]) => typeof text === "string" && text.trim().length > 0);
  return entries.length > 0 ? localizedTextCodec.serialize(Object.fromEntries(entries) as LocalizedText) : null;
}

export async function composeModuleVersion(input: ComposeModuleVersionInput, existingTx?: ContentWriteTx) {
  const run = async (tx: ContentWriteTx) => {
    // #1177 skive 3: konfliktsjekken før noe skrives (409 `module_changed`). Uten `revision` (en fane fra før utrullingen, importen,
    // agent-API-et) lagres det som før.
    await assertModuleRevision(tx, input.moduleId, input.revision);
    // #1151: en arkivert modul lagres ikke. Vakta står i det som skrives (navnet, komponentene, og `createModuleVersion`, som hver
    // lagring ender i); detaljene under skrives i samme transaksjon og rulles tilbake når versjonen avvises.
    // The rename belongs to the same commitment. Saving it separately is how a failed version
    // used to leave a module renamed with nothing else to show for it.
    if (input.title !== undefined) {
      // #1177 skive 3: arbeidstittelen; den nye versjonen under får navnet. Det publiserte er urørt til noen publiserer.
      await updateModuleTitle(input.moduleId, input.title, input.actorId, tx, { replace: input.replaceText === true });
    }

    const touchesDetails =
      input.description !== undefined
      || input.certificationLevel !== undefined
      || input.scopeMinWords !== undefined
      || input.scopeMaxWords !== undefined
      || input.validFrom !== undefined
      || input.validTo !== undefined;

    if (touchesDetails) {
      const repo = createAdminContentRepository(tx);
      const stored = await repo.findModuleDetails(input.moduleId);

      const detailPatch: {
        description?: string | null;
        certificationLevel?: string;
        scopeMinWords?: number | null;
        scopeMaxWords?: number | null;
        validFrom?: Date | null;
        validTo?: Date | null;
      } = {};

      // MERGE, never replace. A patch naming one locale means "change this language" — writing
      // it as the whole value deletes the other two. Same rule updateModuleTitle follows, and
      // the same failure #892/#902/#905 keep producing when a path forgets it.
      if (input.description !== undefined) {
        detailPatch.description = input.description === null
          ? null
          : input.replaceText === true
            ? wholeLocalizedOrNull(input.description)
            : localizedTextCodec.serialize(mergeLocalized(stored?.description ?? null, input.description));
      }
      if (input.certificationLevel !== undefined) {
        detailPatch.certificationLevel = localizedTextCodec.serialize(
          mergeLocalized(stored?.certificationLevel ?? null, input.certificationLevel),
        );
      }
      // ⚠️ ERSTATTES, ikke merges — i motsetning til feltene over. Et ordantall er ett tall på en
      // fast skala, ikke prosa med tre språk å bevare. Samme skille som `certificationLevel` hadde
      // før det ble lokalisert: hva feltet BETYR avgjør, ikke hvordan det tilfeldigvis er typet.
      if (input.scopeMinWords !== undefined) detailPatch.scopeMinWords = input.scopeMinWords;
      if (input.scopeMaxWords !== undefined) detailPatch.scopeMaxWords = input.scopeMaxWords;
      if (input.validFrom !== undefined) detailPatch.validFrom = input.validFrom;
      if (input.validTo !== undefined) detailPatch.validTo = input.validTo;

      // Validate the MERGED window, not just the fields in this request. Moving one boundary
      // past the stored other one would otherwise pass unnoticed and leave the module in a
      // window that can never open.
      const from = input.validFrom !== undefined ? detailPatch.validFrom : stored?.validFrom ?? null;
      const to = input.validTo !== undefined ? detailPatch.validTo : stored?.validTo ?? null;
      if (from && to && to < from) {
        throw new Error("validTo must be on or after validFrom.");
      }

      await createAdminContentWriter(tx).updateModuleDetails(input.moduleId, detailPatch);
    }

    const isMcqOnly = input.assessmentMode === "MCQ_ONLY";
    const isFreetextOnly = input.assessmentMode === "FREETEXT_ONLY";

    // MCQ_ONLY has no rubric or prompt; FREETEXT_ONLY has no MCQ set (#525/#578). Passing one
    // anyway is a caller mistake, not something to silently drop — createModuleVersion below
    // enforces the same rules, so an inconsistent request fails before anything is written.
    const rubric = !isMcqOnly && input.rubric
      ? await createRubricVersion({
          moduleId: input.moduleId,
          criteria: input.rubric.criteria,
          scalingRule: input.rubric.scalingRule,
          active: true,
        }, tx)
      : null;

    const promptTemplate = !isMcqOnly && input.promptTemplate
      ? await createPromptTemplateVersion({
          moduleId: input.moduleId,
          systemPrompt: serializeRequired(input.promptTemplate.systemPrompt),
          userPromptTemplate: serializeRequired(input.promptTemplate.userPromptTemplate),
          examples: input.promptTemplate.examples ?? [],
          active: true,
        }, tx)
      : null;

    const mcqSet = !isFreetextOnly && input.mcqSet
      ? await createMcqSetVersion({
          moduleId: input.moduleId,
          title: serializeRequired(input.mcqSet.title),
          active: true,
          // Every field is serialized, not cast. The schema accepts locale objects here — which
          // is exactly what arrives after translation — and Prisma stores strings. The earlier
          // `as never` sailed past the compiler and would have failed at runtime on any real,
          // translated MCQ; the tests only used plain strings and so never saw it.
          questions: input.mcqSet.questions.map((question) => {
            const q = question as {
              questionType?: McqQuestionType;
              stem: LocalizedText;
              options: LocalizedText[];
              correctAnswer?: LocalizedText;
              correctAnswers?: LocalizedText[];
              rationale?: LocalizedText;
            };
            const typed = mcqQuestionTypeFields(q);
            return {
              stem: serializeRequired(q.stem),
              options: q.options.map((option) => serializeRequired(option)),
              correctAnswer: serializeRequired(typed.correctAnswer),
              rationale: q.rationale ? serializeRequired(q.rationale) : undefined,
              questionType: typed.questionType,
              answerKeyJson: typed.answerKeyJson,
            };
          }),
        }, tx)
      : null;

    // #1124 del 2: utelatt = som forrige versjon. `null` (tøm) går gjennom `serialize`, som gir ingen
    // verdi — den nye versjonen lagres da uten eksempelsvar.
    const modelAnswer = isMcqOnly
      ? undefined
      : input.modelAnswer !== undefined
        ? serialize(input.modelAnswer ?? undefined)
        : (await createAdminContentRepository(tx).findLatestModelAnswer(input.moduleId)) ?? undefined;

    // #1211: det samme for planen. En lagring fra Innstillinger sender den ikke, og planen forsvant da fra modulen.
    const assessmentBlueprint = input.assessmentBlueprint
      ?? (await createAdminContentRepository(tx).findLatestAssessmentBlueprint(input.moduleId))
      ?? undefined;

    const moduleVersion = await createModuleVersion({
      moduleId: input.moduleId,
      assessmentMode: input.assessmentMode,
      taskText: isMcqOnly ? undefined : serialize(input.taskText),
      assessorExpectedContent: isMcqOnly ? undefined : serialize(input.assessorExpectedContent),
      modelAnswer,
      candidateTaskConstraints: isMcqOnly ? undefined : serialize(input.candidateTaskConstraints),
      assessmentBlueprint,
      // A freshly created component wins over an id the caller passed for the same slot.
      rubricVersionId: rubric?.id ?? input.rubricVersionId,
      promptTemplateVersionId: promptTemplate?.id ?? input.promptTemplateVersionId,
      mcqSetVersionId: mcqSet?.id ?? input.mcqSetVersionId,
      submissionSchemaJson: input.submissionSchema ? JSON.stringify(input.submissionSchema) : undefined,
      assessmentPolicyJson: input.assessmentPolicy ? JSON.stringify(input.assessmentPolicy) : undefined,
    }, tx);

    return {
      moduleVersion,
      rubricVersion: rubric,
      promptTemplateVersion: promptTemplate,
      mcqSetVersion: mcqSet,
    };
  };

  // Callers already inside a transaction (import) compose into it rather than nesting.
  return existingTx ? run(existingTx) : runContentWrite(run);
}
