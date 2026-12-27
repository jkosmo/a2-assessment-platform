import { createDateFormatter, createDateTimeFormatter, intlLocale } from "./format-display.js";
const formatDate = createDateFormatter(() => currentLocale);
const formatDateTime = createDateTimeFormatter(() => currentLocale, "");
import { pickLocalizedText, resolveInitialLocale, createTranslator } from "/static/i18n-locale.js";
import { escapeHtml } from "./html-escape.js";
import { lifecycleBadge, lifecycleOf, retentionLineHtml, versionChipHtml } from "./content-status-badge.js";
import {
  supportedLocales,
  localeLabels,
  translations as adminContentTranslations,
} from "/static/i18n/admin-content-translations.js";
import {
  apiFetch,
  buildConsoleHeaders,
  getConsoleConfig,
  fetchQueueCounts,
  applyNavReviewBadge,
} from "/static/api-client.js";
import { initConsentGuard } from "/static/consent-guard.js";
import { setHidden } from "/static/dom-visibility.js";
import { runWithWorkDialog } from "/static/work-dialog.js";
import { confirmLifecycleStep } from "/static/module-lifecycle-dialogs.js";
import { runWithBusyButton } from "/static/busy-button.js";
import {
  resolveWorkspaceNavigationItems,
} from "/static/participant-console-state.js";
import { describeImportError } from "/static/import-error.js";
import { describeAltWarnings, describePackageCueWarnings, describeRubricWarnings } from "/static/mcq-cue-warnings.js";
import { apiErrorBody, apiErrorCode, apiErrorCodeText, apiErrorStatus, describeApiError } from "/static/api-error.js";
import { courseVersionLabel, createCourseVersionChoice, versionRequestBody } from "/static/course-version-choice.js";
import { flushQueuedToast, queueToast, showToast } from "/static/toast.js";
import { missingAssetsNotice } from "/static/export-missing-assets.js";
import {
  detectCoursesRoute,
  buildCourseDeleteDialogText,
  deriveCourseListRows,
  moveItem,
  courseItemTypeBadge,
  buildCourseItemHref,
} from "/static/admin-content-courses-state.js";
import { isOverList, markIfOverListPage } from "/static/return-to.js";
import { renderWorkspaceNavigationWithProfile } from "./workspace-nav.js";
import { renderOwnerPanel } from "/static/owner-panel.js";
import { createListPage } from "/static/list-page.js";
import { lagretTittelkart, startOmdoping } from "/static/list-rename.js";
import { copyHeaderNoteHtml, copyListNoteHtml } from "/static/copy-origin.js";
import { createFormPage, formPageTexts } from "/static/form-page.js";
import { changedFieldTranslations } from "/static/admin-content-localized-copy.js";

// #1046 C2: bokmål først, som i alle språkvelgere. Bokmål er det påkrevde språket (produkteier 12.09); publiseringsgaten krever fortsatt alle tre.
const DETAIL_LOCALES = ["nb", "nn", "en-GB"];

// ---------------------------------------------------------------------------
// i18n
// ---------------------------------------------------------------------------

let currentLocale = resolveInitialLocale(supportedLocales);

const { t, tf } = createTranslator(adminContentTranslations, () => currentLocale);
const { courseVersionHoldersText, courseVersionAnswer, mountCourseVersionChoice } = createCourseVersionChoice({ t, tf });

// #972: én vei ut for hver fanget apiFetch-feil på denne siden. Åtte steder sendte tidligere
// `err.message` rett i en toast, med en norsk setning som `??`-reserve — og viste dermed
// `403: {"error":"content_ownership",…}`, mens reserven aldri kunne kjøre (apiFetch setter alltid
// `message`). Nå slås KODEN opp i den delte tabellen.
//
// Dette er en FORFATTERflate, så serverens diagnostikk beholdes i toastens detaljfelt: en forfatter
// kan bruke `path: ["bodyMarkdown"]` til å finne feilen i fila si. Deltakerflaten gjør det ikke.
function apiErrorToast(error) {
  const { headline, detail } = describeApiError(error, t);
  showToast(headline, "error", detail);
}

// Samme oversettelse for de flatene som ikke er en toast: feilbannere og tomtilstander. De sto
// utenfor showToast-vakta i #972 og viste derfor fortsatt rå JSON etter at toastene var fikset.
function apiErrorText(error) {
  return describeApiError(error, t).headline;
}

// ---------------------------------------------------------------------------
// Runtime config / auth
// ---------------------------------------------------------------------------

let participantRuntimeConfig = {
  identityDefaults: { roles: ["SUBJECT_MATTER_OWNER"] },
  navigation: { items: [] },
  calibrationWorkspace: { accessRoles: [] },
};
let activeUserRoles = [];

let _headerValues = {};
function getHeaders() { return _headerValues; }

// #762: gate ADMINISTRATOR-only controls on the roles resolved from /api/me (activeUserRoles) —
// never on identityDefaults alone (see CLAUDE.md / FEATURE_SURFACE_MAP #12).
function isAdministrator() {
  return Array.isArray(activeUserRoles) && activeUserRoles.includes("ADMINISTRATOR");
}

// ---------------------------------------------------------------------------
// DOM refs
// ---------------------------------------------------------------------------

const workspaceNav = document.getElementById("workspaceNav");
const localePicker = document.querySelector(".locale-picker");
const appVersionLabel = document.getElementById("appVersion");
const localeSelect = document.getElementById("localeSelect");
const pageContent = document.getElementById("pageContent");
const navKalibrering = document.getElementById("navKalibrering");
const deleteDialog = document.getElementById("deleteDialog");
const deleteDialogText = document.getElementById("deleteDialogText");
const deleteConfirmBtn = document.getElementById("deleteConfirmBtn");
const deleteCancelBtn = document.getElementById("deleteCancelBtn");
const cascadePublishDialog = document.getElementById("cascadePublishDialog");
const cascadeDeleteDialog = document.getElementById("cascadeDeleteDialog");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------



function localizedText(value) {
  if (!value) return "";
  if (typeof value === "string") {
    if (value.startsWith("{")) {
      try {
        const parsed = JSON.parse(value);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return pickLocalizedText(parsed, currentLocale) || value;
        }
      } catch { /* plain string */ }
    }
    return value;
  }
  return pickLocalizedText(value, currentLocale);
}

function parseLocalizedFieldValues(value) {
  const empty = { "en-GB": "", nb: "", nn: "" };
  if (value == null) {
    return empty;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return {
            "en-GB": typeof parsed["en-GB"] === "string" ? parsed["en-GB"] : "",
            nb: typeof parsed.nb === "string" ? parsed.nb : "",
            nn: typeof parsed.nn === "string" ? parsed.nn : "",
          };
        }
      } catch {
        // Fall through and treat it as a plain string.
      }
    }
    // En ren streng uten språkmerke leses som bokmål — samme regel som tjeneren (#930,
    // contentValidationService: sourceLocale = "nb"). Klienten la den før i en-GB, så et kurs med
    // ren strengtittel så ut som engelsk og manglet bokmål.
    return { "en-GB": "", nb: value, nn: "" };
  }

  if (typeof value === "object" && !Array.isArray(value)) {
    return {
      "en-GB": typeof value["en-GB"] === "string" ? value["en-GB"] : "",
      nb: typeof value.nb === "string" ? value.nb : "",
      nn: typeof value.nn === "string" ? value.nn : "",
    };
  }

  return empty;
}

function cloneLocalizedFieldValues(valueMap) {
  const clone = {};
  for (const locale of supportedLocales) {
    clone[locale] = typeof valueMap?.[locale] === "string" ? valueMap[locale] : "";
  }
  return clone;
}

function cloneCourseLocaleValues(values) {
  return {
    title: cloneLocalizedFieldValues(values?.title),
    description: cloneLocalizedFieldValues(values?.description),
  };
}

function hasAnyLocalizedValue(valueMap) {
  return supportedLocales.some((locale) => typeof valueMap?.[locale] === "string" && valueMap[locale].trim().length > 0);
}

function applyCourseLocaleValuesToForm(values) {
  for (const locale of supportedLocales) {
    const titleInput = document.getElementById(`title-${locale}`);
    const descriptionInput = document.getElementById(`desc-${locale}`);
    if (titleInput) {
      titleInput.value = values?.title?.[locale] ?? "";
    }
    if (descriptionInput) {
      descriptionInput.value = values?.description?.[locale] ?? "";
    }
  }

  // Tittelen i hodet følger navnefeltet (skjemasida leser det).
  courseFormPage?.refreshTitle();
}

/**
 * #1178 (prinsipp 3, doc/DECISIONS.md «felles prinsipper»): oversettingen ved lagring. `plan` er `changedFieldTranslations`
 * (admin-content-localized-copy.js), som seksjonene bruker: bare felt som er endret siden sist lagring, fra språket som ble
 * endret, til språkene som IKKE ble endret. Ingen endret tekst gir ingen KI-kall. Før oversatte hver lagring navn og
 * beskrivelse fra «det første språket med tekst», også når bare rekkefølgen var endret, og skrev over manuelle rettelser.
 *
 * Ett kall til /courses/localize-copy per kilde- og målspråk, med feltene det paret har.
 *
 * #1037: en oversettelse som ikke kom, skal se ut som en oversettelse som ikke kom. Målspråket fylles ALDRI med kildeteksten
 * (det påsto at kurset var oversatt, og en nynorskdeltaker fikk bokmål). Målet står TOMT og føres opp i `failedLocales`, så
 * lagringen sier fra og publiseringsporten fanger det. Den gamle teksten beholdes ikke lenger (som seksjonene, #1163): den er
 * en oversettelse av noe som ikke står der lenger. Før #1178 ble alt oversatt ved hver lagring, og da var den gamle teksten
 * fortsatt en oversettelse av det samme.
 *
 * Ett unntak: navnet på bokmål. Lagringen krever det (produkteier 12.09). Feiler oversettingen TIL bokmål, står det lagrede
 * bokmålsnavnet, så en nettverksfeil ikke stopper lagringen med «navnet må finnes på bokmål». Språket meldes likevel.
 */
async function translateCourseCopyForSave(plan, current, saved) {
  const values = cloneCourseLocaleValues(current);
  const failedLocales = [];
  const pairs = new Map();
  for (const [field, { sourceLocale, targetLocales }] of Object.entries(plan)) {
    for (const target of targetLocales) {
      const key = `${sourceLocale}>${target}`;
      if (!pairs.has(key)) pairs.set(key, { sourceLocale, target, fields: [] });
      pairs.get(key).fields.push(field);
    }
  }
  for (const { sourceLocale, target, fields } of pairs.values()) {
    let result = null;
    try {
      result = await apiFetch("/api/admin/content/courses/localize-copy", getHeaders, {
        method: "POST",
        body: JSON.stringify({ ...Object.fromEntries(fields.map((field) => [field, values[field][sourceLocale].trim()])), sourceLocale, targetLocale: target }),
      });
    } catch {
      // Nettverksfeil og avvist kall: målet står tomt under, og meldes.
    }
    for (const field of fields) {
      const translated = typeof result?.[field] === "string" ? result[field].trim() : "";
      const keepSavedNbName = !translated && field === "title" && target === "nb" ? String(saved?.title?.nb ?? "").trim() : "";
      values[field][target] = translated || keepSavedNbName;
      if (!translated && !failedLocales.includes(target)) failedLocales.push(target);
    }
  }
  return { ...values, failedLocales };
}

/**
 * #1037: si fra når en oversettelse ikke kom.
 *
 * ⚠️ STILLHET VAR HALVE #892. Å slutte å fylle kildetekst inn i mållokalet er bare halve rettingen:
 * hvis ingenting sier fra, tror forfatteren fortsatt at kurset er ferdig oversatt — forskjellen er
 * bare at nå er feltet tomt i stedet for feilmerket. Begge kallerne må derfor vise dette.
 *
 * Meldingen er en advarsel, ikke en feil: lagringen GIKK gjennom, og kildespråket er lagret riktig.
 */
function meldFeiledeLokaler(failedLocales) {
  if (!failedLocales?.length) return;
  showToast(
    `${tf("courses.translationMissing", { locales: failedLocales.join(", ") })} ${t("courses.notTranslatedHint")}`,
    "error",
  );
}

const CERT_LABELS = { basic: "Basic", intermediate: "Intermediate", advanced: "Advanced" };
// ---------------------------------------------------------------------------
// Route detection
// ---------------------------------------------------------------------------

function certLabel(level) {
  if (!level) return "";
  const key =
    level === "basic"
      ? "adminContent.promptDialog.certificationLevelBasic"
      : level === "intermediate"
        ? "adminContent.promptDialog.certificationLevelIntermediate"
        : level === "advanced"
          ? "adminContent.promptDialog.certificationLevelAdvanced"
          : null;
  return key ? t(key) : localizedText(level) || level;
}
function detectRoute() {
  return detectCoursesRoute(window.location.pathname);
}

function certBadge(level) {
  if (!level) return `<span class="cert-badge">-</span>`;
  return `<span class="cert-badge">${escapeHtml(certLabel(level))}</span>`;
}

function canPublishCourse(course) {
  const moduleCount = Number(course?.moduleCount ?? course?.modules?.length ?? 0);
  return !course?.publishedAt && !course?.archivedAt && moduleCount > 0;
}

// #1140 etappe 2 (skive 2c): et kurs med et nyere utkast er fortsatt publisert. Knappene som spør «er kurset ute?» (lista og
// handlingsraden), leser dette. Før sjekket de `=== "published"`, og et kurs med utkast fikk «Publiser» i stedet for «Avpubliser».
function isLiveLifecycle(lifecycle) {
  return lifecycle === "published" || lifecycle === "published_with_draft";
}

/** Kurset har et lagret utkast. Et avpublisert kurs kan ha et liggende igjen (`lifecycle: "draft"`, `hasDraft: true`). */
function courseHasDraft(course) {
  return course?.hasDraft === true || lifecycleOf(course) === "published_with_draft";
}

