import { missingLocalesFor } from "./contentValidationService.js";
import { isCriterionObject, parseRubricCriteriaEntries } from "../assessment/AssessmentInputFactory.js";
import { isCandidateVisible } from "../assessment/participantCriteria.js";

/**
 * #1217: vurderingskriteriene på alle språkene. Et kriterium er lagret som ren tekst (fra skillet), som en tekst per språk, eller som
 * et objekt med `label` og `description` (doc/FEATURE_SURFACE_MAP.md §48).
 */

/** Tekstene et kriterium har, i lagringsformen `missingLocalesFor` leser. Et kriterium med bare en vekt har ingen. */
function storedTexts(criterion: unknown): string[] {
  const values = isCriterionObject(criterion) ? [criterion.label, criterion.description] : [criterion];
  return values.flatMap((value) => {
    if (typeof value === "string") return value.trim() ? [value] : [];
    if (!value || typeof value !== "object") return [];
    return Object.values(value).some((text) => typeof text === "string" && text.trim()) ? [JSON.stringify(value)] : [];
  });
}

/**
 * Språkene minst ett SYNLIG kriterium mangler tekst på. Et skjult kriterium stopper ikke publiseringen (deltakeren ser det aldri), og
 * standardrubrikken har ingen tekst å oversette.
 */
export function criteriaMissingLocales(criteriaJson: string | null | undefined): string[] {
  const missing = new Set<string>();
  for (const [, criterion] of parseRubricCriteriaEntries(criteriaJson ?? "")) {
    if (!isCandidateVisible(criterion)) continue;
    for (const text of storedTexts(criterion)) for (const locale of missingLocalesFor(text)) missing.add(locale);
  }
  return [...missing].sort();
}
