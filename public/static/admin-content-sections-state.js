// #524: pure, testable state helpers for the section editor (U1), extracted from
// admin-content-sections.js. No DOM/window access here — the editor imports these. The locale-
// validation logic below is the source of the «empty locale → 400» retest bug, so pulling it out gives
// it automatic coverage (see test/dom/admin-content-sections-state.dom.test.js).

import { safeReturnTo } from "./return-to.js";

export const SECTION_EDITOR_LOCALES = ["nb", "nn", "en-GB"];

// Only the locales the author actually filled. The API rejects empty strings (each present locale must
// be min 1 char) but accepts a partial object — so drop blank/whitespace-only locales before sending.
export function nonEmptyLocales(obj, locales = SECTION_EDITOR_LOCALES) {
  const out = {};
  for (const loc of locales) {
    if (((obj?.[loc]) ?? "").trim().length > 0) out[loc] = obj[loc];
  }
  return out;
}

// A section is savable only when BOTH title and body have at least one non-empty locale.
export function hasSavableContent(title, body, locales = SECTION_EDITOR_LOCALES) {
  return (
    Object.keys(nonEmptyLocales(title, locales)).length > 0 &&
    Object.keys(nonEmptyLocales(body, locales)).length > 0
  );
}

// #1170: `safeReturnTo` bor i return-to.js (seksjonen og modulen bruker samme kontroll). Eksportert videre herfra for de som
// importerer den fra sections-state.
export { safeReturnTo };

/**
 * #1163: det redigereren tar vare på fra en seksjonsdetalj (GET, lagring, publisering). `versionNo` og `loadedTitle` er det
 * fanen så, og sendes med som `expectedVersionNo`/`expectedTitle`; `publishedVersionNo` og `draftSavedAt` er stripen
 * «Deltakerne ser versjon X til utkastet er publisert». Et felt svaret ikke har (publiseringens svar har ikke utkastets
 * tidspunkt), står som det var.
 */
export function sectionRevisionFields(detail, previous = {}) {
  const has = (key) => detail && Object.prototype.hasOwnProperty.call(detail, key);
  return {
    versionNo: has("versionNo") ? detail.versionNo ?? null : previous.versionNo ?? null,
    loadedTitle: has("title") && typeof detail.title === "string" ? detail.title : previous.loadedTitle ?? null,
    publishedVersionNo: has("publishedVersionNo") ? detail.publishedVersionNo ?? null : previous.publishedVersionNo ?? null,
    draftSavedAt: has("draftSavedAt") ? detail.draftSavedAt ?? null : previous.draftSavedAt ?? null,
  };
}

/**
 * #1163: skal stripen stå? Bare når en publisert seksjon har et lagret utkast over det deltakerne ser, og vi vet hvilken versjon
 * de ser. Et utkast som aldri er publisert, har ingen deltakere å si noe om.
 */
export function showsSectionDraftLine({ published, hasUnpublishedChanges, publishedVersionNo }) {
  return Boolean(published && hasUnpublishedChanges && publishedVersionNo != null);
}

/** Feltene publiseringsporten måler for en seksjon (`validateSectionTranslationCompleteness`). */
export const SECTION_GATE_FIELDS = ["title", "bodyMarkdown"];

/**
 * #1163 skive 2: «Fyll inn det som mangler» etter at porten holdt igjen en publisering. Hva skal fylles, og fra hvilket språk?
 *
 * - Feltene er de porten klaget på (`issues[].field`), ikke et fast par: en seksjon som bare mangler tittelen på nynorsk, skal
 *   ikke trenge tekst i kilden for innholdet.
 * - Kilden er det første språket i `preferred` som har tekst i ALLE de feltene. Finnes ingen, svarer den `null`.
 * - Målene er språkene porten sa mangler, unntatt kilden. Bare hullene fylles; et språk som har tekst, beholder den.
 *
 * @param {Array<{ field?: string, missingLocales?: string[] }>} issues
 * @param {Record<string, Record<string, string>>} values  feltene som språkkart (det lagrede utkastet)
 * @param {string[]} preferred  rekkefølgen kilden velges i
 */
export function sectionGapFill(issues, values, preferred, locales = SECTION_EDITOR_LOCALES) {
  const gated = (issues ?? []).filter((issue) => SECTION_GATE_FIELDS.includes(issue?.field) && Array.isArray(issue?.missingLocales) && issue.missingLocales.length > 0);
  const fields = SECTION_GATE_FIELDS.filter((field) => gated.some((issue) => issue.field === field));
  if (fields.length === 0) return null;
  const has = (field, locale) => String(values?.[field]?.[locale] ?? "").trim().length > 0;
  const sourceLocale = [...preferred, ...locales].find((locale) => locales.includes(locale) && fields.every((field) => has(field, locale)));
  if (!sourceLocale) return null;
  const targetLocales = locales.filter((locale) => locale !== sourceLocale && gated.some((issue) => issue.missingLocales.includes(locale)));
  if (targetLocales.length === 0) return null;
  return { sourceLocale, fields, targetLocales };
}

// Section route from a URL search string ("?id=abc" | "?new" | ""). Pure so it is testable without
// touching window.location.
export function detectSectionRoute(search) {
  const params = new URLSearchParams(search ?? "");
  const returnTo = safeReturnTo(params.get("returnTo"));
  if (params.has("new")) return { view: "editor", sectionId: null, returnTo };
  const id = params.get("id");
  if (id) return { view: "editor", sectionId: id, returnTo };
  return { view: "list", returnTo };
}