// #734: publishing a course must never leave it containing unavailable (draft/archived) modules or
// sections (invariant I1). Before publishing we ask the API which items are unpublished and whether
// each is publishable. If there are unpublished items the dialog offers to publish them together
// with the course, or — when some item cannot be published — explains what must be fixed first and
// blocks publishing (no "course only" escape hatch, which would violate I1).
//
// #1164 (produkteier 14.11.2026, «Vi bør gjøre ting likt mellom moduler og kurs»): «Publiser» spør ALLTID, også når alt
// innholdet alt er publisert, og dialogen sier hvem som ser kurset etterpå (`GET …/publish-audience`, regnet på tjeneren).
// Én dialog: spørsmålet om versjon (#934) står i den samme når kurset har kursbevis og nytt innhold går ut.
async function publishCourseInAdmin(courseId, triggerButton = null) {
  if (!courseId) return;
  if (triggerButton) {
    triggerButton.disabled = true;
    triggerButton.setAttribute("aria-busy", "true");
  }

  let preview;
  let audience;
  try {
    [preview, audience] = await Promise.all([
      apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/publish-preview`, getHeaders),
      loadPublishAudience(courseId),
    ]);
  } catch (err) {
    apiErrorToast(err);
    triggerButton?.removeAttribute("aria-busy");
    if (triggerButton) triggerButton.disabled = false;
    return;
  }
  triggerButton?.removeAttribute("aria-busy");

  const allPublished = preview?.allPublished === true;
  const result = await openCoursePublishDialog({
    mode: !allPublished && !preview?.publishable ? "blocked" : allPublished ? "plain" : "cascade",
    items: preview?.unpublishedItems ?? [],
    audience,
    // #934 skive 3: nytt innhold går live i et kurs med kursbevis — samme valg som i skjemaet og «Publiser nye versjoner». Bare
    // når innhold går ut med kurset: et kurs der alt alt er publisert, publiseres uten nytt innhold (ruta spør ikke).
    versionCourse: !allPublished && preview?.publishable && Number(preview?.course?.certificateHolders) > 0 ? preview.course : null,
  });
  if (!result) {
    returnFocusTo(triggerButton);
    return;
  }
  await commitCoursePublish(courseId, !allPublished, triggerButton, result.versionAnswer);
}

/** #1164: hvem som ser kurset etter publiseringen. `fromDraft`: med synligheten i kursets lagrede utkast. */
async function loadPublishAudience(courseId, { fromDraft = false } = {}) {
  const body = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/publish-audience${fromDraft ? "?draft=1" : ""}`, getHeaders);
  return body?.audience ?? null;
}

/**
 * #1164: avsnittet «Hvem ser kurset etterpå». Et åpent kurs: alle deltakere. Et begrenset: klassene med antall, de enkeltvis
 * tildelte og tallet i alt (en person i flere klasser telles én gang, på tjeneren). Ingen tildelt: at ingen ser det ennå.
 * #1168: «Avpubliser» viser de samme menneskene som «Hvem mister tilgangen» (`keys` = `courses.unpublishDialog`): overskriften
 * og de tre setningene byttes, tellingene er de samme.
 */
function publishAudienceHtml(audience, keys) {
  if (!audience) return "";
  const heading = `<h3 class="cascade-delete-heading">${escapeHtml(t(`${keys}.audienceHeading`))}</h3>`;
  if (audience.policy === "OPEN") {
    return `<section data-publish-audience="open">${heading}<p class="dialog-text">${escapeHtml(t(`${keys}.audienceOpen`))}</p></section>`;
  }
  const classes = Array.isArray(audience.classes) ? audience.classes : [];
  const individuals = Number(audience.individualCount) || 0;
  const total = Number(audience.totalCount) || 0;
  if (classes.length === 0 && individuals === 0) {
    return `<section data-publish-audience="none">${heading}<p class="dialog-text">${escapeHtml(t(`${keys}.audienceNone`))}</p></section>`;
  }
  const count = (n) => tf(n === 1 ? "courses.publishDialog.participantsOne" : "courses.publishDialog.participantsMany", { n });
  const rows = [
    ...classes.map((klass) => `<li class="cascade-publish-item" data-audience-class="${escapeHtml(klass.id)}"><span class="item-type-badge">${escapeHtml(t("courses.publishDialog.classBadge"))}</span> <span class="cascade-publish-item-title">${escapeHtml(klass.name)}</span> <span class="course-lifecycle-note">${escapeHtml(count(Number(klass.memberCount) || 0))}</span></li>`),
    individuals > 0 ? `<li class="cascade-publish-item" data-audience-individuals><span class="cascade-publish-item-title">${escapeHtml(tf("courses.publishDialog.individuals", { n: individuals }))}</span></li>` : "",
  ].join("");
  return `<section data-publish-audience="restricted">${heading}
    <p class="dialog-text">${escapeHtml(t(`${keys}.audienceRestricted`))}</p>
    <ul class="cascade-publish-list">${rows}</ul>
    <p class="dialog-text" data-audience-total>${escapeHtml(tf(total === 1 ? "courses.publishDialog.totalOne" : "courses.publishDialog.totalMany", { n: total }))}</p>
  </section>`;
}

// POST the publish. `publishItems` cascades the unpublished modules/sections; false is the plain
// publish (used when everything is already live).
async function commitCoursePublish(courseId, publishItems, triggerButton = null, versionAnswer = undefined, successText = null) {
  try {
    await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/publish`, getHeaders, {
      method: "POST",
      // #934 skive 3: svaret sendes bare når dialogen spurte (kursbevis finnes). Skive 4b: med tallet forfatteren
      // bekreftet når hovedversjonen sender e-post.
      body: JSON.stringify({ publishItems, ...versionRequestBody(versionAnswer, "courseVersion") }),
    });
    showToast(successText || t("adminContent.courses.message.published") || t("courses.published"), "success");

    const route = detectRoute();
    if (route.view === "list") {
      await renderListView();
    } else {
      await renderDetailView(courseId);
    }
  } catch (err) {
    // #1178 skive 2: navnet eller beskrivelsen mangler et språk. Meldingen sier hva, og «Fyll inn det som mangler» fyller
    // hullene, lagrer kurset og publiserer på nytt med de samme svarene.
    const gateIssues = courseTextGateIssuesFrom(err);
    if (gateIssues) {
      if (triggerButton) triggerButton.disabled = false;
      showCourseTextGateToast(gateIssues, () => fillCourseTextThenPublish({ courseId, issues: gateIssues, publishItems, triggerButton, versionAnswer }));
      return;
    }
    // 2.209.0: et element ble uferdig mellom forhåndsvisningen og publiseringen. Samme sperrede dialog som før trykket.
    if (await showCoursePublishBlocked(err)) {
      if (triggerButton) triggerButton.disabled = false;
      returnFocusTo(triggerButton);
      return;
    }
    apiErrorToast(err);
    returnFocusTo(triggerButton);
  }
}

// ---------------------------------------------------------------------------
// #1178 skive 2: publiseringsporten for kursets navn og beskrivelse (doc/design/PLAN_1178_KURS_PUBLISERINGSPORT.md)
// ---------------------------------------------------------------------------

/** Feltene og språkene porten fant (`422 course_translation_incomplete`), eller `null` når feilen er en annen. */
function courseTextGateIssuesFrom(err) {
  if (apiErrorCode(err) !== "course_translation_incomplete") return null;
  const issues = apiErrorBody(err)?.details?.issues;
  const usable = Array.isArray(issues)
    ? issues.filter((issue) => (issue?.field === "title" || issue?.field === "description") && Array.isArray(issue.missingLocales) && issue.missingLocales.length > 0)
    : [];
  return usable.length > 0 ? usable : null;
}

/** «Kan ikke publisere — kurset mangler navnet (nynorsk, engelsk). Bruk «Fyll inn …»», med knappen. Som seksjonene. */
function showCourseTextGateToast(issues, fill) {
  const parts = issues.map((issue) => {
    const field = t(issue.field === "title" ? "courses.textGate.fieldTitle" : "courses.textGate.fieldDescription");
    return `${field} (${issue.missingLocales.map((code) => localeLabels[code] ?? code).join(", ")})`;
  });
  const text = `${t("courses.textGate.blocked")} ${parts.join("; ")}. ${t("courses.textGate.hint")}`;
  showToast(text, "error", "", { actionLabel: t("courses.textGate.fill"), onAction: fill });
}

/**
 * Hullene porten fant, fylt inn i en kopi av `values` (`{ title, description }`, kart per språk) med oversettelser fra ett språk
 * som har tekst i alle feltene som mangler noe: bokmål først, så grensesnittspråket. Bare hullene: et språk med tekst beholder
 * den. Svarer `{ values, filled, stillMissing }`, eller `null` når ingen språk har teksten å oversette fra.
 */
async function translateCourseTextGaps(issues, values) {
  const out = cloneCourseLocaleValues(values);
  const fields = [...new Set(issues.map((issue) => issue.field))];
  const has = (field, locale) => String(out[field]?.[locale] ?? "").trim().length > 0;
  const sourceLocale = [...new Set(["nb", currentLocale, "en-GB", "nn"])].find((locale) => fields.every((field) => has(field, locale)));
  if (!sourceLocale) return null;
  const targets = [...new Set(issues.flatMap((issue) => issue.missingLocales))].filter((locale) => locale !== sourceLocale);
  let filled = 0;
  for (const target of targets) {
    const holes = fields.filter((field) => !has(field, target));
    if (holes.length === 0) continue;
    try {
      const result = await apiFetch("/api/admin/content/courses/localize-copy", getHeaders, {
        method: "POST",
        body: JSON.stringify({ ...Object.fromEntries(holes.map((field) => [field, out[field][sourceLocale].trim()])), sourceLocale, targetLocale: target }),
      });
      for (const field of holes) {
        const translated = typeof result?.[field] === "string" ? result[field].trim() : "";
        if (translated) { out[field][target] = translated; filled += 1; }
      }
    } catch {
      // Avgjøres under, av hullene som står igjen.
    }
  }
  const stillMissing = fields.some((field) => targets.some((locale) => !has(field, locale)));
  return { values: out, filled, stillMissing };
}

/** Meldingen etter en utfylling som ikke endte i en publisering. */
function reportCourseTextFill(outcome) {
  if (outcome === "partial") showToast(t("courses.textGate.fillPartial"), "warning");
  else if (outcome === "noSource") showToast(t("courses.textGate.fillNoSource"), "error");
  else showToast(t("courses.textGate.fillFailed"), "error");
}

/**
 * Vei 1 og 2 («Publiser», fra lista eller skjemaet): kurset er ikke publisert, så navn og beskrivelse lagres rett på kurset
 * (`PUT …/:courseId`) med telleren som ble hentet. Har noen andre lagret kurset siden, avviser tjeneren (409), og ingenting
 * endres. Så publiseres kurset på nytt med de samme svarene (versjon, e-posttall).
 */
async function fillCourseTextThenPublish({ courseId, issues, publishItems, triggerButton, versionAnswer }) {
  let outcome;
  try {
    outcome = await runWithWorkDialog(t("courses.textGate.filling"), async () => {
      const body = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}`, getHeaders);
      const course = body?.course ?? null;
      if (!course) return "failed";
      const gaps = await translateCourseTextGaps(issues, {
        title: parseLocalizedFieldValues(course.title),
        description: parseLocalizedFieldValues(course.description),
      });
      if (!gaps) return "noSource";
      if (gaps.filled === 0) return "failed";
      await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}`, getHeaders, {
        method: "PUT",
        body: JSON.stringify({
          title: normalizeLocalizedRequestValue(gaps.values.title),
          description: normalizeLocalizedRequestValue(gaps.values.description),
          expectedRevision: Number.isInteger(course.contentRevision) ? course.contentRevision : 0,
        }),
      });
      return gaps.stillMissing ? "partial" : "saved";
    });
  } catch (err) {
    apiErrorToast(err);
    return;
  }
  if (outcome !== "saved") {
    reportCourseTextFill(outcome);
    if (outcome === "partial") {
      const route = detectRoute();
      if (route.view === "list") await renderListView();
      else await renderDetailView(courseId);
    }
    return;
  }
  await commitCoursePublish(courseId, publishItems, triggerButton, versionAnswer, t("courses.textGate.filled"));
}

// ---------------------------------------------------------------------------
// Publiseringsdialogen (#734, #1164)
// ---------------------------------------------------------------------------

function cascadeItemTypeLabel(type) {
  return type === "SECTION"
    ? (t("adminContent.courses.cascadePublish.sectionLabel") || t("ui.kind.section"))
    : (t("adminContent.courses.cascadePublish.moduleLabel") || t("ui.kind.module"));
}

// #896 S4: translation blockers arrive with `field` + `missingLocales` so they can be rendered in
// the viewer's language.
//
// #980: gaten var kodet RIKTIG for `translation_incomplete` og FEIL for de seks andre kodene på
// samme flate — de falt tilbake på `blocker.message`, som coursePublishService skriver i hardkodet
// bokmål («Modulen er arkivert. Gjenopprett den før du publiserer.»). En innholdsansvarlig med
// konsollet på en-GB (default) fikk altså en engelsk dialog med én norsk linje i; en nn-bruker fikk
// bokmål. Nå slås hver kode opp i den delte tabellen, som denne siden allerede bruker for toaster.
//
// ⚠️ `item_archived` sendes for BÅDE moduler og seksjoner med hver sin norske setning. Koden alene
// kan ikke skille dem — men klienten vet hvilken rad den tegner, så typen sendes inn som variant.
//
// Blokkeringene fra contentValidationService (MCQ_COUNT_FAR_BELOW_BLUEPRINT m.fl.) bærer `params` med tallene, også gjennom
// kurset (#1211), så setningen bygges på leserens språk (#914). Reservekjeden under står igjen for koder som ennå ikke har en nøkkel — den er sømmen som
// gjør et hull synlig i stedet for stille.
function blockerText(blocker, itemType) {
  if (blocker?.code !== "translation_incomplete" || !blocker.field || !Array.isArray(blocker.missingLocales)) {
    // #914: `params` sendes naa med, saa setninger med tall (MCQ_COUNT_*, DISTRACTOR_*) kan
    // lokaliseres. Varianten fra raden beholdes for `item_archived`, som #980 innfoerte.
    const variant = typeof itemType === "string" ? itemType.toLowerCase() : null;
    const known = apiErrorCodeText(blocker?.code ?? null, t, variant ? [variant] : [], blocker?.params ?? null);
    if (known) return known;
    const reason = typeof blocker?.message === "string" ? blocker.message : "";
    if (!reason) return "";
    return tf("adminContent.courses.cascadePublish.blockerUnknown", { reason });
  }
  const mcq = /^mcq\.question(\d+)$/.exec(String(blocker.field));
  const label = mcq
    ? (t("adminContent.courses.cascadePublish.field.mcqQuestion") || "MCQ question {n}").replace("{n}", mcq[1])
    : (t(`adminContent.courses.cascadePublish.field.${blocker.field}`) || blocker.field);
  const template = t("adminContent.courses.cascadePublish.translationBlocker")
    || t("courses.moduleMissingTranslation");
  return template.replace("{field}", label).replace("{locales}", blocker.missingLocales.join(", "));
}

function renderCascadeItemList(items, { showBlockers }) {
  return `<ul class="cascade-publish-list">${(items ?? [])
    .map((item) => {
      const title = escapeHtml(localizedText(item.title) || item.id);
      const badge = `<span class="item-type-badge">${escapeHtml(cascadeItemTypeLabel(item.type))}</span>`;
      const blocked = showBlockers && !item.publishable && Array.isArray(item.blockers) && item.blockers.length > 0;
      const blockerNote = blocked
        ? `<span class="cascade-publish-blocker">${escapeHtml(item.blockers.map((b) => blockerText(b, item.type)).join(" "))}</span>`
        : "";
      // #896 S4: a blocked module needs a way OUT of the dialog, not just an explanation of why
      // it is stuck. Every blocker here — untranslated, archived, no content — is fixed in the
      // module's own workspace, so link straight there. The dialog otherwise offers only "Lukk",
      // leaving the author to find the module by hand.
      // #1170: fra et åpent kurs bærer lenka opphavet, så modulens tilbake fører til kurset (fra kurslista er det ingen).
      const fixLink = blocked && item.type === "MODULE"
        ? ` <a class="cascade-publish-fix" href="${escapeHtml(buildCourseItemHref({ type: "MODULE", refId: item.id }, aktivtKursId))}">${escapeHtml(t("adminContent.courses.cascadePublish.openModule") || t("courses.openModule"))}</a>`
        : "";
      // #1140 etappe 3b: en ny versjon av noe som alt er ute, går med kurset. Den merkes, så den skilles fra det som er nytt.
      const newVersionNote = item.newVersion ? ` <span class="course-lifecycle-note" data-new-version>${escapeHtml(t("courses.edition.newVersionLabel"))}</span>` : "";
      // 2.210.0: en seksjon andre eier, som ikke er publisert, publiseres ikke med kurset og kommer inn skjult (som ved kursets «Publiser»).
      const hiddenNote = item.staysHidden ? ` <span class="course-lifecycle-note" data-stays-hidden>${escapeHtml(t("courses.publish.staysHidden"))}</span>` : "";
      return `<li class="cascade-publish-item${item.publishable ? "" : " is-blocked"}"${item.newVersion ? " data-new-version-item" : ""}${item.staysHidden ? " data-stays-hidden-item" : ""}>${badge} <span class="cascade-publish-item-title">${title}</span>${newVersionNote}${hiddenNote}${blockerNote}${fixLink}</li>`;
    })
    .join("")}</ul>`;
}

/**
 * #1164: publiseringsdialogen for kurset, som et løfte (samme form som `askCourseVersion`). Svarer `{ versionAnswer }` når
 * forfatteren publiserer, og `null` ved Avbryt, Lukk og Esc. Ingenting sendes herfra; kalleren publiserer.
 *
 * Tre utgaver:
 *   - `plain`: alt innholdet er alt publisert (eller kursets «Publiser»). Hvem som ser kurset etterpå, og (#1140 etappe 3b)
 *     de nye versjonene som går ut med kurset (`items`).
 *   - `cascade` (#734): upublisert innhold publiseres sammen med kurset. Lista, hvem som ser det, og (#934) versjonen når
 *     kurset har kursbevis (`versionCourse`).
 *   - `blocked` (#734): noe kan ikke publiseres. Lista med grunnene, og bare «Lukk» (I1).
 */
function openCoursePublishDialog({ mode, items = [], audience = null, versionCourse = null, title = "", confirmLabel = "", text: plainText = "", audienceKeys = "courses.publishDialog" }) {
  const dialog = cascadePublishDialog;
  const titleEl = document.getElementById("cascadePublishTitle");
  const textEl = document.getElementById("cascadePublishText");
  const listEl = document.getElementById("cascadePublishList");
  const audienceEl = document.getElementById("cascadePublishAudience");
  const versionHost = document.getElementById("cascadePublishVersion");
  const confirmBtn = document.getElementById("cascadePublishConfirmBtn");
  const cancelBtn = document.getElementById("cascadePublishCancelBtn");
  if (!dialog || typeof dialog.showModal !== "function" || !confirmBtn || !cancelBtn) {
    // Defensive fallback: without the dialog, do not silently publish.
    showToast(t("courses.publish.unpublishedFirst"), "error");
    return Promise.resolve(null);
  }
  const blocked = mode === "blocked";

  if (titleEl) {
    titleEl.textContent = title || (blocked
      ? (t("adminContent.courses.cascadePublish.blockedTitle") || t("courses.publish.blockedTitle"))
      : mode === "cascade"
        ? (t("adminContent.courses.cascadePublish.confirmTitle") || t("courses.publish.cascadeTitle"))
        : t("courses.publishDialog.title"));
  }
  if (textEl) {
    const text = blocked
      ? (t("adminContent.courses.cascadePublish.blockedText") || t("courses.publish.blockedBody"))
      : mode === "cascade"
        ? (t("adminContent.courses.cascadePublish.confirmText") || t("courses.publish.cascadeBody"))
        : plainText;
    textEl.textContent = text;
    setHidden(textEl, !text);
  }
  // #1140 etappe 3b: også den enkle utgaven viser lista når noe går ut med kurset (de nye versjonene ved «Publiser»).
  if (listEl) listEl.innerHTML = mode === "plain" && items.length === 0 ? "" : renderCascadeItemList(items, { showBlockers: blocked });
  // Hvem som ser kurset, står ikke i den sperrede utgaven: der publiseres ingenting.
  if (audienceEl) {
    audienceEl.innerHTML = blocked ? "" : publishAudienceHtml(audience, audienceKeys);
    setHidden(audienceEl, blocked || !audience);
  }
  const asksVersion = !blocked && versionCourse != null;
  if (versionHost) {
    setHidden(versionHost, !asksVersion);
    if (asksVersion) {
      mountCourseVersionChoice(versionHost, "cascadeCourseVersion", versionCourse);
      const heading = document.createElement("p");
      heading.className = "dialog-text";
      heading.innerHTML = `<strong>${escapeHtml(t("courses.version.pendingHeading"))}</strong><br>${escapeHtml(courseVersionHoldersText(versionCourse))}`;
      versionHost.prepend(heading);
    } else {
      versionHost.innerHTML = "";
    }
  }
  confirmBtn.textContent = confirmLabel || (mode === "cascade"
    ? (t("adminContent.courses.cascadePublish.confirmBtn") || t("courses.publish.cascadeConfirm"))
    : t("courses.publishDialog.confirm"));
  // No primary action when something is un-publishable — only a close action (I1).
  setHidden(confirmBtn, blocked);
  confirmBtn.disabled = false;
  cancelBtn.textContent = blocked
    ? (t("adminContent.courses.cascadePublish.closeBtn") || t("ui.action.close"))
    : (t("adminContent.courses.cascadePublish.cancelBtn") || t("ui.action.cancel"));

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      confirmBtn.removeEventListener("click", onConfirm);
      cancelBtn.removeEventListener("click", onCancel);
      dialog.removeEventListener("close", onClose);
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const onConfirm = () => {
      const versionAnswer = asksVersion ? courseVersionAnswer(versionHost, "cascadeCourseVersion", versionCourse) : undefined;
      // #934 skive 4b: over 200 mottakere uten det ekstra «ja»: dialogen står åpen, og ingenting publiseres.
      if (asksVersion && !versionAnswer) return;
      finish({ versionAnswer });
    };
    const onCancel = () => finish(null);
    // Esc lukker dialogen: det er et nei.
    const onClose = () => finish(null);
    confirmBtn.addEventListener("click", onConfirm);
    cancelBtn.addEventListener("click", onCancel);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    // Fokus på Avbryt: publiseringen kan ikke trekkes tilbake, og Enter skal ikke publisere ved et uhell.
    cancelBtn.focus();
  });
}

// ---------------------------------------------------------------------------
// #1140 etappe 3b: de nye versjonene i kurset går ut med kursets ene «Publiser»
// ---------------------------------------------------------------------------
//
// «Publiser nye versjoner (N)» med svar per kurs (2.101.0, #934 5b) er borte. Kursdetaljen (uten utkast) og utkastet sier hvilke
// nye versjoner forfatteren eier i kurset (`newVersions`: `items`, `leftOut`, `publishable`); de går ut med «Publiser», med
// kursets ene svar. Serveren eier reglene (bare egne, bare moduler kurset står på den nyeste linja av, alt eller ingenting) og
// sammenligner settet skjemaet viste under låsen (`pending_versions_changed`).

let courseNewVersions = null; // `newVersions` for kurset som er åpent, eller null (en annens kurs, eller en eldre tjener)

function courseNewVersionItems() {
  return Array.isArray(courseNewVersions?.items) ? courseNewVersions.items : [];
}

/** De nye versjonene slik dialogene viser dem: som lista fra kaskaden, merket «ny versjon» når elementet alt er ute. */
function newVersionDialogItems(newVersions) {
  return (Array.isArray(newVersions?.items) ? newVersions.items : []).map((item) => ({ ...item, newVersion: item.isNew !== true }));
}

/**
 * Det dialogen sier under lista over det som går ut, som én tekst (tom når det ikke er noe å si):
 *   - hvor mange ANDRE kurs det som går ut som mindre versjon, også når (`otherCourses`, 2.209.0; modulsida sier det samme);
 *   - nye versjoner som står igjen fordi kurset bruker en eldre hovedversjon av modulen (`leftOut`, `older_line`, 2.209.0);
 *   - nye versjoner andre eier, som ikke går ut (`not_owned`).
 */
function newVersionsFootnote(newVersions) {
  const leftOut = Array.isArray(newVersions?.leftOut) ? newVersions.leftOut : [];
  const count = (reason) => leftOut.filter((item) => item?.reason === reason).length;
  const parts = [];
  const others = Number(newVersions?.otherCourses) || 0;
  if (others > 0 && newVersionDialogItems(newVersions).length > 0) {
    parts.push(tf(others === 1 ? "courses.edition.otherCoursesOne" : "courses.edition.otherCoursesMany", { n: others }));
  }
  const older = count("older_line");
  if (older > 0) parts.push(tf(older === 1 ? "courses.edition.olderLineOne" : "courses.edition.olderLineMany", { n: older }));
  const notOwned = count("not_owned");
  if (notOwned > 0) parts.push(tf(notOwned === 1 ? "courses.edition.notOwnedOne" : "courses.edition.notOwnedMany", { n: notOwned }));
  return parts.join(" ");
}

// ---------------------------------------------------------------------------
// #934 skive 3: mindre eller hovedversjon
// ---------------------------------------------------------------------------
//
// Produkteier 2026-11-01 (doc/DESIGN_934.md): når innholdet i et publisert kurs endres, velger
// forfatteren mindre versjon (rettelser — kursbevisene gjelder som før) eller hovedversjon (nytt innhold
// deltakerne må ta). Standard er mindre; hovedversjon krever et bevisst klikk. Har ingen kursbevis for
// kursets nåværende hovedversjon, stilles ikke spørsmålet. Tjeneren eier reglene (og gjør en hovedversjon
// uten kursbevis til mindre); dialogen viser konsekvensen.

// #1171: ingen brikke før første publisering. Kurset har ikke noe «noen gang publisert»-felt (`CourseVersion` får rader bare ved en
// hovedversjon); et kurs som aldri er publisert, står i utkast på v1.0 uten publishedAt. Et ARKIVERT kurs beholder brikken som før:
// på stage 28.11.2026 var 20 av 51 arkiverte kurs v1.0 uten publishedAt, og om de var publisert, kan ikke klienten vite.
// Kjent mangel: et kurs på v1.0 som er avpublisert (utkast igjen), mister brikken.
function courseEverPublished(course) {
  const life = lifecycleOf(course);
  return Boolean(course?.publishedAt) || life !== "draft"
    || (Number(course?.versionMajor) || 1) > 1 || (Number(course?.versionMinor) || 0) > 0;
}

function courseVersionChipHtml(course) {
  if (!courseEverPublished(course)) return "";
  return versionChipHtml(courseVersionLabel(course), { className: "course-version-chip", title: t("courses.version.chipTitle") });
}

/**
 * Kursets innhold er rekkefølgen av moduler og seksjoner (diskusjonsbryteren er ikke innhold). #1140 etappe 3b: og hovedversjonen
 * en modul er tatt i bruk på («Ta i bruk»), som `@3`. Da gir «Ta i bruk» alene «ulagrede endringer» og versjonsspørsmålet.
 */
function courseItemsKey(list) {
  return (list ?? []).map((item) => `${item.type}:${item.refId}${courseItemAdopted(item) ? `@${item.shownMajor}` : ""}`).join("|");
}

/** #1140 etappe 3b: modulen er tatt i bruk på en nyere hovedversjon enn kurset viser nå. Etappe 5b: det samme for en seksjon. */
function courseItemAdopted(item) {
  return Number.isInteger(item?.liveMajor) && Number.isInteger(item.shownMajor) && item.shownMajor > item.liveMajor;
}

/** #1140 etappe 3b: modulen har en nyere hovedversjon enn den kurset står på, og den er ikke tatt i bruk. */
function courseItemNewerMajor(item) {
  if (!item || courseItemAdopted(item) || !Number.isInteger(item.liveMajor) || !Number.isInteger(item.newestMajor)) return null;
  return item.newestMajor > item.liveMajor ? item.newestMajor : null;
}

/** Hovedversjonene fra `GET …/items` og `GET …/draft` (`liveShownMajor`, `shownMajor`, `newestMajor`) på en rad i skjemaet. */
function courseItemMajors(item) {
  if (!item) return {};
  const num = (value) => (Number.isInteger(value) ? value : null);
  return { liveMajor: num(item.liveShownMajor), shownMajor: num(item.shownMajor), newestMajor: num(item.newestMajor) };
}

/**
 * Hva lagringen endrer: lagt til, tatt ut, flyttet (det som må flyttes for å gå fra før til nå), og (#1140 etappe 3b) moduler
 * som får ny hovedversjon («Ta i bruk»).
 */
function courseItemChanges(beforeKey, afterList) {
  const afterKey = courseItemsKey(afterList);
  const split = (key) => (key ? key.split("|") : []);
  const base = (entry) => entry.split("@")[0];
  const beforeEntries = split(beforeKey);
  const afterEntries = split(afterKey);
  const beforeMajor = new Map(beforeEntries.map((entry) => [base(entry), entry]));
  const adoptedEntries = afterEntries.filter((entry) => entry.includes("@") && beforeMajor.has(base(entry)) && beforeMajor.get(base(entry)) !== entry);
  const adopted = adoptedEntries.length;
  // #1140 etappe 5b: er en seksjon blant dem, sier dialogen «element», ikke «modul».
  const adoptedSections = adoptedEntries.filter((entry) => entry.startsWith("SECTION:")).length;
  const before = beforeEntries.map(base);
  const after = afterEntries.map(base);
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const a = before.filter((key) => afterSet.has(key));
  const b = after.filter((key) => beforeSet.has(key));
  // Lengste felles delsekvens: det som står i samme innbyrdes rekkefølge. Resten er flyttet.
  const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      lcs[i][j] = a[i - 1] === b[j - 1] ? lcs[i - 1][j - 1] + 1 : Math.max(lcs[i - 1][j], lcs[i][j - 1]);
    }
  }
  return {
    added: after.filter((key) => !beforeSet.has(key)).length,
    removed: before.filter((key) => !afterSet.has(key)).length,
    moved: a.length - lcs[a.length][b.length],
    adopted,
    adoptedSections,
  };
}

/**
 * Spør forfatteren før et publisert kurs med kursbevis lagres med endret innhold.
 * Gir svaret (`{ version: "major" | "minor", confirmEmailRecipients? }`, se `courseVersionAnswer`), eller null når
 * forfatteren avbryter (da lagres ingenting).
 *
 * #1140 etappe 2: «Publiser utkastet» bruker den samme dialogen, med knappen «Publiser som {x.y}» (`saveKey`).
 * #1140 etappe 3b: kursets ene «Publiser» viser også de nye versjonene som går ut med kurset (`newVersions`).
 */
function askCourseVersion(course, changes, { saveKey = "courses.version.save", audience = null, newVersions = null } = {}) {
  const dialog = document.getElementById("courseVersionDialog");
  const host = document.getElementById("courseVersionChoiceHost");
  const saveBtn = document.getElementById("courseVersionSaveBtn");
  const cancelBtn = document.getElementById("courseVersionCancelBtn");
  if (!dialog || !host || !saveBtn || !cancelBtn || typeof dialog.showModal !== "function") return Promise.resolve({ version: "minor" });

  const parts = [];
  if (changes.added > 0) parts.push(tf("courses.version.added", { n: changes.added }));
  if (changes.removed > 0) parts.push(tf("courses.version.removed", { n: changes.removed }));
  if (changes.moved > 0) parts.push(tf("courses.version.moved", { n: changes.moved }));
  if (changes.adopted > 0) {
    const key = changes.adoptedSections > 0 ? "courses.version.adoptedItems" : "courses.version.adopted";
    parts.push(tf(`${key}${changes.adopted === 1 ? "One" : "Many"}`, { n: changes.adopted }));
  }
  const newItems = newVersionDialogItems(newVersions);
  if (newItems.length > 0) parts.push(tf(newItems.length === 1 ? "courses.version.newVersionsOne" : "courses.version.newVersionsMany", { n: newItems.length }));
  document.getElementById("courseVersionTitle").textContent = t("courses.version.dialogTitle");
  document.getElementById("courseVersionText").textContent = [
    tf("courses.version.intro", { title: localizedText(course.title) || course.id, version: courseVersionLabel(course).slice(1) }),
    courseVersionHoldersText(course),
    parts.length > 0 ? tf("courses.version.changes", { list: parts.join(", ") }) : "",
    newVersionsFootnote(newVersions),
  ].filter(Boolean).join(" ");
  // #1140 etappe 3b: hvilke nye versjoner som går ut, som lista i publiseringsdialogen.
  const listEl = document.getElementById("courseVersionList");
  if (listEl) {
    listEl.innerHTML = newItems.length > 0 ? renderCascadeItemList(newItems, { showBlockers: false }) : "";
    setHidden(listEl, newItems.length === 0);
  }
  // #1164: ved «Publiser utkastet» sier den samme dialogen hvem som ser kurset etterpå (to dialoger etter hverandre ville spurt
  // to ganger om én handling). Lagringen sender ingen `audience`, og da står avsnittet skjult.
  const audienceEl = document.getElementById("courseVersionAudience");
  if (audienceEl) {
    audienceEl.innerHTML = publishAudienceHtml(audience, "courses.publishDialog");
    setHidden(audienceEl, !audience);
  }
  cancelBtn.textContent = t("courses.version.cancel");
  const minor = Number.isInteger(course.versionMinor) ? course.versionMinor : 0;
  mountCourseVersionChoice(host, "courseVersionChoice", course, (choice) => {
    saveBtn.textContent = tf(saveKey, { next: choice === "major" ? `${course.versionMajor + 1}.0` : `${course.versionMajor}.${minor + 1}` });
  });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      saveBtn.removeEventListener("click", onSave);
      cancelBtn.removeEventListener("click", onCancel);
      dialog.removeEventListener("close", onClose);
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const onSave = () => {
      // #934 skive 4b: over 200 mottakere uten det ekstra «ja»: dialogen står, og ingenting lagres.
      const answer = courseVersionAnswer(host, "courseVersionChoice", course);
      if (answer) finish(answer);
    };
    const onCancel = () => finish(null);
    // Esc lukker dialogen: det er et nei, ikke et «mindre».
    const onClose = () => finish(null);
    saveBtn.addEventListener("click", onSave);
    cancelBtn.addEventListener("click", onCancel);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    host.querySelector("input[value='minor']")?.focus();
  });
}

// ---------------------------------------------------------------------------
// ── LIST VIEW ─────────────────────────────────────────────────────────────
// ---------------------------------------------------------------------------

// #1046: lista er den felles listesida (list-page.js). Her ligger bare oppskriften for kurs.
let listPage = null;

/** Temaene kursene i lista har, én gang hver, alfabetisk på leserens språk. */
function courseThemesInList(courses) {
  const seen = new Map();
  for (const course of courses) {
    for (const theme of course.themes ?? []) if (theme?.id && !seen.has(theme.id)) seen.set(theme.id, { id: theme.id, name: theme.name ?? theme.id });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, intlLocale(currentLocale), { numeric: true, sensitivity: "base" }));
}

function courseRowModel(course) {
  return deriveCourseListRows([course], { localizeTitle: localizedText, formatDate })[0];
}

/**
 * #1140 etappe 3c (punkt 5): merket «Ny hovedversjon» i kurslista, når en modul i kurset har en nyere hovedversjon enn kurset står
 * på. Tallet regnes av tjeneren (`newerModuleMajors`, samme regel som raden i kursbyggeren), og er 0 for kurs du ikke forvalter og for
 * arkiverte. Teksten sier hva du gjør: åpne kurset og «Ta i bruk» på raden.
 */
function newerMajorChipHtml(course) {
  // #1140 etappe 5b: seksjoner teller med (`newerSectionMajors`). Er en seksjon blant dem, sier teksten «element».
  const sections = Number(course?.newerSectionMajors) || 0;
  const n = (Number(course?.newerModuleMajors) || 0) + sections;
  if (n <= 0) return "";
  const key = sections > 0 ? "courses.list.newerMajorItemsHint" : "courses.list.newerMajorHint";
  const hint = n === 1 ? t(`${key}One`) : tf(`${key}Many`, { n });
  return ` <span class="status-chip" data-newer-major="${n}" title="${escapeHtml(hint)}">${escapeHtml(t("courses.list.newerMajor"))}<span class="sr-only">. ${escapeHtml(hint)}</span></span>`;
}

function getListPage() {
  if (listPage) return listPage;
  listPage = createListPage({
    host: pageContent,
    ids: { tbody: "coursesTableBody", search: "coursesSearch" },
    texts: {
      title: t("courses.title"), lead: t("courses.lead"),
      searchPlaceholder: t("courses.searchPlaceholder"), searchLabel: t("courses.searchLabel"), filterGroupLabel: t("courses.filterGroupLabel"),
      courseFilterLabel: t("courses.themeFilter.label"), courseFilterAll: t("courses.themeFilter.all"), courseFilterNone: t("courses.themeFilter.none"),
      empty: t("courses.empty"), emptyFiltered: t("courses.emptyFiltered"), loadError: t("courses.loadError"), more: t("form.more"),
    },
    headerActions: [
      { id: "importCoursePackageBtn", label: t("courses.importCourse") },
      { id: "newCourseBtn", label: t("courses.newCourse"), kind: "primary", href: "/admin-content/courses/new" },
    ],
    headerExtraHtml: `<input id="importCoursePackageFile" type="file" accept="application/json,.json" hidden />`,
    // #705-UX(A): filter-piller (Alle/Aktive/Publiserte/Arkiverte) likt modul-biblioteket.
    filters: { options: [["all", t("ui.filter.all")], ["active", t("ui.filter.active")], ["published", t("ui.filter.published")], ["archived", t("ui.filter.archived")]], initial: "active" },
    // #1046 B1: søk på navn (alle språk) og ID, som på Moduler.
    search: { matches: (c, q) => {
      const titles = c.title && typeof c.title === "object" ? Object.values(c.title) : [c.title, localizedText(c.title)];
      return titles.some((v) => String(v ?? "").toLowerCase().includes(q)) || String(c.id ?? "").toLowerCase().includes(q);
    } },
    sort: { key: "title", dir: "asc", locale: () => currentLocale },
    // 2.102.0: filter på tema, med samme velger som kursfilteret på Moduler og Seksjoner.
    courseFilter: { coursesOf: (c) => (c.themes ?? []).map((theme) => ({ id: theme.id, title: theme.name })) },
    // 2.126.0: etter tema eller alfabetisk, som «Mine kurs» (produkteier 2026-11-01). Temaene står
    // alfabetisk på leserens språk; kurs uten tema samles sist.
    grouping: {
      groups: () => courseThemesInList(listPage?.items ?? []),
      groupsOf: (c) => c.themes ?? [],
      texts: () => ({
        label: t("courses.view.label"), byGroup: t("courses.view.byTheme"), alphabetical: t("courses.view.alphabetical"),
        other: t("courses.view.noTheme"),
        count: (n) => (n === 1 ? t("courses.view.countOne") : tf("courses.view.countMany", { n })),
      }),
    },
    columns: [
      // #1094: plasseringen i «Mine kurs» som merke ved navnet — forfatteren slipper å åpne hvert kurs
      // for å se den. Et merke, ikke en kolonne: lista skal ikke bli bredere enn ramma (#1084).
      { key: "title", label: t("ui.name"), className: "col-title", sortValue: (c) => courseRowModel(c).title, render: (c, { view }) => escapeHtml(courseRowModel(c).title)
        // #1153: «Kopi av «…»» og antallet kopier.
        + copyListNoteHtml(c, { hrefFor: courseHref, t, tf })
        + (Number.isInteger(c.sortOrder) ? ` <span class="status-chip course-placement-chip" title="${escapeHtml(t("courses.sortOrder"))}">${escapeHtml(tf("courses.list.placement", { n: c.sortOrder }))}</span>` : "")
        // Alfabetisk står temaene under navnet; etter tema sier overskriften det.
        + (view === "alphabetical" && (c.themes ?? []).length > 0 ? `<span class="list-group-themes">${escapeHtml(c.themes.map((theme) => theme.name).join(" · "))}</span>` : "") },
      // #934 skive 3: versjonen ved statusen («v3.2») — et merke, ikke en kolonne (#1084).
      { key: "status", label: t("ui.status"), className: "col-status", render: (c, ctx) => lifecycleBadge(c, t, { versionChip: courseVersionChipHtml(c) }) + newerMajorChipHtml(c) + (ctx.filter === "archived" ? retentionLineHtml(c, "course", t, currentLocale) : "") },
      { key: "level", label: t("ui.certLevel"), className: "col-level", render: (c) => certBadge(c.certificationLevel) },
      { key: "moduleCount", label: t("courses.col.moduleCount"), className: "col-module-count", sortValue: (c) => c.moduleCount ?? 0, render: (c) => String(c.moduleCount ?? 0) },
      { key: "inProgress", label: t("courses.col.inProgress"), className: "col-inprogress", title: t("courses.col.inProgressHint"), sortValue: (c) => c.inProgressCount ?? 0, render: (c) => (c.inProgressCount > 0 ? String(c.inProgressCount) : "–") },
      { key: "updatedAt", label: t("ui.lastChanged"), className: "col-updated", sortValue: (c) => c.updatedAt ?? "", render: (c) => escapeHtml(courseRowModel(c).updatedLabel) },
    ],
    rowId: (c) => c.id,
    actions: (c) => {
      const course = courseRowModel(c);
      const lifecycle = lifecycleOf(c);
      const cid = escapeHtml(course.courseId);
      const ctitle = escapeHtml(course.title);
      // #787 slice 5: eier/admin styrer om rediger/livssyklus-handlingene vises (speiler eierskaps-vakta).
      const canManage = course.canManage !== false;
      // #1165 (produkteier 14.11.2026, «Produsenter bør kunne se hverandres innhold»): den som ikke eier kurset, kan åpne det for å
      // lese (skjemaet er skrivebeskyttet) og eksportere det (lesing, #1031). Bare det hen kan gjøre, står i raden; merket sier
      // at endringene er eiernes.
      const openLink = `<a href="/admin-content/courses/${encodeURIComponent(course.courseId)}" class="row-action-btn">${escapeHtml(t("ui.action.open"))}</a>`;
      const exportBtn = `<button class="row-action-btn" data-action="export" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.export"))}</button>`;
      // #1169 skive 4b: «Dupliser» — et nytt kurs med de samme modulene og seksjonene. Også for den som ikke eier kurset (kopien er
      // hens egen), ikke for et arkivert (tjeneren nekter også).
      const duplicateBtn = lifecycle === "archived" ? "" : `<button class="row-action-btn" data-action="duplicate" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.duplicate"))}</button>`;
      // #1169 skive 3 (doc/DECISIONS.md 28.11.2026): raden har hodets regel — Åpne · hovedhandlingen · «Mer» i fast rekkefølge.
      if (!canManage) {
        return {
          primary: [openLink],
          more: [duplicateBtn, exportBtn],
          after: [`<span class="row-readonly-note" title="${escapeHtml(t("adminContent.courses.row.noAccessTitle"))}">${escapeHtml(t("adminContent.courses.row.noAccess"))}</span>`],
        };
      }
      // #705: samme handlings-rekkefølge som modul/seksjon — Publiser⇄Avpubliser, Arkiver⇄Gjenopprett.
      // Publiser vises bare for et utkast som har innhold (samme krav som canPublishCourse i detaljvisningen).
      const publishToggle = lifecycle === "archived" ? ""
        : isLiveLifecycle(lifecycle)
          ? `<button class="row-action-btn" data-action="unpublish" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.unpublish"))}</button>`
          : (course.moduleCount > 0 ? `<button class="row-action-btn" data-action="publish" data-course-id="${cid}">${escapeHtml(t("ui.action.publish"))}</button>` : "");
      // #705-UX: Slett vises kun for arkiverte elementer (terminal steg etter arkivering).
      const archiveToggle = lifecycle === "archived"
        ? `<button class="row-action-btn" data-action="restore" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.restore"))}</button>`
        : `<button class="row-action-btn" data-action="archive" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.archive"))}</button>`;
      const deleteBtn = lifecycle === "archived"
        ? `<button class="row-action-btn destructive" data-action="delete" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.delete"))}</button>`
        : "";
      // #762: ADMINISTRATOR-only destructive cleanup — slett kurset + moduler/seksjoner som kun brukes
      // her. Delt innhold beholdes. Skjult for ikke-ADMINISTRATOR (rollen løses fra /api/me).
      // #1151 skive 3b/3c: bare for et arkivert kurs — tjeneren krever det (`delete_requires_archived`), som for «Slett».
      const cascadeDeleteBtn = isAdministrator() && lifecycle === "archived"
        ? `<button class="row-action-btn destructive" data-action="cascade-delete" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("courses.deleteWithContent"))}</button>`
        : "";
      // Hovedhandlingen: Publiser (et utkast med innhold) eller Gjenopprett (arkivert). Avpubliser og Arkiver står under «Mer».
      // «Publiser utkastet» er en lenke til kursets hode, som spør om versjonen (skive 4a).
      const live = isLiveLifecycle(lifecycle);
      // #1169 skive 4: et publisert kurs med et utkast får «Publiser utkastet» her også. Lenka åpner kurset og kjører hodets knapp.
      const publishDraftLink = lifecycle === "published_with_draft"
        ? `<a href="/admin-content/courses/${encodeURIComponent(course.courseId)}?publishDraft=1" class="row-action-btn" data-action-link="publish-draft">${escapeHtml(t("courses.edition.publishAction"))}</a>`
        : "";
      // #1169 skive 4c: «Døp om» først i «Mer», som modul og seksjon. Ikke for et arkivert kurs.
      const renameBtn = lifecycle === "archived" ? "" : `<button class="row-action-btn" data-action="rename" data-course-id="${cid}">${escapeHtml(t("ui.action.rename"))}</button>`;
      return {
        primary: [openLink, lifecycle === "archived" ? archiveToggle : (live ? publishDraftLink : publishToggle)],
        more: [renameBtn, duplicateBtn, exportBtn, live ? publishToggle : "", lifecycle === "archived" ? "" : archiveToggle, deleteBtn, cascadeDeleteBtn],
      };
    },
    emptyHtml: () => `
      <div class="empty-state">
        <p class="empty-state-title">${escapeHtml(t("courses.emptyTitle"))}</p>
        <p class="empty-state-text">${escapeHtml(t("courses.emptyHint"))}</p>
        <a href="/admin-content/courses/new" class="btn btn-primary">${escapeHtml(t("courses.create"))}</a>
      </div>`,
    load: async () => (await apiFetch("/api/admin/content/courses", getHeaders)).courses ?? [],
    // #1152 skive 4b-2: slettedatoen regnes bare når «Arkiverte» er valgt (produkteier 14.11.2026, etter stage 2.162.0).
    lazyFields: { filter: "archived", fields: ["retention"], load: async () => (await apiFetch("/api/admin/content/courses?includeRetention=1", getHeaders)).courses ?? [] },
    describeError: (err) => apiErrorText(err),
    onAction: (action, id, btn, item, event) => (action === "rename" ? omdopKursIRad(id, btn, item) : handleListTableClick(event, btn)),
    afterRender: () => {
      document.getElementById("importCoursePackageFile")?.addEventListener("change", handleImportCoursePackageFile);
      document.getElementById("importCoursePackageBtn")?.addEventListener("click", () => {
        document.getElementById("importCoursePackageFile")?.click();
      });
    },
  });
  return listPage;
}

