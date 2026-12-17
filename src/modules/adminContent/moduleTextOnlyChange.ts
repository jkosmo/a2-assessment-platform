/**
 * #1177 skive 3 (produkteier 28.11.2026, spørsmål 2): en versjon der bare tittelen eller beskrivelsen er endret, publiseres alltid
 * som MINDRE. En omdøping skal ikke kreve at noen tar modulen på nytt, og ikke sende e-post om ny hovedversjon.
 *
 * Sammenligningen er på INNHOLDET, ikke på id-ene: lagringen fra modulsida lager nye rubrikk-, prompt- og flervalgsversjoner hver
 * gang, også når de er like. Alt det vurderingen leser, må være likt: modus, oppgave, forventet innhold, eksempelsvar, rammer,
 * blåkopi, skjema, regler, kriteriene og skalaen, ledeteksten, og de aktive spørsmålene i rekkefølge.
 *
 * Uten aktiv versjon (første publisering, eller en avpublisert modul) er svaret `false`: da finnes det ingenting å sammenligne med,
 * og valget gjelder som før. Det samme når INGENTING er endret, heller ikke tittelen: avgjørelsen gjelder en versjon der bare tittelen
 * eller beskrivelsen er endret, og en uendret versjon kan forfatteren fortsatt publisere som hoved (den fulle runden fant at #934-testene
 * gjør nettopp det).
 */
import type { Prisma } from "@prisma/client";
import type { DbTransactionClient } from "../../db/transaction.js";

const comparedSelect = {
  id: true,
  title: true,
  description: true,
  assessmentMode: true,
  taskText: true,
  assessorExpectedContent: true,
  modelAnswer: true,
  candidateTaskConstraints: true,
  assessmentBlueprint: true,
  submissionSchemaJson: true,
  assessmentPolicyJson: true,
  rubricVersion: { select: { criteriaJson: true, scalingRuleJson: true } },
  promptTemplateVersion: { select: { systemPrompt: true, userPromptTemplate: true, examplesJson: true } },
  mcqSetVersion: {
    select: {
      questions: {
        where: { active: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { stem: true, optionsJson: true, correctAnswer: true, rationale: true, questionType: true, answerKeyJson: true },
      },
    },
  },
} satisfies Prisma.ModuleVersionSelect;

type Compared = Prisma.ModuleVersionGetPayload<{ select: typeof comparedSelect }>;

/** Det vurderingen leser av en versjon, uten id-er, tittel og beskrivelse. */
function assessed(version: Compared) {
  const { id: _id, title: _title, description: _description, ...rest } = version;
  return JSON.stringify(rest);
}

export async function isTextOnlyChange(
  client: Pick<DbTransactionClient, "module" | "moduleVersion">,
  moduleId: string,
  moduleVersionId: string,
): Promise<boolean> {
  const module = await client.module.findUnique({ where: { id: moduleId }, select: { activeVersionId: true } });
  if (!module?.activeVersionId || module.activeVersionId === moduleVersionId) return false;
  const [active, candidate] = await Promise.all([
    client.moduleVersion.findUnique({ where: { id: module.activeVersionId }, select: comparedSelect }),
    client.moduleVersion.findFirst({ where: { id: moduleVersionId, moduleId }, select: comparedSelect }),
  ]);
  if (!active || !candidate) return false;
  const textChanged = active.title !== candidate.title || active.description !== candidate.description;
  return textChanged && assessed(active) === assessed(candidate);
}