/**
 * #1169 skive 4c (doc/design/PLAN_1169_4B_DUPLISER_KURS.md, § 6): døp om kurset i raden, på språket lista viser. Redigeringen
 * starter fra navnet som blir publisert: utkastets tittel når et utkast har en (`draftTitle`), ellers kursets. HELE språkkartet
 * sendes, med den lagrede teksten raden viste (`expectedTitle`). Et publisert kurs får navnet i utkastet (tjeneren avgjør).
 */
function omdopKursIRad(courseId, btn, item) {
  const rad = btn?.closest("tr");
  if (!rad || !item) return;
  const lagret = typeof item.draftTitle === "string" ? item.draftTitle : item.title;
  const kart = lagretTittelkart(lagret);
  startOmdoping({
    rad,
    gjeldendeTittel: kart[currentLocale] ?? "",
    visningsspraak: currentLocale,
    spraakNavn: localeLabels[currentLocale] ?? currentLocale,
    tf,
    onCancel: () => getListPage().renderTable(),
    onSave: async (nyTittel, spraak) => {
      try {
        const body = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/title`, getHeaders, {
          method: "PATCH",
          body: JSON.stringify({ title: { ...kart, [spraak]: nyTittel }, expectedTitle: lagret }),
        });
        if (body?.renamedIn === "draft") showToast(t("courses.renameSavedDraft"), "success");
        else if (body?.renamedIn === "course") showToast(t("ui.rename.saved"), "success");
        renderListView();
      } catch (err) {
        apiErrorToast(err);
        if (["course_changed", "course_draft_changed", "course_draft_unreadable", "course_has_draft"].includes(apiErrorCode(err))) renderListView();
        else getListPage().renderTable();
      }
    },
  });
}

/** #1153: adressen til et kurs, for «Kopi av» og «Kopiert til». */
function courseHref(id) {
  return `/admin-content/courses/${encodeURIComponent(id)}`;
}

async function renderListView() {
  pageContent.innerHTML = `<div class="page-loading">${escapeHtml(t("courses.loadingCourses"))}</div>`;
  await getListPage().reload().catch(() => undefined);
}

// #433 phase 4b — course export download. Calls /export-package and saves the
// versioned envelope as a JSON file the destination environment can import.
// Pakka bygges på tjeneren og tar noen sekunder for et stort kurs; knappen viser at den jobber
// (produkteier 2026-11-01: «det går 2–3 sekunder før noe skjer»).
// Etter tema står et kurs med flere tema én gang per tema, med hver sin knapp. Låsen gjelder kurset,
// ikke knappen: alle kursets eksportknapper er opptatt til fila er lastet ned.
const exportingCourses = new Set();
function exportCoursePackage(courseId, courseTitle, btn) {
  if (exportingCourses.has(courseId)) return Promise.resolve();
  exportingCourses.add(courseId);
  const siblings = [...document.querySelectorAll(`[data-action="export"][data-course-id="${CSS.escape(courseId)}"]`)].filter((b) => b !== btn);
  for (const b of siblings) { b.disabled = true; b.setAttribute("aria-busy", "true"); }
  return runWithBusyButton(btn, () => downloadCoursePackage(courseId, courseTitle)).finally(() => {
    exportingCourses.delete(courseId);
    for (const b of siblings) { b.disabled = false; b.removeAttribute("aria-busy"); }
  });
}

async function downloadCoursePackage(courseId, courseTitle) {
  try {
    const body = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/export-package`, getHeaders);
    const envelope = body?.envelope ?? null;
    if (!envelope) throw new Error(t("courses.exportEmpty"));
    const safeTitle = String(courseTitle ?? "course").replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "course";
    const filename = `course-${safeTitle}-${new Date().toISOString().slice(0, 10)}.json`;
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    // 2.225.0: bilder som ikke fantes i bildelageret, er utelatt fra fila. Forfatteren får vite hvilke.
    const missing = missingAssetsNotice(envelope, tf);
    if (missing) showToast(tf("courses.exported", { title: courseTitle }), "warning", missing);
    else showToast(tf("courses.exported", { title: courseTitle }));
  } catch (error) {
    const described = describeApiError(error, t);
    showToast(tf("adminContent.courses.exportFailed", { reason: described.headline }), "error", described.detail);
  }
}

// #433 phase 4b — course import from file. POSTs envelope to /courses/import
// with mode=createNew, re-renders the list, and navigates to the new course.
async function handleImportCoursePackageFile(event) {
  const target = event.target;
  const file = target?.files?.[0] ?? null;
  if (!file) return;
  // #1151 skive 3c: hvilket valg forfatteren tok, for meldingen når oppdateringen avvises.
  let chosen = null;
  try {
    const text = await file.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch (parseError) {
      throw new Error(`Filen er ikke gyldig JSON: ${parseError instanceof Error ? parseError.message : "ukjent feil"}`);
    }
    // #1095: fila kan bære kursets id fra en eksport i dette miljøet. Finnes kurset her, velger
    // forfatteren: oppdatere det (nye versjoner legges klar, ingenting publiseres) eller importere
    // som nytt kurs. En fil fra et annet miljø peker på et kurs som ikke finnes, og går som før.
    const originCourseId = payload?.course?.course?.origin?.courseId;
    const existing = originCourseId ? await findImportTargetCourse(originCourseId) : null;
    // #1165: kurset kan nå leses av alle forfattere. Den som ikke kan endre det, kan bare importere fila som nytt kurs, som før
    // (før svarte lesingen 403, og fila gikk som nytt kurs).
    const choice = existing && existing.canManage !== false ? await askImportChoice(existing) : "createNew";
    chosen = choice;
    if (choice === "cancel") return;
    if (choice === "updateExisting") {
      // 2.101.2: en kursimport kan ta minutter — vis at det jobbes, og sperr siden imens.
      const updated = await runWithWorkDialog(t("adminContent.work.importCourse"), () => apiFetch("/api/admin/content/courses/import", getHeaders, {
        method: "POST",
        body: JSON.stringify({ payload, mode: "updateExisting", targetId: originCourseId }),
      }), { detail: t("adminContent.work.detail") });
      if (!updated?.courseId) throw new Error(t("courses.importNoId"));
      const s = updated.summary ?? {};
      // Oppsummeringen skal leses på kurssiden, ikke forsvinne med denne siden.
      // #1140 etappe 4b: elementer andre eier, som fila endret, er klonet. Navnene står i fila (elementets `origin` er originalen).
      const cloned = Array.isArray(s.clonedIds) ? s.clonedIds : [];
      const fileItems = Array.isArray(payload?.course?.course?.items) ? payload.course.course.items : [];
      const clonedNames = cloned.map((clone) => {
        const item = fileItems.find((entry) => (entry?.origin?.moduleId ?? entry?.origin?.sectionId) === clone?.originalId);
        return localizedText(item?.module?.module?.title ?? item?.section?.title) || clone?.originalId;
      }).filter(Boolean);
      const details = [
        clonedNames.length > 0 ? tf("adminContent.courses.updatedCloned", { names: clonedNames.map((name) => `«${name}»`).join(", ") }) : "",
        importCueDetail(updated),
        // 2.225.0: fila kan mangle bilder som ikke fantes i bildelageret da den ble laget.
        missingAssetsNotice(payload, tf, "import") ?? "",
      ].filter(Boolean);
      // Meldingen er en advarsel bare når noe av det over står der, som før.
      const tone = details.length > 0 ? "warning" : "success";
      // #1140 etappe 4b: et publisert kurs fikk alt inn i utkastet (`draft` i svaret), og ingenting endres for deltakerne før
      // «Publiser». Et upublisert kurs er skrevet rett i; der går de nye versjonene ut med kursets «Publiser» (etappe 3b).
      if (updated.draft) details.unshift(t("adminContent.courses.updatedToDraft"));
      else if ((s.updatedSections ?? 0) + (s.updatedModules ?? 0) > 0) details.push(t("courses.edition.importHint"));
      queueToast(
        tf("adminContent.courses.updated", {
          updated: (s.updatedSections ?? 0) + (s.updatedModules ?? 0),
          created: (s.createdSections ?? 0) + (s.createdModules ?? 0),
          removed: (s.removedSections ?? 0) + (s.removedModules ?? 0),
        }),
        tone,
        details.join(" "),
      );
      window.location.href = `/admin-content/courses/${encodeURIComponent(updated.courseId)}`;
      return;
    }
    const result = await runWithWorkDialog(t("adminContent.work.importCourse"), () => apiFetch("/api/admin/content/courses/import", getHeaders, {
      method: "POST",
      body: JSON.stringify({ payload, mode: "createNew" }),
    }), { detail: t("adminContent.work.detail") });
    if (!result?.courseId) throw new Error(t("courses.importNoId"));
    // ⚠️ #957/#996: responsen BÆRER forklaringen; her ble den kastet.
    //
    // Forfatteren fikk «Kurs importert» og ble sendt til et kurs som lå som utkast, uten et ord om
    // hvorfor. Serveren regnet ut `heldBackByTranslationGate`, brukte det til å holde kurset
    // tilbake, og rapporterte det — og så leste ingen det. Et flagg ingen leser er samme klasse som
    // en vakt som ikke kjører.
    //
    // Teksten sier også hva forfatteren skal GJØRE. «Lagret som utkast» uten neste steg er en
    // beskjed om systemets tilstand, ikke hjelp.
    const count = result.moduleIds?.length ?? 0;
    // #1095: samme for disse — de ble vist og navigert bort fra i samme øyeblikk.
    // #1119: tester der svaret kan røpe seg følger med i samme melding — det er bare plass til én.
    // 2.225.0: bilder fila mangler (de fantes ikke i bildelageret da den ble laget) står i samme melding.
    const cueDetail = [importCueDetail(result), missingAssetsNotice(payload, tf, "import") ?? ""].filter(Boolean).join(" ");
    if (result.heldBackByTranslationGate) {
      queueToast(tf("adminContent.courses.importedHeldBack", { count }), "warning", cueDetail);
    } else {
      queueToast(tf("adminContent.courses.imported", { count }), cueDetail ? "warning" : "success", cueDetail);
    }
    window.location.href = `/admin-content/courses/${encodeURIComponent(result.courseId)}`;
  } catch (error) {
    const rejected = chosen === "updateExisting" ? importUpdateRejectedText(error) : null;
    if (rejected) {
      showToast(rejected, "error");
      return;
    }
    const d = describeImportError(error, {
      notAnEnvelope: t("adminContent.courses.importNotAnEnvelope"),
    }, t);
    showToast(tf("adminContent.courses.importFailed", { reason: d.headline }), "error", d.detail);
  } finally {
    target.value = "";
  }
}

/**
 * #1151 skive 3c: «Oppdater dette kurset» avvist fordi kurset, eller en modul eller seksjon fila ville endret, er arkivert.
 * Den felles setningen sier «gjenopprett det først»; her finnes også en vei til — fila kan importeres som nytt kurs, og
 * det sier meldingen. Null for alle andre avslag (de går gjennom `describeImportError` som før).
 */
function importUpdateRejectedText(error) {
  const code = apiErrorCode(error);
  if (code === "course_archived") return t("adminContent.courses.importArchivedCourse");
  if (code === "module_archived" || code === "section_archived") return t("adminContent.courses.importArchivedItem");
  return null;
}

// #1119: «3 tester har spørsmål som … — Tittel: Spørsmål 2 … Tittel: …», eller "" når ingen har funn.
// #1122: og moduler med kriterier som ikke beskriver skalaen, i samme detalj.
// #1128: og seksjoner med bilder som bare har en tittel som alt-tekst.
function importCueDetail(result) {
  const titleOf = (title) => (typeof title === "string" ? title : pickLocalizedText(title, currentLocale));
  const cue = describePackageCueWarnings(result?.cueWarnings, t, tf, titleOf);
  const rubric = describePackageCueWarnings(result?.rubricWarnings, t, tf, titleOf, describeRubricWarnings);
  const alt = describePackageCueWarnings(result?.altWarnings, t, tf, titleOf, describeAltWarnings);
  return [
    cue.length > 0 ? `${tf("mcqCue.importedCourse", { count: cue.length })} ${cue.join(" ")}` : "",
    rubric.length > 0 ? `${tf("rubricCheck.importedCourse", { count: rubric.length })} ${rubric.join(" ")}` : "",
    alt.length > 0 ? `${tf("altCheck.importedCourse", { count: alt.length })} ${alt.join(" ")}` : "",
  ].filter(Boolean).join(" ");
}

// #1095: finnes kurset fila peker på, i dette miljøet — og får forfatteren se det? 404 og 403 er
// begge «nei»: da importeres fila som nytt kurs, slik den alltid ble. Alt annet (500, nettverk)
// er IKKE «nei»: da vet vi ikke, og å importere som nytt kurs ville lage et duplikat av et kurs
// som finnes. Feilen går videre og importen stopper med melding.
async function findImportTargetCourse(courseId) {
  try {
    const body = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}`, getHeaders);
    return body?.course ?? null;
  } catch (error) {
    if (error?.status === 404 || error?.status === 403) return null;
    throw error;
  }
}

/**
 * Spør forfatteren: oppdater kurset fila hører til, importer som nytt, eller avbryt.
 *
 * #1151 skive 3c: et arkivert kurs kan ikke oppdateres (tjeneren avviser med `course_archived`, men først etter at bildene i
 * fila er lastet opp). Da står ikke «Oppdater dette kurset» i dialogen; teksten sier hvorfor og hva som går: gjenopprett
 * kurset, eller importer som nytt. Har et aktivt kurs arkiverte moduler, sier dialogen at oppdateringen kan bli avvist
 * (tjeneren avviser hele importen hvis fila endrer en av dem). Seksjonene ser ikke klienten her; avslaget dekker dem
 * (`importUpdateRejectedText`).
 */
function askImportChoice(course) {
  const dialog = document.getElementById("courseImportChoiceDialog");
  if (!dialog || typeof dialog.showModal !== "function") return Promise.resolve("createNew");
  const title = localizedText(course.title) || course.id;
  const archived = lifecycleOf(course) === "archived";
  const titleEl = document.getElementById("courseImportChoiceTitle");
  if (titleEl) titleEl.textContent = t(archived ? "adminContent.courses.importChoice.archivedTitle" : "adminContent.courses.importChoice.title");
  const textEl = document.getElementById("courseImportChoiceText");
  if (textEl) {
    const archivedModules = archived ? 0 : (course.modules ?? []).filter((m) => m?.moduleArchivedAt).length;
    textEl.textContent = archived
      ? tf("adminContent.courses.importChoice.archivedText", { title })
      : [
        tf("adminContent.courses.importChoice.text", { title }),
        archivedModules > 0 ? t("adminContent.courses.importChoice.archivedItems") : "",
      ].filter(Boolean).join(" ");
  }
  setHidden(document.getElementById("courseImportUpdateBtn"), archived);
  return new Promise((resolve) => {
    const done = (value) => {
      dialog.removeEventListener("close", onClose);
      updateBtn?.removeEventListener("click", onUpdate);
      createBtn?.removeEventListener("click", onCreate);
      cancelBtn?.removeEventListener("click", onCancel);
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const updateBtn = document.getElementById("courseImportUpdateBtn");
    const createBtn = document.getElementById("courseImportCreateBtn");
    const cancelBtn = document.getElementById("courseImportCancelBtn");
    const onUpdate = () => done("updateExisting");
    const onCreate = () => done("createNew");
    const onCancel = () => done("cancel");
    const onClose = () => done("cancel");
    updateBtn?.addEventListener("click", onUpdate);
    createBtn?.addEventListener("click", onCreate);
    cancelBtn?.addEventListener("click", onCancel);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
  });
}

function handleListTableClick(event, btn = event.target.closest("[data-action]")) {
  if (!btn) return;
  if (btn.dataset.action === "publish") {
    publishCourseInAdmin(btn.dataset.courseId, btn);
    return;
  }
  if (btn.dataset.action === "export") {
    exportCoursePackage(btn.dataset.courseId, btn.dataset.courseTitle, btn);
    return;
  }
  if (btn.dataset.action === "duplicate") {
    duplicateCourseInAdmin(btn.dataset.courseId, btn.dataset.courseTitle, btn);
    return;
  }
  if (btn.dataset.action === "unpublish") {
    unpublishCourseInAdmin(btn.dataset.courseId, btn.dataset.courseTitle, btn);
    return;
  }
  if (btn.dataset.action === "archive") {
    archiveCourseInAdmin(btn.dataset.courseId, btn.dataset.courseTitle, btn);
    return;
  }
  if (btn.dataset.action === "restore") {
    restoreCourseInAdmin(btn.dataset.courseId, btn.dataset.courseTitle, btn);
    return;
  }
  if (btn.dataset.action === "delete") {
    openDeleteDialog(btn.dataset.courseId, btn.dataset.courseTitle, btn);
    return;
  }
  if (btn.dataset.action === "cascade-delete") {
    openCascadeDeleteDialog(btn.dataset.courseId, btn.dataset.courseTitle);
  }
}

// ---------------------------------------------------------------------------
// #1150 skive 2b: «Arkiver» og «Gjenopprett» (doc/design/PLAN_1148_ARKIVERING_OG_SLETTING.md, «Forløpet for forfatteren» og
// «Gjenoppretting»). Arkivering er alternativet til sletting når kurset har fullføringer som skal bevares (#660).
// ---------------------------------------------------------------------------
//
// Fra 2.159.0 tar arkiveringen med seg modulene og seksjonene som bare brukes i kurset, og gjenopprettingen setter dem tilbake.
// Dialogen viser forhåndsvisningen, og bekreftelsen sender det forfatteren så (`expected`). Tjeneren regner på nytt under
// innholdslåsen; er noe endret, svarer den 409 og har ikke skrevet noe, og dialogen tegnes på nytt med ferske tall. Samme form
// som «Publiser nye versjoner» over. Kalt fra kurslista og fra handlingsraden i det åpnede kurset (`handleListTableClick`).
//
// Under utrullingen kan en ny klient møte en gammel tjener: da svarer forhåndsvisningen 404, og klienten gjør det den gjorde før.

const courseApiPath = (courseId, suffix) => `/api/admin/content/courses/${encodeURIComponent(courseId)}/${suffix}`;

/** Ett element i en av dialogenes lister: typemerke, tittel, merker og en forklaring på egen linje. */
function courseLifecycleItemHtml(item, { chips = "", note = "" } = {}) {
  const title = escapeHtml(localizedText(item.title) || item.id);
  const badge = `<span class="item-type-badge">${escapeHtml(cascadeItemTypeLabel(item.type))}</span>`;
  const noteHtml = note ? `<span class="course-lifecycle-note">${escapeHtml(note)}</span>` : "";
  return `<li class="cascade-publish-item" data-item-id="${escapeHtml(item.id)}">${badge} <span class="cascade-publish-item-title">${title}</span>${chips}${noteHtml}</li>`;
}

/** Ett avsnitt: overskrift, eventuelt en liste, eventuelt en forklaring. `part` er kroken testene leser. */
function courseLifecyclePartHtml(part, heading, { listHtml = "", text = "" } = {}) {
  return `<section data-lifecycle-part="${part}">
    <h3 class="cascade-delete-heading">${escapeHtml(heading)}</h3>
    ${listHtml ? `<ul class="cascade-publish-list">${listHtml}</ul>` : ""}
    ${text ? `<p class="dialog-text">${escapeHtml(text)}</p>` : ""}
  </section>`;
}

function renderCourseArchivePreview(preview, { changedText = "" } = {}) {
  const follows = Array.isArray(preview?.follows) ? preview.follows : [];
  const stays = Array.isArray(preview?.stays) ? preview.stays : [];
  const inProgress = Number(preview?.inProgressCount) || 0;
  const pendingReview = Number(preview?.pendingReviewCount) || 0;
  const completedWithout = Number(preview?.completedWithoutCertificateCount) || 0;
  const parts = [];
  if (changedText) parts.push(`<p class="course-version-notice" role="alert" data-lifecycle-changed>${escapeHtml(changedText)}</p>`);
  if (follows.length > 0) {
    parts.push(courseLifecyclePartHtml("follows", tf("courses.archiveDialog.follows", { count: follows.length }), {
      listHtml: follows.map((item) => courseLifecycleItemHtml(item, {
        // Elementer forfatteren ikke eier, følger med likevel (produkteier 13.11.2026). Merket sier det.
        chips: item.owned === false ? ` <span class="status-chip" data-not-owned>${escapeHtml(t("courses.archiveDialog.notOwned"))}</span>` : "",
      })).join(""),
    }));
  } else {
    parts.push(courseLifecyclePartHtml("follows", tf("courses.archiveDialog.follows", { count: 0 }), { text: t("courses.archiveDialog.followsNone") }));
  }
  if (stays.length > 0) {
    parts.push(courseLifecyclePartHtml("stays", tf("courses.archiveDialog.stays", { count: stays.length }), {
      listHtml: stays.map((item) => {
        const courses = (Array.isArray(item.usedBy) ? item.usedBy : []).map((use) =>
          tf(use?.via === "draft" ? "courses.archiveDialog.usedInDraft" : "courses.archiveDialog.usedInCourse", { title: localizedText(use?.title) || use?.courseId || "" }));
        return courseLifecycleItemHtml(item, { note: courses.length > 0 ? tf("courses.archiveDialog.usedBy", { courses: courses.join(", ") }) : "" });
      }).join(""),
    }));
  }
  if (inProgress > 0) {
    parts.push(courseLifecyclePartHtml("inProgress", tf("courses.archiveDialog.inProgress", { count: inProgress }), { text: t("courses.archiveDialog.inProgressBody") }));
  }
  if (pendingReview > 0) {
    parts.push(courseLifecyclePartHtml("pendingReview", tf("courses.archiveDialog.pendingReview", { count: pendingReview }), { text: t("courses.archiveDialog.pendingReviewBody") }));
  }
  if (completedWithout > 0) {
    parts.push(courseLifecyclePartHtml("completedWithoutCertificate", tf("courses.archiveDialog.completedWithoutCertificate", { count: completedWithout }), {
      text: preview?.published === true ? t("courses.archiveDialog.completedIssued") : t("courses.archiveDialog.completedNotIssued"),
    }));
  }
  if (preview?.hasDraft === true) {
    parts.push(`<p class="dialog-text" data-lifecycle-part="draft">${escapeHtml(t("courses.archiveDialog.draftDiscarded"))}</p>`);
  }
  return parts.join("");
}

let pendingCourseArchive = null; // { courseId, courseTitle, triggerButton, expected }

/**
 * 404 fra en forhåndsvisning betyr «tjeneren har ikke ruta» (eldre enn 2.159.0) — men ikke når koden er `course_not_found`: da
 * har tjeneren ruta, og kurset finnes ikke (slettet imens). Det er en feil som skal vises, ikke en grunn til den gamle veien.
 */
function previewRouteMissing(err) {
  return apiErrorStatus(err) === 404 && apiErrorCode(err) !== "course_not_found";
}

// QA-porten 2b: én åpning av dialogen om gangen. Hver henting får et nummer; et svar som kommer etter en nyere henting, eller
// etter at dialogen er lukket (lukkingen teller opp), gjelder ikke lenger og vises ikke. Uten dette kunne to klikk mens
// forhåndsvisningen lastet vise kurs B og så kurs A, og «Arkiver kurset» arkiverte A; og Esc mens dialogen hentet på nytt
// etter 409 ble overstyrt av at dialogen åpnet seg igjen.
let courseArchiveSeq = 0;

/**
 * Henter forhåndsvisningen og viser dialogen. Svarer `"legacy"` når tjeneren ikke har forhåndsvisningen (404), `"done"` når
 * kurset allerede er arkivert eller dialogen står, `"stale"` når svaret ikke gjelder lenger, og `"failed"` ellers.
 * `changedText`: teksten etter en 409.
 */
async function openCourseArchiveDialog(courseId, courseTitle, triggerButton, { changedText = "" } = {}) {
  const dialog = document.getElementById("courseArchiveDialog");
  if (!dialog || typeof dialog.showModal !== "function") return "legacy";
  // Lukkes dialogen mens hentingen pågår (Esc under ny henting etter 409), teller lukkingen opp, og svaret er gammelt.
  const seq = ++courseArchiveSeq;
  const stale = () => seq !== courseArchiveSeq;
  let preview;
  try {
    preview = await apiFetch(courseApiPath(courseId, "archive-preview"), getHeaders);
  } catch (err) {
    if (stale()) return "stale";
    if (previewRouteMissing(err)) {
      if (dialog.open) dialog.close();
      return "legacy";
    }
    apiErrorToast(err);
    // Står dialogen (en ny lesing etter 409 feilet), kan forfatteren prøve igjen.
    const confirmBtn = document.getElementById("courseArchiveConfirmBtn");
    if (confirmBtn) confirmBtn.disabled = false;
    return "failed";
  }
  if (stale()) return "stale";
  if (preview?.archived === true) {
    // Arkivert av noen andre mens forfatteren så på lista.
    if (dialog.open) dialog.close();
    showToast(t("errors.api.course_already_archived"), "warning");
    await refreshCourseView(courseId);
    return "done";
  }
  const title = localizedText(preview?.courseTitle) || courseTitle || courseId;
  const follows = Array.isArray(preview?.follows) ? preview.follows : [];
  pendingCourseArchive = {
    courseId,
    courseTitle: title,
    triggerButton,
    // Nøyaktig det dialogen viser. Tjeneren sammenligner med sin egen utregning under låsen.
    expected: {
      follows: {
        moduleIds: follows.filter((item) => item.type === "MODULE").map((item) => item.id),
        sectionIds: follows.filter((item) => item.type === "SECTION").map((item) => item.id),
      },
      inProgressCount: Number(preview?.inProgressCount) || 0,
    },
  };
  document.getElementById("courseArchiveTitle").textContent = tf("courses.archiveDialog.title", { title });
  document.getElementById("courseArchiveText").textContent = t("courses.archiveDialog.intro");
  document.getElementById("courseArchiveBody").innerHTML = renderCourseArchivePreview(preview, { changedText });
  const confirmBtn = document.getElementById("courseArchiveConfirmBtn");
  confirmBtn.textContent = t("courses.archiveDialog.confirm");
  confirmBtn.disabled = false;
  document.getElementById("courseArchiveCancelBtn").textContent = t("ui.action.cancel");
  if (!dialog.open) dialog.showModal();
  return "done";
}

async function archiveCourseInAdmin(courseId, courseTitle, triggerButton = null) {
  if (triggerButton) triggerButton.disabled = true;
  const outcome = await openCourseArchiveDialog(courseId, courseTitle, triggerButton);
  // Et svar som ikke gjelder lenger: knappen virker igjen, med mindre den hører til dialogen som står nå.
  if ((outcome === "failed" || outcome === "stale") && triggerButton && pendingCourseArchive?.triggerButton !== triggerButton) triggerButton.disabled = false;
  if (outcome === "legacy") await archiveCourseWithoutPreview(courseId, courseTitle, triggerButton);
}

/** Etter at en dialog er lukket: knappen som åpnet den, virker igjen og får fokuset tilbake (den var slått av da dialogen åpnet). */
// #1169 skive 3: knappen kan ligge i en lukket «Mer»-meny (raden og hodet); da får «Mer» fokuset, som i modul- og seksjonsdialogene
// (`focusBack` i module-lifecycle-dialogs.js). Før gikk fokuset til en skjult knapp og forsvant.
function returnFocusTo(triggerButton) {
  if (!triggerButton) return;
  triggerButton.disabled = false;
  if (!triggerButton.isConnected) return;
  const menu = triggerButton.closest("details.row-more");
  if (menu && !menu.open) menu.querySelector("summary")?.focus();
  else triggerButton.focus();
}

// En tjener uten forhåndsvisning (eldre enn 2.159.0): den enkle bekreftelsen og arkiveringen uten kropp, som før.
async function archiveCourseWithoutPreview(courseId, courseTitle, triggerButton) {
  if (!window.confirm(tf("courses.archiveDialog.legacyConfirm", { title: courseTitle }))) {
    if (triggerButton) triggerButton.disabled = false;
    return;
  }
  try {
    await apiFetch(courseApiPath(courseId, "archive"), getHeaders, { method: "POST" });
    showToast(t("courses.archived"), "success");
    await refreshCourseView(courseId);
  } catch (err) {
    apiErrorToast(err);
    if (triggerButton) triggerButton.disabled = false;
  }
}

/** «2 moduler og 1 seksjon», med entall og flertall, og uten den delen som er 0. Minst ett av tallene er over 0. */
function archivedItemsText(modules, sections) {
  const count = (n, kind) => tf(`courses.archiveDialog.${kind}${n === 1 ? "One" : "Many"}`, { n });
  if (modules > 0 && sections > 0) return tf("courses.archiveDialog.both", { modules: count(modules, "modules"), sections: count(sections, "sections") });
  return modules > 0 ? count(modules, "modules") : count(sections, "sections");
}

async function confirmCourseArchive() {
  const target = pendingCourseArchive;
  if (!target) return;
  const dialog = document.getElementById("courseArchiveDialog");
  const confirmBtn = document.getElementById("courseArchiveConfirmBtn");
  confirmBtn.disabled = true;
  try {
    const result = await apiFetch(courseApiPath(target.courseId, "archive"), getHeaders, {
      method: "POST",
      body: JSON.stringify({ expected: target.expected }),
    });
    pendingCourseArchive = null;
    dialog?.close();
    const modules = result?.followed?.moduleIds?.length ?? 0;
    const sections = result?.followed?.sectionIds?.length ?? 0;
    const certificates = Number(result?.certificatesIssued) || 0;
    showToast(
      modules + sections > 0 ? tf("courses.archiveDialog.done", { items: archivedItemsText(modules, sections) }) : t("courses.archived"),
      "success",
      certificates > 0 ? tf("courses.archiveDialog.certificatesIssued", { count: certificates }) : "",
    );
    await refreshCourseView(target.courseId);
  } catch (err) {
    const code = apiErrorCode(err);
    if (code === "course_archive_preview_changed") {
      // Ingenting er skrevet. Dialogen viser det som gjelder nå, og forfatteren bekrefter på nytt.
      await openCourseArchiveDialog(target.courseId, target.courseTitle, target.triggerButton, { changedText: apiErrorText(err) });
      return;
    }
    if (code === "course_already_archived") {
      pendingCourseArchive = null;
      dialog?.close();
      showToast(apiErrorText(err), "warning");
      await refreshCourseView(target.courseId);
      return;
    }
    apiErrorToast(err);
    confirmBtn.disabled = false;
  }
}

function initCourseArchiveDialog() {
  const dialog = document.getElementById("courseArchiveDialog");
  document.getElementById("courseArchiveConfirmBtn")?.addEventListener("click", () => { confirmCourseArchive(); });
  document.getElementById("courseArchiveCancelBtn")?.addEventListener("click", () => dialog?.close());
  // Avbryt, Esc og lukking etter arkiveringen ender her. En henting som pågår, gjelder ikke lenger (nummeret telles opp), og
  // knappen som åpnet dialogen virker igjen og får fokuset (står kurset der fortsatt).
  dialog?.addEventListener("close", () => {
    courseArchiveSeq += 1;
    const trigger = pendingCourseArchive?.triggerButton ?? null;
    pendingCourseArchive = null;
    returnFocusTo(trigger);
  });
}

// #705: avpubliser et kurs (motstykke til Publiser). Ingen sperre på tjeneren: avpublisering kan alltid gjøres om med en ny
// publisering (courseCommands.ts, `unpublishCourse`).
// #1168: i publiseringsdialogens form (#1164), ikke nettleserens spørreboks: den sier hvem som mister tilgangen, med de samme
// tallene som «Publiser» viser (`GET …/publish-audience`, kursets egen synlighet, ikke utkastets).
async function unpublishCourseInAdmin(courseId, courseTitle, triggerButton = null) {
  if (triggerButton) {
    triggerButton.disabled = true;
    triggerButton.setAttribute("aria-busy", "true");
  }
  let audience;
  try {
    audience = await loadPublishAudience(courseId);
  } catch (err) {
    apiErrorToast(err);
    triggerButton?.removeAttribute("aria-busy");
    if (triggerButton) triggerButton.disabled = false;
    return;
  }
  triggerButton?.removeAttribute("aria-busy");
  if (triggerButton) triggerButton.disabled = false;
  const answer = await openCoursePublishDialog({
    mode: "plain",
    audience,
    title: tf("courses.unpublishDialog.title", { title: courseTitle }),
    text: t("courses.unpublishDialog.text"),
    confirmLabel: t("courses.unpublishDialog.confirm"),
    audienceKeys: "courses.unpublishDialog",
  });
  if (!answer) {
    returnFocusTo(triggerButton);
    return;
  }
  if (triggerButton) triggerButton.disabled = true;
  try {
    await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/unpublish`, getHeaders, { method: "POST" });
    showToast(t("courses.unpublished"), "success");
    await refreshCourseView(courseId);
  } catch (err) {
    apiErrorToast(err);
    if (triggerButton) triggerButton.disabled = false;
  }
}

// #673: gjenopprett et arkivert kurs. #1150 skive 2b: med en dialog som viser hva som kommer tilbake, og hva som blir arkivert.

/** Hva som skjer med et element som kommer tilbake (forhåndsvisningen og svaret har samme form). */
function courseRestoreReturnNote(item) {
  if (item?.asDraft === "was_unpublished") return t("courses.restoreDialog.wasUnpublished");
  if (item?.asDraft) return t(item.type === "SECTION" ? "courses.restoreDialog.versionMissing.section" : "courses.restoreDialog.versionMissing.module");
  return item?.versionLabel ? tf("courses.restoreDialog.publishedVersion", { version: item.versionLabel }) : t("courses.restoreDialog.published");
}

function courseRestoreStayNote(item) {
  return item?.reason === "archived_with_other_course"
    ? t("courses.restoreDialog.archivedWithOtherCourse")
    : t("courses.restoreDialog.archivedSeparately");
}

function renderCourseRestorePreview(preview) {
  const returns = Array.isArray(preview?.returns) ? preview.returns : [];
  const staysArchived = Array.isArray(preview?.staysArchived) ? preview.staysArchived : [];
  const parts = [];
  parts.push(returns.length > 0
    ? courseLifecyclePartHtml("returns", tf("courses.restoreDialog.returns", { count: returns.length }), {
      listHtml: returns.map((item) => courseLifecycleItemHtml(item, {
        chips: item.versionLabel && !item.asDraft ? ` <span class="status-chip" data-version-label>${escapeHtml(`v${item.versionLabel}`)}</span>` : "",
        note: courseRestoreReturnNote(item),
      })).join(""),
    })
    : courseLifecyclePartHtml("returns", tf("courses.restoreDialog.returns", { count: 0 }), { text: t("courses.restoreDialog.returnsNone") }));
  if (staysArchived.length > 0) {
    parts.push(courseLifecyclePartHtml("staysArchived", tf("courses.restoreDialog.staysArchived", { count: staysArchived.length }), {
      listHtml: staysArchived.map((item) => courseLifecycleItemHtml(item, { note: courseRestoreStayNote(item) })).join(""),
      text: t("courses.restoreDialog.staysArchivedBody"),
    }));
  }
  return parts.join("");
}

/** Meldingen etter gjenopprettingen, fra SVARET: forhåndsvisningen kan ikke nummerere eldre modulhistorikk, gjenopprettingen kan. */
function courseRestoreResultDetail(result) {
  const returns = Array.isArray(result?.returns) ? result.returns : [];
  const staysArchived = Array.isArray(result?.staysArchived) ? result.staysArchived : [];
  const name = (item) => localizedText(item?.title) || item?.id || "";
  const published = returns.filter((item) => !item.asDraft).map((item) => (item.versionLabel ? `${name(item)} (${item.versionLabel})` : name(item)));
  const asDraft = returns.filter((item) => item.asDraft).map(name);
  return [
    published.length > 0 ? tf("courses.restoreDialog.doneReturned", { items: published.join(", ") }) : "",
    asDraft.length > 0 ? tf("courses.restoreDialog.doneAsDraft", { items: asDraft.join(", ") }) : "",
    staysArchived.length > 0 ? tf("courses.restoreDialog.doneStays", { items: staysArchived.map(name).join(", ") }) : "",
  ].filter(Boolean).join(" ");
}

let pendingCourseRestore = null; // { courseId, courseTitle, triggerButton }
// Samme løpenummer som arkiveringen (`courseArchiveSeq`): bare den siste hentingen vises.
let courseRestoreSeq = 0;

async function restoreCourseInAdmin(courseId, courseTitle, triggerButton = null) {
  if (triggerButton) triggerButton.disabled = true;
  const dialog = document.getElementById("courseRestoreDialog");
  if (!dialog || typeof dialog.showModal !== "function") {
    await restoreCourseWithoutPreview(courseId, courseTitle, triggerButton);
    return;
  }
  const seq = ++courseRestoreSeq;
  // Et svar som ikke gjelder lenger: knappen virker igjen, med mindre den hører til dialogen som står nå.
  const dropStale = () => {
    if (seq === courseRestoreSeq) return false;
    if (triggerButton && pendingCourseRestore?.triggerButton !== triggerButton) triggerButton.disabled = false;
    return true;
  };
  let preview;
  try {
    preview = await apiFetch(courseApiPath(courseId, "restore-preview"), getHeaders);
  } catch (err) {
    if (dropStale()) return;
    // En tjener uten forhåndsvisning (eldre enn 2.159.0): som før, uten spørsmål.
    if (previewRouteMissing(err)) {
      await restoreCourseWithoutPreview(courseId, courseTitle, triggerButton);
      return;
    }
    apiErrorToast(err);
    if (triggerButton) triggerButton.disabled = false;
    return;
  }
  if (dropStale()) return;
  if (preview?.archived === false) {
    // Gjenopprettet av noen andre mens forfatteren så på lista.
    showToast(t("errors.api.course_not_archived"), "warning");
    await refreshCourseView(courseId);
    return;
  }
  const title = localizedText(preview?.courseTitle) || courseTitle || courseId;
  pendingCourseRestore = { courseId, courseTitle: title, triggerButton };
  document.getElementById("courseRestoreTitle").textContent = tf("courses.restoreDialog.title", { title });
  document.getElementById("courseRestoreText").textContent = t("courses.restoreDialog.intro");
  document.getElementById("courseRestoreBody").innerHTML = renderCourseRestorePreview(preview);
  const confirmBtn = document.getElementById("courseRestoreConfirmBtn");
  confirmBtn.textContent = t("courses.restoreDialog.confirm");
  confirmBtn.disabled = false;
  document.getElementById("courseRestoreCancelBtn").textContent = t("ui.action.cancel");
  if (!dialog.open) dialog.showModal();
}

async function restoreCourseWithoutPreview(courseId, courseTitle, triggerButton) {
  try {
    await apiFetch(courseApiPath(courseId, "restore"), getHeaders, { method: "POST" });
    showToast(tf("courses.restored", { title: courseTitle }), "success");
    await refreshCourseView(courseId);
  } catch (err) {
    apiErrorToast(err);
    if (triggerButton) triggerButton.disabled = false;
  }
}

async function confirmCourseRestore() {
  const target = pendingCourseRestore;
  if (!target) return;
  const dialog = document.getElementById("courseRestoreDialog");
  const confirmBtn = document.getElementById("courseRestoreConfirmBtn");
  confirmBtn.disabled = true;
  try {
    const result = await apiFetch(courseApiPath(target.courseId, "restore"), getHeaders, { method: "POST" });
    pendingCourseRestore = null;
    dialog?.close();
    const detail = courseRestoreResultDetail(result);
    const leftovers = (result?.returns ?? []).some((item) => item?.asDraft) || (result?.staysArchived ?? []).length > 0;
    showToast(tf("courses.restoreDialog.done", { title: target.courseTitle }), leftovers ? "warning" : "success", detail);
    await refreshCourseView(target.courseId);
  } catch (err) {
    if (apiErrorCode(err) === "course_not_archived") {
      pendingCourseRestore = null;
      dialog?.close();
      showToast(apiErrorText(err), "warning");
      await refreshCourseView(target.courseId);
      return;
    }
    apiErrorToast(err);
    confirmBtn.disabled = false;
  }
}

function initCourseRestoreDialog() {
  const dialog = document.getElementById("courseRestoreDialog");
  document.getElementById("courseRestoreConfirmBtn")?.addEventListener("click", () => { confirmCourseRestore(); });
  document.getElementById("courseRestoreCancelBtn")?.addEventListener("click", () => dialog?.close());
  // Ingen ny henting mens denne dialogen står (den har ingen 409-runde), så lukkingen trenger ikke telle opp løpenummeret.
  dialog?.addEventListener("close", () => {
    const trigger = pendingCourseRestore?.triggerButton ?? null;
    pendingCourseRestore = null;
    returnFocusTo(trigger);
  });
}

// ---------------------------------------------------------------------------
// #1169 skive 4b: «Dupliser kurs» (doc/design/PLAN_1169_4B_DUPLISER_KURS.md)
// ---------------------------------------------------------------------------

let courseDuplicateBusy = false;

/**
 * Sidas egen bekreftelse (#1168) sier hva kopien er: de SAMME modulene og seksjonene (en endring gjelder begge kursene), uten klasser,
 * tildelinger, kursbevis eller utkast, og upublisert. Tjeneren lager kopien i én transaksjon; så åpnes den. Ulagrede endringer i
 * hodet er spurt om før dette (`confirmLeave`), så nettleseren skal ikke spørre en gang til (`leaveAnswered`, som modulens hode).
 * Sperren står til den nye sida har tatt over, så et klikk til ikke lager en kopi til.
 */
async function duplicateCourseInAdmin(courseId, courseTitle, triggerButton) {
  if (!courseId || courseDuplicateBusy) return;
  const confirmed = await confirmLifecycleStep({
    kind: "duplicate",
    title: tf("courses.duplicateDialog.title", { title: courseTitle || courseId }),
    text: t("courses.duplicateDialog.text"),
    confirmLabel: t("ui.action.duplicate"),
    t,
    returnFocusTo: triggerButton,
  });
  if (!confirmed) return;
  courseDuplicateBusy = true;
  try {
    const body = await runWithWorkDialog(t("adminContent.work.copying"), () => apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/duplicate`, getHeaders, {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "Idempotency-Key": `duplicate-${courseId}-${Date.now()}` },
    }));
    const copyId = body?.course?.id;
    if (!copyId) throw new Error(t("courses.noIdReturned"));
    queueToast(tf("courses.duplicated", { title: courseTitle || courseId }), "success");
    courseFormPage?.leaveAnswered?.();
    window.location.href = `/admin-content/courses/${encodeURIComponent(copyId)}`;
  } catch (err) {
    courseDuplicateBusy = false;
    apiErrorToast(err);
    returnFocusTo(triggerButton);
  }
}

// ---------------------------------------------------------------------------
// Delete dialog
// ---------------------------------------------------------------------------

let pendingDeleteId = null;
// QA-porten 2.189.0: knappen som åpnet dialogen, får fokuset tilbake når dialogen lukkes uten sletting (Avbryt eller Escape).
// Den ligger under «Mer» nå, så det er «Mer» som får det (`returnFocusTo`).
let pendingDeleteTrigger = null;

function openDeleteDialog(courseId, courseTitle, trigger = null) {
  pendingDeleteId = courseId;
  pendingDeleteTrigger = trigger;
  deleteDialogText.textContent = buildCourseDeleteDialogText(courseTitle, tf);
  deleteDialog.showModal();
}

async function confirmDelete() {
  if (!pendingDeleteId) return;
  deleteConfirmBtn.disabled = true;
  try {
    await apiFetch(`/api/admin/content/courses/${encodeURIComponent(pendingDeleteId)}`, getHeaders, { method: "DELETE" });
    deleteDialog.close();
    showToast(t("courses.deleted"), "success");
    await renderListView();
  } catch (err) {
    apiErrorToast(err);
    deleteConfirmBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Cascade-delete dialog (#762, ADMINISTRATOR-only)
// ---------------------------------------------------------------------------
// Destructive cleanup for test content: delete a course together with the modules/sections it
// EXCLUSIVELY owns. Shared items are spared (only unlinked). The confirm button is only shown when
// the preview reports no blockers (course completions, or an exclusive module with
// submissions/certifications).

let pendingCascadeDelete = null; // { courseId }

// #1152: en grunn med kode (kursvakta, utkastene) slås opp i `errors.api.<code>` på forfatterens språk, med tallene fra
// `details`. Uten kode, eller uten oversettelse, står serverens norske tekst som før (#995).
function cascadeDeleteReasonText(entry) {
  // Overskriften over lista sier alt om et element som ikke er arkivert; serverens norske tekst ville bare gjentatt den.
  if (entry.stays === "not_archived") return "";
  if (entry.code) {
    const translatedReason = apiErrorCodeText(entry.code, t, [], entry.details ?? null);
    if (translatedReason) return translatedReason;
  }
  return entry.reason ?? "";
}

function cascadeDeleteEntryList(entries) {
  return `<ul class="cascade-publish-list">${(entries ?? [])
    .map((entry) => {
      const title = escapeHtml(localizedText(entry.title) || entry.id);
      const reasonText = cascadeDeleteReasonText(entry);
      const reason = reasonText ? `<span class="cascade-publish-blocker">${escapeHtml(reasonText)}</span>` : "";
      return `<li class="cascade-publish-item"><span class="cascade-publish-item-title">${title}</span>${reason}</li>`;
    })
    .join("")}</ul>`;
}

function renderCascadeDeletePreview(preview) {
  const bodyEl = document.getElementById("cascadeDeleteBody");
  const textEl = document.getElementById("cascadeDeleteText");
  const confirmBtn = document.getElementById("cascadeDeleteConfirmBtn");
  const blockers = preview?.blockers ?? [];
  const delModules = preview?.deletableModules ?? [];
  const delSections = preview?.deletableSections ?? [];
  const sparedModules = preview?.sparedModules ?? [];
  const sparedSections = preview?.sparedSections ?? [];
  const blocked = blockers.length > 0;

  if (textEl) {
    textEl.textContent = blocked
      ? t("courses.delete.blocked")
      : tf("courses.delete.summary", { modules: delModules.length, sections: delSections.length });
  }

  let html = "";
  if (blocked) {
    html += `<h3 class="cascade-delete-heading">${escapeHtml(t("courses.delete.blockers"))}</h3>${cascadeDeleteEntryList(blockers)}`;
  }
  if (delModules.length > 0 || delSections.length > 0) {
    html += `<h3 class="cascade-delete-heading">${escapeHtml(t("courses.delete.willDelete"))}</h3>${cascadeDeleteEntryList([...delModules, ...delSections])}`;
  }
  // #1152: det som ikke slettes, i to lister: delt med andre kurs, og det som ikke er arkivert (et aktivt element blir stående).
  const spared = [...sparedModules, ...sparedSections];
  const sparedShared = spared.filter((entry) => entry.stays !== "not_archived");
  const sparedActive = spared.filter((entry) => entry.stays === "not_archived");
  if (sparedShared.length > 0) {
    html += `<h3 class="cascade-delete-heading">${escapeHtml(t("courses.delete.willKeep"))}</h3>${cascadeDeleteEntryList(sparedShared)}`;
  }
  if (sparedActive.length > 0) {
    html += `<h3 class="cascade-delete-heading" data-testid="cascade-delete-stays-active">${escapeHtml(t("courses.delete.staysNotArchived"))}</h3>${cascadeDeleteEntryList(sparedActive)}`;
  }
  if (!html) {
    html = `<p class="dialog-text">${escapeHtml(t("courses.delete.onlyCourse"))}</p>`;
  }
  if (bodyEl) bodyEl.innerHTML = html;
  if (confirmBtn) {
    // Confirm only when there are no blockers.
    setHidden(confirmBtn, blocked);
    confirmBtn.disabled = blocked;
  }
}

async function openCascadeDeleteDialog(courseId, courseTitle) {
  if (!cascadeDeleteDialog) {
    showToast(t("courses.delete.openError"), "error");
    return;
  }
  pendingCascadeDelete = { courseId };
  const titleEl = document.getElementById("cascadeDeleteTitle");
  const textEl = document.getElementById("cascadeDeleteText");
  const bodyEl = document.getElementById("cascadeDeleteBody");
  const confirmBtn = document.getElementById("cascadeDeleteConfirmBtn");
  if (titleEl) titleEl.textContent = tf("courses.delete.cascadeTitle", { title: courseTitle });
  if (textEl) textEl.textContent = t("courses.delete.loading");
  if (bodyEl) bodyEl.innerHTML = "";
  if (confirmBtn) {
    setHidden(confirmBtn, true);
    confirmBtn.disabled = true;
  }
  cascadeDeleteDialog.showModal();

  try {
    const preview = await apiFetch(
      `/api/admin/content/courses/${encodeURIComponent(courseId)}/cascade-delete-preview`,
      getHeaders,
    );
    renderCascadeDeletePreview(preview);
    if (pendingCascadeDelete && pendingCascadeDelete.courseId === courseId) {
      pendingCascadeDelete.expected = {
        expectedDeletedModuleIds: (preview?.deletableModules ?? []).map((entry) => entry.id),
        expectedDeletedSectionIds: (preview?.deletableSections ?? []).map((entry) => entry.id),
      };
    }
  } catch (err) {
    if (textEl) textEl.textContent = apiErrorText(err);
  }
}

function initCascadeDeleteDialog() {
  const confirmBtn = document.getElementById("cascadeDeleteConfirmBtn");
  const cancelBtn = document.getElementById("cascadeDeleteCancelBtn");
  confirmBtn?.addEventListener("click", async () => {
    if (!pendingCascadeDelete) return;
    const { courseId, expected } = pendingCascadeDelete;
    confirmBtn.disabled = true;
    try {
      // #934 skive 4a: det forhåndsvisningen sa ville bli slettet. Har det endret seg (en delt seksjon er tatt ut
      // av det andre kurset), svarer serveren 409 og sletter ingenting.
      const summary = await apiFetch(
        `/api/admin/content/courses/${encodeURIComponent(courseId)}/cascade-delete`,
        getHeaders,
        { method: "POST", ...(expected ? { body: JSON.stringify(expected) } : {}) },
      );
      cascadeDeleteDialog.close();
      pendingCascadeDelete = null;
      const modCount = summary?.deletedModuleIds?.length ?? 0;
      const secCount = summary?.deletedSectionIds?.length ?? 0;
      showToast(tf("courses.delete.cascadeDone", { modules: modCount, sections: secCount }), "success");
      await renderListView();
    } catch (err) {
      apiErrorToast(err);
      confirmBtn.disabled = false;
    }
  });
  cancelBtn?.addEventListener("click", () => {
    cascadeDeleteDialog?.close();
    pendingCascadeDelete = null;
  });
}

// ---------------------------------------------------------------------------
// ── DETAIL VIEW ───────────────────────────────────────────────────────────
// Active locale tab for the detail form
// #1052: hvilket kurs detaljvisningen står i. Elementlistas lenker trenger det for å kunne
// sende forfatteren tilbake hit, og `renderModuleList()` tar ingen parametre.
let aktivtKursId = null;
// #974: kursdetaljens INNHOLDSspråk — fanen forfatteren redigerer i. Samme rolle som `contentLocale`
// i admin-content-shell, men per visning: den starter som menyspråket når et kurs åpnes (1252) og
// følger deretter bare fanevalget. Shellens `contentLocale` lever i minnet på sin egen side, så de
// to kan ikke dele verdi i dag; et felles, lagret innholdsspråk på tvers av forfattersidene er en
// egen avgjørelse (se #974).
let activeDetailLocale = supportedLocales.includes(currentLocale) ? currentLocale : "en-GB";
let initialDetailLocaleValues = cloneCourseLocaleValues();

// Course items being edited — modules and learning sections interleaved (#490/U3).
// Each entry: { type: "MODULE" | "SECTION", refId, title }
let courseModules = [];

// All available library modules (for the combobox)
let allLibraryModules = [];
// #1171 (2.193.0): moduler uten publisert versjon. De tilbys ikke i søket (#440), men søket sier fra når de matcher, i stedet
// for at modulen bare ikke dukker opp.
let unpublishedLibraryModules = [];

// All available library sections (for the section picker, #490)
let allLibrarySections = [];

// Combobox state
let comboboxQuery = "";
// #935: det valgte elementet er { id, type } — velgeren dekker både moduler og seksjoner.
let comboboxSelected = null;
let comboboxOpen = false;
// #353: WAI-ARIA combobox keyboard nav. Highlight (visual + a11y focus
// via aria-activedescendant) er separat fra selection (det som faktisk legges til). Arrow
// up/down flytter highlight; Enter velger highlighted og legger den til; Escape lukker.
//
// #977: da saken ble funnet fantes det TO kombobokser — samtaleveiviserens med tastaturstøtte og
// kursdetaljens uten. Veiviserens er siden fjernet, og variabelen under sto igjen ubrukt, med
// kommentaren over som påsto at støtten fantes. Nå har den gjenværende komboboksen den: en
// tastaturbruker kunne ikke velge noe, og «Legg til modul» forble deaktivert.
let comboboxHighlightedIndex = -1;

async function renderDetailView(courseId) {
  // #1046 nivå to (1b, produkteier 12.09): «Nytt kurs» åpner det samme skjemaet tomt; kurset lages ved
  // første Lagre.
  aktivtKursId = courseId ?? null;

  pageContent.innerHTML = `<div class="page-loading">${escapeHtml(t("ui.loading"))}</div>`;

  activeDetailLocale = supportedLocales.includes(currentLocale) ? currentLocale : "en-GB";

  let course = null;
  if (courseId) {
    try {
      const data = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}`, getHeaders);
      course = data.course;
    } catch (err) {
      pageContent.innerHTML = `
        <div class="empty-state">
          <p class="empty-state-title">${escapeHtml(t("courses.loadOneError"))}</p>
          <p class="empty-state-text">${escapeHtml(apiErrorText(err))}</p>
          <a href="/admin-content/courses" class="btn btn-secondary">${escapeHtml(t("courses.backToCourses"))}</a>
        </div>`;
      return;
    }
  }

  // Det søket i kursbyggeren kan tilby. Feiler hentingen ved åpning, står lista tom.
  try { ({ live: allLibraryModules, unpublished: unpublishedLibraryModules } = await loadPickerModules()); } catch { allLibraryModules = []; unpublishedLibraryModules = []; }
  try { allLibrarySections = await loadPickerSections(); } catch { allLibrarySections = []; }
  bindPickerRefresh();

  // Init course item list from the mixed CourseItem sequence (#490).
  //
  // ⚠️ #934 skive 4a: INGEN RESERVELISTE. Feilet lastingen, brukte skjemaet en gammel liste med bare modulene
  // (`course.modules`). Skjemaet sender hele lista ved hver lagring, så en lagring tok da bort alle seksjonene
  // fra kurset. Nå står lista tom, skjemaet sier fra, og `saveCourse` nekter å lagre.
  courseItemsLoadFailed = false;
  courseDraft = null;
  courseDraftLoadError = null;
  publishedCourseItemsKey = null;
  let draft = null;
  if (course) {
    // Lista slik den er publisert. Uten utkast er det den skjemaet viser; med utkast sammenligner «Publiser utkastet» med den.
    let publishedItems = null;
    try {
      const itemsData = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/items`, getHeaders);
      publishedItems = (itemsData.items ?? [])
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map(it => ({ type: it.type, refId: it.type === "MODULE" ? it.moduleId : it.sectionId, title: localizedText(it.title) || it.moduleId || it.sectionId, titleSource: it.title, discussionsEnabled: it.discussionsEnabled !== false, ...courseItemMajors(it) }));
    } catch {
      publishedItems = null;
    }
    // #1140 etappe 2 (skive 2c): har kurset et utkast, viser skjemaet utkastet (feltene og lista), også når kurset er
    // avpublisert, og «Ulagrede endringer» måles mot det.
    if (courseHasDraft(course)) {
      try {
        draft = (await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/draft`, getHeaders))?.draft ?? null;
      } catch (err) {
        if (apiErrorStatus(err) === 404) {
          // Publisert eller forkastet mellom kursdetaljen og denne lesingen: kurset har ikke noe utkast lenger.
          course = { ...course, hasDraft: false, lifecycle: lifecycleOf(course) === "published_with_draft" ? "published" : lifecycleOf(course) };
        } else {
          // Skjemaet viser da det publiserte, og lagring er stengt: en lagring ville gått forbi utkastet som ligger.
          courseDraftLoadError = apiErrorText(err);
          // En lagret rad som ikke kan leses, kan forkastes med id-en og telleren serveren sender med.
          const details = apiErrorBody(err)?.details;
          if (apiErrorCode(err) === "course_draft_unreadable" && typeof details?.draftId === "string" && Number.isInteger(details?.revision)) {
            courseDraft = { draftId: details.draftId, revision: details.revision, unreadable: true };
          }
        }
      }
    }
    if (draft) {
      courseDraft = { draftId: draft.id, revision: draft.revision, updatedByName: draft.updatedByName ?? null, updatedAt: draft.updatedAt ?? null };
      courseModules = [...(draft.items ?? [])].sort((a, b) => a.sortOrder - b.sortOrder).map(courseDraftItemToFormItem);
      publishedCourseItemsKey = publishedItems ? courseItemsKey(publishedItems) : null;
    } else if (publishedItems) {
      courseModules = publishedItems;
    } else {
      courseModules = [];
      courseItemsLoadFailed = true;
    }
  } else {
    courseModules = [];
  }
  // #934 skive 3: innholdet slik det står nå — lagringen sammenligner med dette. #1140: med utkast er det utkastets liste.
  initialCourseItemsKey = courseItemsKey(courseModules);

  // Feltene kommer fra utkastet når det finnes (serveren har fylt inn det utkastet lot stå «som publisert»).
  const formSource = draft?.course ?? course;

  // Init locale values from existing course or empty
  const titleValues = parseLocalizedFieldValues(formSource?.title);
  const descriptionValues = parseLocalizedFieldValues(formSource?.description);
  const localeValues = {};
  for (const loc of DETAIL_LOCALES) {
    localeValues[loc] = {
      title: titleValues[loc] ?? "",
      description: descriptionValues[loc] ?? "",
    };
  }
  initialDetailLocaleValues = cloneCourseLocaleValues({
    title: titleValues,
    description: descriptionValues,
  });

  const certLevel = formSource?.certificationLevel ?? "";
  // #1164 (produkteier 14.11.2026): et nytt kurs er begrenset (bare de tildelte ser det), som tjeneren gjør når feltet mangler.
  const enrollmentPolicy = formSource?.enrollmentPolicy ?? "RESTRICTED";
  // #495/T-QA-4: default på for nye kurs og når feltet mangler (eldre detaljer).
  const discussionsEnabled = formSource?.discussionsEnabled !== false;
  // 2.119.0: e-post til kursets eiere om nye spørsmål; på når feltet mangler.
  const discussionOwnerNotifications = formSource?.discussionOwnerNotifications !== false;
  // #1093: plassering i «Mine kurs»; tomt = alfabetisk.
  const sortOrder = Number.isInteger(formSource?.sortOrder) ? String(formSource.sortOrder) : "";
  const pageTitle = course ? (localizedText(course.title) || t("ui.kind.course")) : t("courses.newCourse");
  const showPublishButton = canPublishCourse({
    ...course,
    moduleCount: courseModules.filter(it => it.type === "MODULE").length,
  });

  // #1140 etappe 3b: de nye versjonene som går ut med «Publiser». Fra utkastet når det finnes (lista der avgjør), ellers fra
  // kursdetaljen. Tjeneren sender dem bare til den som kan endre kurset (#1165).
  courseNewVersions = (draft ? draft.newVersions : course?.newVersions) ?? null;
  // 2.102.0: temaene kurset kan velge blant. Kom ikke lista, vises ikke valget — og da sendes
  // heller ingen themeIds ved lagring, så kursets temaer ikke viskes ut av en feil.
  const availableThemes = await loadAvailableThemes();
  const themeIds = Array.isArray(formSource?.themeIds) ? formSource.themeIds : [];

  courseDetail = { courseId: courseId ?? null, course, localeValues, certLevel, enrollmentPolicy, discussionsEnabled, discussionOwnerNotifications, sortOrder, availableThemes, themeIds };
  const page = getCourseFormPage();
  page.render();
  page.markClean();
  if (!courseId) document.getElementById("title-nb")?.focus();

  const params = new URLSearchParams(window.location.search);
  // #1140 etappe 3b: «?publishPending=1» (importen før 3b) åpner ikke noe lenger. Flagget tas bort fra adressen; «Publiser» står i
  // handlingsraden. #1170: `history.state` står (merkene i return-to.js kan ligge der).
  if (courseId && params.has("publishPending")) {
    params.delete("publishPending");
    const query = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }
  // #1169 skive 4: «Publiser utkastet» i kurslista åpner kurset med `?publishDraft=1`, og hodets knapp kjøres — med versjonsspørsmålet
  // og porten der. Bare når knappen faktisk står (et publisert kurs med et lesbart utkast). Flagget fjernes, som over.
  if (courseId && params.has("publishDraft")) {
    params.delete("publishDraft");
    const query = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    // Kurset spør alltid i sin dialog før noe publiseres. QA 2.190.0: er det ikke noe utkast å publisere (lista var gammel, eller
    // utkastet kan ikke leses), sier sida det i stedet for å gjøre ingenting.
    if (document.getElementById("publishCourseDraftBtn")) await publishCourseDraftFromForm();
    else showToast(t("courses.draft.publishNothing"), "info");
  }
}

/**
 * #1214: bytte av menyspråk mens skjemaet har noe ulagret. Skjemaet tegnes på nytt med det forfatteren har skrevet, uten å hente
 * kurset, og står fortsatt som ulagret — som for seksjon og klasse (#1155). Før ble kurset hentet på nytt, og alt ulagret var borte
 * uten et spørsmål. `false`: det er ikke noe ulagret skjema her, så sida tegnes på vanlig måte.
 */
function redrawUnsavedCourseForm() {
  if (!courseDetail || !courseFormPage?.state.dirty || !document.getElementById("title-nb")) return false;
  // Midt i en lagring («Lagre», «Publiser» eller «Åpne» på en rad) står skjemaet: lagringen skriver i feltene og feilbanneret som står
  // der, og tegner sida på nytt når den er ferdig.
  if (courseFormPage.state.saving || courseFormPage.state.busy) return true;
  const value = (id, fallback) => document.getElementById(id)?.value ?? fallback;
  const checked = (id, fallback) => document.getElementById(id)?.checked ?? fallback;
  const localeValues = {};
  for (const loc of DETAIL_LOCALES) {
    localeValues[loc] = {
      title: value(`title-${loc}`, courseDetail.localeValues[loc].title),
      description: value(`desc-${loc}`, courseDetail.localeValues[loc].description),
    };
  }
  courseDetail = {
    ...courseDetail,
    localeValues,
    certLevel: value("certLevel", courseDetail.certLevel),
    enrollmentPolicy: value("enrollmentPolicy", courseDetail.enrollmentPolicy),
    sortOrder: value("sortOrder", courseDetail.sortOrder),
    discussionsEnabled: checked("discussionsEnabled", courseDetail.discussionsEnabled),
    discussionOwnerNotifications: checked("discussionOwnerNotifications", courseDetail.discussionOwnerNotifications),
    themeIds: collectCourseThemeIds() ?? courseDetail.themeIds,
    availableThemes: Array.isArray(courseDetail.availableThemes) ? localizeAvailableThemes(courseDetail.availableThemes) : courseDetail.availableThemes,
  };
  courseModules = courseModules.map((item) => ({ ...item, title: localizedText(item.titleSource) || item.title }));
  // Søkefeltet tegnes tomt, så det som var valgt der, må også bort.
  comboboxQuery = "";
  comboboxSelected = null;
  comboboxOpen = false;
  comboboxHighlightedIndex = -1;
  courseFormPage.render();
  // Titlene i «Legg til» kommer fra serveren på menyspråket.
  void refreshPickerLibrary();
  return true;
}

// Kroppen i skjemasida: kursdetaljer + innhold. Feltene beholder id-ene sine (title-nb, certLevel …).
function courseDetailBodyHtml() {
  const { courseId, localeValues, certLevel, enrollmentPolicy, discussionsEnabled, discussionOwnerNotifications, sortOrder, availableThemes, themeIds } = courseDetail;
  // #1150 skive 2b: et arkivert kurs kan ikke lagres (elementlista avvises med `course_item_archived` når innholdet fulgte kurset
  // inn). Feltene, elementlista og innstillingene står sperret til kurset er gjenopprettet; eierpanelet lagrer for seg og er åpent.
  // #1165: det samme for en annens kurs (skrivebeskyttet, `courseIsLocked`).
  const lockOpen = courseIsLocked() ? `<fieldset class="course-archived-lock" disabled data-course-archived-lock>` : "";
  const lockClose = lockOpen ? "</fieldset>" : "";
  return `<div class="detail-layout">
    <div data-form-tab="rediger">${lockOpen}
      <div class="detail-section">
        <h2 class="detail-section-title">${escapeHtml(t("courses.detailsTitle"))}</h2>

        ${DETAIL_LOCALES.map(loc => `
          <div class="locale-tab-pane${loc === activeDetailLocale ? " active" : ""}"
            id="pane-${loc}" role="tabpanel" aria-labelledby="tab-${loc}">
            <div class="form-field">
              <label for="title-${loc}">
                ${escapeHtml(t("ui.name"))}${loc === "nb" ? `<span class="required-note">${escapeHtml(t("ui.required"))}</span>` : ""}
              </label>
              <input id="title-${loc}" type="text" data-field="title" data-locale="${loc}"${loc === "nb" ? " data-form-title" : ""}
                value="${escapeHtml(localeValues[loc].title)}"
                placeholder="${loc === "nb" ? "" : escapeHtml(t("courses.fallbackPlaceholder"))}"
                autocomplete="off" />
            </div>
            <div class="form-field">
              <label for="desc-${loc}">${escapeHtml(t("ui.description"))}</label>
              <textarea id="desc-${loc}" data-field="description" data-locale="${loc}"
                placeholder="${loc === "nb" ? "" : escapeHtml(t("courses.fallbackPlaceholder"))}">${escapeHtml(localeValues[loc].description)}</textarea>
            </div>
          </div>`).join("")}

        <div class="form-field" style="margin-top: var(--space-2)">
          <label for="certLevel">${escapeHtml(t("ui.certLevel"))} <span class="required-note">${escapeHtml(t("ui.required"))}</span></label>
          <select id="certLevel">
            <option value="">${escapeHtml(t("courses.pickLevel"))}</option>
            <option value="basic"${certLevel === "basic" ? " selected" : ""}>${escapeHtml(certLabel("basic"))}</option>
            <option value="intermediate"${certLevel === "intermediate" ? " selected" : ""}>${escapeHtml(certLabel("intermediate"))}</option>
            <option value="advanced"${certLevel === "advanced" ? " selected" : ""}>${escapeHtml(certLabel("advanced"))}</option>
          </select>
        </div>

        ${courseThemesFieldHtml(availableThemes, themeIds)}
      </div>

      <div class="detail-section">
        <h2 class="detail-section-title">${escapeHtml(t("courses.contentTitle"))}</h2>
        <div id="moduleListContainer"></div>
        <!-- #935: ÉN velger for begge typene. Kurset er én ordnet liste av moduler og seksjoner, og
             forfatteren skal ikke lære to mønstre for én handling. Lista åpner ved fokus, så den
             kan blas i som nedtrekket kunne, og søkes i som kombiboksen kunne. -->
        <!-- data-form-untracked: å SØKE er ikke en endring i kurset. Uten merket sto kurset som «Ulagrede
             endringer» etter ett tastetrykk i søket. Å legge til et element merker selv (courseItemsChanged). -->
        <div class="form-add-row">
          <div class="combobox-wrap" id="comboboxWrap" data-form-untracked>
            <label for="comboboxInput" class="sr-only">${escapeHtml(t("courses.pickItem"))}</label>
            <input id="comboboxInput" type="text" class="combobox-input"
              placeholder="${escapeHtml(t("courses.itemSearchPlaceholder"))}"
              autocomplete="off" role="combobox" aria-expanded="false"
              aria-autocomplete="list" aria-controls="comboboxDropdown" />
            <div id="comboboxDropdown" class="combobox-dropdown" role="listbox" hidden></div>
          </div>
          <button id="addItemBtn" class="btn btn-secondary" disabled>${escapeHtml(t("courses.addItem"))}</button>
        </div>
      </div>
    ${lockClose}
    </div>
    <!-- #1094 (QA): utenfor fanepanelene, så meldingen ses fra «Innstillinger» også — en ugyldig plassering
         bytter dit, og feil fra tjeneren kan komme mens forfatteren står der. -->
    <div id="formErrorBanner" hidden></div>
    <div data-form-tab="innstillinger" hidden>
      ${courseId ? `<div class="detail-section" id="ownerPanelHost" data-form-untracked></div>` : ""}
      ${lockOpen}<div class="detail-section">
        <h2 class="detail-section-title">${escapeHtml(t("ui.tab.settings"))}</h2>
        <div class="form-field">
          <label for="enrollmentPolicy">${escapeHtml(t("courses.visibility"))}</label>
          <select id="enrollmentPolicy" aria-describedby="enrollmentPolicyHelp">
            <option value="OPEN"${enrollmentPolicy !== "RESTRICTED" ? " selected" : ""}>${escapeHtml(t("courses.visibility.open"))}</option>
            <option value="RESTRICTED"${enrollmentPolicy === "RESTRICTED" ? " selected" : ""}>${escapeHtml(t("courses.visibility.restricted"))}</option>
          </select>
          <!-- #1197: «Åpent» er frivillig; påkrevd for alle er klassen «Alle deltakere» (doc/DECISIONS.md 2026-11-26). -->
          <p class="small" id="enrollmentPolicyHelp" style="margin: 4px 0 0">${escapeHtml(courseVisibilityHelp(enrollmentPolicy))}</p>
        </div>
        <div class="form-field" style="margin-top: var(--space-2)">
          <label for="sortOrder">${escapeHtml(t("courses.sortOrder"))}</label>
          <input type="number" id="sortOrder" min="0" max="9999" step="1" inputmode="numeric" value="${escapeHtml(sortOrder)}" style="max-width: 8rem" />
          <p class="small" style="margin: 4px 0 0">${escapeHtml(t("courses.sortOrderHelp"))}</p>
        </div>
        <!-- 2.203.0: samme avkrysning som modulens Innstillinger (.settings-check). E-posten til eierne hører til diskusjonen
             og står rykket inn under den. -->
        <div class="form-field" style="margin-top: var(--space-2)">
          <label class="settings-check">
            <input type="checkbox" id="discussionsEnabled"${discussionsEnabled ? " checked" : ""} />
            <span>${escapeHtml(t("courses.discussionsEnabled"))}</span>
          </label>
          <div class="settings-check-sub">
            <label class="settings-check" style="margin-top: 6px">
              <input type="checkbox" id="discussionOwnerNotifications"${discussionOwnerNotifications ? " checked" : ""} />
              <span>${escapeHtml(t("courses.discussionOwnerNotifications"))}</span>
            </label>
            <p class="small" style="margin: 4px 0 0">${escapeHtml(t("courses.discussionOwnerNotificationsHelp"))}</p>
          </div>
        </div>
        <div class="form-field" style="margin-top: var(--space-2)">
          <label for="courseShareLink">${escapeHtml(t("courses.shareLink"))}</label>
          ${courseShareLinkHtml(courseDetail.course?.slug)}
        </div>
        ${courseId ? "" : `<p class="small" style="margin:var(--space-2) 0 0">${escapeHtml(t("courses.saveFirstOwners"))}</p>`}
      </div>${lockClose}
    </div>
    </div>`;
}

// 2.121.0: delingslenka til kurset. Den settes første gang kurset publiseres og endres ikke etterpå,
// så før det finnes det ingen lenke å vise — bare hvorfor.
function courseShareLink(slug) {
  return `${window.location.origin}/kurs/${slug}`;
}

function courseShareLinkHtml(slug) {
  if (!slug) return `<p class="small" id="courseShareLink" style="margin: 4px 0 0">${escapeHtml(t("courses.shareLinkPending"))}</p>`;
  return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <input type="text" id="courseShareLink" readonly value="${escapeHtml(courseShareLink(slug))}" style="flex:1;min-width:16rem" />
      <button type="button" class="btn-secondary" id="courseShareLinkCopy" style="width:auto">${escapeHtml(t("courses.shareLinkCopy"))}</button>
    </div>
    <p class="small" style="margin: 4px 0 0">${escapeHtml(t("courses.shareLinkHelp"))}</p>`;
}

async function copyCourseShareLink() {
  const input = document.getElementById("courseShareLink");
  if (!(input instanceof HTMLInputElement)) return;
  try {
    await navigator.clipboard.writeText(input.value);
    showToast(t("courses.shareLinkCopied"), "success");
  } catch {
    // Uten tilgang til utklippstavla: marker lenka, så den kan kopieres for hånd.
    input.select();
  }
}

// 2.203.0: hjelpeteksten under «Hvem ser kurset» forklarer valget som står, ikke alltid «Åpent for alle».
function courseVisibilityHelp(policy) {
  return t(policy === "RESTRICTED" ? "courses.visibilityHelpRestricted" : "courses.visibilityHelp");
}

function bindCourseDetail() {
  const { courseId } = courseDetail;
  const policySelect = document.getElementById("enrollmentPolicy");
  policySelect?.addEventListener("change", () => {
    const help = document.getElementById("enrollmentPolicyHelp");
    if (help) help.textContent = courseVisibilityHelp(policySelect.value);
  });
  renderModuleList();
  showCourseItemsLoadError();
  initDetailEventListeners(courseId);
  // #787 slice 5: content-owner management for this course (a new course has no id yet).
  const ownerHost = document.getElementById("ownerPanelHost");
  if (ownerHost && courseId) {
    renderOwnerPanel({ container: ownerHost, contentType: "COURSE", contentId: courseId, getHeaders, t }).catch(() => {});
  }
}

// #934 skive 4a: feilet lastingen av elementlista, står meldingen i skjemaets feilbanner, og lagring er stengt.
// #1140 etappe 2: det samme når kurset har et utkast som ikke kom (eller ikke kan leses).
function showCourseItemsLoadError() {
  if (courseItemsLoadFailed) {
    showCourseFormError(`<div class="error-banner" data-course-items-load-error>${escapeHtml(t("courses.itemsLoadError"))}</div>`);
    return true;
  }
  if (courseDraftLoadError) {
    showCourseFormError(`<div class="error-banner" data-course-draft-load-error>${escapeHtml(courseDraftLoadError)}</div>`);
    return true;
  }
  return false;
}

/** Skjemaets feilbanner, med ferdig HTML. */
function showCourseFormError(html) {
  const errorBanner = document.getElementById("formErrorBanner");
  if (!errorBanner) return;
  errorBanner.innerHTML = html;
  errorBanner.hidden = false;
}

// ---------------------------------------------------------------------------
// Skjemasida for kurs (form-page.js). #1046 nivå to.
// ---------------------------------------------------------------------------

let courseDetail = null; // { courseId, course, localeValues, certLevel, enrollmentPolicy, discussionsEnabled }
let initialCourseItemsKey = ""; // #934 skive 3: kursets innhold da det ble lastet
// #934 skive 4a: elementlista kom ikke. Da kan skjemaet ikke lagres — det ville sendt en tom (eller gammel) liste.
let courseItemsLoadFailed = false;
let courseFormPage = null;
// #1140 etappe 2 (skive 2c): utkastet skjemaet lastet, `{ draftId, revision, updatedByName, updatedAt }`, eller null. Lagring,
// publisering og forkasting sender id-en og telleren, så serveren kan se om noen andre har endret utkastet siden.
// `unreadable`: raden finnes, men kan ikke leses; den kan bare forkastes.
let courseDraft = null;
// Teksten når kurset har et utkast som ikke kom. Da er lagring stengt (feilbanneret).
let courseDraftLoadError = null;
// Lista slik den er publisert, når skjemaet viser et utkast (null når den ikke kom). «Publiser utkastet» sammenligner med den.
let publishedCourseItemsKey = null;
// Én handling på utkastet om gangen (publiser eller forkast).
let courseDraftActionRunning = false;

const courseFormTexts = () => formPageTexts(t, { back: t("courses.back"), typeLabel: t("courses.typeLabel"), untitled: t("courses.untitled") });

function switchDetailLocale(loc) {
  activeDetailLocale = loc;
  document.querySelectorAll(".locale-tab-pane").forEach(p => {
    p.classList.toggle("active", p.id === `pane-${activeDetailLocale}`);
  });
}

function getCourseFormPage() {
  if (courseFormPage) return courseFormPage;
  courseFormPage = createFormPage({
    host: pageContent,
    texts: courseFormTexts,
    backHref: "/admin-content/courses",
    // #1170: åpnet rett fra kurslista (merket ved lasting) går «← Tilbake til alle kurs» ett steg tilbake, som nettleserens tilbake.
    backSteps: () => isOverList(),
    // #1153: «Kopi av «…»» og «Kopiert til» under navnet.
    titleNote: () => copyHeaderNoteHtml(courseDetail?.course, { hrefFor: courseHref, t }),
    title: () => {
      const nb = document.getElementById("title-nb")?.value?.trim();
      if (nb) return nb;
      // #1140 etappe 2: før feltet finnes (første tegning av hodet) er det skjemaets verdi som gjelder, og med et utkast er
      // det utkastets navn, ikke det publiserte. Ellers sto overskriften med ett navn og navnefeltet med et annet.
      const loaded = courseDetail?.localeValues?.nb?.title?.trim();
      if (loaded) return loaded;
      return courseDetail?.course ? (localizedText(courseDetail.course.title) || "") : "";
    },
    item: () => courseDetail?.course ?? null,
    isNew: () => !courseDetail?.courseId,
    // #934 skive 3: versjonen («v3.2») ved statusmerket. Et nytt kurs har ingen ennå.
    // #1140 etappe 2: med utkast «Publisert» + «Nyere utkast» (det felles merket), og linja om hvem som lagret det.
    statusHtml: () => {
      const course = courseDetail?.course ?? null;
      return course ? lifecycleBadge(course, t, { versionChip: courseVersionChipHtml(course) }) + courseDraftStateHtml(course) + courseMajorUndoHtml(course) + courseArchivedNoticeHtml() : "";
    },
    t,
    actions: () => courseDetailActions(),
    languages: {
      locales: DETAIL_LOCALES, labels: localeLabels, required: "nb",
      current: () => activeDetailLocale,
      onChange: (loc) => switchDetailLocale(loc),
    },
    // #1170: fanen står i adressen (`?tab=settings`, form-page.js), så en oppfriskning åpner samme fane.
    tabs: { items: () => [{ id: "rediger", label: t("ui.tab.edit") }, { id: "innstillinger", label: t("ui.tab.settings") }] },
    body: () => courseDetailBodyHtml(),
    // #1150 skive 2b: et arkivert kurs har ingen Lagre/Avbryt (se `courseIsArchived`). Leses hver gang hodet tegnes.
    save: { onSave: () => saveCourse(courseDetail?.courseId ?? null), get hidden() { return courseIsLocked(); } },
    afterRender: () => bindCourseDetail(),
  });
  courseFormPage.installGuards();
  return courseFormPage;
}

// Handlingsraden i hodet (F1/F2): det lista kan, kan det åpnede kurset også.
function courseDetailActions() {
  const c = courseDetail?.course;
  if (!c) return [];
  const lifecycle = lifecycleOf(c);
  const cid = escapeHtml(c.id);
  const ctitle = escapeHtml(localizedText(c.title) || c.id);
  const moduleCount = courseModules.filter(it => it.type === "MODULE").length;
  // #1140 etappe 2: rett etter Lagre og Avbryt, og bare når kurset har et lagret utkast. «Publiser utkastet» bare for et
  // publisert kurs (serveren avviser ellers); «Forkast utkast» alltid, så et utkast aldri står uten en vei ut.
  const draftLoaded = courseDraft != null && courseHasDraft(c);
  const exportBtn = `<button type="button" class="row-action-btn" data-action="export" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.export"))}</button>`;
  const archived = lifecycle === "archived";
  // #1169 skive 4b: «Dupliser» først under «Mer», også for den som ikke eier kurset; ikke for et arkivert.
  const duplicateBtn = archived ? "" : `<button type="button" class="row-action-btn" data-action="duplicate" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.duplicate"))}</button>`;
  // #1165: en annens kurs leses, kopieres og eksporteres; resten er eiernes (tjeneren avviser det med 403).
  if (courseIsReadOnly()) return { more: [duplicateBtn, exportBtn] };
  const live = isLiveLifecycle(lifecycle);
  // #1169 skive 2 (doc/DECISIONS.md 28.11.2026): hovedhandlingen for tilstanden som fylt knapp, resten under «Mer» i fast
  // rekkefølge (Eksporter · Forkast utkast · Avpubliser · Arkiver / Slett).
  // #1140 etappe 3b: ÉN «Publiser» for et publisert kurs, når det har et utkast eller nye versjoner (id-en er den fra etappe 2).
  const publishDraft = live && !archived && ((draftLoaded && !courseDraft.unreadable) || (!courseHasDraft(c) && courseNewVersionItems().length > 0));
  const primary = archived
    ? [`<button type="button" class="row-action-btn is-primary" data-action="restore" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.restore"))}</button>`]
    : [
      publishDraft
        ? `<button type="button" id="publishCourseDraftBtn" class="row-action-btn is-primary" data-action="publish-draft" data-course-id="${cid}">${escapeHtml(t("courses.edition.publishAction"))}</button>`
        : "",
      !live && moduleCount > 0
        ? `<button type="button" id="publishCourseBtn" class="row-action-btn is-primary" data-action="publish" data-course-id="${cid}">${escapeHtml(t("ui.action.publish"))}</button>`
        : "",
    ];
  const more = [
    duplicateBtn,
    exportBtn,
    draftLoaded
      ? `<button type="button" id="discardCourseDraftBtn" class="row-action-btn" data-action="discard-draft" data-course-id="${cid}">${escapeHtml(t("courses.draft.discardAction"))}</button>`
      : "",
    !archived && live
      ? `<button type="button" class="row-action-btn" data-action="unpublish" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.unpublish"))}</button>`
      : "",
    archived ? "" : `<button type="button" class="row-action-btn" data-action="archive" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.archive"))}</button>`,
    archived ? `<button type="button" class="row-action-btn destructive" data-action="delete" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("ui.action.delete"))}</button>` : "",
    // #1151 skive 3b/3c: «Slett med innhold» bare for et arkivert kurs, som i lista (tjeneren: `delete_requires_archived`).
    isAdministrator() && archived ? `<button type="button" class="row-action-btn destructive" data-action="cascade-delete" data-course-id="${cid}" data-course-title="${ctitle}">${escapeHtml(t("courses.deleteWithContent"))}</button>` : "",
  ];
  return { primary, more };
}

/**
 * #1150 skive 2b: det åpnede kurset er arkivert. Da kan det ikke lagres: elementer som fulgte kurset inn i arkivet, gir
 * `course_item_archived` på hver lagring av elementlista, og skjemaet sender alltid hele lista. Skjemaet er sperret, Lagre og
 * Avbryt er borte, og linja under merket sier hvorfor. Tjeneren sperrer ikke (det er #1151); dette hindrer bare at forfatteren
 * skriver inn noe som garantert avvises.
 */
function courseIsArchived() {
  const course = courseDetail?.course;
  return Boolean(course) && lifecycleOf(course) === "archived";
}

/**
 * #1165 (produkteier 14.11.2026, «Produsenter bør kunne se hverandres innhold»): den som ikke eier kurset (og ikke er
 * administrator), ser det skrivebeskyttet. Tjeneren sier `canManage` i detaljen; skriverutene avviser uansett. Samme sperre som
 * det arkiverte kurset, med sin egen linje. Uten feltet (eldre tjener) regnes kurset som redigerbart, som lista gjør.
 */
function courseIsReadOnly() {
  const course = courseDetail?.course;
  return Boolean(course) && course.canManage === false;
}

/** Feltene, elementlista og Lagre er sperret: kurset er arkivert, eller den som ser det, kan ikke endre det. */
function courseIsLocked() {
  return courseIsArchived() || courseIsReadOnly();
}

/**
 * #1201: mens fristen løper etter en ny hovedversjon, sier hodet når e-posten sendes, og eieren kan angre. Serveren sender
 * `majorUndo` bare når det fortsatt går (innen fristen, og ingen e-post lagt i kø). Fristen sjekkes også her, så en side som har
 * stått åpen over timen, ikke tilbyr noe serveren vil avvise. Bare for den som kan endre kurset.
 */
function courseMajorUndoOffer(course) {
  const offer = course?.majorUndo ?? null;
  if (!offer || courseIsLocked()) return null;
  const until = Date.parse(offer.until);
  return Number.isFinite(until) && until > Date.now() ? offer : null;
}

function courseMajorUndoHtml(course) {
  const offer = courseMajorUndoOffer(course);
  if (!offer) return "";
  const n = Number(offer.emailRecipients) || 0;
  const values = { version: offer.version, published: formatDateTime(offer.publishedAt), until: formatDateTime(offer.until), n };
  const text = n === 0 ? tf("courses.majorUndo.lineNone", values) : n === 1 ? tf("courses.majorUndo.lineOne", values) : tf("courses.majorUndo.lineMany", values);
  return `<p class="course-draft-line course-major-undo" role="status" data-course-major-undo><span>${escapeHtml(text)}</span>
    <button type="button" class="btn-secondary course-major-undo-button" data-major-undo>${escapeHtml(t("courses.majorUndo.button"))}</button></p>`;
}

let courseMajorUndoRunning = false;

/**
 * «Angre hovedversjon»: hovedversjonen gjøres om til en mindre versjon. Innholdet blir stående; nummeret, kravene og e-postene
 * settes tilbake. Skjemaet lastes på nytt etterpå, så ulagrede endringer må forlates først (samme spørsmål som ellers).
 */
async function undoCourseMajorFromForm(button) {
  const courseId = courseDetail?.courseId ?? null;
  const offer = courseMajorUndoOffer(courseDetail?.course ?? null);
  if (courseMajorUndoRunning || !courseId) return;
  if (!offer) {
    // Fristen gikk ut mens sida sto åpen. Uten dette ble klikket bare borte.
    if (!getCourseFormPage().confirmLeave()) return;
    await renderDetailView(courseId);
    showCourseFormError(`<div class="error-banner" data-course-draft-error>${escapeHtml(t("errors.api.major_undo_window_closed"))}</div>`);
    return;
  }
  if (!getCourseFormPage().confirmLeave()) return;
  if (!window.confirm(tf("courses.majorUndo.confirm", { version: offer.version, backTo: offer.backTo }))) return;
  courseMajorUndoRunning = true;
  if (button) button.disabled = true;
  try {
    const body = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/undo-major-version`, getHeaders, { method: "POST" });
    getCourseFormPage().markClean();
    showToast(tf("courses.majorUndo.done", { to: body?.undone?.to ?? offer.backTo }), "success");
    await renderDetailView(courseId);
  } catch (err) {
    // Fristen er ute, eller e-posten er alt på vei: last kurset på nytt så linja forsvinner, og vis hvorfor.
    const closed = ["major_undo_window_closed", "major_undo_email_sent"].includes(apiErrorCode(err));
    if (closed) await renderDetailView(courseId);
    showCourseDraftError(err);
    if (button && !closed) button.disabled = false;
  } finally {
    courseMajorUndoRunning = false;
  }
}

function courseArchivedNoticeHtml() {
  if (courseIsArchived()) {
    return `<p class="course-archived-notice" role="status" data-course-archived-notice>${escapeHtml(t("courses.archivedNotice"))}</p>`;
  }
  if (courseIsReadOnly()) {
    return `<p class="course-archived-notice" role="status" data-course-readonly-notice>${escapeHtml(t("adminContent.readOnlyNotice"))}</p>`;
  }
  return "";
}

// Etter en livssyklushandling: bli på kurset når man står i det, ellers lista.
async function refreshCourseView(courseId) {
  const route = detectRoute();
  if (route.view === "list") await renderListView();
  else await renderDetailView(courseId ?? route.courseId);
}

// ---------------------------------------------------------------------------
// #1140 etappe 2 (skive 2c): utkastet til et publisert kurs. doc/design/PLAN_1140_E2.md, «Skive 2c: kursbyggeren», og
// doc/DECISIONS.md, «Ingen bryter, og mest mulig likt moduler».
// ---------------------------------------------------------------------------

/** Versjonen deltakerne ser, som «3.2» (uten «v»). */
function courseVersionNumber(course) {
  return courseVersionLabel(course).slice(1);
}

/** Hvorfor et element i utkastet ikke kan publiseres ut i kurset (fra `GET …/draft`), eller null. */
function courseDraftItemProblem(item) {
  if (item?.missing) return "missing";
  if (item?.archivedAt) return "archived";
  // 2.209.0 (planen, punkt 4): et nytt element som går ut med kurset (`publishesWithCourse`), men ikke er ferdig, stopper
  // publiseringen (`422 course_pending_blocked`). Raden sier det før forfatteren trykker «Publiser».
  if (item?.publishesWithCourse && item.notReady) return "notReady";
  // #1192 punkt 4: en upublisert seksjon stopper ikke publiseringen; den er skjult for deltakerne (`courseDraftItemNote`).
  // 2.209.0: en ny modul forfatteren eier, publiseres med kurset; bare andres upubliserte modul stopper.
  if (item?.unpublished && item.type === "MODULE" && !item.publishesWithCourse) return "unpublished";
  return null;
}

/**
 * En merknad som ikke stopper publiseringen: et nytt element som publiseres sammen med kurset (2.209.0), eller en ny seksjon uten
 * publisert versjon som deltakerne ikke ser ennå (andres).
 */
function courseDraftItemNote(item) {
  if (courseDraftItemProblem(item)) return null;
  if (item?.publishesWithCourse) return "publishesWithCourse";
  return item?.unpublished && item.type === "SECTION" ? "sectionHidden" : null;
}

/**
 * Merknaden for en rad i lista. Seksjonsbiblioteket er kilden (`activeVersionId`), så raden får merknaden uansett hvordan den kom
 * inn: lagt til fra velgeren, lest fra utkastet, eller fra det publiserte kurset (QA-porten 2026-11-24: velgeren mistet
 * tilstanden, og «Publiser utkastet» rett etter «Legg til» ga ingen merknad). Mangler biblioteket, står serverens flagg.
 */
function courseItemNote(m) {
  if (m.problem) return null;
  // 2.209.0: serveren har sagt at elementet går ut med kurset; det gjelder over bibliotekets «ikke publisert».
  if (m.note === "publishesWithCourse") return m.note;
  if (m.type === "SECTION") {
    const lib = allLibrarySections.find((s) => s.id === m.refId);
    if (lib) return lib.activeVersionId == null ? "sectionHidden" : null;
  }
  return m.note ?? null;
}

function courseDraftItemToFormItem(item) {
  const refId = item.type === "MODULE" ? item.moduleId : item.sectionId;
  return {
    type: item.type,
    refId,
    title: localizedText(item.title) || refId,
    titleSource: item.title,
    discussionsEnabled: item.discussionsEnabled !== false,
    problem: courseDraftItemProblem(item),
    note: courseDraftItemNote(item),
    ...courseItemMajors(item),
  };
}

/**
 * Under merket: hvem som lagret utkastet og hvilken versjon deltakerne ser. For et kurs som ikke er publisert, med et utkast
 * liggende igjen: veien ut i stedet (publiser kurset igjen, eller forkast utkastet).
 */
function courseDraftStateHtml(course) {
  if (!courseDraft || !courseHasDraft(course)) return "";
  // #1150 skive 2b: et arkivert kurs har sin egen linje (`courseArchivedNoticeHtml`), og rådet «publiser kurset igjen» gjelder
  // ikke før det er gjenopprettet. «Forkast utkast» står fortsatt i handlingsraden (kurs arkivert med utkast før 2.159.0).
  if (lifecycleOf(course) === "archived") return "";
  // #1165: rådet «publiser kurset igjen, eller forkast utkastet» er eiernes. En annen ser bare linja om hvem som lagret det.
  if (!isLiveLifecycle(lifecycleOf(course)) && courseIsReadOnly()) return "";
  if (!isLiveLifecycle(lifecycleOf(course))) {
    return `<p class="course-draft-notice" role="status" data-course-draft-notice>${escapeHtml(t("courses.draft.notLiveNotice"))}</p>`;
  }
  if (courseDraft.unreadable) return "";
  const time = formatDateTime(courseDraft.updatedAt);
  const version = courseVersionNumber(course);
  const text = courseDraft.updatedByName
    ? tf("courses.draft.line", { name: courseDraft.updatedByName, time, version })
    : tf("courses.draft.lineNoName", { time, version });
  return `<p class="course-draft-line" data-course-draft-line>${escapeHtml(text)}</p>`;
}

/** `400 course_draft_item_unusable`: navnene og grunnene serveren sendte, som én setning. Tom når listen mangler. */
function courseDraftUnusableText(err) {
  const items = apiErrorBody(err)?.details?.items;
  if (!Array.isArray(items) || items.length === 0) return "";
  const known = new Set(["archived", "unpublished", "missing"]);
  const list = items
    .map((item) => {
      const name = `«${localizedText(item?.title) || item?.id || ""}»`;
      return known.has(item?.reason) ? `${name} (${t(`courses.draft.reason.${item.reason}`)})` : name;
    })
    .join(", ");
  return tf("courses.draft.unusableList", { items: list });
}

/** Feil fra publisering eller forkasting i skjemaets feilbanner, på brukerens språk. Skjemaet beholder det som står. */
function showCourseDraftError(err) {
  const extra = apiErrorCode(err) === "course_draft_item_unusable" ? courseDraftUnusableText(err) : "";
  showCourseFormError(`<div class="error-banner" data-course-draft-error>${escapeHtml(apiErrorText(err))}${extra ? ` ${escapeHtml(extra)}` : ""}</div>`);
  document.getElementById("formErrorBanner")?.scrollIntoView?.({ block: "nearest" });
}

/**
 * #1140 etappe 3b: kursets ene «Publiser» (var «Publiser utkastet»). Utkastet og forfatterens nye versjoner i kurset går ut
 * sammen, med ett svar. Ulagrede endringer lagres først (feiler det, publiseres ingenting). De nye versjonene leses på nytt (fra
 * utkastet, eller fra kursdetaljen uten utkast), så dialogen viser det som går ut nå. Kan noe av det ikke publiseres, sier
 * dialogen hvorfor, og ingenting går ut. Er innholdet endret (lista, «Ta i bruk» eller en ny versjon) og noen har kursbevis,
 * kommer «Hva slags endring er dette?» med knappen «Publiser som {x.y}»; ellers den enkle dialogen. Ingen visning av hva som
 * endres i lista (produkteier 2026-11-12).
 */
async function publishCourseDraftFromForm() {
  const courseId = courseDetail?.courseId ?? null;
  const course = courseDetail?.course ?? null;
  if (courseDraftActionRunning || !courseId || !course) return;
  if (courseDraft?.unreadable) return;
  if (!courseDraft && courseNewVersionItems().length === 0) return;
  const page = getCourseFormPage();
  // En lagring som pågår («Lagre» rett før «Publiser»), må bli ferdig først: ellers sendes to lagringer med samme teller, og den
  // ene får «noen andre har endret utkastet».
  if (page.state.saving) return;
  courseDraftActionRunning = true;
  const trigger = () => document.getElementById("publishCourseDraftBtn");
  try {
    if (page.state.dirty) {
      page.setBusy(true);
      let saved = false;
      try {
        saved = await saveCourse(courseId, { beforePublish: true });
      } finally {
        page.setBusy(false);
      }
      if (!saved) return;
      page.markClean();
    }
    // De nye versjonene slik de står nå. Med utkast (også et som nettopp ble lagret) fra utkastet, ellers fra kursdetaljen.
    let newVersions;
    let freshCourse = course;
    try {
      if (courseDraft) {
        const view = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/draft`, getHeaders);
        newVersions = view?.draft?.newVersions ?? null;
      } else {
        freshCourse = (await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}`, getHeaders))?.course ?? course;
        newVersions = freshCourse?.newVersions ?? null;
      }
    } catch (err) {
      showCourseDraftError(err);
      return;
    }
    courseNewVersions = newVersions;
    const dialogItems = newVersionDialogItems(newVersions);
    if (newVersions && newVersions.publishable === false) {
      await openCoursePublishDialog({ mode: "blocked", items: dialogItems });
      return returnFocusTo(trigger());
    }
    if (!courseDraft && dialogItems.length === 0) {
      // Noen andre publiserte dem mens skjemaet sto: det er ingenting å publisere lenger.
      showToast(t("courses.draft.publishNothing"), "info");
      await renderDetailView(courseId);
      return;
    }
    // Lista i utkastet (skjemaet er lagret nå) mot den publiserte. Kom ikke den publiserte lista, vet vi det ikke: da avgjør
    // serveren, og svarer `course_version_required` hvis spørsmålet trengs.
    const changes = !courseDraft ? { added: 0, removed: 0, moved: 0, adopted: 0 } : publishedCourseItemsKey === null ? null : courseItemChanges(publishedCourseItemsKey, courseModules);
    const listChanged = Boolean(courseDraft) && publishedCourseItemsKey !== null && courseItemsKey(courseModules) !== publishedCourseItemsKey;
    const contentChanged = listChanged || dialogItems.length > 0;
    // #1164: hvem som ser kurset etter publiseringen, med synligheten i utkastet. Kom ikke svaret, publiseres ingenting.
    let audience;
    try {
      audience = await loadPublishAudience(courseId, { fromDraft: Boolean(courseDraft) });
    } catch (err) {
      showCourseDraftError(err);
      return;
    }
    const target = { courseId, course: freshCourse, versionIds: (newVersions?.items ?? []).map((item) => item.versionId), newVersions, changes, audience };
    let answer;
    if (contentChanged && Number(freshCourse.certificateHolders) > 0) {
      // Spørsmålet om versjon, hva som går ut og hvem som ser kurset, i én dialog.
      answer = await askCourseVersion(freshCourse, changes ?? { added: 0, removed: 0, moved: 0, adopted: 0 }, { saveKey: "courses.draft.publishAs", audience, newVersions });
      if (answer === null) return returnFocusTo(trigger());
    } else {
      const confirmed = await openCoursePublishDialog({
        mode: "plain",
        items: dialogItems,
        audience,
        title: t("courses.publishDialog.draftTitle"),
        text: [newVersionsFootnote(newVersions), dialogItems.length > 0 ? t("courses.edition.goesOut") : ""].filter(Boolean).join(" "),
        confirmLabel: t("courses.edition.publishAction"),
      });
      if (!confirmed) return returnFocusTo(trigger());
    }
    await commitCourseDraftPublish(target, answer);
  } finally {
    courseDraftActionRunning = false;
  }
}

/** Feilene som betyr at det skjemaet viste, ikke lenger er det som står: ingenting er publisert, og sida lastes på nytt. */
const COURSE_EDITION_STALE = new Set(["pending_versions_changed", "course_nothing_to_publish"]);

/**
 * 2.209.0 (produkteier 2026-12-07): noe som skulle gå ut med kurset, er ikke ferdig, og ingenting er publisert. Sperren står; forfatteren
 * skal se HVA og HVORFOR. Kursets «Publiser» (`422 course_pending_blocked`, `details.items`) og «Publiser kurs»
 * (`422 course_publish_blocked_by_items`, `details.unpublishedItems`) får samme sperrede dialog som før trykket: elementene med det som
 * mangler, på leserens språk, og en lenke til modulen. Svarer `true` når dialogen ble vist.
 */
async function showCoursePublishBlocked(err) {
  const code = apiErrorCode(err);
  const details = apiErrorBody(err)?.details;
  const items = code === "course_pending_blocked"
    ? newVersionDialogItems({ items: details?.items })
    : code === "course_publish_blocked_by_items" && Array.isArray(details?.unpublishedItems) ? details.unpublishedItems : null;
  if (!items || items.length === 0) return false;
  await openCoursePublishDialog({ mode: "blocked", items });
  return true;
}

async function commitCourseDraftPublish(target, answer, retried = false) {
  const { courseId, course, versionIds, newVersions, changes, audience } = target;
  const draft = courseDraft;
  // Utkastet fana lastet, eller (uten utkast) kursets teller. `versionIds` er settet dialogen viste; tjeneren sammenligner.
  const loaded = draft
    ? { draftId: draft.draftId, revision: draft.revision }
    : { expectedRevision: Number.isInteger(course?.contentRevision) ? course.contentRevision : 0 };
  try {
    const result = await runWithWorkDialog(t("adminContent.work.publishing"), () => apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/draft/publish`, getHeaders, {
      method: "POST",
      body: JSON.stringify({ loaded, versionIds, ...versionRequestBody(answer, "version") }),
    }));
    showToast(t("courses.draft.published"), "success", tf("courses.draft.publishedDetail", { version: courseVersionNumber(result?.course ?? course) }));
    await renderDetailView(courseId);
  } catch (err) {
    // Noen har fått kursbevis siden kurset ble åpnet, eller lista vi sammenlignet med kom ikke: spør, og prøv én gang til.
    if (!retried && answer === undefined && apiErrorCode(err) === "course_version_required") {
      const holders = Number(apiErrorBody(err)?.details?.certificateHolders);
      const asked = { ...course, certificateHolders: Number.isFinite(holders) && holders > 0 ? holders : course.certificateHolders };
      const again = await askCourseVersion(asked, changes ?? { added: 0, removed: 0, moved: 0, adopted: 0 }, { saveKey: "courses.draft.publishAs", audience, newVersions });
      if (again === null) return;
      await commitCourseDraftPublish({ ...target, course: asked }, again, true);
      return;
    }
    // 2.209.0: noe som skulle gå ut, er ikke ferdig. Dialogen sier hva og hvorfor; sida viser så det som står nå.
    if (await showCoursePublishBlocked(err)) {
      await renderDetailView(courseId);
      return;
    }
    // #1140 etappe 3b: de nye versjonene er endret eller er borte. Ingenting er publisert; sida viser det som står nå, og forfatteren
    // trykker «Publiser» på nytt.
    if (COURSE_EDITION_STALE.has(apiErrorCode(err))) {
      showToast(t("courses.edition.changed"), "warning");
      await renderDetailView(courseId);
      return;
    }
    // #1178 skive 2: navnet eller beskrivelsen i det som skulle ut, mangler et språk. Utkastet står (transaksjonen er rullet
    // tilbake), og «Fyll inn det som mangler» fyller hullene i skjemaet, lagrer utkastet og publiserer det på nytt.
    const gateIssues = courseTextGateIssuesFrom(err);
    if (gateIssues) {
      showCourseTextGateToast(gateIssues, () => fillCourseDraftTextThenPublish({ target, issues: gateIssues, answer }));
      return;
    }
    showCourseDraftError(err);
  }
}

/**
 * #1178 skive 2, vei 3 («Publiser utkastet», bare i skjemaet): skjemaet viser utkastet slik det er lagret («Publiser utkastet»
 * lagret ulagrede endringer først), med det utkastet lot stå «som publisert» fylt inn. Hullene fylles inn i feltene, utkastet
 * lagres uten ny oversetting (ellers ville de utfylte språkene sett «endret» ut og blitt oversatt videre), og publiseres på nytt
 * med de samme svarene. Utkastets id og teller følger lagringen: har noen andre lagret det siden, avviser tjeneren (409).
 */
async function fillCourseDraftTextThenPublish({ target, issues, answer }) {
  const { courseId } = target;
  const page = getCourseFormPage();
  if (courseDraftActionRunning || page.state.saving || courseDetail?.courseId !== courseId) return;
  courseDraftActionRunning = true;
  try {
    const outcome = await runWithWorkDialog(t("courses.textGate.filling"), async () => {
      const gaps = await translateCourseTextGaps(issues, collectLocaleValues());
      if (!gaps) return "noSource";
      if (gaps.filled === 0) return "failed";
      applyCourseLocaleValuesToForm(gaps.values);
      const saved = await saveCourse(courseId, { beforePublish: true, skipTranslation: true });
      if (!saved) return "notSaved";
      page.markClean();
      return gaps.stillMissing ? "partial" : "saved";
    });
    // Lagringen viste selv hvorfor den stoppet (feilbanneret).
    if (outcome === "notSaved") return;
    if (outcome !== "saved") {
      reportCourseTextFill(outcome);
      return;
    }
    // Lagringen lagde et utkast om kurset ikke hadde ett: publiseringen sender det (`courseDraft` er satt av lagringen).
    await commitCourseDraftPublish(target, answer);
  } finally {
    courseDraftActionRunning = false;
  }
}

/** «Forkast utkast»: sletter det lagrede utkastet etter en bekreftelse. Kurset deltakerne ser, endres ikke. */
async function discardCourseDraftFromForm(button) {
  const courseId = courseDetail?.courseId ?? null;
  const course = courseDetail?.course ?? null;
  if (courseDraftActionRunning || getCourseFormPage().state.saving || !courseId || !course || !courseDraft) return;
  if (!window.confirm(tf("courses.draft.discardConfirm", { version: courseVersionNumber(course) }))) return;
  courseDraftActionRunning = true;
  if (button) button.disabled = true;
  const { draftId, revision } = courseDraft;
  try {
    await apiFetch(
      `/api/admin/content/courses/${encodeURIComponent(courseId)}/draft?draftId=${encodeURIComponent(draftId)}&revision=${encodeURIComponent(String(revision))}`,
      getHeaders,
      { method: "DELETE" },
    );
    // Det som var skrevet og ikke lagret, var en del av utkastet, og er forkastet med det.
    getCourseFormPage().markClean();
    showToast(t("courses.draft.discarded"), "success");
    await renderDetailView(courseId);
  } catch (err) {
    showCourseDraftError(err);
    if (button) button.disabled = false;
  } finally {
    courseDraftActionRunning = false;
  }
}

// ---------------------------------------------------------------------------
// Module list rendering (detail view)
// ---------------------------------------------------------------------------

// Innholdslista er endret (lagt til, fjernet, flyttet, «Ta i bruk»): kurset er ulagret, og lista tegnes på nytt.
// ⚠️ Merkingen ligger HER og ikke i `renderModuleList`. Lista tegnes også om uten at noe er endret: når forfatteren kommer
// tilbake til fanen (`refreshPickerLibrary`). Fra 2.181.5 til 2.224.0 merket hver omtegning kurset som ulagret, så et fanebytte,
// og «Eksporter» (nedlastingen tar fokus fra vinduet), slo på Lagre og Avbryt uten at noe var endret (produkteier 23.12.2026).
function courseItemsChanged() {
  if (courseFormPage && courseFormPage.state) courseFormPage.markDirty();
  renderModuleList();
}

// Tegner lista slik `courseModules` står. Merker ikke kurset som ulagret: det gjør `courseItemsChanged`.
function renderModuleList() {
  const container = document.getElementById("moduleListContainer");
  if (!container) return;

  // #935: velgeren tegnes av seg selv ved åpning; det som alt ligger i kurset, filtreres der.
  if (courseModules.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding: var(--space-3) var(--space-2)">
        <p class="empty-state-title" style="font-size: 15px;">${escapeHtml(t("courses.noItemsTitle"))}</p>
        <p class="empty-state-text">${escapeHtml(t("courses.noItemsHint"))}</p>
      </div>`;
    return;
  }

  // #1046 G1: den delte «rad i skjema» (shared.css .form-row) — samme rad som klassens kurs og medlemmer.
  container.innerHTML = `<ul class="form-rows" id="moduleList">
    ${courseModules.map((m, i) => {
      // #1170 (doc/DECISIONS.md 30.11.2026): elementet åpnes i SAMME fane (var ny fane, #744). Er kurset ulagret, lagres det
      // først (`openCourseItem`), så ingenting går tapt; lenka spør derfor ikke «forlate sida?» (`data-form-saves-first`).
      // Modul → samtale-editoren; seksjon → seksjons-editoren.
      const openHref = buildCourseItemHref(m, aktivtKursId);
      // #1140 etappe 2: et element i utkastet som er arkivert, avpublisert eller slettet siden utkastet ble lagret, merkes med
      // grunnen. Publiseringen avvises av serveren til det er tatt ut.
      // #1192 punkt 4: en upublisert seksjon får en merknad som ikke stopper publiseringen.
      const note = courseItemNote(m);
      // #1140 etappe 3b (punkt 3): en nyere hovedversjon av modulen, og «Ta i bruk». Tatt i bruk: hvilken, og «Avbryt». Det er en
      // vanlig endring i skjemaet; den går ut med «Publiser» (eller med Lagre, for et kurs som aldri er publisert). Ikke i et
      // kurs som ikke kan endres.
      const newerMajor = courseIsLocked() ? null : courseItemNewerMajor(m);
      const adopted = !courseIsLocked() && courseItemAdopted(m);
      const majorNote = newerMajor
        ? `<span class="form-row-note" data-item-newer-major="${newerMajor}">${escapeHtml(tf("courses.adopt.available", { n: newerMajor }))} <button type="button" class="row-action-btn" data-adopt="${i}">${escapeHtml(t("courses.adopt.action"))}</button></span>`
        : adopted
          ? `<span class="form-row-note" data-item-adopted="${m.shownMajor}">${escapeHtml(tf("courses.adopt.adopted", { n: m.shownMajor, from: m.liveMajor }))} <button type="button" class="row-action-btn" data-adopt-cancel="${i}">${escapeHtml(t("courses.adopt.cancel"))}</button></span>`
          : "";
      const problemNote = m.problem
        ? `<span class="form-row-note" data-item-problem="${escapeHtml(m.problem)}">${escapeHtml(t(`courses.draft.item.${m.problem}`))}</span>`
        : note
          ? `<span class="form-row-note" data-item-note="${escapeHtml(note)}">${escapeHtml(t(`courses.draft.item.${note}`))}</span>`
          : "";
      return `
      <li class="form-row${m.problem ? " is-blocked" : note || majorNote ? " has-note" : ""}" data-item-type="${m.type}" data-ref-id="${escapeHtml(m.refId)}">
        <span class="form-row-order">${i + 1}.</span>
        <span class="form-row-badge">${courseItemTypeBadge(m.type)}</span>
        <span class="form-row-title">${escapeHtml(m.title)}</span>
        <div class="form-row-actions">
          <button type="button" class="row-action-btn" data-move="up" data-index="${i}" ${i === 0 ? "disabled" : ""} aria-label="${escapeHtml(t("courses.moveUp"))}">↑</button>
          <button type="button" class="row-action-btn" data-move="down" data-index="${i}" ${i === courseModules.length - 1 ? "disabled" : ""} aria-label="${escapeHtml(t("courses.moveDown"))}">↓</button>
          <a href="${openHref}" class="row-action-btn" data-open-item="${i}" data-form-saves-first>${escapeHtml(t("ui.action.open"))}</a>
          <button type="button" class="row-action-btn destructive" data-remove="${i}" aria-label="${escapeHtml(t("courses.removeModule"))}">${escapeHtml(t("ui.action.remove"))}</button>
        </div>
        ${problemNote}
        ${majorNote}
      </li>`;
    }).join("")}
  </ul>`;

  document.getElementById("moduleList")?.addEventListener("click", handleModuleListClick);
  // #923: per-element diskusjons-toggle er borte. Diskusjon finnes bare på kursnivå, så en bryter
  // for «diskusjon på akkurat dette elementet» styrte en flate deltakeren ikke lenger har.
  // Verdien leses fortsatt fra kurset og sendes uendret tilbake i PUT /courses/:id/items ved lagring,
  // så ingenting i databasen endres av at bryteren forsvant — den kan skrus på igjen ved å
  // gjenopprette dette feltet.
}

function handleModuleListClick(e) {
  const openLink = e.target.closest("[data-open-item]");
  if (openLink) {
    openCourseItem(e, courseModules[Number.parseInt(openLink.dataset.openItem, 10)]);
    return;
  }
  // #1140 etappe 3b: «Ta i bruk» setter den nyeste hovedversjonen på raden; «Avbryt» setter tilbake den kurset står på.
  const adoptBtn = e.target.closest("[data-adopt]");
  if (adoptBtn) {
    const item = courseModules[Number.parseInt(adoptBtn.dataset.adopt, 10)];
    const major = courseItemNewerMajor(item);
    if (major) {
      item.shownMajor = major;
      courseItemsChanged();
      document.querySelector(`#moduleList [data-adopt-cancel="${adoptBtn.dataset.adopt}"]`)?.focus();
    }
    return;
  }
  const cancelAdoptBtn = e.target.closest("[data-adopt-cancel]");
  if (cancelAdoptBtn) {
    const item = courseModules[Number.parseInt(cancelAdoptBtn.dataset.adoptCancel, 10)];
    if (item) {
      item.shownMajor = item.liveMajor;
      courseItemsChanged();
      document.querySelector(`#moduleList [data-adopt="${cancelAdoptBtn.dataset.adoptCancel}"]`)?.focus();
    }
    return;
  }
  const moveBtn = e.target.closest("[data-move]");
  if (moveBtn) {
    const idx = parseInt(moveBtn.dataset.index, 10);
    const dir = moveBtn.dataset.move;
    moveModule(idx, dir);
    return;
  }
  const removeBtn = e.target.closest("[data-remove]");
  if (removeBtn) {
    const idx = parseInt(removeBtn.dataset.remove, 10);
    courseModules.splice(idx, 1);
    courseItemsChanged();
    updateComboboxDropdown();
  }
}

// #1170: «Åpne» i samme fane. Uten ulagrede endringer følger lenka seg selv. Med ulagrede endringer lagres kurset først, som
// «Publiser utkastet» gjør (et publisert kurs lagres til utkastet; ingenting deltakerne ser, endres), og så åpnes elementet.
// Feiler lagringen (eller forfatteren avbryter et spørsmål i den), blir hen stående med feilmeldingen. Ctrl-, Shift- og
// midtklikk åpner i ny fane som nettleseren vil, uten lagring: kurset står åpent i denne fanen.
let openingCourseItem = false;
async function openCourseItem(event, item) {
  if (!item) return;
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const page = getCourseFormPage();
  if (!page.state.dirty) return;
  event.preventDefault();
  if (openingCourseItem || page.state.saving || page.state.busy || courseDraftActionRunning) return;
  openingCourseItem = true;
  const courseId = courseDetail?.courseId ?? null;
  let saved = false;
  try {
    page.setBusy(true);
    try {
      saved = await saveCourse(courseId, { leaving: true });
    } finally {
      page.setBusy(false);
    }
    if (!saved) return;
    page.markClean();
    const savedId = typeof saved === "string" ? saved : courseId;
    // Et nytt kurs fikk sin id av lagringen: oppføringen under elementet blir kurset, ikke «nytt kurs».
    if (!courseId) window.history.replaceState(window.history.state, "", page.withTab(`/admin-content/courses/${encodeURIComponent(savedId)}`));
    window.location.href = buildCourseItemHref(item, savedId);
  } finally {
    openingCourseItem = false;
  }
}

function moveModule(idx, dir) {
  courseModules = moveItem(courseModules, idx, dir);
  courseItemsChanged();
}

// ---------------------------------------------------------------------------
// Searchable combobox
// ---------------------------------------------------------------------------

// #440: only show PUBLISHED modules in the course picker. A course referring to an unpublished module
// creates latent failures (broken exports, broken course publish, broken participant view). Authors
// finalise modules first, then assemble courses.
//
// ⚠️ «Publisert» = har en live versjon, også når det ligger en nyere, upublisert lagring oppå
// (`published_with_draft`). Sjekken var `status === "published"`, og en live modul forsvant fra søket i
// det øyeblikket forfatteren lagret en endring i den (prod 13.11.2026).
//
// #1171: det som ikke tilbys, men som søket forklarer: moduler som aldri er publisert (`draft`). Arkiverte nevnes ikke.
async function loadPickerModules() {
  const libData = await apiFetch(`/api/admin/content/modules/library?locale=${encodeURIComponent(currentLocale)}`, getHeaders);
  const modules = libData.modules ?? [];
  return {
    live: modules.filter(m => isLiveLifecycle(m.lifecycle)),
    unpublished: modules.filter(m => m.lifecycle === "draft"),
  };
}

/** #1171: moduler uten publisert versjon som matcher søket (ikke de som alt ligger i kurset). Tom uten søketekst. */
function unpublishedModuleMatches() {
  const q = comboboxQuery.trim().toLowerCase();
  if (!q) return [];
  const added = new Set(courseModules.filter(m => m.type === "MODULE").map(m => m.refId));
  return unpublishedLibraryModules
    .filter(m => !added.has(m.id))
    .map(m => localizedText(m.title) || m.id)
    .filter(title => title.toLowerCase().includes(q))
    .sort((a, b) => a.localeCompare(b, "nb"));
}

/** #1171: linja under treffene. Ikke et valg (ingen `combobox-option`), så pilene og klikk hopper over den. */
function unpublishedModulesHintHtml() {
  const names = unpublishedModuleMatches();
  if (names.length === 0) return "";
  const shown = names.slice(0, 3).map(n => `«${n}»`).join(", ") + (names.length > 3 ? " …" : "");
  return `<div class="combobox-hint" data-unpublished-modules="${names.length}">${escapeHtml(tf("courses.pickerUnpublishedModules", { names: shown }))}</div>`;
}

// #490/#992: arkiverte seksjoner filtreres bort — samme grep som modul-søsteren over gjør med
// upubliserte. Uten det tilbød nedtrekkslista noe `/items` avviser med 400, og fordi ruta skriver HELE
// sekvensen, feilet da ikke bare den ene raden: forfatteren mistet alle endringene i lagringen.
//
// ⚠️ Dette er ikke sannheten om regelen, bare høfligheten. Backend eier avslaget
// (`assertContentUsableInCourse`), og skal fortsette å gjøre det — en klient som filtrerer er en klient
// som kan bli utdatert. Poenget er å ikke by fram noe vi vet blir avvist.
async function loadPickerSections() {
  const secData = await apiFetch("/api/admin/content/sections", getHeaders);
  return (secData.sections ?? []).filter(s => !s.archivedAt);
}

// Forfatteren publiserer en modul i én fane og vil sette den inn i kurset i en annen. Lista ble hentet
// da kurset ble åpnet, og kurset har gjerne ulagret arbeid — å laste sida på nytt er ikke en utvei.
// Derfor hentes lista på nytt hver gang forfatteren kommer tilbake til fanen eller vinduet. Feiler
// hentingen, står den forrige lista.
let pickerRefreshBound = false;
let pickerRefreshRunning = false;
function bindPickerRefresh() {
  if (pickerRefreshBound) return;
  pickerRefreshBound = true;
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshPickerLibrary(); });
  window.addEventListener("focus", () => refreshPickerLibrary());
}

async function refreshPickerLibrary() {
  // Bare mens kursbyggeren vises, og én henting av gangen (fanebytte gir begge hendelsene over).
  if (pickerRefreshRunning || !document.getElementById("comboboxInput")) return;
  pickerRefreshRunning = true;
  try {
    const [modules, sections] = await Promise.allSettled([loadPickerModules(), loadPickerSections()]);
    if (modules.status === "fulfilled") ({ live: allLibraryModules, unpublished: unpublishedLibraryModules } = modules.value);
    if (sections.status === "fulfilled") allLibrarySections = sections.value;
    if (modules.status === "fulfilled" || sections.status === "fulfilled") {
      // #1214: en rad lagt til fra velgeren har bare tittelen på språket den ble lagt til på. Biblioteket har den på menyspråket.
      courseModules = courseModules.map((item) => {
        if (item.titleSource) return item;
        const lib = (item.type === "SECTION" ? allLibrarySections : allLibraryModules).find((entry) => entry.id === item.refId);
        return lib ? { ...item, title: localizedText(lib.title) || item.title } : item;
      });
      // QA 2026-11-24: merknaden «Ikke publisert ennå» leses fra biblioteket; tegn lista på nytt så den følger en seksjon som er
      // publisert eller avpublisert i en annen fane. Lytteren bindes på nytt i `renderModuleList`.
      if (document.getElementById("moduleList")) renderModuleList();
    }
    updateComboboxDropdown();
  } finally {
    pickerRefreshRunning = false;
  }
}

// #935: moduler og seksjoner i én liste, alfabetisk, med typen som merke i raden. Det som alt
// ligger i kurset, tilbys ikke igjen (samme regel begge veier — den fantes for begge før også).
function getComboboxOptions() {
  const added = new Set(courseModules.map(m => `${m.type}:${m.refId}`));
  const q = comboboxQuery.trim().toLowerCase();
  const items = [
    ...allLibraryModules.map(m => ({ id: m.id, type: "MODULE", title: localizedText(m.title) || m.id })),
    ...allLibrarySections.map(s => ({ id: s.id, type: "SECTION", title: localizedText(s.title) || s.id })),
  ];
  return items
    .filter(item => !added.has(`${item.type}:${item.id}`))
    .filter(item => !q || item.title.toLowerCase().includes(q) || item.id.toLowerCase().includes(q))
    .sort((a, b) => a.title.localeCompare(b.title, "nb"));
}

function isComboboxSelected(item) {
  return !!comboboxSelected && comboboxSelected.id === item.id && comboboxSelected.type === item.type;
}

function updateComboboxDropdown() {
  const input = document.getElementById("comboboxInput");
  const dropdown = document.getElementById("comboboxDropdown");
  const addBtn = document.getElementById("addItemBtn");
  if (!input || !dropdown) return;

  const options = getComboboxOptions();

  // #935: lista står åpen også uten søketekst (ved fokus), så forfatteren kan bla som i et
  // nedtrekk. Før krevde den tekst — og seksjonene lå i et nedtrekk som ikke kunne søkes i.
  if (!comboboxOpen) {
    dropdown.hidden = true;
    input.setAttribute("aria-expanded", "false");
    return;
  }

  dropdown.hidden = false;
  input.setAttribute("aria-expanded", "true");

  if (options.length === 0) {
    dropdown.innerHTML = `<div class="combobox-empty">${escapeHtml(t(comboboxQuery.trim() ? "courses.noItemsMatch" : "courses.noItemsAvailable"))}</div>` + unpublishedModulesHintHtml();
    comboboxSelected = null;
    if (addBtn) addBtn.disabled = true;
    return;
  }

  if (comboboxHighlightedIndex >= options.length) comboboxHighlightedIndex = options.length - 1;
  dropdown.innerHTML = options.map((item, index) => `
    <div class="combobox-option${isComboboxSelected(item) ? " selected" : ""}${index === comboboxHighlightedIndex ? " highlighted" : ""}"
      id="comboboxOption-${index}"
      role="option" aria-selected="${isComboboxSelected(item)}"
      data-item-id="${escapeHtml(item.id)}" data-item-type="${item.type}" data-item-title="${escapeHtml(item.title)}">
      <span class="form-row-badge">${courseItemTypeBadge(item.type)}</span>
      ${escapeHtml(item.title)}
      <span class="combobox-option-id">${escapeHtml(item.id)}</span>
    </div>`).join("") + unpublishedModulesHintHtml();
  // #977: skjermleseren følger markeringen via aria-activedescendant; fokus blir i feltet.
  if (comboboxHighlightedIndex >= 0) {
    input.setAttribute("aria-activedescendant", `comboboxOption-${comboboxHighlightedIndex}`);
    dropdown.querySelector(`#comboboxOption-${comboboxHighlightedIndex}`)?.scrollIntoView?.({ block: "nearest" });
  } else {
    input.removeAttribute("aria-activedescendant");
  }

  dropdown.querySelectorAll(".combobox-option").forEach(opt => {
    opt.addEventListener("mousedown", e => {
      e.preventDefault();
      chooseComboboxItem({ id: opt.dataset.itemId, type: opt.dataset.itemType, title: opt.dataset.itemTitle });
    });
  });

  if (addBtn) addBtn.disabled = !comboboxSelected;
}

// Ett valg, samme vei for mus og tastatur: feltet viser tittelen, lista lukkes, «Legg til» åpnes.
function chooseComboboxItem(item) {
  comboboxSelected = { id: item.id, type: item.type };
  const input = document.getElementById("comboboxInput");
  if (input) input.value = item.title;
  comboboxOpen = false;
  comboboxHighlightedIndex = -1;
  updateComboboxDropdown();
  const addBtn = document.getElementById("addItemBtn");
  if (addBtn) addBtn.disabled = false;
}

// #935: én «Legg til» for begge typene. Seksjonsvelgeren (#490) var et eget nedtrekk med en knapp
// som alltid var aktiv — nå går seksjoner samme vei som moduler.
function addSelectedItem() {
  if (!comboboxSelected) return;
  const item = getComboboxOptions().find(isComboboxSelected)
    ?? (comboboxSelected.type === "SECTION"
      ? allLibrarySections.filter(x => x.id === comboboxSelected.id).map(x => ({ id: x.id, type: "SECTION", title: localizedText(x.title) || x.id }))[0]
      : allLibraryModules.filter(x => x.id === comboboxSelected.id).map(x => ({ id: x.id, type: "MODULE", title: localizedText(x.title) || x.id }))[0]);
  if (!item) return;
  courseModules.push({ type: item.type, refId: item.id, title: item.title });
  comboboxSelected = null;
  comboboxQuery = "";
  comboboxOpen = false;
  const input = document.getElementById("comboboxInput");
  if (input) input.value = "";
  updateComboboxDropdown();
  courseItemsChanged();
}

// ---------------------------------------------------------------------------
// Detail event listeners
// ---------------------------------------------------------------------------

// Handlingsraden i skjemasidas hode — samme handlere som lista (handleListTableClick). ⚠️ Delegert fra
// `pageContent`, bundet ÉN gang: hodet tegnes på nytt (`refreshHeader`, f.eks. når en navnefeil bytter
// til bokmålspanelet), og en lytter på `.form-page-actions` fulgte med det gamle elementet ut — knappene
// sluttet å virke til sida ble lastet på nytt (QA-porten 2.89.1; samme feil som seksjonsredigereren
// hadde i 2.88.3). Lista har ingen `.form-page-actions`, så dette rører ikke radhandlingene.
let headerActionsBound = false;
function bindHeaderActions() {
  if (headerActionsBound) return;
  headerActionsBound = true;
  pageContent.addEventListener("click", (e) => {
    // 2.121.0: delingslenka står i skjemaet, som tegnes om — derfor her, delegert, og ikke på knappen.
    if (e.target.closest("#courseShareLinkCopy")) {
      copyCourseShareLink();
      return;
    }
    // #1201: «Angre hovedversjon» står i hodets statuslinje, som også tegnes om.
    const undo = e.target.closest("[data-major-undo]");
    if (undo) {
      undoCourseMajorFromForm(undo);
      return;
    }
    const btn = e.target.closest(".form-page-actions [data-action]");
    if (!btn) return;
    // #1140 etappe 2: utkastets to knapper forlater ikke skjemaet, og spør ikke om det. «Publiser utkastet» lagrer det som
    // er skrevet først; «Forkast utkast» har sin egen bekreftelse, som gjelder det ulagrede også.
    if (btn.dataset.action === "publish-draft") {
      publishCourseDraftFromForm();
      return;
    }
    if (btn.dataset.action === "discard-draft") {
      discardCourseDraftFromForm(btn);
      return;
    }
    if (!getCourseFormPage().confirmLeave()) return;
    handleListTableClick(e, btn);
  });
}

// ---------------------------------------------------------------------------
// 2.102.0: tema i «Mine kurs». Kurset står under hvert tema som er valgt her.
// ---------------------------------------------------------------------------

/** Temaene kurset kan velge blant, alfabetisk på leserens språk; null når lista ikke kom. */
async function loadAvailableThemes() {
  try {
    const body = await apiFetch("/api/admin/content/themes", getHeaders);
    return localizeAvailableThemes((body.themes ?? []).map((theme) => ({ id: theme.id, nameSource: theme.name })));
  } catch {
    return null;
  }
}

/** Temanavnene på menyspråket, i alfabetisk rekkefølge. Kildeteksten beholdes, så lista kan vises på et annet språk (#1214). */
function localizeAvailableThemes(themes) {
  return themes
    .map((theme) => ({ ...theme, name: localizedText(theme.nameSource) || theme.nameSource }))
    .sort((a, b) => a.name.localeCompare(b.name, intlLocale(currentLocale), { numeric: true, sensitivity: "base" }));
}

function courseThemesSummary(names) {
  return names.length > 0 ? tf("courses.themes.summary", { themes: names.join(", ") }) : t("courses.themes.summaryNone");
}

function courseThemesFieldHtml(availableThemes, themeIds) {
  if (!Array.isArray(availableThemes)) return "";
  const picked = new Set(themeIds);
  const options = availableThemes.length > 0
    ? `<div class="course-theme-options">${availableThemes.map((theme) => `
        <label class="course-theme-option">
          <input type="checkbox" name="courseTheme" value="${escapeHtml(theme.id)}"${picked.has(theme.id) ? " checked" : ""} />
          ${escapeHtml(theme.name)}
        </label>`).join("")}</div>`
    : `<p class="small" style="margin:0">${escapeHtml(t("courses.themes.none"))}</p>`;
  const names = availableThemes.filter((theme) => picked.has(theme.id)).map((theme) => theme.name);
  return `<fieldset class="course-theme-field" id="courseThemesField">
    <legend>${escapeHtml(t("courses.themes.title"))}</legend>
    <p class="small" style="margin: 0 0 var(--space-1)">${escapeHtml(t("courses.themes.help"))}</p>
    ${options}
    <p class="small" id="courseThemesSummary" style="margin: var(--space-1) 0 0">${escapeHtml(courseThemesSummary(names))}</p>
  </fieldset>`;
}

function bindCourseThemesField() {
  const field = document.getElementById("courseThemesField");
  field?.addEventListener("change", () => {
    const names = [...field.querySelectorAll('input[name="courseTheme"]:checked')]
      .map((input) => input.closest("label")?.textContent?.trim() ?? "");
    const summary = document.getElementById("courseThemesSummary");
    if (summary) summary.textContent = courseThemesSummary(names);
  });
}

/** De valgte temaene, eller undefined når valget ikke vises (lista kom ikke) — da røres de ikke. */
function collectCourseThemeIds() {
  const field = document.getElementById("courseThemesField");
  if (!field) return undefined;
  return [...field.querySelectorAll('input[name="courseTheme"]:checked')].map((input) => input.value);
}

function initDetailEventListeners(courseId) {
  bindHeaderActions();
  bindCourseThemesField();

  // Combobox
  const comboboxInput = document.getElementById("comboboxInput");
  comboboxInput?.addEventListener("input", () => {
    comboboxQuery = comboboxInput.value;
    comboboxSelected = null;
    comboboxHighlightedIndex = -1;
    comboboxOpen = true;
    const addBtn = document.getElementById("addItemBtn");
    if (addBtn) addBtn.disabled = true;
    updateComboboxDropdown();
  });
  // #977: tastaturet. Piltaster flytter markeringen, Enter velger den markerte (og legger den til om
  // den alt var valgt), Escape lukker. Uten dette var «Legg til modul» uoppnåelig uten mus.
  comboboxInput?.addEventListener("keydown", (e) => {
    const options = getComboboxOptions();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (options.length === 0) return;
      e.preventDefault();
      if (!comboboxOpen) comboboxOpen = true;
      const delta = e.key === "ArrowDown" ? 1 : -1;
      comboboxHighlightedIndex = (comboboxHighlightedIndex + delta + options.length) % options.length;
      updateComboboxDropdown();
      return;
    }
    if (e.key === "Enter") {
      if (!comboboxOpen || comboboxHighlightedIndex < 0 || comboboxHighlightedIndex >= options.length) return;
      e.preventDefault();
      chooseComboboxItem(options[comboboxHighlightedIndex]);
      return;
    }
    if (e.key === "Escape" && comboboxOpen) {
      e.preventDefault();
      comboboxOpen = false;
      comboboxHighlightedIndex = -1;
      updateComboboxDropdown();
    }
  });
  comboboxInput?.addEventListener("focus", () => {
    // #935: åpner ved fokus, også uten tekst — lista kan blas i.
    if (!comboboxSelected) {
      comboboxOpen = true;
      updateComboboxDropdown();
    }
  });
  comboboxInput?.addEventListener("blur", () => {
    setTimeout(() => {
      // Er forfatteren alt tilbake i feltet, står lista åpen. Uten dette lukket et raskt klikk ut og inn lista igjen.
      if (document.activeElement?.id === "comboboxInput") return;
      comboboxOpen = false;
      updateComboboxDropdown();
    }, 150);
  });

  document.getElementById("addItemBtn")?.addEventListener("click", addSelectedItem);

  // Save
}

// ---------------------------------------------------------------------------
// Save course
// ---------------------------------------------------------------------------

function collectLocaleValues() {
  const title = {};
  const description = {};
  for (const loc of DETAIL_LOCALES) {
    const titleEl = document.getElementById(`title-${loc}`);
    const descEl = document.getElementById(`desc-${loc}`);
    const tv = titleEl?.value.trim() ?? "";
    const dv = descEl?.value.trim() ?? "";
    if (tv) title[loc] = tv;
    if (dv) description[loc] = dv;
  }
  return { title, description };
}

function normalizeLocalizedRequestValue(valueMap) {
  const entries = Object.entries(valueMap).filter(([, value]) => typeof value === "string" && value.trim());
  if (entries.length === 0) return undefined;
  // ⚠️ Her sto: er ENGELSK det eneste utfylte språket, send en ren streng i stedet for kartet.
  //
  // En ren streng bærer ikke noe språkmerke, og serveren leser den som bokmål (#930). Et kurs med
  // bare engelsk tittel ble derfor registrert som norsk, og publiseringsgaten navnga feil språk som
  // manglende — nøyaktig feilen #930 rettet for moduler.
  //
  // Merk asymmetrien den skapte: bare-norsk beholdt kartet, bare-engelsk mistet det. Serveren
  // godtar delvise kart (`localizedTextPatchSchema`), så kollapsen var aldri nødvendig.
  return Object.fromEntries(entries);
}

function resolveContentAdminDefaults() {
  const defaults = participantRuntimeConfig?.identityDefaults?.contentAdmin;
  if (defaults && typeof defaults === "object") {
    return defaults;
  }
  return participantRuntimeConfig?.identityDefaults ?? {
    userId: "content-owner-1",
    email: "content.owner@company.com",
    name: "Platform Content Owner",
    department: "Learning",
    roles: ["SUBJECT_MATTER_OWNER"],
  };
}

function resolveActiveWorkspaceRoles() {
  if (Array.isArray(activeUserRoles) && activeUserRoles.length > 0) {
    return activeUserRoles;
  }
  const defaults = resolveContentAdminDefaults();
  return Array.isArray(defaults?.roles) && defaults.roles.length > 0 ? defaults.roles : ["SUBJECT_MATTER_OWNER"];
}

/**
 * Lagre. Et nytt kurs og et kurs som ikke er publisert, lagres direkte som før. #1140 etappe 2: et PUBLISERT kurs lagres til
 * utkastet (`PUT …/draft`), uten spørsmål om versjon; ingenting deltakerne ser, endres.
 * `beforePublish`: kalt av «Publiser utkastet». Da vises ingen melding, og visningen lastes ikke på nytt (publiseringen gjør det);
 * id-en og telleren til det lagrede utkastet huskes, så publiseringen sender dem.
 */
/**
 * #1170 `leaving`: kalt av «Åpne» (`openCourseItem`), som forlater kurset rett etterpå. Da vises ingen melding, og visningen
 * lastes ikke på nytt; svaret er kursets id (et nytt kurs får den her), eller `false`.
 */
async function saveCourse(courseId, { beforePublish = false, skipTranslation = false, leaving = false } = {}) {
  const saveBtn = document.getElementById("formSaveBtn");
  const errorBanner = document.getElementById("formErrorBanner");

  // #934 skive 4a: uten elementlista lagres ingenting — en lagring ville tatt bort det som ikke ble lastet.
  if (courseId && showCourseItemsLoadError()) return false;

  const collectedValues = collectLocaleValues();
  const certLevel = document.getElementById("certLevel")?.value ?? "";
  // #1164: bare en verdi feltet faktisk har, sendes. Uten feltet sendes ingenting (et nytt kurs blir begrenset på tjeneren, et
  // lagret beholder sin) — før ble et manglende felt til «Åpen».
  const policyValue = document.getElementById("enrollmentPolicy")?.value;
  const enrollmentPolicy = policyValue === "OPEN" || policyValue === "RESTRICTED" ? policyValue : undefined;
  const discussionsEnabled = document.getElementById("discussionsEnabled")?.checked !== false;
  const discussionOwnerNotifications = document.getElementById("discussionOwnerNotifications")?.checked !== false;
  // #1093: tomt felt sendes som null (alfabetisk); et tall sendes som tall.
  // #1094: et tallfelt gir tom verdi for «1-» (validity.badInput), og «1e2» ble tolket som 1 — begge
  // lagret stille noe annet enn forfatteren skrev. Bare et helt tall 0–9999, ellers melding og stopp.
  const sortOrderInput = document.getElementById("sortOrder");
  const sortOrderRaw = (sortOrderInput?.value ?? "").trim();
  const sortOrderBad = Boolean(sortOrderInput?.validity?.badInput)
    || (sortOrderRaw !== "" && (!/^\d+$/.test(sortOrderRaw) || Number(sortOrderRaw) > 9999));
  if (sortOrderBad) {
    if (errorBanner) {
      errorBanner.innerHTML = `<div class="error-banner">${escapeHtml(t("courses.sortOrderInvalid"))}</div>`;
      errorBanner.hidden = false;
    }
    courseFormPage?.showTab?.("innstillinger");
    sortOrderInput?.focus();
    return false;
  }
  const sortOrder = sortOrderRaw === "" ? null : Number.parseInt(sortOrderRaw, 10);
  const themeIds = collectCourseThemeIds();
  // #1178: bare det som er endret siden sist lagring, oversettes, fra språket forfatteren står i hvis det er endret.
  // `skipTranslation`: «Fyll inn det som mangler» har alt oversatt hullene; de skal ikke oversettes videre til de andre språkene.
  const translationPlan = skipTranslation ? {} : changedFieldTranslations(
    {
      title: { current: collectedValues.title, saved: initialDetailLocaleValues.title },
      description: { current: collectedValues.description, saved: initialDetailLocaleValues.description },
    },
    { editLocale: activeDetailLocale, locales: DETAIL_LOCALES },
  );
  const effectiveValues = await translateCourseCopyForSave(translationPlan, collectedValues, initialDetailLocaleValues);
  meldFeiledeLokaler(effectiveValues.failedLocales);
  const normalizedTitle = normalizeLocalizedRequestValue(effectiveValues.title);
  const normalizedDescription = normalizeLocalizedRequestValue(effectiveValues.description);

  // Validation. #1046 (produkteier 12.09): bokmål er det påkrevde språket — navnet må finnes på
  // bokmål før kurset kan lagres. De andre språkene kan fylles etterpå; publiseringsgaten krever alle tre.
  if (!String(effectiveValues.title?.nb ?? "").trim()) {
    if (errorBanner) {
      errorBanner.innerHTML = `<div class="error-banner">${escapeHtml(t("courses.nameRequiredNb"))}</div>`;
      errorBanner.hidden = false;
    }
    // Feltet ligger i «Rediger», og i bokmålspanelet. Står forfatteren på «Innstillinger», eller er
    // et annet språkpanel valgt (det følger grensesnittspråket), havnet fokus i et skjult felt.
    courseFormPage?.showTab?.("rediger");
    if (activeDetailLocale !== "nb") {
      switchDetailLocale("nb");
      courseFormPage?.refreshHeader?.();
    }
    document.getElementById("title-nb")?.focus();
    return false;
  }
  if (!certLevel) {
    if (errorBanner) {
      errorBanner.innerHTML = `<div class="error-banner">${escapeHtml(t("courses.levelRequired"))}</div>`;
      errorBanner.hidden = false;
    }
    courseFormPage?.showTab?.("rediger");
    document.getElementById("certLevel")?.focus();
    return false;
  }

  if (errorBanner) errorBanner.hidden = true;

  // #934 skive 3: endres innholdet i et kurs som noen har kursbevis for, spør først — også når kurset er
  // avpublisert (kursbevis betyr at det har vært ute). Avbryter forfatteren, lagres ingenting. Uten
  // kursbevis spørres det ikke — tjeneren gir en mindre versjon.
  const loadedCourse = courseId ? courseDetail?.course ?? null : null;
  // #1140 etappe 2: et publisert kurs (med eller uten utkast) lagres til utkastet. Versjonen avgjøres når utkastet publiseres.
  const savesToDraft = Boolean(courseId) && isLiveLifecycle(lifecycleOf(loadedCourse));
  const itemsChanged = Boolean(courseId) && courseItemsKey(courseModules) !== initialCourseItemsKey;
  let versionAnswer;
  if (!savesToDraft && itemsChanged && Number(loadedCourse?.certificateHolders) > 0) {
    versionAnswer = await askCourseVersion(loadedCourse, courseItemChanges(initialCourseItemsKey, courseModules));
    if (versionAnswer === null) return false;
  }

  if (saveBtn) saveBtn.disabled = true;
  applyCourseLocaleValuesToForm(effectiveValues);

  // Save the mixed module/section sequence (#490). PUT /items also re-syncs
  // CourseModule server-side (B2) so legacy read paths stay correct.
  const items = courseModules.map(m =>
    m.type === "SECTION"
      ? { type: "SECTION", sectionId: m.refId, discussionsEnabled: m.discussionsEnabled !== false, ...(courseItemAdopted(m) ? { shownMajor: m.shownMajor } : {}) }
      // #1140 etappe 3b: «Ta i bruk» sendes som `shownMajor`; uten den står modulen på hovedversjonen kurset viser.
      : { type: "MODULE", moduleId: m.refId, discussionsEnabled: m.discussionsEnabled !== false, ...(courseItemAdopted(m) ? { shownMajor: m.shownMajor } : {}) },
  );
  // Et NYTT kurs har aldri vært ute: elementene lagres etter at kurset er opprettet, uten teller (#934 skive 4a).
  const saveNewCourseItems = (id) => apiFetch(`/api/admin/content/courses/${encodeURIComponent(id)}/items`, getHeaders, {
    method: "PUT",
    body: JSON.stringify({ items }),
  });

  try {
    let savedCourseId = courseId;
    let savedDraft = null;

    if (savesToDraft) {
      // #1140 etappe 2: de samme feltene som direkte lagring sender, og `loaded`: hva skjemaet lastet. Uten utkast kursets
      // teller (`expectedRevision`), med utkast utkastets id og teller. Har noen andre lagret, publisert eller forkastet
      // siden, svarer serveren 409 og har ikke skrevet noe; skjemaet beholder det forfatteren skrev (feilbanneret under).
      const loaded = courseDraft && !courseDraft.unreadable
        ? { draftId: courseDraft.draftId, revision: courseDraft.revision }
        : { expectedRevision: Number.isInteger(loadedCourse?.contentRevision) ? loadedCourse.contentRevision : 0 };
      const body = await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/draft`, getHeaders, {
        method: "PUT",
        body: JSON.stringify({
          title: normalizedTitle,
          description: normalizedDescription,
          certificationLevel: certLevel || undefined,
          enrollmentPolicy,
          discussionsEnabled,
          discussionOwnerNotifications,
          sortOrder,
          themeIds,
          items,
          loaded,
        }),
      });
      savedDraft = body?.draft ?? null;
    } else if (!courseId) {
      // Create
      const body = await apiFetch("/api/admin/content/courses", getHeaders, {
        method: "POST",
        body: JSON.stringify({
          title: normalizedTitle,
          description: normalizedDescription,
          certificationLevel: certLevel || undefined,
          enrollmentPolicy,
          discussionsEnabled,
          discussionOwnerNotifications,
          sortOrder,
          themeIds,
        }),
      });
      savedCourseId = body.course?.id;
      if (!savedCourseId) throw new Error(t("courses.noIdReturned"));
      await saveNewCourseItems(savedCourseId);
    } else {
      // Update. #934 skive 4a: ALLTID ett kall til `…/content` — navn, innstillinger, elementene (alltid med) og
      // forfatterens svar, i én transaksjon. `expectedRevision` er telleren skjemaet lastet: har noen andre lagret
      // kurset siden, svarer serveren 409 `course_changed` og har ikke skrevet noe. Skjemaet beholder det
      // forfatteren skrev (feilbanneret under), og forfatteren laster siden på nytt.
      await apiFetch(`/api/admin/content/courses/${encodeURIComponent(courseId)}/content`, getHeaders, {
        method: "PUT",
        body: JSON.stringify({
          title: normalizedTitle,
          description: normalizedDescription,
          certificationLevel: certLevel || undefined,
          enrollmentPolicy,
          discussionsEnabled,
          discussionOwnerNotifications,
          sortOrder,
          themeIds,
          items,
          // #934 skive 4b: med tallet forfatteren bekreftet når hovedversjonen sender e-post (se `courseVersionAnswer`).
          ...versionRequestBody(versionAnswer, "version"),
          expectedRevision: Number.isInteger(loadedCourse?.contentRevision) ? loadedCourse.contentRevision : 0,
        }),
      });
    }

    initialDetailLocaleValues = cloneCourseLocaleValues(effectiveValues);

    if (savesToDraft) {
      if (leaving) return courseId;
      if (beforePublish) {
        // Publiseringen kommer rett etter, og sender utkastet slik det nå er lagret.
        if (savedDraft?.id && Number.isInteger(savedDraft.revision)) {
          courseDraft = { draftId: savedDraft.id, revision: savedDraft.revision, updatedByName: savedDraft.updatedByName ?? null, updatedAt: savedDraft.updatedAt ?? null };
        }
        initialCourseItemsKey = courseItemsKey(courseModules);
        if (saveBtn) saveBtn.disabled = false;
        return true;
      }
      showToast(t("courses.draft.savedToast"), "success", tf("courses.draft.savedDetail", { version: courseVersionNumber(loadedCourse) }));
      await renderDetailView(courseId);
      return true;
    }

    if (leaving) return savedCourseId;

    showToast(t("courses.saved"), "success");

    // If new, navigate to the saved course URL (skjemaet er lagret — ingen spørsmål ved navigering).
    // #1170: oppføringen BYTTES til det lagrede kurset (ikke en ny): «nytt kurs» ble liggende i historikken, og tilbake fra kurset
    // åpnet et tomt skjema. `replaceState` og ikke `location.replace`: `history.state` står, så merket «kurslista rett under»
    // følger med, og «← Tilbake til alle kurs» går ett steg tilbake til lista. Fanen følger med.
    if (!courseId) {
      getCourseFormPage().markClean();
      window.history.replaceState(window.history.state, "", getCourseFormPage().withTab(`/admin-content/courses/${encodeURIComponent(savedCourseId)}`));
      await renderDetailView(savedCourseId);
    } else {
      await renderDetailView(courseId);
    }
    return true;
  } catch (err) {
    if (errorBanner) {
      errorBanner.innerHTML = `<div class="error-banner">${escapeHtml(apiErrorText(err))}</div>`;
      errorBanner.hidden = false;
      // Banneret står under innholdslista. På et langt kurs havnet «Noen andre har endret utkastet …» under kanten, og
      // «Lagre» så ut til å ikke gjøre noe (QA-porten, skive 2c).
      errorBanner.scrollIntoView?.({ block: "nearest" });
    }
    if (saveBtn) saveBtn.disabled = false;
    return false;
  }
}

// ---------------------------------------------------------------------------
// Workspace navigation
// ---------------------------------------------------------------------------

function renderWorkspaceNavigation() {
  if (!workspaceNav) return;
  const roles = resolveActiveWorkspaceRoles().join(",");
  const items = resolveWorkspaceNavigationItems(
    participantRuntimeConfig?.navigation?.items,
    roles,
    window.location.pathname,
  );
  renderWorkspaceNavigationWithProfile({
    workspaceNav,
    localePicker,
    items,
    buildLabel: (item) => t(item.labelKey) || item.id,
  });
}

function renderContentAreaNav() {
  const calibrationRoles = new Set(participantRuntimeConfig.calibrationWorkspace?.accessRoles ?? []);
  const userRoles = new Set(resolveActiveWorkspaceRoles());
  const hasCalibrationRole = [...calibrationRoles].some(r => userRoles.has(r));
  if (navKalibrering) navKalibrering.hidden = !hasCalibrationRole;
}

// ---------------------------------------------------------------------------
// Locale selector
// ---------------------------------------------------------------------------

// #1095: statisk tekst i HTML-kilden (dialogtitler og -knapper) følger språket. Modulskallet gjør
// det samme i `translatePageStaticText`; kurssiden gjorde det ikke, så `data-i18n` her sto på
// bokmål uansett valgt språk. Kjøres ved oppstart og ved språkbytte.
function translateStaticText() {
  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(key);
  }
}

function buildLocaleSelector() {
  if (!localeSelect) return;
  localeSelect.innerHTML = supportedLocales
    .map(l => `<option value="${l}"${l === currentLocale ? " selected" : ""}>${localeLabels[l] ?? l}</option>`)
    .join("");
  localeSelect.addEventListener("change", () => {
    currentLocale = localeSelect.value;
    localStorage.setItem("participant.locale", currentLocale);
    if (_headerValues && typeof _headerValues === "object") {
      _headerValues["x-locale"] = currentLocale;
    }
    translateStaticText();
    const route = detectRoute();
    if (route.view === "list") {
      renderListView();
    } else if (!redrawUnsavedCourseForm()) {
      renderDetailView(route.courseId);
    }
  });
}

// ---------------------------------------------------------------------------
// Delete dialog wiring
// ---------------------------------------------------------------------------

function initDeleteDialog() {
  deleteConfirmBtn?.addEventListener("click", confirmDelete);
  deleteCancelBtn?.addEventListener("click", () => {
    deleteDialog.close();
    pendingDeleteId = null;
  });
  // `close` kommer både for Avbryt, Escape og etter en sletting; etter slettingen er raden borte, og returnFocusTo gjør ingenting.
  deleteDialog?.addEventListener("close", () => {
    const trigger = pendingDeleteTrigger;
    pendingDeleteTrigger = null;
    returnFocusTo(trigger);
  });
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

async function init() {
  try {
    const cfg = await getConsoleConfig();
    participantRuntimeConfig = cfg;
    const defaults = resolveContentAdminDefaults();
    _headerValues = buildConsoleHeaders({
      userId: defaults.userId,
      email: defaults.email,
      name: defaults.name,
      department: defaults.department,
      roles: Array.isArray(defaults.roles) ? defaults.roles.join(",") : defaults.roles,
      locale: currentLocale,
    });
  } catch {
    _headerValues = {};
  }

  try {
    const me = await apiFetch("/api/me", getHeaders);
    activeUserRoles = Array.isArray(me?.user?.roles) ? me.user.roles : [];
  } catch {
    activeUserRoles = [];
  }

  buildLocaleSelector();
  renderWorkspaceNavigation();
  renderContentAreaNav();

  await initConsentGuard(getHeaders, currentLocale);

  try {
    const body = await apiFetch("/version", { headers: {} });
    const version = body.version ?? "unknown";
    if (appVersionLabel) appVersionLabel.textContent = `v${version}`;
  } catch {
    if (appVersionLabel) appVersionLabel.textContent = "unknown";
  }

  if (workspaceNav) {
    fetchQueueCounts(getHeaders).then(counts => applyNavReviewBadge(workspaceNav, counts)).catch(() => {});
  }

  initDeleteDialog();
  initCascadeDeleteDialog();
  initCourseArchiveDialog();
  initCourseRestoreDialog();

  const route = detectRoute();
  translateStaticText();
  // #1170: et kurs åpnet rett fra kurslista ligger over den; da går «← Tilbake til alle kurs» ett steg tilbake.
  if (route.view === "detail") markIfOverListPage("/admin-content/courses");
  if (route.view === "list") {
    await renderListView();
  } else {
    await renderDetailView(route.courseId);
  }
  // #1170: «Åpne» går i samme fane, og nettleserens tilbake (eller elementets «← Tilbake til kurset», som gjør `history.back()`)
  // kan vise kurset fra nettleserens hurtigbuffer, slik det var før elementet ble endret (merknader, «nye versjoner»). Er ingenting
  // ulagret, lastes kurset på nytt.
  // QA-porten 2.201.0: det samme for kurslista. «← Tilbake til alle kurs» går ett steg tilbake, og lista fra hurtigbufferen manglet
  // kurset som nettopp ble laget, omdøpt, publisert eller arkivert (og forfatteren kunne lage det en gang til).
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    const shown = detectRoute();
    if (shown.view === "list") {
      renderListView();
      return;
    }
    if (shown.view !== "detail" || !shown.courseId || !courseFormPage) return;
    const { dirty, saving, busy } = courseFormPage.state;
    if (dirty || saving || busy) return;
    renderDetailView(shown.courseId);
  });
  // #1095: en melding lagt i kø av siden som navigerte hit (importens oppsummering).
  flushQueuedToast();
}

init();
