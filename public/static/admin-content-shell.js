import { escapeHtml } from "./html-escape.js";
import { copyHeaderNoteHtml } from "/static/copy-origin.js";
import { moduleRevisionFromBundle } from "./module-revision.js";
import { confirmLifecycleStep, confirmModuleArchive, confirmModuleDelete } from "./module-lifecycle-dialogs.js";
import { duplicateModuleCopy } from "./content-duplicate.js";
import { rowActionsHtml, installRowMoreMenus } from "./row-actions.js";
import { lifecycleBadge, lifecycleStatusBadge, versionChipHtml } from "./content-status-badge.js";
import { createFormPage, formPageTexts, hrefWithTab, tabFromSearch } from "./form-page.js";
import { goBackToCourse, isOverList, markIfOverCourse, markIfOverListPage, returnToFromSearch } from "./return-to.js";
import { createSettingsTab } from "./admin-content-settings-tab.js";
import { createPublishFlow } from "./admin-content-publish.js";
import { moduleVersionNumber } from "./version-label.js";
import { createCriteriaTools } from "./admin-content-criteria.js";
import { translateChangedCriteria } from "./admin-content-criteria-translation.js";
import { LEGACY_STRING_LOCALE, mergeLocaleInto } from "./localized-value.js";
import {
  supportedLocales,
  localeLabels,
  translations as adminContentTranslations,
} from "/static/i18n/admin-content-translations.js";
import { resolveInitialLocale, createTranslator } from "/static/i18n-locale.js";
import { createDateTimeFormatter } from "/static/format-display.js";
import {
  apiFetch,
  buildConsoleHeaders,
  getConsoleConfig,
  fetchQueueCounts,
  applyNavReviewBadge,
} from "/static/api-client.js";
import {
  resolveRoleSwitchState,
  resolveWorkspaceNavigationItems,
} from "/static/participant-console-state.js";
import { flushQueuedToast, queueToast, showToast } from "/static/toast.js";
import { describeCueWarnings, describeRubricWarnings } from "/static/mcq-cue-warnings.js";
import { apiErrorCode, apiErrorCodeText, apiIssueLines, describeApiError, isArchivedRejection } from "/static/api-error.js";
import { renderWorkspaceNavigationWithProfile } from "./workspace-nav.js";
import { criteriaMaxTotal, localizeValueForLocale, buildPreviewHtml, hydratePreviewMarkdown } from "/static/admin-content-preview.js";
import { sanitizeSectionHtml } from "/static/sanitize.js";
import {
  buildCriteriaEditorHtml,
  buildEditorStateFromCriteriaRecord,
  captureLatestCriteriaState,
  buildDriftDiffModalHtml,
  computeCriteriaDiff,
  driftText,
  humaniseCriterionId,
} from "/static/criteria-editor.js";
import { setHidden } from "/static/dom-visibility.js";
import { hashBlueprintAsync } from "/static/admin-content-blueprint-hash.js";
import { isSubstantialTextChange } from "/static/text-drift.js";
import {
  classifyShellEditInstruction,
  detectShellRevisionTargets,
  deriveShellModuleActionModel,
  deriveShellDraftReadyActionModel,
} from "/static/admin-content-shell-state.js";
import { deriveModuleStatusChains } from "/static/module-status-logic.js";
import { renderOwnerPanel } from "/static/owner-panel.js";
import { loadVersion } from "/static/admin-content-shared.js";
import {
  buildLocalizedCopyValue,
  selectTranslatedDraftFields,
  applyMcqTranslation,
  carryMcqAnswerKey,
  dropMcqQuestionLocale,
  mcqCorrectAnswerIndexes,
  mcqCorrectPositions,
  normalizeModuleTitlePatch,
  strictLocaleValue,
  asLocaleMap,
  changedFieldTranslations,
  changedMcqQuestions,
  keepAuthoredLocales,
  formValueIntoLocaleMap,
  mcqQuestionFromForm,
  projectMcqQuestion,
  translationPairs,
} from "/static/admin-content-localized-copy.js";

// ---------------------------------------------------------------------------
// i18n
// ---------------------------------------------------------------------------

let currentLocale = resolveInitialLocale(supportedLocales);

// Menyspråket som funksjon: oversettelsene og (#1163) tidspunktet i stripen leser det herfra.
const menuLocale = () => currentLocale;
const { t, tf } = createTranslator(adminContentTranslations, menuLocale);
// #1163: tidspunktet i stripen «Utkast lagret …», som kursets.
const formatModuleDraftTime = createDateTimeFormatter(menuLocale, "");

// #972: `err.message` fra apiFetch er "<status>: <hele JSON-kroppen>" — rå JSON på serverens språk.
// `apiErrorText` slår opp KODEN i den delte tabellen (api-error.js) og gir en setning på
// forfatterens språk. En feil klienten selv kastet slipper uendret gjennom: den teksten er vår.
function apiErrorText(error) {
  return describeApiError(error, t).headline;
}


function localizeValue(value) {
  return localizeValueForLocale(value, contentLocale);
}

function parsePositiveIntInRange(rawValue, min, max) {
  const value = Number.parseInt(String(rawValue).trim(), 10);
  if (!Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

/**
 * Like the above, but a whole number OR NOTHING — never a silent truncation.
 *
 * `Number.parseInt("72.5")` is 72, so a field that told the author "must be a whole number"
 * quietly accepted 72.5 and saved 72 instead. A threshold the author did not choose is worse than
 * a rejected one: they read 72.5 on screen, and the module scores against 72.
 */
function parsePercentInRange(rawValue, min, max) {
  const raw = String(rawValue).trim();
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

// session state: 'idle' | 'picking-module' | 'loading-module' | 'module-loaded' |
//                'draft-pending' | 'generating' | 'awaiting-confirmation' | 'saving'
let sessionState = "idle";
let modules = [];
let selectedModuleId = null;
let bundle = null;
/**
 * The language the author is AUTHORING in — separate from `currentLocale`, which is the language
 * of the menus and buttons.
 *
 * Stage-tilbakemelding 2026-08-17: *"Står i preview på bokmål, endrer UI til nynorsk, navigerer så
 * til rediger, bokmål er fortsatt aktivt. Vi må tenke gjennom hvordan skift av språk for UI, og
 * skifte av språk i innholdsproduksjon samhandler."*
 *
 * Two things were wrong. The variable was called `previewLocale` and presented as a preview
 * setting, while it actually governed the preview pane, Rediger AND every generation request —
 * everything except Innstillinger, which used the UI language instead. And it FOLLOWED the UI
 * language until the author touched it, then silently stopped following. Whether a language switch
 * moved the content with it therefore depended on something the author did ten minutes earlier and
 * cannot see.
 *
 * The model now: one content language, chosen explicitly, governing all three surfaces. It never
 * follows the UI language. It starts as the UI language because a new author is almost always
 * authoring in the language they read.
 */
let contentLocale = currentLocale;

// #930: en tittel skrevet i ÉTT språk skal sendes som {[contentLocale]: tittel} — ikke som en ren
// streng.
//
// ⚠️ En ren streng bærer ikke noe språkmerke, og `missingLocalesFor` leser den som bokmål.
// Oppretter forfatteren en modul mens arbeidsflaten står på engelsk, lagres «Incident response»
// som norsk: publiseringsgaten melder at en-GB og nn mangler, når det er nb og nn som mangler, og
// «oversett det som mangler» oversetter til feil språk fra en kilde den tror er norsk.
//
// Er verdien allerede et kart, står den urørt — den bærer sitt eget språk fra før.
function titleInContentLocale(value) {
  if (value && typeof value === "object") return value;
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return value;
  return { [contentLocale]: text };
}

// Generation state
let generationAbort = null; // AbortController for active generation

// Draft state — sessionDraft mirrors what will be saved; null until user accepts a generated result
let sessionDraft = null; // { taskText, assessorExpectedContent, candidateTaskConstraints, mcqQuestions: [] }
let previewDraft = null; // review candidate shown in preview before accept
let latestSavedModuleVersionId = null;

// B3 (#450): cache for the current blueprint's hash. Recomputed via refreshBlueprintHash()
// after bundle load and blueprint changes. Compared against the active rubric's stored hash
// (in scalingRule.generated_from_blueprint_hash) to detect drift.
let currentBlueprintHash = null;

// Tracks whether criteria-generation is in flight for the current sessionDraft.
// Used by renderPreview to show a "Vurderingskriterier genereres…" placeholder. Reset
// whenever sessionDraft is replaced (commitSessionDraftPatch / loadModule).
let criteriaGenerationInFlight = false;

// When enterPreviewEditMode is active, this callback receives the freshly-generated
// criteria record so the in-progress edit-form can populate its criteria-editor state without
// the whole preview being re-rendered (which would wipe the edit form). Set by
// enterPreviewEditMode, cleared by exitEditMode, fired by populateSessionDraftCriteriaInBackground.
let criteriaReadyCallback = null;

// #1046 steg 2 (produkteier 13.09): samtaleruta er borte. Det som var «logg» er nå tre ting:
//   - framdrift og utfall → toast (showToast), med «Avbryt» når noe kan avbrytes
//   - et spørsmål som trenger svar → valgdialogen (#dialogChoice)
//   - kildemateriale og plan → «Generer innhold»-dialogen; en instruks → «Be om endring»-dialogen
// Funksjonsnavnene logBot/logProgress/logResolveSlot står igjen på kallstedene med samme signatur.


// ---------------------------------------------------------------------------
// Framdrift, utfall og spørsmål — uten samtalerute
// ---------------------------------------------------------------------------

/** Én valgdialog for alt som trenger et svar: HTML øverst, knappene under. */
function showChoiceDialog(htmlFn, choices) {
  const dialog = document.getElementById("dialogChoice");
  const body = document.getElementById("dialogChoiceBody");
  const actions = document.getElementById("dialogChoiceActions");
  if (!dialog || !body || !actions) return;
  body.innerHTML = htmlFn();
  actions.innerHTML = "";
  const hasCancel = choices.some((c) => c.labelKey === "shell.action.cancel");
  const all = hasCancel ? choices : [...choices, { labelKey: "shell.action.cancel", action: () => {} }];
  all.forEach((choice, index) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = index === 0 && choice.labelKey !== "shell.action.cancel" ? "btn-primary" : "btn-secondary";
    btn.textContent = resolveChoiceLabel(choice);
    btn.addEventListener("click", () => { dialog.close(); choice.action?.(); });
    actions.appendChild(btn);
  });
  if (!dialog.open) dialog.showModal();
}

/** Beskjed uten spørsmål → toast. Med valg → valgdialogen. */
function logBot(htmlFn, choices = []) {
  if (choices.length > 0) { showChoiceDialog(htmlFn, choices); return; }
  const text = htmlToPlainText(htmlFn());
  if (text) { showToast(text, "info"); announceStatus(text); }
}

/** Framdrift → en toast som står til den løses; «Avbryt» når kalleren har hengt på en lytter. */
// Stage 14.09: det som pågår i «Generer innhold»-dialogen (crawl, henting, opplasting, analyse)
// vises på en linje i dialogen med spinner — toastene lå bak dialogens bakteppe, og en knapp som
// skiftet tekst var for lite til å se at noe som tar minutter, var i gang.
function setGenerateDialogStatus(text, { abort = null, slow = false, tone = "info" } = {}) {
  const box = document.getElementById("dialogGenerateStatus");
  if (!box) return;
  if (!text) { setHidden(box, true); return; }
  const line = box.querySelector(".dialog-status-text");
  if (line) line.textContent = slow ? `${text} ${t("shell.dialogStatus.slow")}` : text;
  box.classList.toggle("is-error", tone === "error");
  const abortBtn = box.querySelector("[data-dialog-status-abort]");
  if (abortBtn) { abortBtn.onclick = abort; setHidden(abortBtn, !abort); }
  setHidden(box, false);
}

function logProgress(textKeyOrFn, options = {}) {
  const text = typeof textKeyOrFn === "function" ? textKeyOrFn() : t(textKeyOrFn);
  announceStatus(text);
  const abortBtn = document.createElement("button");
  abortBtn.type = "button";
  const el = document.createElement("div");
  // Står dialogen åpen, er det der forfatteren ser — framdriften vises i den, ikke som toast.
  const inDialog = !options.quiet && !!document.getElementById("dialogGenerate")?.open;
  if (inDialog) setGenerateDialogStatus(text, { abort: options.abortable ? () => abortBtn.click() : null, slow: true });
  const toast = options.quiet || inDialog ? null : showToast(text, "info", "", options.abortable
    ? { sticky: true, actionLabel: t("shell.action.cancel"), onAction: () => abortBtn.click() }
    : { sticky: true });
  return { entry: { quiet: !!options.quiet }, el, abortBtn, toast, inDialog };
}

/** Utfallet: toasten for framdriften fjernes; svaret vises — som toast, eller som spørsmål. */
function logResolveSlot(slot, htmlFn, choices = []) {
  slot?.toast?.remove();
  if (slot?.inDialog) setGenerateDialogStatus(null);
  if (choices.length > 0) { showChoiceDialog(htmlFn, choices); return; }
  const text = htmlToPlainText(htmlFn());
  if (!text) return;
  announceStatus(text);
  if (slot?.entry?.quiet) return;
  showToast(text, /feil|error|failed|avvist|refus|kunne ikke|could not|mislyktes/i.test(text) ? "error" : "info");
}

// #1119: lagringen lyktes. Har testen spørsmål der svaret kan røpe seg, sier toasten det — varsel, ikke stopp.
// #1122: det samme for kriterier — fra lagringen selv, eller fra KI-rubrikken laget rett før (`ensure`).
function announceSaved(composed, generatedRubricWarnings = []) {
  const cue = describeCueWarnings(composed?.cueWarnings, t, tf);
  const rubric = describeRubricWarnings([...(composed?.rubricWarnings ?? []), ...(generatedRubricWarnings ?? [])], t, tf);
  // Overskriften står i selve meldingen: toast.js viser ikke samme tekst to ganger, og lagringsloggen
  // har alt vist «lagret» alene.
  const parts = [
    ...(cue.length > 0 ? [{ heading: t("mcqCue.heading"), lines: cue }] : []),
    ...(rubric.length > 0 ? [{ heading: t("rubricCheck.heading"), lines: rubric }] : []),
  ];
  if (parts.length === 0) {
    showToast(t("shell.save.success"), "success");
    return;
  }
  const [first, ...rest] = parts;
  const detail = [first.lines.join(" "), ...rest.map((part) => `${part.heading} ${part.lines.join(" ")}`)].join(" ");
  showToast(`${t("shell.save.success")} ${first.heading}`, "warning", detail);
}

// Identity / headers
let participantRuntimeConfig = {
  navigation: { workspaceItems: [], profileItem: null },
  authMode: "mock",
  identityDefaults: {
    userId: "content-owner-1",
    email: "content.owner@company.com",
    name: "Platform Content Owner",
    department: "Learning",
    roles: ["SUBJECT_MATTER_OWNER"],
  },
};
let activeUserRoles = [];

function getHeaders() {
  const d = participantRuntimeConfig.identityDefaults ?? {};
  return buildConsoleHeaders({
    userId: d.userId ?? "content-owner-1",
    email: d.email ?? "content.owner@company.com",
    name: d.name ?? "Platform Content Owner",
    department: d.department ?? "Learning",
    roles: Array.isArray(d.roles) ? d.roles.join(",") : (d.roles ?? "SUBJECT_MATTER_OWNER"),
    locale: currentLocale,
  });
}

// ---------------------------------------------------------------------------
// DOM refs
// ---------------------------------------------------------------------------

const previewPane = document.getElementById("previewPane");
const previewContent = document.getElementById("previewContent");
// #1046 (14.09): hodet — tilbake-lenke, handlingsrad med Lagre/Avbryt, navn, statusmerker,
// språkpiller og fanelinje — tegnes av form-page.js, som på kurs, seksjon og klasse. Panelene
// under (forhåndsvisning/skjema, innstillinger) ligger utenfor og styres herfra. Se `createModuleFormPage`.
const moduleFormHost = document.getElementById("moduleFormHead");
let formPage = null;
// Shown on Rediger only — see the tab handler.
const workspaceNav = document.getElementById("workspaceNav");
const localePicker = document.querySelector(".locale-picker");
const appVersionLabel = document.getElementById("appVersion");
const uiLocaleSelect = document.getElementById("localeSelect");
const tabPanelModule = document.getElementById("tabPanelModule");
const tabPanelSettings = document.getElementById("tabPanelSettings");
const shellStatusAnnouncer = document.getElementById("shellStatusAnnouncer");

/**
 * #1052: hvor «tilbake» skal føre når forfatteren kom hit fra et kurs. #1170: samme kontroll som seksjonen (return-to.js); den
 * svakere egne kontrollen er borte. Brukes av hodets tilbake-lenke («← Tilbake til kurset») og feilveiene under.
 */
function opphavFraUrl() {
  return returnToFromSearch(location.search);
}

/** Feilveiene: tilbake til kurset forfatteren kom fra (ett steg tilbake når det ligger rett under), ellers modullista. */
function tilOpphavEllerLista() {
  const opphav = opphavFraUrl();
  if (opphav) goBackToCourse(opphav);
  else location.href = "/admin-content";
}



// #479 Slice A: must match SOURCE_MATERIAL_MAX_BYTES in
// src/modules/adminContent/sourceMaterialExtractionService.ts (server). Keep both at 10 MB —
// the client guard rejects oversize files before upload; the server enforces the real cap.
const SOURCE_MATERIAL_MAX_BYTES = 10 * 1024 * 1024;
// #454 Phase 3 (v1.2.3): 50K → 200K. v1.2.5: 200K → 1M. Begrunnelse: Phase 4 (auto-condense)
// komprimerer enhver source > 50K til ~30K før LLM-pipeline, så reell LLM-kost er bundet
// uavhengig av input-størrelse. 1M-cap'en eksisterer bare som sanity-grense for å unngå at
// brukeren paster inn 100MB tekst som låser nettleseren. Hvis du treffer 1M er det neppe
// fornuftig materiale uansett.
const SOURCE_MATERIAL_MAX_CHARS = 1_000_000;
const SOURCE_MATERIAL_ACCEPT =
  ".txt,.md,.pdf,.doc,.docx,.ppt,.pptx,.rtf,.odt,.odp,.ods,text/plain,text/markdown,text/x-markdown,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/rtf,text/rtf,application/vnd.oasis.opendocument.text,application/vnd.oasis.opendocument.presentation,application/vnd.oasis.opendocument.spreadsheet";
const SOURCE_MATERIAL_ALLOWED_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".pdf",
  ".doc",
  ".docx",
  ".ppt",
  ".pptx",
  ".rtf",
  ".odt",
  ".odp",
  ".ods",
]);
const SOURCE_MATERIAL_ALLOWED_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/rtf",
  "text/rtf",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.presentation",
  "application/vnd.oasis.opendocument.spreadsheet",
]);

// ---------------------------------------------------------------------------
// Chat rendering — low-level DOM helpers (no logging)
// ---------------------------------------------------------------------------


function htmlToPlainText(html) {
  const fragment = document.createElement("div");
  fragment.innerHTML = html;
  return fragment.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

let announcerResetHandle = null;
function announceStatus(message) {
  if (!shellStatusAnnouncer || !message) return;
  if (announcerResetHandle) clearTimeout(announcerResetHandle);
  shellStatusAnnouncer.textContent = "";
  requestAnimationFrame(() => {
    shellStatusAnnouncer.textContent = message;
    announcerResetHandle = setTimeout(() => {
      shellStatusAnnouncer.textContent = "";
      announcerResetHandle = null;
    }, 1200);
  });
}



// #972/#985: returnerte `parsed.message || parsed.error` — altså serverens engelske setning, eller
// i verste fall den rå kodestrengen (`content_ownership`) som overskrift. Begge deler er brudd på
// «feilkoden er kontrakten, ikke teksten»: dette konsollet defaulter til en-GB og kjøres på tre
// språk. Nå slås koden opp i den delte tabellen; `fallbackKey` brukes bare når feilen ikke er en
// server-konvolutt i det hele tatt.
function parseApiErrorMessage(error, fallbackKey) {
  const described = describeApiError(error, t);
  // ⚠️ `code === null` betyr at feilen ikke er en server-konvolutt i det hele tatt — en FileReader
  // som feilet, en avbrutt fetch. Da er `headline` feilens egen, ofte interne, streng
  // («file_reader_failed»), og kallstedets `fallbackKey` er den eneste som er skrevet for et
  // menneske. Uten dette ville lokaliseringen av API-feilene kostet oss lokaliseringen av de andre.
  if (described.code === null) return t(fallbackKey);
  return described.headline;
}

function isSupportedSourceMaterialFile(file) {
  const normalizedName = String(file?.name ?? "").toLowerCase();
  const extension = normalizedName.includes(".")
    ? normalizedName.slice(normalizedName.lastIndexOf("."))
    : "";
  if (SOURCE_MATERIAL_ALLOWED_EXTENSIONS.has(extension)) {
    return true;
  }

  const normalizedType = String(file?.type ?? "").toLowerCase();
  return SOURCE_MATERIAL_ALLOWED_MIME_TYPES.has(normalizedType);
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("file_reader_failed"));
        return;
      }
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      if (!base64) {
        reject(new Error("file_reader_failed"));
        return;
      }
      resolve(base64);
    };
    reader.onerror = () => reject(new Error("file_reader_failed"));
    reader.readAsDataURL(file);
  });
}




// Build a choices row from an array of { labelKey, action } specs.
// disabled=true renders non-interactive buttons for past history.
function resolveChoiceLabel(choice) {
  return choice.label ?? t(choice.labelKey);
}





// Renders the interactive part of a form entry (input or textarea + submit button).
// Called both on first render and during retranslateChat for unsubmitted forms.
// Vertsnavnet til statuslinja; en ugyldig URL vises som den ble skrevet (feilen kommer fra tjeneren).
function hostnameOf(url) {
  try { return new URL(url.trim()).hostname; } catch { return url.trim(); }
}

function _domFormFields(entry) {
  const wrap = document.createElement("div");
  const isMultiLine = entry.formType === "textarea" || entry.formType === "source-material";
  const isSourceMaterial = entry.formType === "source-material";
  wrap.className = isMultiLine ? "chat-form-col" : "chat-form-row";
  // #454 Phase 2: multi-fil-opplasting. Bytter fra ett objekt til en array slik at flere
  // filer kan stables i samme modul-opprettelse. Max 10 filer (rimelig grense; LLM-context
  // og 50K-tegn-grensen vil typisk binde lenge før).
  const uploadedFileSources = [];
  const MAX_FILE_UPLOADS = 10;

  let inputEl;
  if (isMultiLine) {
    inputEl = document.createElement("textarea");
    inputEl.className = "chat-textarea";
    inputEl.rows = 6;
  } else {
    inputEl = document.createElement("input");
    inputEl.type = "text";
    inputEl.className = "chat-text-input";
    inputEl.setAttribute("autocomplete", "off");
  }
  inputEl.placeholder = t(entry.placeholderKey);
  if (entry.initialValue) inputEl.value = entry.initialValue;

  // #454 Phase 1: track multiple fetched URL sources alongside the single file upload.
  // File upload remains one-at-a-time (existing constraint); URL fetching supports multiple
  // per session — both combined into the source material on submit.
  const fetchedUrlSources = [];

  if (isSourceMaterial) {
    // #360 a11y: wrap upload + textarea in a semantic group so screen readers announce
    // them as related controls. wrap is the outer chat-form-col which becomes the group.
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", t("shell.source.groupLabel"));

    const uploadRow = document.createElement("div");
    uploadRow.className = "chat-form-row";

    const uploadBtn = document.createElement("button");
    uploadBtn.type = "button";
    uploadBtn.className = "btn-secondary chat-choice-btn";
    uploadBtn.textContent = t("shell.source.uploadBtn");

    // #454 Phase 1: button to fetch a URL (HTML/plain) and add its main content as source.
    const urlBtn = document.createElement("button");
    urlBtn.type = "button";
    urlBtn.className = "btn-secondary chat-choice-btn";
    urlBtn.textContent = t("shell.source.fetchUrlBtn");

    // #479 Slice B: crawl a whole site section (same-domain, up to 20 pages, 2 hops) instead of a
    // single page. Adds the combined main text of every crawled page as one source.
    const crawlBtn = document.createElement("button");
    crawlBtn.type = "button";
    crawlBtn.className = "btn-secondary chat-choice-btn";
    crawlBtn.textContent = t("shell.source.crawlUrlBtn");


    const uploadHint = document.createElement("span");
    uploadHint.className = "chat-form-help";
    uploadHint.textContent = t("shell.source.uploadHint");

    // Chip-liste: hver kilde får sin egen rad med × for fjerning. uploadHint vises kun når lista er tom.
    const sourceList = document.createElement("ul");
    sourceList.className = "source-chip-list";
    // #975: `.source-chip-list{display:flex}` (admin-content.html) slår `hidden`-attributtet, så
    // den tomme lista beholdt padding og luft over «Last opp»-hintet.
    setHidden(sourceList, true);

    const refreshUploadHint = () => {
      sourceList.innerHTML = "";
      const items = [
        ...uploadedFileSources.map((f, i) => ({ kind: "file", index: i, label: f.fileName })),
        ...fetchedUrlSources.map((s, i) => ({ kind: "url", index: i, label: s.hostname })),
      ];
      setHidden(sourceList, items.length === 0);
      setHidden(uploadHint, items.length > 0);
      for (const item of items) {
        const li = document.createElement("li");
        li.className = "source-chip";
        const label = document.createElement("span");
        label.className = "source-chip-label";
        label.textContent = item.label;
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "source-chip-remove";
        removeBtn.setAttribute("aria-label", tf("shell.source.removeSource", { label: item.label }));
        removeBtn.textContent = "×";
        removeBtn.addEventListener("click", () => {
          if (item.kind === "file") uploadedFileSources.splice(item.index, 1);
          else fetchedUrlSources.splice(item.index, 1);
          refreshUploadHint();
        });
        li.appendChild(label);
        li.appendChild(removeBtn);
        sourceList.appendChild(li);
      }
    };

    urlBtn.addEventListener("click", async () => {
      const url = window.prompt(t("shell.source.urlPrompt"));
      if (!url || !url.trim()) return;
      urlBtn.disabled = true;
      uploadBtn.disabled = true;
      // Generer er slått av til hentingen er ferdig — ellers er det uklart hva som skjer (#555).
      btn.disabled = true;
      setGenerateDialogStatus(tf("shell.source.fetchingStatus", { host: hostnameOf(url) }));
      try {
        const result = await apiFetch(
          "/api/admin/content/source-material/fetch-url",
          getHeaders,
          { method: "POST", body: JSON.stringify({ url: url.trim() }) },
        );
        if (!result?.extractedText || !String(result.extractedText).trim()) {
          throw new Error(t("shell.source.fetchEmpty"));
        }
        fetchedUrlSources.push({
          hostname: String(result.sourceHostname ?? new URL(url.trim()).hostname),
          extractedText: String(result.extractedText).trim(),
        });
        refreshUploadHint();
        showToast(t("shell.source.fetchReady"), "success");
        inputEl.focus();
      } catch (error) {
        showToast(parseApiErrorMessage(error, "shell.source.fetchError"), "error");
      } finally {
        urlBtn.disabled = false;
        uploadBtn.disabled = false;
        btn.disabled = false;
        setGenerateDialogStatus(null);
      }
    });

    // #479 Slice B: crawl from a start URL. Combines every crawled page's main text into one
    // source entry, labelled with the hostname and page count.
    crawlBtn.addEventListener("click", async () => {
      const url = window.prompt(t("shell.source.crawlPrompt"));
      if (!url || !url.trim()) return;
      crawlBtn.disabled = true;
      urlBtn.disabled = true;
      uploadBtn.disabled = true;
      btn.disabled = true;
      setGenerateDialogStatus(tf("shell.source.crawlingStatus", { host: hostnameOf(url) }));
      try {
        const result = await apiFetch(
          "/api/admin/content/source-material/crawl-url",
          getHeaders,
          { method: "POST", body: JSON.stringify({ url: url.trim() }) },
        );
        const pages = Array.isArray(result?.pages) ? result.pages : [];
        if (pages.length === 0) {
          throw new Error(t("shell.source.crawlEmpty"));
        }
        const combined = pages
          .map((p) => `[${String(p.url ?? "")}]\n${String(p.extractedText ?? "").trim()}`)
          .join("\n\n---\n\n")
          .trim();
        if (!combined) {
          throw new Error(t("shell.source.crawlEmpty"));
        }
        const host = String(result.startHostname ?? new URL(url.trim()).hostname);
        fetchedUrlSources.push({
          hostname: tf("shell.source.crawlChip", { host, count: pages.length }),
          extractedText: combined,
        });
        refreshUploadHint();
        showToast(
          result.truncated
            ? tf("shell.source.crawlReadyTruncated", { count: pages.length })
            : tf("shell.source.crawlReady", { count: pages.length }),
          "success",
        );
        inputEl.focus();
      } catch (error) {
        showToast(parseApiErrorMessage(error, "shell.source.crawlError"), "error");
      } finally {
        crawlBtn.disabled = false;
        urlBtn.disabled = false;
        uploadBtn.disabled = false;
        btn.disabled = false;
        setGenerateDialogStatus(null);
      }
    });

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = SOURCE_MATERIAL_ACCEPT;
    // Flervalg i filvelgeren; ekstraksjonen går likevel én fil om gangen (parser-workeren tar én
    // jobb per fil, og framdriften blir tydelig).
    fileInput.multiple = true;
    fileInput.hidden = true;

    uploadBtn.addEventListener("click", () => fileInput.click());
    // Én eller flere filer: hver valideres for seg; de som feiler hoppes over (med toast).
    fileInput.addEventListener("change", async () => {
      const files = Array.from(fileInput.files ?? []);
      if (files.length === 0) return;

      // Filter ut filer som feiler validering, og varsle om dem før ekstraksjon starter
      const toExtract = [];
      for (const file of files) {
        if (uploadedFileSources.length + toExtract.length >= MAX_FILE_UPLOADS) {
          showToast(tf("shell.source.tooManyFiles", { max: MAX_FILE_UPLOADS }), "error");
          break;
        }
        if (!isSupportedSourceMaterialFile(file)) {
          showToast(`${t("shell.source.fileTypeInvalid")} (${file.name})`, "error");
          continue;
        }
        if (file.size > SOURCE_MATERIAL_MAX_BYTES) {
          showToast(`${t("shell.source.fileTooLarge")} (${file.name})`, "error");
          continue;
        }
        if (uploadedFileSources.some((f) => f.fileName === file.name) || toExtract.some((f) => f.name === file.name)) {
          showToast(tf("shell.source.duplicateFile", { fileName: file.name }), "error");
          continue;
        }
        toExtract.push(file);
      }
      if (toExtract.length === 0) {
        fileInput.value = "";
        return;
      }

      uploadBtn.disabled = true;
      urlBtn.disabled = true;
      // Generer er slått av mens filer ekstraheres (samme grunn som ved URL).
      btn.disabled = true;

      // Sekvensielt: trygt for parser-workeren (én jobb om gangen) og gir «n av m» i statuslinja.
      let processed = 0;
      for (const file of toExtract) {
        processed += 1;
        setGenerateDialogStatus(tf("shell.source.uploadingStatus", { fileName: file.name, n: processed, total: toExtract.length }));
        try {
          const contentBase64 = await readFileAsBase64(file);
          const { jobId } = await apiFetch(
            "/api/admin/content/source-material/extract",
            getHeaders,
            {
              method: "POST",
              body: JSON.stringify({
                fileName: file.name,
                mimeType: file.type || undefined,
                contentBase64,
              }),
            },
          );

          let poll;
          for (let i = 0; i < 30; i++) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            poll = await apiFetch(
              `/api/admin/content/source-material/extract/${jobId}`,
              getHeaders,
            );
            if (poll.status === "done" || poll.status === "failed") break;
          }
          if (!poll || poll.status === "pending") throw new Error("parse_timeout");
          if (poll.status === "failed") throw new Error(poll.error ?? "parse_failed");

          const text = poll.extractedText ?? "";
          const trimmedText = text.trim();
          if (!trimmedText) throw new Error("empty_extracted_text");
          uploadedFileSources.push({
            fileName: file.name,
            extractedText: trimmedText,
          });
          refreshUploadHint();
          // #601 Fase 1: warn when the upload is image-heavy / low on text — the extraction only
          // captures text runs, so the generated module would otherwise be silently thin.
          if (poll.lowTextDensity) {
            showToast(`${t("shell.source.lowTextWarning")} (${file.name})`, "warning");
          }
        } catch (error) {
          showToast(`${parseApiErrorMessage(error, "shell.source.fileReadError")} (${file.name})`, "error");
        }
      }
      // En kort suksess-toast på slutten i stedet for én per fil — mindre støy.
      if (uploadedFileSources.length > 0) {
        showToast(t("shell.source.fileReady"), "success");
      }
      uploadBtn.disabled = false;
      urlBtn.disabled = false;
      btn.disabled = false;
      setGenerateDialogStatus(null);
      fileInput.value = "";
      inputEl.focus();
    });

    uploadRow.appendChild(uploadBtn);
    uploadRow.appendChild(urlBtn);
    uploadRow.appendChild(crawlBtn);
    uploadRow.appendChild(uploadHint);
    uploadRow.appendChild(fileInput);
    wrap.appendChild(uploadRow);
    // Chip-lista under knapperaden, så den ikke konkurrerer om plassen; skjult når tom.
    wrap.appendChild(sourceList);
  }

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn-primary chat-submit-btn";
  btn.textContent = t(entry.submitKey);

  function submit() {
    if (isSourceMaterial) {
      const notes = inputEl.value.trim();
      // #454 Phase 1/2: concat all file uploads, all URL fetches, and pasted notes.
      // Each source prefixed with its origin marker (filename or hostname) so the LLM
      // can attribute content. Separator "---" between sources.
      const fileTexts = uploadedFileSources
        .map((f) => `[${f.fileName}]\n${f.extractedText}`)
        .join("\n\n---\n\n");
      const urlTexts = fetchedUrlSources
        .map((src) => `[${src.hostname}]\n${src.extractedText}`)
        .join("\n\n---\n\n");
      const combinedSourceMaterial = [fileTexts, urlTexts, notes].filter(Boolean).join("\n\n").trim();
      if (!combinedSourceMaterial) { inputEl.focus(); return; }
      if (combinedSourceMaterial.length > SOURCE_MATERIAL_MAX_CHARS) {
        showToast(t("shell.source.textTooLong"), "error");
        inputEl.focus();
        return;
      }
      btn.disabled = true;
      inputEl.disabled = true;
      entry.submitted = true;
      entry.onSubmit(combinedSourceMaterial);
      return;
    }

    const val = inputEl.value.trim();
    if (!val) { inputEl.focus(); return; }
    btn.disabled = true;
    inputEl.disabled = true;
    entry.submitted = true;
    entry.onSubmit(val);
  }

  btn.addEventListener("click", submit);
  inputEl.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    if (isMultiLine && e.shiftKey) return;
    e.preventDefault();
    submit();
  });
  wrap.appendChild(inputEl);
  // Stage 14.09: Generer står i bunnraden ved siden av Avbryt, ikke under tekstfeltet.
  const submitSlot = document.getElementById("dialogGenerateSubmitSlot");
  if (submitSlot) submitSlot.replaceChildren(btn); else wrap.appendChild(btn);
  // Kildeverktøyet monteres i «Generer innhold»-dialogen; fokus på opplastingsknappen (#360).
  entry.mount.replaceChildren(wrap);
  setTimeout(() => { (wrap.querySelector(".chat-choice-btn") ?? inputEl).focus(); }, 80);
}


// ---------------------------------------------------------------------------
// Logged chat API — all flow functions use these
// ---------------------------------------------------------------------------







// ---------------------------------------------------------------------------
// Preview rendering
// ---------------------------------------------------------------------------

// Innholdsspråket byttes i form-page.js sine språkpiller; dette er det som skjer ved byttet.
// Returnerer false når forfatteren sier nei (et åpent skjema med endringer ville blitt tegnet om).
function switchContentLocale(loc) {
  if (loc === contentLocale) return false;
  const wasEditing = !!document.getElementById("previewEditConfirm");
  // Bare det som faktisk var skrevet og ikke bekreftet, er verdt en beskjed.
  const wasDirty = hasOpenEditForm();
  // #920: the same question a tab switch asks. It used to ask it only for Innstillinger, so an
  // open edit form was re-rendered from the new language without a word — the typed text was
  // simply gone.
  if (!confirmLocaleSwitchDiscard()) return false;
  contentLocale = loc;
  // The panel's editors are seeded once, in the language they were seeded FOR. Discard so the
  // next render re-reads them in the new one; otherwise the author edits Norwegian text that
  // the save then files as English.
  settingsTab.resetLocaleBoundState();
  renderPreview();
  settingsTab.renderSettingsPanel();
  if (wasEditing) {
    enterPreviewEditMode({ force: true });
    if (wasDirty) showToast(t("shell.directEdit.localeSwitched"), "warning");
  }
  formPage?.refreshHeader();
  return true;
}

// B3 (#450): the blueprint that the current view "is about" — sessionDraft takes precedence
// over the loaded module-version blueprint (an unsaved edit may move the blueprint forward
// before save). Returns a parsed object or null.
function getActiveBlueprint() {
  const raw = sessionDraft?.assessmentBlueprint
    ?? bundle?.selectedConfiguration?.moduleVersion?.assessmentBlueprint
    ?? null;
  if (!raw) return null;
  if (typeof raw === "string") {
    try { return JSON.parse(raw); } catch { return null; }
  }
  if (typeof raw === "object") return raw;
  return null;
}

// B3: recompute currentBlueprintHash after blueprint state changes. Re-renders preview when
// the hash changed (so drift banner appears/disappears). Safe to call from anywhere — does
// nothing if hash is unchanged.
async function refreshBlueprintHash() {
  const blueprint = getActiveBlueprint();
  const next = await hashBlueprintAsync(blueprint);
  if (next === currentBlueprintHash) return;
  currentBlueprintHash = next;
  // Stage 17.09: dette kallet kommer asynkront ETTER at et generert utkast er lagt i skjemaet, og
  // renderPreview() tegnet forhåndsvisningen — med kriteriene — over skjemaet på Rediger. Et åpent
  // skjema står; avviksbanneret (som er det hashen styrer) hører til forhåndsvisningen og tegnes
  // neste gang den tegnes.
  if (isEditFormOpen()) return;
  renderPreview();
}


// #928: banneret som klassifiserte planen (blueprint-hashen) er fjernet. Det har ikke vært synlig i
// noen fane siden v2.18.13, og det målte planen, ikke teksten forfatteren endrer. Spørsmålet stilles
// nå etter lagring fra Rediger: se offerCriteriaRefresh.

function renderPreview() {
  const opts = { locale: contentLocale, t, tf };
  // #1151 skive 3c: hver ny modul (eller ingen) tegnes herfra, så sperren følger den lastede modulen.
  applyModuleArchivedLock();

  if (!bundle && !sessionDraft && !previewDraft) {
    previewContent.innerHTML = buildPreviewHtml({ emptyText: t("adminContent.status.noneTitle") }, opts);
    updateStateRail();
    return;
  }

  const activeDraft = previewDraft ?? sessionDraft;
  const hasDraft = !!activeDraft;
  const forParticipant = activeTab === "preview";

  if (bundle) {
    const mod = bundle?.module ?? null;
    const cfg = bundle?.selectedConfiguration ?? {};
    if (!mod) {
      previewContent.innerHTML = buildPreviewHtml({ emptyText: t("adminContent.status.noneTitle") }, opts);
      updateStateRail();
      return;
    }
    const isLive = !!mod.activeVersionId && cfg.moduleVersion?.id === mod.activeVersionId;
    const isDraft = !!cfg.moduleVersion && !isLive;

    const versionChainParts = [];
    if (cfg.moduleVersion) versionChainParts.push(`Modul v${moduleVersionNumber(cfg.moduleVersion) ?? cfg.moduleVersion.versionNo}`);
    if (cfg.rubricVersion) versionChainParts.push(`Rubrikk v${cfg.rubricVersion.versionNo}`);
    if (cfg.promptTemplateVersion) versionChainParts.push(`Prompt v${cfg.promptTemplateVersion.versionNo}`);
    if (cfg.mcqSetVersion) versionChainParts.push(`MCQ v${cfg.mcqSetVersion.versionNo}`);

    previewContent.innerHTML = buildPreviewHtml({
      // Title and description follow the draft like every other field; the loaded bundle must
      // not win over an unsaved edit (#361).
      title: (hasDraft && activeDraft.title) ? activeDraft.title : mod.title,
      description: (hasDraft && activeDraft.description) ? activeDraft.description : mod.description,
      taskText: hasDraft ? activeDraft.taskText : (cfg.moduleVersion?.taskText ?? ""),
      assessorExpectedContent: hasDraft ? activeDraft.assessorExpectedContent : (cfg.moduleVersion?.assessorExpectedContent ?? ""),
      candidateTaskConstraints: hasDraft ? activeDraft.candidateTaskConstraints : (cfg.moduleVersion?.candidateTaskConstraints ?? ""),
      mcqQuestions: hasDraft ? (activeDraft.mcqQuestions ?? []) : (cfg.mcqSetVersion?.questions ?? []),
      // B2 (#449): criteria are content and show in the preview. The draft's criteria win over
      // the persisted rubric.
      criteria: (hasDraft && activeDraft.criteria) ? activeDraft.criteria : (cfg.rubricVersion?.criteria ?? null),
      // "genereres…" placeholder while criteria-generation is in flight for the current sessionDraft.
      // Generation status is an authoring signal too - the learner has no business seeing it.
      criteriaLoadingText: (criteriaGenerationInFlight && !forParticipant) ? t("shell.criteria.generating") : "",
      // #896 S1: the Forhaandsvisning tab claims to show what the participant meets, so it
      // must not leak the assessor expectation, the MCQ answer key and rationale, or criteria
      // marked candidateVisible:false. Rediger keeps showing all of it - that is the author's
      // working view. #1124: a criterion WITHOUT the flag is visible, as for the participant
      // (`isCandidateVisible` in admin-content-preview.js mirrors the server rule).
      audience: forParticipant ? "participant" : "author",
      versionChain: versionChainParts.join(" · "),
      badgeClass: hasDraft ? "draft" : isLive ? "live" : isDraft ? "draft" : "shell",
      // #1171: samme ord som merkene ellers — «Publisert», «Nyere utkast» (en lagret versjon nyere enn den publiserte), «Utkast».
      // Før «Live», «Live + utkast» (også for et utkast som aldri var publisert) og «Modulgrunnlag».
      badgeText: hasDraft
        ? t("shell.draft.unsavedBadge")
        : isLive ? t("adminContent.lifecycle.status.published")
        : isDraft && mod.activeVersionId ? t("adminContent.lifecycle.newerDraft")
        : t("adminContent.lifecycle.status.draft"),
    }, opts);
  } else if (hasDraft) {
    previewContent.innerHTML = buildPreviewHtml({
      title: activeDraft.title || t("shell.newModule.defaultTitle"),
      taskText: activeDraft.taskText ?? "",
      assessorExpectedContent: activeDraft.assessorExpectedContent ?? "",
      candidateTaskConstraints: activeDraft.candidateTaskConstraints ?? "",
      mcqQuestions: activeDraft.mcqQuestions ?? [],
      // A brand-new module lives here until it is first saved, and its Forhaandsvisning has
      // to withhold the same things as a loaded one.
      audience: forParticipant ? "participant" : "author",
      badgeClass: "draft",
      badgeText: t("shell.draft.unsavedBadge"),
    }, opts);
  }

  updateStateRail();

  // ⚠️ #1051: ÉN hydrering for alle fire monteringene over — ikke fire. Bytter de
  // markdown-bærende blokkene til server-rendret HTML, så forfatteren ser det samme som
  // deltakeren. Asynkron med vilje: teksten står escapet til svaret kommer, og aldri farlig.
  void hydratePreviewMarkdown(previewContent, {
    apiFetch,
    getHeaders,
    locale: contentLocale,
    sanitize: sanitizeSectionHtml,
  });
}

function scrollPreviewToTop() {
  previewPane?.scrollTo({ top: 0, behavior: "smooth" });
}

function scrollPreviewToBottom() {
  if (!previewPane) return;
  previewPane.scrollTo({ top: previewPane.scrollHeight, behavior: "smooth" });
}

// ---------------------------------------------------------------------------
// State rail
// ---------------------------------------------------------------------------

function updateStateRail() {
  const hasModule = !!selectedModuleId;
  // #787: content-owner panel for the loaded module. Render once per module (guard on the last id) so
  // the frequent updateStateRail calls don't re-fetch/reset it; hide when no module is loaded.
  const ownerHost = document.getElementById("moduleOwnerPanelHost");
  if (ownerHost) {
    // #1046 (13.09): panelet ligger under Innstillinger — synlig bare når den fanen er valgt OG en modul er lastet.
    ownerHost.hidden = !hasModule || activeTab !== "settings";
    if (!hasModule) {
      ownerHost.dataset.moduleId = "";
    } else if (ownerHost.dataset.moduleId !== selectedModuleId) {
      ownerHost.dataset.moduleId = selectedModuleId;
      renderOwnerPanel({ container: ownerHost, contentType: "MODULE", contentId: selectedModuleId, getHeaders, t }).catch(() => {});
    }
  }
  if (!hasModule) return;

  const hasUnsaved = !!sessionDraft;
  // The version the workspace actually has open — which is NOT the same as the live one whenever
  // the author has restored an earlier version or is sitting on a saved draft.
  const loaded = bundle?.selectedConfiguration?.moduleVersion ?? null;
  const loadedIsLive = !!loaded?.id && loaded.id === bundle?.module?.activeVersionId;

  // Navn og merker står i hodet (form-page.js) — se moduleHeaderTitle/moduleStatusBadgesHtml.
  formPage?.refreshHeader();

  // «Forhåndsvisning viser …» i Forhåndsvisning-fanen: de tre tilstandene forhåndsvisningen kan være i.
  const previewShows = document.getElementById("previewShows");
  if (previewShows) {
    const shows = hasUnsaved ? t("stateRail.preview.workingDraft")
      : loadedIsLive ? t("stateRail.preview.published")
      : loaded?.versionNo != null ? tf("stateRail.preview.savedVersion", { versionNo: loaded.versionNo })
      : "—";
    previewShows.textContent = `${t("stateRail.label.preview")}: ${shows}`;
    setHidden(previewShows, activeTab !== "preview");
  }

}

function buildPreviewCandidate(patch) {
  const baseDraft = previewDraft ?? sessionDraft ?? {};
  return {
    ...baseDraft,
    ...patch,
    title: patch.title ?? baseDraft.title ?? sessionDraft?.title ?? bundle?.module?.title ?? "",
    taskText:
      patch.taskText
      ?? baseDraft.taskText
      ?? sessionDraft?.taskText
      ?? bundle?.selectedConfiguration?.moduleVersion?.taskText
      ?? "",
    assessorExpectedContent:
      patch.assessorExpectedContent
      ?? baseDraft.assessorExpectedContent
      ?? sessionDraft?.assessorExpectedContent
      ?? bundle?.selectedConfiguration?.moduleVersion?.assessorExpectedContent
      ?? "",
    candidateTaskConstraints:
      patch.candidateTaskConstraints
      ?? baseDraft.candidateTaskConstraints
      ?? sessionDraft?.candidateTaskConstraints
      ?? bundle?.selectedConfiguration?.moduleVersion?.candidateTaskConstraints
      ?? "",
    mcqQuestions:
      patch.mcqQuestions
      ?? baseDraft.mcqQuestions
      ?? sessionDraft?.mcqQuestions
      ?? bundle?.selectedConfiguration?.mcqSetVersion?.questions
      ?? [],
    // B2 (#449 redesign): criteria carry through preview drafts so direct-edit changes
    // survive into sessionDraft and the subsequent save. Null = "no criteria override,
    // use bundle's existing rubric". Object = "user explicitly set these criteria".
    criteria:
      patch.criteria !== undefined
        ? patch.criteria
        : baseDraft.criteria !== undefined
          ? baseDraft.criteria
          : sessionDraft?.criteria,
  };
}
function clearPreviewCandidate() {
  previewDraft = null;
  renderPreview();
}

// ⚠️ Ingen hjelper skal gjøre én tekst til `{"en-GB": t, nb: t, nn: t}`. Kodingen for «skrevet i ett
// språk, ikke oversatt ennå» er en REN STRENG (`localizedTextMaybeUntranslatedSchema`), og skal
// språket registreres, er svaret et ett-nøkkels kart `{ [contentLocale]: tekst }` (#930). Tre kopier
// ser oversatt ut for publiseringsgaten og oversettelsesstatusen — det var #892, #905 og #918.

/**
 * Fjern språk som er tomme fra en lokalisert verdi.
 *
 * Skjemaet avviser tom streng i et språk, men godtar at språket mangler — det ER kodingen for
 * «ikke oversatt» (#905/#913, se doc/API_REFERENCE.md). `{"en-GB":"tekst", nb:"", nn:"tekst"}`
 * er altså ikke et delvis utfylt kart serveren skal klage på; det er et kart som skulle vært
 * skrevet uten `nb`.
 *
 * Dette het før `omitWhenEveryLocaleBlank` og lot delvise kart gå uendret gjennom, med den
 * begrunnelsen at klienten ikke skulle dikte seg ut av problemet ved å kopiere ett språk inn i de
 * andre (#892). Riktig den gangen — den gang var alternativet nettopp en kopi. Etter #905 finnes
 * et tredje valg, og det er dette. Symptomet var:
 *
 *   400 validation_error · path ["candidateTaskConstraints","nb"] · String must contain at least 1
 *
 * på en helt vanlig lagring der forfatteren bare hadde endret tittelen.
 */
function dropBlankLocales(value) {
  if (value == null) return undefined;
  if (typeof value === "string") return value.trim() ? value : undefined;
  if (typeof value !== "object") return undefined;
  const kept = {};
  for (const [locale, text] of Object.entries(value)) {
    if (typeof text === "string" && text.trim()) kept[locale] = text;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * #905: remove one locale from every localized field of a draft-localization result.
 *
 * The maps are seeded with the source text for all locales before translation runs, so a locale
 * that fails has to be taken back out — otherwise the source language is stored as though it
 * were a translation, and nothing downstream can tell the difference.
 */
function dropLocale(localized, locale) {
  for (const field of ["title", "taskText", "assessorExpectedContent", "candidateTaskConstraints"]) {
    if (localized[field] && typeof localized[field] === "object") delete localized[field][locale];
  }
}

/**
 * #982: si fra om språk som ikke ble oversatt.
 *
 * ⚠️ #1016: det fantes to tekster, og hver beskrev sin halvdel av virkeligheten — «står fortsatt
 * med {source}-teksten» mot «står tomme». De var dessuten koblet MOTSATT flere steder. Nå slipper
 * alle veier lokalen, så det finnes én sannhet og én tekst; den andre nøkkelen er fjernet.
 */
function describeFailedLocales(failedLocales, sourceLocale) {
  if (!failedLocales?.length) return "";
  const text = tf("shell.generating.draftNotTranslated", {
    locales: failedLocales.join(", "),
    source: sourceLocale,
  });
  return `<p style="margin:8px 0 0;font-size:13px;color:var(--color-warning,#8a5f10)">${escapeHtml(text)}</p>`;
}

/** #1217: et språk kriteriene ikke ble oversatt til, står tomt. Lagringen er gjort, så dette er en melding, ikke en feil. */
function noteCriteriaNotTranslated(failedLocales) {
  if (failedLocales?.length) showToast(tf("shell.criteria.notTranslated", { locales: failedLocales.join(", ") }), "warning");
}

function buildLocalizedTextMap(baseLocale, baseText, translatedEntries = {}) {
  const result = {};
  for (const locale of supportedLocales) {
    if (locale === baseLocale) {
      result[locale] = baseText;
      continue;
    }
    result[locale] = translatedEntries[locale] ?? baseText;
  }
  return result;
}


/**
 * #982: en oversettelse som ikke kom, skal se ut som en oversettelse som ikke kom.
 *
 * ⚠️ Skrev tidligere `draft?.taskText ?? taskText` — altså KILDETEKSTEN — inn i mållokalen når
 * svaret var tomt eller manglet felt, og kastet ikke engang ved nettverksfeil. Kartet så komplett
 * ut, `missingLocalesFor` fant ingenting å savne, publiseringsgaten slapp modulen gjennom, og en
 * nynorskdeltaker fikk bokmål uten at noe sa fra. Det er #892-invarianten brutt stille.
 *
 * Søstermetoden `localizeDraftAcrossLocalesWithTitle` gjorde dette riktig allerede (#905): den
 * SLIPPER lokalen og fører den opp i `failedLocales`. Denne gjør nå det samme, og returnerer
 * `failedLocales` slik at kalleren kan si fra i stedet for å vise «ferdig».
 */
async function localizeDraftAcrossLocales(taskText, assessorExpectedContent, sourceLocale, candidateTaskConstraints) {
  const localized = {
    taskText: buildLocalizedTextMap(sourceLocale, taskText),
    assessorExpectedContent: buildLocalizedTextMap(sourceLocale, assessorExpectedContent),
    candidateTaskConstraints: buildLocalizedTextMap(sourceLocale, candidateTaskConstraints ?? ""),
    failedLocales: [],
  };

  for (const targetLocale of supportedLocales) {
    if (targetLocale === sourceLocale) continue;

    let result;
    try {
      result = await apiFetch(
        "/api/admin/content/generate/module-draft/localize",
        getHeaders,
        {
          method: "POST",
          body: JSON.stringify({ taskText, assessorExpectedContent, candidateTaskConstraints: candidateTaskConstraints ?? "", sourceLocale, targetLocale }),
        },
      );
    } catch {
      dropLocale(localized, targetLocale);
      localized.failedLocales.push(targetLocale);
      continue;
    }

    const fields = selectTranslatedDraftFields(result?.draft ?? result);
    // Et svar uten oppgavetekst er ingen oversettelse. Samme behandling som en kastet feil.
    if (!fields) {
      dropLocale(localized, targetLocale);
      localized.failedLocales.push(targetLocale);
      continue;
    }

    // ⚠️ Felter som mangler i svaret fylles IKKE med kildeteksten — de slippes for den lokalen.
    for (const field of ["taskText", "assessorExpectedContent", "candidateTaskConstraints"]) {
      if (fields[field]) localized[field][targetLocale] = fields[field];
      else delete localized[field][targetLocale];
    }
  }

  return localized;
}

/**
 * Oversett BARE tittelen, via seksjons-endepunktet (#514), som godtar tittel alene.
 *
 * Modul-endepunktet krever `taskText` OG `assessorExpectedContent` med minst ett tegn. En MCQ-only
 * modul har ingen av delene, så et tittelbytte der ga 400 — feilen ble slukt av `catch { continue }`
 * under, og tittelen ble stående på kildespråket i ALLE tre lokaler. Det er #892-signaturen på nytt:
 * tittelen SER oversatt ut, mens deltakeren møter feil språk.
 */
async function localizeTitleOnly(title, sourceLocale, targetLocale) {
  // adminSectionsRouter er montert INNE i adminContentRouter (`use("/sections", …)`), som selv er
  // montert på /api/admin/content. Full sti er derfor /api/admin/content/sections/localize — samme
  // som admin-content-sections.js bruker. /api/admin/sections finnes ikke og gir 404.
  const result = await apiFetch("/api/admin/content/sections/localize", getHeaders, {
    method: "POST",
    body: JSON.stringify({ title, sourceLocale, targetLocale }),
  });
  return typeof result?.title === "string" && result.title.trim() ? result.title.trim() : null;
}

async function localizeDraftAcrossLocalesWithTitle(title, taskText, assessorExpectedContent, sourceLocale, candidateTaskConstraints) {
  const localized = {
    title: buildLocalizedTextMap(sourceLocale, title),
    taskText: buildLocalizedTextMap(sourceLocale, taskText),
    assessorExpectedContent: buildLocalizedTextMap(sourceLocale, assessorExpectedContent),
    candidateTaskConstraints: buildLocalizedTextMap(sourceLocale, candidateTaskConstraints ?? ""),
    // Lokaler som IKKE ble oversatt. De SLIPPES nå, som i søsterfunksjonen — begrunnelsen for å la
    // kildeteksten stå («nødvendig for at lagring skal gå gjennom») falt bort med #930, som myknet
    // skjemaene til å ta imot et delvis kart. Kalleren må fortsatt si fra: stillhet her var halve #892.
    failedLocales: [],
  };
  const hasDraftBody = Boolean(taskText?.trim() && assessorExpectedContent?.trim());

  for (const targetLocale of supportedLocales) {
    if (targetLocale === sourceLocale) continue;

    if (!hasDraftBody) {
      // Ingen oppgavetekst å oversette (MCQ-only) — bare tittelen skal flyttes over.
      try {
        const translatedTitle = await localizeTitleOnly(title, sourceLocale, targetLocale);
        if (translatedTitle) {
          localized.title[targetLocale] = translatedTitle;
        } else {
          // ⚠️ #1016: her sto det bare `failedLocales.push`. Tittelen ble staaende KILDEFYLT fra
          // `buildLocalizedTextMap`, altsaa nøyaktig den tilstanden #892 forbyr — den ser oversatt
          // ut. Feilstien tre linjer ned slapp lokalen; denne gjorde det ikke. Samme funksjon.
          dropLocale(localized, targetLocale);
          localized.failedLocales.push(targetLocale);
        }
      } catch {
        dropLocale(localized, targetLocale);
        localized.failedLocales.push(targetLocale);
      }
      continue;
    }

    let result;
    try {
      result = await apiFetch(
        "/api/admin/content/generate/module-draft/localize",
        getHeaders,
        {
          method: "POST",
          body: JSON.stringify({ title, taskText, assessorExpectedContent, candidateTaskConstraints: candidateTaskConstraints ?? "", sourceLocale, targetLocale }),
        },
      );
    } catch {
      // #905: no source copy for a locale that failed. The API accepts a partial map, and a copy
      // is what makes a failed translation indistinguishable from a real one. The locale is
      // recorded as failed so the caller can say so; the field simply has no value here.
      dropLocale(localized, targetLocale);
      localized.failedLocales.push(targetLocale);
      continue;
    }
    const draft = result?.draft ?? result;
    if (!draft?.title) {
      // A response without a title is not a translation. Same treatment as a thrown error.
      dropLocale(localized, targetLocale);
      localized.failedLocales.push(targetLocale);
      continue;
    }
    // ⚠️ #1016: sto `?? taskText` osv. — KILDETEKSTEN inn i mållokalen for felt svaret utelot.
    // Det er samme feil #982 fjernet i `localizeDraftAcrossLocales`, som ligger ÉN FUNKSJON unna og
    // gjør det riktig. Rettet ett sted, glemt det andre; sjuende gang i samme klasse.
    localized.title[targetLocale] = draft.title;
    for (const field of ["taskText", "assessorExpectedContent", "candidateTaskConstraints"]) {
      if (draft?.[field]) localized[field][targetLocale] = draft[field];
      else delete localized[field][targetLocale];
    }
  }

  return localized;
}

/**
 * #1014: oversett MCQ-settet til de andre språkene — og la et språk som IKKE ble oversatt, se ut
 * som et språk som ikke ble oversatt.
 *
 * ⚠️ Skrev tidligere `?? …[sourceLocale]` på alle fire feltene, altså KILDETEKSTEN inn i mållokalen
 * når svaret manglet noe. Det er samme feil som #982 fjernet i `localizeDraftAcrossLocales`, men på
 * DELTAKERVENDT innhold: kartet så komplett ut, publiseringsgaten fant ingenting å savne, og en
 * nynorskdeltaker fikk bokmålsspørsmål som så oversatt ut.
 *
 * ⚠️ `options` og `correctAnswer` flytter SAMMEN, og det er ikke pynt. `localizedTextIdentity`
 * bygger identiteten av hele språkkartet, og svaret må være identisk med ett av alternativene.
 * Slippes et språk fra svaret mens alternativet beholder det, matcher svaret ingen — og da blir
 * spørsmålet, med skjemaets egne ord, stille ubesvarbart for alle. Derfor:
 *   - språket tas bare hvis ALLE alternativene kom tilbake, og
 *   - svaret for det språket hentes fra det oversatte ALTERNATIVET på kildesvarets plass, ikke fra
 *     modellens egen oversettelse av svaret. Identiteten holder da av konstruksjon.
 *
 * `stem` og `rationale` er ikke koblet til noe og behandles hver for seg — et manglende rasjonale
 * skal ikke koste et ellers godt oversatt spørsmål.
 *
 * Returnerer `{ questions, failedLocales }`, samme form som søsterfunksjonene, slik at kalleren kan
 * si fra i stedet for å vise «ferdig».
 */
/**
 * Leveranse 2b og 3b: en linje når genereringen ikke ga noe «sett i riktig rekkefølge» eller «fyll inn
 * ordet som mangler», med grunnen modellen ga.
 */
function noQuestionOfTypeHtml(questionType, reason, questions) {
  if ((questions ?? []).some((question) => question?.questionType === questionType)) return "";
  const why = typeof reason === "string" && reason.trim() ? ` ${reason.trim()}` : "";
  const key = questionType === "order" ? "shell.generating.noOrderQuestion" : "shell.generating.noFillQuestion";
  return `<p style="margin:8px 0 0;font-size:13px;color:var(--color-meta)" data-no-${questionType}-note>${escapeHtml(t(key))}${escapeHtml(why)}</p>`;
}

async function localizeMcqAcrossLocales(questions, sourceLocale) {
  const localizedQuestions = questions.map((question) => ({
    stem: buildLocalizedTextMap(sourceLocale, question.stem),
    options: question.options.map((option) => buildLocalizedTextMap(sourceLocale, option)),
    correctAnswer: buildLocalizedTextMap(sourceLocale, question.correctAnswer),
    rationale: buildLocalizedTextMap(sourceLocale, question.rationale),
  }));
  // #1077: oversetteren får ett svar per spørsmål (det første riktige); typen og alle de riktige
  // legges på etterpå, fra posisjonene i kildespørsmålet.
  const requestQuestions = questions.map((question) => ({
    stem: question.stem,
    options: question.options,
    correctAnswer: question.correctAnswer,
    ...(question.rationale ? { rationale: question.rationale } : {}),
  }));
  const correctIndexes = mcqCorrectAnswerIndexes(questions);
  const failedLocales = [];

  for (const targetLocale of supportedLocales) {
    if (targetLocale === sourceLocale) continue;

    let result;
    try {
      result = await apiFetch(
        "/api/admin/content/generate/mcq/localize",
        getHeaders,
        {
          method: "POST",
          body: JSON.stringify({ questions: requestQuestions, sourceLocale, targetLocale }),
        },
      );
    } catch {
      // ⚠️ Fantes ikke før: funksjonen hadde ingen try/catch, og BEGGE de opprinnelige kallerne
      // kaller den utenfor sine try-blokker. Et 500-svar ga derfor en uhåndtert rejection og en
      // fremdriftsboble som ble stående. Nå er utfallet et manglende språk — noe dataene kan
      // uttrykke og publiseringsgaten måler — og de genererte spørsmålene kastes ikke bort fordi
      // oversettelsen feilet.
      localizedQuestions.forEach((q) => dropMcqQuestionLocale(q, targetLocale));
      failedLocales.push(targetLocale);
      continue;
    }

    const oversatte = Array.isArray(result?.questions) ? result.questions : [];
    if (oversatte.length === 0) {
      // Et svar uten spørsmål er ingen oversettelse. Samme behandling som en kastet feil.
      localizedQuestions.forEach((q) => dropMcqQuestionLocale(q, targetLocale));
      failedLocales.push(targetLocale);
      continue;
    }

    applyMcqTranslation(localizedQuestions, oversatte, { targetLocale, correctIndexes });
  }

  return { questions: localizedQuestions.map((question, index) => carryMcqAnswerKey(question, questions[index])), failedLocales };
}

// #1046 (produkteier 13.09): fanebytte er ikke navigering og spør ikke. Det som er skrevet i Rediger
// legges i `sessionDraft` når man forlater fanen, og kommer tilbake når skjemaet åpnes igjen.
// `editFormSnapshot` settes av enterPreviewEditMode (den kjenner utgangsverdiene) og leser feltene.
let editFormSnapshot = null;
// Utkastet kom fra skjemaet (én språkversjon, ikke oversatt). Da skal Lagre gå veien om oversettelse
// (previewEditConfirm), ikke lagre utkastet rått som «Lagre utkast» gjorde for genererte utkast.
let sessionDraftFromForm = false;

// #1177 skive 4 (prinsipp 3, doc/DECISIONS.md «felles prinsipper»): «sist lagret», grunnlaget lagringen i Rediger måler «hva er
// endret» mot (`changedFieldTranslations`, som seksjonene). Det lagrede leses fra bundelen (loadModule laster den). Et generert
// utkast som tas inn (commitSessionDraftPatch), er det nye utgangspunktet for feltene det fylte, så en endring etter genereringen
// oversettes: ellers var alle tre språkene «endret» mot bundelen, og ingenting ble oversatt. Spørsmålene samles, de lagrede og
// de genererte, fordi spørsmål sammenlignes på innhold, ikke på plass.
let generatedTextBaseline = null;
const MODULE_TEXT_FIELDS = ["title", "description", "taskText", "assessorExpectedContent", "candidateTaskConstraints"];

function savedTextBaseline() {
  const version = bundle?.selectedConfiguration?.moduleVersion;
  const saved = {
    title: asLocaleMap(bundle?.module?.title),
    description: asLocaleMap(bundle?.module?.description),
    taskText: asLocaleMap(version?.taskText),
    assessorExpectedContent: asLocaleMap(version?.assessorExpectedContent),
    candidateTaskConstraints: asLocaleMap(version?.candidateTaskConstraints),
  };
  for (const field of MODULE_TEXT_FIELDS) {
    if (generatedTextBaseline?.[field]) saved[field] = generatedTextBaseline[field];
  }
  return {
    ...saved,
    mcqQuestions: [...(bundle?.selectedConfiguration?.mcqSetVersion?.questions ?? []), ...(generatedTextBaseline?.mcqQuestions ?? [])],
  };
}

function noteGeneratedBaseline(values) {
  if (!values) return;
  const next = { ...(generatedTextBaseline ?? {}) };
  for (const field of MODULE_TEXT_FIELDS) {
    if (values[field] !== undefined) next[field] = asLocaleMap(values[field]);
  }
  if (Array.isArray(values.mcqQuestions)) next.mcqQuestions = [...(next.mcqQuestions ?? []), ...JSON.parse(JSON.stringify(values.mcqQuestions))];
  generatedTextBaseline = next;
}

const DRAFT_BODY_FIELDS = ["taskText", "assessorExpectedContent", "candidateTaskConstraints"];

/**
 * #1177 skive 4: oversettingen ved lagring i Rediger. `plan` er `changedFieldTranslations`: bare feltene som er endret siden sist
 * lagret, fra språket som ble endret, til språkene som ikke ble endret. Ett par (kilde, mål) om gangen:
 *   - Har paret et brødtekstfelt, går det til modul-oversetteren, som krever oppgaveteksten og fasiten på kildespråket. Tittelen
 *     følger med når den også er endret (ett kall, som før). Bare de planlagte feltene tas fra svaret.
 *   - Resten (tittelen og beskrivelsen alene, og et brødtekstfelt modul-oversetteren ikke ga tilbake) går ett felt om gangen til
 *     seksjons-oversetteren, som tittelen og beskrivelsen gjorde før (`localizeTitleOnly`).
 * Et mål som ikke ble oversatt, står TOMT i kopien (prinsipp 4, som seksjonene): den gamle teksten er en oversettelse av noe som ikke
 * står der lenger. Kalte modul-oversetteren og feilet, prøves ikke de samme feltene én og én (det er samme språkmodell).
 */
async function translateModuleTextForSave(plan, current) {
  const values = Object.fromEntries(Object.entries(current).map(([field, map]) => [field, { ...map }]));
  const failed = new Set();
  for (const { sourceLocale, target, fields } of translationPairs(plan)) {
    const source = (field) => String(values[field]?.[sourceLocale] ?? "").trim();
    const translated = {};
    const sentToDraft = new Set();
    let draftFailed = false;
    if (fields.some((field) => DRAFT_BODY_FIELDS.includes(field)) && source("taskText") && source("assessorExpectedContent")) {
      const withTitle = fields.includes("title") && source("title");
      for (const field of fields) if (DRAFT_BODY_FIELDS.includes(field) || (field === "title" && withTitle)) sentToDraft.add(field);
      try {
        const result = await apiFetch("/api/admin/content/generate/module-draft/localize", getHeaders, {
          method: "POST",
          body: JSON.stringify({
            ...(withTitle ? { title: source("title") } : {}),
            taskText: source("taskText"),
            assessorExpectedContent: source("assessorExpectedContent"),
            candidateTaskConstraints: source("candidateTaskConstraints"),
            sourceLocale,
            targetLocale: target,
          }),
        });
        const draft = result?.draft ?? result;
        for (const field of sentToDraft) {
          const text = typeof draft?.[field] === "string" ? draft[field].trim() : "";
          if (text) translated[field] = text;
        }
      } catch {
        draftFailed = true;
      }
    }
    for (const field of fields) {
      if (translated[field] || (draftFailed && sentToDraft.has(field)) || !source(field)) continue;
      const key = DRAFT_BODY_FIELDS.includes(field) ? "bodyMarkdown" : "title";
      try {
        const result = await apiFetch("/api/admin/content/sections/localize", getHeaders, {
          method: "POST",
          body: JSON.stringify({ [key]: source(field), sourceLocale, targetLocale: target }),
        });
        const text = typeof result?.[key] === "string" ? result[key].trim() : "";
        if (text) translated[field] = text;
      } catch {
        // Målet står tomt under, og meldes.
      }
    }
    for (const field of fields) {
      if (translated[field]) values[field][target] = translated[field];
      else {
        delete values[field][target];
        failed.add(target);
      }
    }
  }
  return { values, failedLocales: [...failed] };
}

/**
 * #1177 skive 4: bare spørsmålene som er endret siden sist lagret, går til oversetteren (`changedMcqQuestions`: på innhold, ikke på
 * plass). De andre sendes slik de står. Et endret spørsmål oversettes fra sitt kildespråk til de to andre; et språk som feilet,
 * står tomt i spørsmålet (`localizeMcqAcrossLocales`).
 */
async function translateChangedMcqForSave(questions, editLocale) {
  const changed = changedMcqQuestions(questions, savedTextBaseline().mcqQuestions, { editLocale, locales: supportedLocales });
  const result = questions.slice();
  const failed = new Set();
  const bySource = new Map();
  const keepOf = new Map();
  for (const item of changed) {
    if (!bySource.has(item.sourceLocale)) bySource.set(item.sourceLocale, []);
    bySource.get(item.sourceLocale).push(item.index);
    keepOf.set(item.index, item.keepLocales ?? []);
  }
  for (const [sourceLocale, indexes] of bySource) {
    const localized = await localizeMcqAcrossLocales(indexes.map((index) => projectMcqQuestion(questions[index], sourceLocale)), sourceLocale);
    // Gjennomgangen av skive 4: språk forfatteren selv endret i samme lagring, står (bare de andre er oversatt).
    indexes.forEach((index, i) => { result[index] = keepAuthoredLocales(localized.questions[i], questions[index], keepOf.get(index)); });
    for (const locale of localized.failedLocales) failed.add(locale);
  }
  return { questions: result, failedLocales: [...failed], changed };
}

/**
 * #1077: første «velg alle» uten noe riktig alternativ, eller -1. Tjeneren avviser slike; uten
 * sjekken fikk forfatteren «noe i skjemaet mangler», uten noe markert felt — og først etter at
 * oversettelsen var betalt. Alle avkrysset er lov (produkteier 2026-10-24).
 */
function firstBadMultipleIndex(questions) {
  return (questions ?? []).findIndex((question) => question?.questionType === "multiple"
    && !(question.correctAnswers?.length > 0));
}

/**
 * #1077 leveranse 2: første «sett i rekkefølge» som ikke har 3–6 elementer, eller -1. Samme grense som
 * tjeneren (ORDER_MIN_ITEMS/ORDER_MAX_ITEMS i mcqQuestionTypes.ts), sagt før oversettelsen.
 */
const ORDER_MIN_ITEMS = 3;
const ORDER_MAX_ITEMS = 6;
function firstBadOrderIndex(questions) {
  return (questions ?? []).findIndex((question) => question?.questionType === "order"
    && ((question.options?.length ?? 0) < ORDER_MIN_ITEMS || (question.options?.length ?? 0) > ORDER_MAX_ITEMS));
}

/**
 * #1077 leveranse 3: første «fyll inn» som ikke har nøyaktig én lukke (___) i stammen, eller 1–6
 * godkjente svar, eller -1. Samme regel som tjeneren (FILL_BLANK_RE/FILL_MAX_ANSWERS), sagt før
 * oversettelsen. Stammen sjekkes på hvert språk den har.
 */
const FILL_MAX_ANSWERS = 6;
function firstBadFillIndex(questions) {
  return (questions ?? []).findIndex((question) => {
    if (question?.questionType !== "fill") return false;
    const answers = (question.options ?? []).filter((option) => String(localizeValueForLocale(option, contentLocale) ?? "").trim());
    const stems = typeof question.stem === "string" ? [question.stem] : Object.values(question.stem ?? {});
    const blanksOk = stems.every((stem) => typeof stem !== "string" || (stem.match(/_{3,}/g) ?? []).length === 1);
    return answers.length < 1 || answers.length > FILL_MAX_ANSWERS || !blanksOk;
  });
}

function readMcqQuestionsFromForm(currentMcqQuestions) {
  return currentMcqQuestions.map((question, questionIndex) => {
    const container = previewContent.querySelector(`[data-preview-edit-question="${questionIndex}"]`);
    const optionInputs = Array.from(container?.querySelectorAll("[data-preview-edit-option]") ?? []);
    const options = optionInputs.map((input, optionIndex) => input.value.trim() || question.options[optionIndex] || "");
    const checkedRadio = container?.querySelector(`input[name="previewEditCorrectAnswer${questionIndex}"]:checked`);
    const checkedIndex = Number.parseInt(checkedRadio?.value ?? "-1", 10);
    const safeCorrectAnswerIndex =
      Number.isInteger(checkedIndex) && checkedIndex >= 0 && checkedIndex < options.length
        ? checkedIndex
        : Math.max(0, options.findIndex((option) => option === question.correctAnswer));
    // #1077 leveranse 2: «Sett i riktig rekkefølge» → elementene slik de står, i den rekkefølgen; det er
    // fasiten. Tomme felt er ikke elementer (skjemaet viser alltid minst tre å fylle ut).
    // Leveranse 3: «Fyll inn» → feltene er de godkjente svarene; det første står i `correctAnswer`.
    const fill = container?.querySelector("[data-preview-edit-fill]")?.checked === true;
    if (fill) {
      const answers = optionInputs.map((input) => input.value.trim()).filter(Boolean);
      return {
        questionType: "fill",
        stem: container?.querySelector(`#previewEditMcqStem${questionIndex}`)?.value.trim() || question.stem,
        options: answers,
        correctAnswer: answers[0] ?? "",
        rationale: container?.querySelector(`#previewEditMcqRationale${questionIndex}`)?.value.trim() || question.rationale,
      };
    }
    const order = container?.querySelector("[data-preview-edit-order]")?.checked === true;
    if (order) {
      const items = optionInputs.map((input) => input.value.trim()).filter(Boolean);
      return {
        questionType: "order",
        stem: container?.querySelector(`#previewEditMcqStem${questionIndex}`)?.value.trim() || question.stem,
        options: items,
        correctAnswer: items[0] ?? "",
        rationale: container?.querySelector(`#previewEditMcqRationale${questionIndex}`)?.value.trim() || question.rationale,
      };
    }
    // #1077: «Flere riktige svar» avkrysset → «velg alle som stemmer», med de avkryssede som fasit.
    const multiple = container?.querySelector("[data-preview-edit-multiple]")?.checked === true;
    if (multiple) {
      const checked = Array.from(container?.querySelectorAll(`input[name="previewEditCorrectAnswer${questionIndex}"]:checked`) ?? [])
        .map((input) => Number.parseInt(input.value, 10))
        .filter((i) => Number.isInteger(i) && i >= 0 && i < options.length);
      return {
        questionType: "multiple",
        stem: container?.querySelector(`#previewEditMcqStem${questionIndex}`)?.value.trim() || question.stem,
        options,
        correctAnswers: checked.map((i) => options[i]),
        correctAnswer: options[checked[0] ?? 0] ?? "",
        rationale: container?.querySelector(`#previewEditMcqRationale${questionIndex}`)?.value.trim() || question.rationale,
      };
    }
    return {
      stem: container?.querySelector(`#previewEditMcqStem${questionIndex}`)?.value.trim() || question.stem,
      options,
      correctAnswer: options[safeCorrectAnswerIndex] ?? options[0] ?? question.correctAnswer ?? "",
      // Reverted to ||: an emptied rationale cannot be saved at all. Both the MCQ
      // localization body and the MCQ-set body require a non-empty string, so clearing it
      // produces a 400 AFTER the title and rubric may already have been written. Keeping
      // the old text is wrong but harmless; a half-written save is not. The real fix is a
      // schema that treats the rationale as genuinely optional - registered separately.
      rationale: container?.querySelector(`#previewEditMcqRationale${questionIndex}`)?.value.trim() || question.rationale,
    };
  });
}

function nonEmptyLocaleMap(value) {
  if (typeof value === "string") return value.trim() ? { [LEGACY_STRING_LOCALE]: value } : {};
  return Object.fromEntries(Object.entries(value ?? {}).filter(([, v]) => typeof v === "string" && v.trim()));
}

/** Legg det som er skrevet i Rediger inn i utkastet. Returnerer true når noe var endret. */
function captureEditFormIntoDraft({ force = false } = {}) {
  if (!isEditFormOpen() || !editFormSnapshot) return false;
  const snap = editFormSnapshot();
  if (!snap.changed && !force) return false;
  const loc = snap.editingLocale;
  const stored = bundle?.selectedConfiguration?.moduleVersion;
  const opened = snap.opened ?? {};
  // #1177 skive 4: et felt som står slik skjemaet viste det, er urørt og står som det er. Skjemaet viser et reservespråk når
  // språket mangler; den teksten skal ikke flettes inn som om den var skrevet på dette språket.
  // En tom tekst er «ingen verdi» (undefined), som mergeLocaleInto gir: en tom beskrivelse sendt videre avvises av tjeneren.
  const merge = (current, text, openedText) => (text === openedText ? (current === "" ? undefined : current) : mergeLocaleInto(current, loc, text));
  // #1177 skive 4 (#902-klassen): spørsmålene flettes inn språk for språk, som tekstfeltene. Før ble de byttet ut med tekstene i
  // redigeringsspråket, så de andre språkene forsvant ved et fanebytte.
  const storedQuestions = sessionDraft?.mcqQuestions?.length
    ? sessionDraft.mcqQuestions
    : (bundle?.selectedConfiguration?.mcqSetVersion?.questions ?? []);
  sessionDraft = buildPreviewCandidate({
    title: merge(sessionDraft?.title ?? bundle?.module?.title ?? "", snap.title, opened.title) ?? "",
    description: merge(sessionDraft?.description ?? bundle?.module?.description ?? "", snap.description, opened.description),
    taskText: merge(sessionDraft?.taskText ?? stored?.taskText ?? "", snap.taskText, opened.taskText) ?? "",
    assessorExpectedContent: merge(sessionDraft?.assessorExpectedContent ?? stored?.assessorExpectedContent ?? "", snap.assessorExpectedContent, opened.assessorExpectedContent) ?? "",
    candidateTaskConstraints: merge(sessionDraft?.candidateTaskConstraints ?? stored?.candidateTaskConstraints ?? "", snap.candidateTaskConstraints, opened.candidateTaskConstraints) ?? "",
    mcqQuestions: snap.mcqQuestions.map((question, index) => mcqQuestionFromForm(storedQuestions[index], loc, question, opened.mcqQuestions?.[index])),
  });
  sessionState = "draft-pending";
  sessionDraftFromForm = true;
  newModulePlaceholder = false;
  return true;
}

function resolveEditableMcqQuestions(locale) {
  const sourceQuestions = sessionDraft?.mcqQuestions?.length
    ? sessionDraft.mcqQuestions
    : (bundle?.selectedConfiguration?.mcqSetVersion?.questions ?? []);

  return sourceQuestions.map((question) => carryMcqAnswerKey({
    stem: localizeValueForLocale(question?.stem ?? "", locale),
    options: (question?.options ?? []).map((option) => localizeValueForLocale(option, locale)),
    correctAnswer: localizeValueForLocale(question?.correctAnswer ?? "", locale),
    rationale: localizeValueForLocale(question?.rationale ?? "", locale),
  }, question));
}

function buildDefaultSubmissionSchema() {
  return {
    fields: [
      {
        id: "response",
        label: {
          "en-GB": "Your answer",
          nb: "Ditt svar",
          nn: "Ditt svar",
        },
        type: "textarea",
        required: true,
        placeholder: {
          "en-GB": "Write your answer here",
          nb: "Skriv svaret ditt her",
          nn: "Skriv svaret ditt her",
        },
      },
    ],
  };
}

function resolveSubmissionSchemaPayload() {
  return bundle?.selectedConfiguration?.moduleVersion?.submissionSchema ?? buildDefaultSubmissionSchema();
}

function tryParseJsonTranslation(key, fallback) {
  try {
    return JSON.parse(t(key));
  } catch {
    return fallback;
  }
}

function resolveCurrentPromptPayload() {
  const prompt = bundle?.selectedConfiguration?.promptTemplateVersion;
  // QA 2026-08-19: samme vifte som i `resolveMcqTitlePayload`. Standardinstruksen hentes med `t()`
  // — altså i MENYspråket — og ble kopiert inn i alle tre. Resultatet var en lagret instruks som
  // påsto nb- og nn-oversettelser som i virkeligheten var den engelske standardteksten.
  //
  // Det er verre enn det høres ut, fordi det er selvforseglende: Innstillinger leser i
  // `contentLocale` og viser da den engelske teksten som den norske, og `mergeSettingsField` sin
  // urørt-sjekk ser en ikke-tom `nb`-verdi og regner den som ekte. Hullet kan aldri oppdages igjen.
  //
  // En ren streng er den ærlige kodingen — «ett språk, ikke oversatt ennå» — og
  // `promptTemplateBodySchema` godtar den. Merk at strengen fortsatt bærer menyspråket og leses som
  // `nb`; det er #930, som språkmerker denne klassen verdier ved kilden.
  return {
    systemPrompt: prompt?.systemPrompt ?? t("adminContent.defaults.systemPrompt"),
    userPromptTemplate: prompt?.userPromptTemplate ?? t("adminContent.defaults.userPromptTemplate"),
    examples: prompt?.examples ?? tryParseJsonTranslation("adminContent.defaults.examplesJson", []),
  };
}

function resolveMcqTitlePayload() {
  const existingTitle = bundle?.selectedConfiguration?.mcqSetVersion?.title;
  if (existingTitle) return existingTitle;
  const moduleTitle = bundle?.module?.title ?? sessionDraft?.title ?? t("shell.newModule.defaultTitle");
  // QA 2026-08-19: dette kjørte en ren streng gjennom `translateLocalizedText`, som kopierer den
  // inn i alle tre språk. Altså nøyaktig #918-løgnen — ett felt til side, på samme lagring: siden
  // #918 er modultittelen bevisst en REN STRENG, og denne tok den ærlige strengen og gjorde den om
  // til tre identiske «oversettelser» for MCQ-settets tittel.
  //
  // Verre enn på tittelen, fordi klientens `TRANSLATION_GATE_FIELDS` ikke inneholder MCQ-settets
  // tittel — så ingenting rapporterte hullet, og norske deltakere fikk den engelske.
  //
  // `mcqSetBodySchema.title` er `localizedTextMaybeUntranslatedSchema`, så en ren streng er en
  // gyldig verdi: «ett språk, ikke oversatt ennå». Send den videre som den er.
  return moduleTitle;
}

function resolveDraftForSave() {
  const taskText = sessionDraft?.taskText ?? bundle?.selectedConfiguration?.moduleVersion?.taskText ?? "";
  const assessorExpectedContent = sessionDraft?.assessorExpectedContent ?? bundle?.selectedConfiguration?.moduleVersion?.assessorExpectedContent ?? "";
  const candidateTaskConstraints = sessionDraft?.candidateTaskConstraints ?? bundle?.selectedConfiguration?.moduleVersion?.candidateTaskConstraints ?? "";
  const assessmentBlueprint = sessionDraft?.assessmentBlueprint ?? bundle?.selectedConfiguration?.moduleVersion?.assessmentBlueprint ?? undefined;
  const mcqQuestions = sessionDraft?.mcqQuestions?.length
    ? sessionDraft.mcqQuestions
    : (bundle?.selectedConfiguration?.mcqSetVersion?.questions ?? []);
  // B2 (#449 redesign v1.1.77): explicit criteria override from direct-edit flow.
  // null/undefined = "no override, let backend ensure-rubric handle it"; object = "POST
  // these criteria as a new rubric version".
  const criteria = sessionDraft?.criteria ?? null;

  return { taskText, assessorExpectedContent, candidateTaskConstraints, assessmentBlueprint, mcqQuestions, criteria };
}

function resolveCurrentDraftSnapshot(locale = (contentLocale)) {
  const fallbackTitle = bundle?.module?.title ?? sessionDraft?.title ?? t("shell.newModule.defaultTitle");
  return {
    sourceLocale: locale,
    title: localizeValueForLocale(sessionDraft?.title ?? fallbackTitle, locale) || localizeValueForLocale(fallbackTitle, "en-GB") || "",
    taskText: localizeValueForLocale(
      sessionDraft?.taskText ?? bundle?.selectedConfiguration?.moduleVersion?.taskText ?? "",
      locale,
    ),
    assessorExpectedContent: localizeValueForLocale(
      sessionDraft?.assessorExpectedContent ?? bundle?.selectedConfiguration?.moduleVersion?.assessorExpectedContent ?? "",
      locale,
    ),
    candidateTaskConstraints: localizeValueForLocale(
      sessionDraft?.candidateTaskConstraints ?? bundle?.selectedConfiguration?.moduleVersion?.candidateTaskConstraints ?? "",
      locale,
    ),
    mcqQuestions: resolveEditableMcqQuestions(locale),
  };
}

// #1177 skive 4: det som tas inn her (generert, oversatt eller fylt inn), er grunnlaget lagringen måler «endret» mot for feltene det
// fyller (`savedTextBaseline`). `baseline` når bare en del av patchen er nytt (spørsmål lagt til en bank med forfatterens egne).
function commitSessionDraftPatch(patch, { scroll = "top", baseline = patch } = {}) {
  noteGeneratedBaseline(baseline);
  sessionDraft = buildPreviewCandidate(patch);
  sessionState = "draft-pending";
  clearPreviewCandidate();
  if (scroll === "bottom") scrollPreviewToBottom();
  else scrollPreviewToTop();
}

// Det genererte legges rett inn i skjemaet (dialogen sa det på forhånd). Har forfatteren skrevet
// noe mens genereringen pågikk, tas det med i utkastet først — ingenting overskrives stille.
function commitOrProposeGenerated({ patch, slot, readyHtml, warningHtml = "", scroll = "top", onCommit, baseline = patch }) {
  if (hasOpenEditForm()) captureEditFormIntoDraft();
  commitSessionDraftPatch(patch, { scroll, baseline });
  onCommit?.();
  if (activeTab === "edit") enterPreviewEditMode({ force: true });
  logResolveSlot(slot, () => `${readyHtml()}${warningHtml}`);
  return true;
}



function createSessionDraftFromLoadedModule() {
  const moduleVersion = bundle?.selectedConfiguration?.moduleVersion ?? null;
  const mcqQuestions = bundle?.selectedConfiguration?.mcqSetVersion?.questions ?? [];
  const moduleTitle = bundle?.module?.title ?? t("shell.newModule.defaultTitle");

  if (!moduleVersion && mcqQuestions.length === 0) {
    return false;
  }

  // #555/#578: carry over the loaded module's type so a conversational revision of an
  // MCQ-only / free-text-only module saves under the right mode. Without this, assessmentMode
  // is undefined and saveDraftBundleInBackground treats it as FREETEXT_PLUS_MCQ — which wrongly
  // demands scenario/task text and blocks saving an MCQ-only revision. mcqMinPercent is carried
  // too, else the pass threshold silently resets to the default on save.
  const assessmentMode = moduleVersion?.assessmentMode;
  const loadedMcqMinPercent = moduleVersion?.assessmentPolicy?.passRules?.mcqMinPercent;

  sessionDraft = buildPreviewCandidate({
    title: moduleTitle,
    taskText: moduleVersion?.taskText ?? "",
    assessorExpectedContent: moduleVersion?.assessorExpectedContent ?? "",
    candidateTaskConstraints: moduleVersion?.candidateTaskConstraints ?? "",
    mcqQuestions,
    ...(assessmentMode ? { assessmentMode } : {}),
    ...(Number.isFinite(loadedMcqMinPercent) ? { mcqMinPercent: loadedMcqMinPercent } : {}),
  });
  previewDraft = null;
  sessionState = "draft-pending";
  renderPreview();
  return true;
}

// ---------------------------------------------------------------------------
// LLM generation — non-blocking, AbortController-guarded
// ---------------------------------------------------------------------------

// Cancel any in-flight generation and start a new one.
// Returns the progress card element so the caller can replace it on result.
function startGeneration() {
  if (generationAbort) {
    generationAbort.abort();
  }
  generationAbort = new AbortController();
  sessionState = "generating";
  return generationAbort;
}

async function generateDraftInBackground(sourceMaterial, certLevel, locale, generationMode, onAccept, blueprint = null, scenarioMode = "auto") {
  const abort = startGeneration();
  const slot = logProgress("shell.generating.draftProgress", { abortable: true });
  slot.abortBtn.addEventListener("click", () => { abort.abort(); slot.abortBtn.disabled = true; });

  // Blueprint may arrive as a JSON string (from confirmAndGenerate after author accepts it)
  // or as an object (in retry callbacks). Normalise to object form for the API body.
  let blueprintObject = null;
  if (blueprint) {
    if (typeof blueprint === "string") {
      try { blueprintObject = JSON.parse(blueprint); } catch { blueprintObject = null; }
    } else if (typeof blueprint === "object") {
      blueprintObject = blueprint;
    }
  }

  let result;
  try {
    result = await apiFetch(
      "/api/admin/content/generate/module-draft",
      getHeaders,
      {
        method: "POST",
        body: JSON.stringify({
          sourceMaterial,
          certificationLevel: certLevel,
          locale,
          generationMode,
          scenarioMode,
          // #1049: genereringen er tilstandsløs og kan ikke slå opp modulen. Klienten sender
          // forfatterens omfang med, akkurat som den allerede sender nivået.
          ...scopeForGeneration(),
          ...(blueprintObject ? { blueprint: blueprintObject } : {}),
        }),
        signal: abort.signal,
      },
    );
  } catch (err) {
    generationAbort = null;
    sessionState = selectedModuleId ? (sessionDraft ? "draft-pending" : "module-loaded") : "idle";

    if (err?.name === "AbortError" || String(err).includes("abort")) {
      logResolveSlot(slot, () => escapeHtml(t("shell.generating.draftAborted")));
      return;
    }
    const errMsg = apiErrorText(err);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.generating.draftErrorPrefix"))}${escapeHtml(errMsg)}`, [
      { labelKey: "shell.action.retry", action: () => generateDraftInBackground(sourceMaterial, certLevel, locale, generationMode, onAccept, blueprint, scenarioMode) },
    ]);
    return;
  }

  generationAbort = null;
  sessionState = "draft-pending";

  const draft = result?.draft ?? result;
  const localizedDraft = await localizeDraftAcrossLocales(draft.taskText, draft.assessorExpectedContent, locale, draft.candidateTaskConstraints);
  // #982: en delvis oversettelse er ikke «ferdig». Språk som ikke ble oversatt står nå tomme —
  // sier vi ingenting, oppdager forfatteren det først når publiseringsgaten stopper modulen, eller
  // verre: aldri, fordi hen tror alt er på plass.
  const localizeWarning = describeFailedLocales(localizedDraft.failedLocales, locale);
  // #926 §6: gjennom porten. Blueprint og hash-oppfriskningen hører til utkastet, så de skjer
  // når patchen landes (onCommit).
  commitOrProposeGenerated({
    patch: { taskText: localizedDraft.taskText, assessorExpectedContent: localizedDraft.assessorExpectedContent, candidateTaskConstraints: localizedDraft.candidateTaskConstraints },
    slot,
    readyHtml: () => `<strong>${escapeHtml(t("shell.generating.draftReady"))}</strong>
      <p style="margin:8px 0 0;font-size:13px;color:var(--color-meta)">${escapeHtml(t("shell.generating.reviewPreviewHint"))}</p>`,
    warningHtml: localizeWarning,
    onCommit: () => {
      if (blueprint) {
        sessionDraft = { ...sessionDraft, assessmentBlueprint: blueprint };
        // B3 (#450): blueprint changed → may now drift from stored rubric hash.
        refreshBlueprintHash();
      }
      onAccept?.(draft, sourceMaterial, certLevel, locale);
    },
  });
}

// #1062: banken slik den er nå — utkastets spørsmål hvis det finnes, ellers den lastede versjonens.
function currentMcqBank() {
  return sessionDraft?.mcqQuestions?.length
    ? sessionDraft.mcqQuestions
    : (bundle?.selectedConfiguration?.mcqSetVersion?.questions ?? []);
}

async function generateMcqInBackground(sourceMaterial, certLevel, locale, generationMode, questionCount, optionCount, onAccept, { append = false } = {}) {
  // Påfylling: de nye legges til banken, og modellen får bankens stammer som «ikke gjenta disse».
  const existing = append ? currentMcqBank() : [];
  const avoidStems = existing.map((q) => localizeValueForLocale(q?.stem ?? "", locale)).filter((s) => s.trim());
  const abort = startGeneration();
  const slot = logProgress("shell.generating.mcqProgress", { abortable: true });
  slot.abortBtn.addEventListener("click", () => { abort.abort(); slot.abortBtn.disabled = true; });

  // Pull blueprint from sessionDraft if present so MCQ is generated against the same contract
  // as the scenario task. Stored as JSON string — parse back to object for the API. See #372.
  let blueprintObject = null;
  // #1211: bare planen fra dette utkastet, som er laget av det samme kildematerialet. Den lagrede planen kan gjelde et annet
  // materiale enn det forfatteren gir nå, og modellen får beskjed om å følge planen strengt.
  const sessionBlueprint = sessionDraft?.assessmentBlueprint;
  if (sessionBlueprint) {
    if (typeof sessionBlueprint === "string") {
      try { blueprintObject = JSON.parse(sessionBlueprint); } catch { blueprintObject = null; }
    } else if (typeof sessionBlueprint === "object") {
      blueprintObject = sessionBlueprint;
    }
  }

  let result;
  try {
    result = await apiFetch(
      "/api/admin/content/generate/mcq",
      getHeaders,
      {
        method: "POST",
        body: JSON.stringify({ sourceMaterial, certificationLevel: certLevel, locale, generationMode, questionCount, optionCount, ...(blueprintObject ? { blueprint: blueprintObject } : {}), ...(avoidStems.length ? { avoidStems } : {}) }),
        signal: abort.signal,
      },
    );
  } catch (err) {
    generationAbort = null;
    sessionState = sessionDraft ? "draft-pending" : "module-loaded";

    if (err?.name === "AbortError" || String(err).includes("abort")) {
      logResolveSlot(slot, () => escapeHtml(t("shell.generating.mcqAborted")));
      return;
    }
    const errMsg = apiErrorText(err);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.generating.mcqErrorPrefix"))}${escapeHtml(errMsg)}`, [
      { labelKey: "shell.action.retry", action: () => generateMcqInBackground(sourceMaterial, certLevel, locale, generationMode, questionCount, optionCount, onAccept, { append }) },
    ]);
    return;
  }

  generationAbort = null;
  sessionState = "draft-pending";

  const questions = result?.questions ?? [];
  const { questions: localizedQuestions, failedLocales } = await localizeMcqAcrossLocales(questions, locale);
  // #551: surface MCQ quality warnings (incl. the length-cue check) so the author can review.
  // #1119: lista blander tekster (#551) og objekter fra distraktorsjekken — objektene ble «[object Object]».
  // Hint-kontrollen fra skillet kommer i tillegg, som tekst på forfatterens språk.
  const mcqWarnings = [
    ...(Array.isArray(result?.validation?.issues) ? result.validation.issues : []).map((w) => (typeof w === "string" ? w : w?.message ?? "")),
    ...describeCueWarnings(result?.cueWarnings, t, tf),
  ].filter(Boolean);
  const mcqWarningsHtml = mcqWarnings.length > 0
    ? `<p style="margin:8px 0 0;font-size:13px;color:var(--color-warning,#b45309)">⚠ ${mcqWarnings.map((w) => escapeHtml(w)).join("<br>")}</p>`
    : "";
  commitOrProposeGenerated({
    patch: { mcqQuestions: append ? [...existing, ...localizedQuestions] : localizedQuestions },
    // Bare de nye er generert; spørsmålene som sto i banken, kan ha ulagrede endringer som skal oversettes ved lagring.
    baseline: { mcqQuestions: localizedQuestions },
    slot,
    scroll: "bottom",
    // #982: kvalitetsadvarslene (#551) som eget `warningHtml`, ikke inne i `readyHtml` — en advarsel
    // skal aldri kunne forsvinne sammen med meldingen om at noe er klart.
    readyHtml: () => `<strong>${escapeHtml(tf("shell.generating.mcqReady", { count: questions.length }))}</strong>
      <p style="margin:8px 0 0;font-size:13px;color:var(--color-meta)">${escapeHtml(t("shell.generating.reviewPreviewHint"))}</p>`,
    // #1014: kvalitetsadvarslene fra #551 OG spraakene som ikke ble oversatt, i samme spor.
    // #1077 leveranse 2b: KI lager «sett i riktig rekkefølge» bare der kilden har en rekkefølge — og
    // sier fra når den ikke fant noen (produkteier 2026-10-25), med modellens begrunnelse.
    // Leveranse 3b: det samme for «fyll inn ordet som mangler» (produkteier 2026-10-31).
    warningHtml: `${mcqWarningsHtml}${noQuestionOfTypeHtml("order", result?.noOrderReason, questions)}${noQuestionOfTypeHtml("fill", result?.noFillReason, questions)}${describeFailedLocales(failedLocales, locale)}`,
    onCommit: () => onAccept?.(questions),
  });
}

async function reviseDraftInBackground(instruction, onAccept) {
  const abort = startGeneration();
  const slot = logProgress("shell.revision.draftProgress", { abortable: true });
  slot.abortBtn.addEventListener("click", () => { abort.abort(); slot.abortBtn.disabled = true; });

  let result;
  try {
    // ⚠️ QA 2026-08-18: dette leste `currentLocale` — MENYspråket. Etter v2.18.12 følger ikke
    // innholdsspråket menyen, så divergens er normaltilstanden etter ett klikk, og da:
    // forfatteren skriver på bokmål, bytter menyen til engelsk, ber om en revisjon i chatten.
    // Oppslaget faller tilbake til den norske teksten, men merker den `en-GB`; LLM-en svarer på
    // engelsk; oversettingen maskinoversetter tilbake til nb og nn — og forfatterens egen
    // originaltekst er byttet mot en maskinoversettelse av en engelsk revisjon.
    //
    // Alt som LESER eller SKRIVER modulinnhold skal bruke `contentLocale`. Menyspråket styrer
    // menyer.
    result = await apiFetch(
      "/api/admin/content/generate/module-draft/revise",
      getHeaders,
      {
        method: "POST",
        body: JSON.stringify({
          taskText: localizeValueForLocale(sessionDraft?.taskText ?? "", contentLocale),
          assessorExpectedContent: localizeValueForLocale(sessionDraft?.assessorExpectedContent ?? "", contentLocale),
          candidateTaskConstraints: localizeValueForLocale(sessionDraft?.candidateTaskConstraints ?? "", contentLocale),
          instruction,
          locale: contentLocale,
        }),
        signal: abort.signal,
      },
    );
  } catch (err) {
    generationAbort = null;
    sessionState = sessionDraft ? "draft-pending" : "module-loaded";

    if (err?.name === "AbortError" || String(err).includes("abort")) {
      logResolveSlot(slot, () => escapeHtml(t("shell.revision.draftAborted")));
      return;
    }
    const errMsg = apiErrorText(err);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.revision.draftErrorPrefix"))}${escapeHtml(errMsg)}`, [
      { labelKey: "shell.action.retry", action: () => reviseDraftInBackground(instruction, onAccept) },
    ]);
    return;
  }

  generationAbort = null;
  sessionState = "draft-pending";

  const draft = result?.draft ?? result;
  const localizedDraft = await localizeDraftAcrossLocales(draft.taskText, draft.assessorExpectedContent, contentLocale, draft.candidateTaskConstraints);
  // #982: samme som ved generering — språk som ikke ble oversatt står tomme, og det skal sies.
  const localizeWarning = describeFailedLocales(localizedDraft.failedLocales, contentLocale);
  // #926 §6: dette er stien saken beskriver ordrett — forfatteren har skrevet i feltene og ber om
  // en revisjon i chatten. Uten porten kom svaret rett inn over deres eget arbeid.
  commitOrProposeGenerated({
    patch: { taskText: localizedDraft.taskText, assessorExpectedContent: localizedDraft.assessorExpectedContent, candidateTaskConstraints: localizedDraft.candidateTaskConstraints },
    slot,
    readyHtml: () => `<strong>${escapeHtml(t("shell.revision.draftReady"))}</strong>`,
    warningHtml: localizeWarning,
    onCommit: () => onAccept?.(draft),
  });
}

async function reviseMcqInBackground(instruction, onAccept) {
  const abort = startGeneration();
  const slot = logProgress("shell.revision.mcqProgress", { abortable: true });
  slot.abortBtn.addEventListener("click", () => { abort.abort(); slot.abortBtn.disabled = true; });

  // #1077 leveranse 1b: typen og ALLE de riktige går med til KI-en, som beholder dem med mindre
  // forfatteren ber om annet. Svaret kommer tilbake med sin egen type (revisjonen kan endre den), og
  // oversettelsen under bærer den fra svaret — ikke fra spørsmålet slik det var.
  const currentQuestions = (sessionDraft?.mcqQuestions ?? []).map((question) => {
    const options = (question.options ?? []).map((option) => localizeValueForLocale(option, contentLocale));
    const multiple = question?.questionType === "multiple";
    return {
      ...(multiple ? { questionType: "multiple", correctAnswers: mcqCorrectPositions(question).map((i) => options[i]) } : {}),
      // Leveranse 2b: en rekkefølge går med som type; elementene står i riktig rekkefølge i `options`.
      ...(question?.questionType === "order" ? { questionType: "order" } : {}),
      // Leveranse 3: en «fyll inn» går med som type; `options` er de godkjente svarene.
      ...(question?.questionType === "fill" ? { questionType: "fill" } : {}),
      stem: localizeValueForLocale(question.stem, contentLocale),
      options,
      correctAnswer: localizeValueForLocale(question.correctAnswer, contentLocale),
      rationale: localizeValueForLocale(question.rationale, contentLocale),
    };
  });
  let result;
  try {
    result = await apiFetch(
      "/api/admin/content/generate/mcq/revise",
      getHeaders,
      {
        method: "POST",
        body: JSON.stringify({
          questions: currentQuestions,
          instruction,
          locale: contentLocale,
          questionCount: currentQuestions.length,
          optionCount: currentQuestions[0]?.options?.length ?? 4,
        }),
        signal: abort.signal,
      },
    );
  } catch (err) {
    generationAbort = null;
    sessionState = sessionDraft ? "draft-pending" : "module-loaded";

    if (err?.name === "AbortError" || String(err).includes("abort")) {
      logResolveSlot(slot, () => escapeHtml(t("shell.revision.mcqAborted")));
      return;
    }
    const errMsg = apiErrorText(err);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.revision.mcqErrorPrefix"))}${escapeHtml(errMsg)}`, [
      { labelKey: "shell.action.retry", action: () => reviseMcqInBackground(instruction, onAccept) },
    ]);
    return;
  }

  generationAbort = null;
  sessionState = "draft-pending";

  const questions = result?.questions ?? [];
  const { questions: localizedQuestions, failedLocales } = await localizeMcqAcrossLocales(questions, contentLocale);
  commitOrProposeGenerated({
    patch: { mcqQuestions: localizedQuestions },
    slot,
    scroll: "bottom",
    readyHtml: () => `<strong>${escapeHtml(tf("shell.revision.mcqReady", { count: questions.length }))}</strong>`,
    // #1014: et språk som ikke ble oversatt skal stå i kvitteringen — ellers sier flaten «klart»
    // over et sett der ett språk mangler.
    //
    // ⚠️ I `warningHtml`, ikke i `readyHtml` (#982): en advarsel skal ikke dele skjebne med
    // «klart»-meldingen.
    warningHtml: describeFailedLocales(failedLocales, contentLocale),
    onCommit: () => onAccept?.(questions),
  });
}

async function applyStructuredTitleEditInBackground(newTitle) {
  const snapshot = resolveCurrentDraftSnapshot();
  const slot = logProgress("shell.revision.titleProgress");
  slot.abortBtn.remove();

  try {
    const localizedDraft = await localizeDraftAcrossLocalesWithTitle(
      newTitle,
      snapshot.taskText,
      snapshot.assessorExpectedContent,
      snapshot.sourceLocale,
      snapshot.candidateTaskConstraints,
    );
    // En delvis oversettelse er ikke en suksess. Sier vi «ferdig» her, står forfatteren igjen med en
    // tittel som ser oversatt ut, men som er kildeteksten kopiert inn — og oppdager det først når en
    // deltaker møter feil språk.
    // ⚠️ #1016: brukte `shell.revision.titleNotTranslated`, som sier at språkene «står fortsatt med
    // kildeteksten». Koden over SLIPPER lokalen, så de står tomme. Teksten sendte forfatteren for å
    // lete etter noe som ikke er der. Det finnes nå bare én oppførsel, og derfor bare én tekst.
    const warning = localizedDraft.failedLocales?.length
      ? ` ${tf("shell.generating.draftNotTranslated", {
          locales: localizedDraft.failedLocales.join(", "),
          source: snapshot.sourceLocale,
        })}`
      : "";
    // #926 QA: denne skrev rett i utkastet. En tittelendring er noe forfatteren ba om, så det er
    // fristende å la den passere — men patchen bærer også taskText, assessorExpectedContent og
    // candidateTaskConstraints, hentet fra `resolveCurrentDraftSnapshot()`, som leser utkastet og
    // IKKE de åpne feltene. Ulagret tekst ble derfor byttet ut med den lagrede, re-lokalisert, og
    // skjemaet tegnet på nytt uten at noe spurte. Nås fra samme chat-boks som revisjonsstiene.
    commitOrProposeGenerated({
      patch: {
        title: localizedDraft.title,
        taskText: localizedDraft.taskText,
        assessorExpectedContent: localizedDraft.assessorExpectedContent,
        candidateTaskConstraints: localizedDraft.candidateTaskConstraints,
      },
      slot,
      // #982: advarselen som EGET argument, ikke inne i `readyHtml`.
      readyHtml: () => `<strong>${escapeHtml(tf("shell.revision.titleReady", { title: newTitle }))}</strong>`,
      warningHtml: warning
        ? `<p style="margin:8px 0 0;font-size:13px;color:var(--color-warning,#8a5f10)">${escapeHtml(warning)}</p>`
        : "",
    });
  } catch (err) {
    const errMsg = apiErrorText(err);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.revision.titleErrorPrefix"))}${escapeHtml(errMsg)}`, [
      { labelKey: "shell.action.retry", action: () => applyStructuredTitleEditInBackground(newTitle) },
      { labelKey: "shell.directEdit.action", action: () => startDirectEditFlow() },
    ]);
  }
}

async function refreshLocalizedDraftInBackground({ draft, mcq }) {
  const snapshot = resolveCurrentDraftSnapshot();
  const slot = logProgress("shell.revision.translateProgress");
  slot.abortBtn.remove();

  try {
    const localizedDraft = draft
      ? await localizeDraftAcrossLocalesWithTitle(
        snapshot.title,
        snapshot.taskText,
        snapshot.assessorExpectedContent,
        snapshot.sourceLocale,
        snapshot.candidateTaskConstraints,
      )
      : null;
    const localizedMcq = mcq && snapshot.mcqQuestions.length
      ? await localizeMcqAcrossLocales(snapshot.mcqQuestions, snapshot.sourceLocale)
      : null;

    const patch = {};
    if (localizedDraft) {
      patch.title = localizedDraft.title;
      patch.taskText = localizedDraft.taskText;
      patch.assessorExpectedContent = localizedDraft.assessorExpectedContent;
      patch.candidateTaskConstraints = localizedDraft.candidateTaskConstraints;
    }
    if (localizedMcq) {
      patch.mcqQuestions = localizedMcq.questions;
    }
    // #926 QA: samme hull som tittelstien. «Oversett til nynorsk» i chatten leser utkastet, ikke
    // feltene, så en oversettelse skrev håndskrevet, ulagret tekst ut av veien.
    //
    // ⚠️ #982: denne sto helt stum — den ignorerte `failedLocales` og sa «Oversettelse klar»
    // uansett. Det er RE-oversettelsesflaten, altså stedet der feilede språk er mest sannsynlige,
    // og der en forfatter minst av alt bør tro at jobben er gjort.
    commitOrProposeGenerated({
      patch,
      slot,
      scroll: localizedMcq && !localizedDraft ? "bottom" : "top",
      readyHtml: () => `<strong>${escapeHtml(t("shell.revision.translateReady"))}</strong>`,
      // #1014: MCQ-oversettelsen kan feile for et sprak uten at utkastveien gjorde det. Sto her
      // bare `localizedDraft`, rapporterte re-oversettelsesflaten halve sannheten — og det er
      // nettopp flaten der feilede sprak er mest sannsynlige.
      warningHtml: describeFailedLocales(
        [...new Set([...(localizedDraft?.failedLocales ?? []), ...(localizedMcq?.failedLocales ?? [])])],
        snapshot.sourceLocale,
      ),
    });
  } catch (err) {
    const errMsg = apiErrorText(err);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.revision.translateErrorPrefix"))}${escapeHtml(errMsg)}`, [
      { labelKey: "shell.action.retry", action: () => refreshLocalizedDraftInBackground({ draft, mcq }) },
    ]);
  }
}

async function saveDraftBundleInBackground(options = {}) {
  const { afterSave = null, textOverride = null, criteriaTranslated = false } = options;
  // #1177 skive 4 (prinsipp 5): lagringen fra Rediger sender de oversatte tekstene her, mens fanen (`sessionDraft`) har det
  // forfatteren skrev. Oversettelsene kommer inn i fanen først når lagringen lyktes (modulen lastes på nytt); en 409 eller en
  // nettverksfeil etterlater ingen oversettelse ingen har lagret. Gjelder bare for utkastet de ble regnet ut fra: er fanen endret
  // siden («Prøv igjen» etter mer skriving), lagres fanen som før, uten dem.
  const override = textOverride && textOverride.draft === sessionDraft ? textOverride : null;
  // #1046 A1: et nytt element finnes ikke på tjeneren før første Lagre. Navnet er det som kreves.
  if (!selectedModuleId && sessionDraft) {
    const created = await createModuleFromDraft();
    if (!created) return;
    // Bare navn, type og nivå så langt (fra Innstillinger): modulen finnes nå, men det er ingen
    // versjon å lagre. Last den inn, behold utkastet (typen!) og gå til Rediger for innholdet.
    const hasContent = Object.keys(nonEmptyLocaleMap(sessionDraft.taskText)).length > 0 || (sessionDraft.mcqQuestions?.length ?? 0) > 0;
    if (!hasContent) {
      // #1177 skive 4: modulen er laget med navnet på ett språk (opprettingen tar ikke et delvis kart). Det oversatte navnet blir i
      // utkastet og lagres med første versjon; ellers ville det gått tapt.
      const keep = override
        ? { ...sessionDraft, title: override.title, ...(override.description !== undefined ? { description: override.description ?? undefined } : {}) }
        : sessionDraft;
      await loadModule(selectedModuleId);
      // #1171 (QA-porten 27.11.2026): «Ulagrede endringer» etter denne lagringen er SANT, ikke en feil. Typen (fritekst/flervalg)
      // lagres på modulversjonen, ikke med navnet (`POST /modules` tar den ikke), og finnes bare i det beholdte utkastet til
      // innholdet lagres. Ikke merk utkastet som plassholder her: da sto «Alt lagret», og typen gikk tapt hvis man gikk bort.
      sessionDraft = keep;
      showDraftReadyActions({ quiet: true });
      switchToTab("edit");
      showToast(t("shell.newModule.createdGoEdit"), "success");
      return;
    }
  }
  const moduleId = selectedModuleId;
  if (!moduleId) {
    logBot(() => t("shell.save.moduleRequired"));
    return;
  }

  const resolvedDraft = resolveDraftForSave();
  const { assessmentBlueprint, criteria } = resolvedDraft;
  const { taskText, assessorExpectedContent, candidateTaskConstraints } = override ?? resolvedDraft;
  // Samme regel som resolveDraftForSave: et tomt sett i utkastet betyr det lagrede.
  const mcqQuestions = override?.mcqQuestions?.length ? override.mcqQuestions : resolvedDraft.mcqQuestions;
  // #1177 skive 4: tittelen og beskrivelsen er HELE kartet fra Rediger (`replaceText`): et språk som ikke ble oversatt, står tomt
  // i stedet for å beholde den gamle oversettelsen. Andre lagringer (et generert utkast, «Fyll inn det som mangler») slås sammen
  // med det lagrede, som før. En tom beskrivelse er en tømt beskrivelse (`null`); tjeneren avviser tomme tekster.
  const emptyToNull = (value) => (value && typeof value === "object" && Object.keys(nonEmptyLocaleMap(value)).length === 0 ? null : value);
  // The title rides along in the composed body rather than as a separate PATCH.
  const titlePatch = normalizeModuleTitlePatch(override ? override.title : sessionDraft?.title);
  const textPayload = override
    ? {
      replaceText: true,
      ...(titlePatch ? { title: titlePatch } : {}),
      ...(override.description !== undefined ? { description: override.description } : {}),
    }
    : {
      ...(titlePatch ? { title: titlePatch } : {}),
      // #896 S3b: the description travels with the save as a locale patch, so the composer
      // merges it onto the stored value instead of replacing the other languages.
      ...(sessionDraft?.description !== undefined ? { description: emptyToNull(sessionDraft.description) } : {}),
    };
  // #928: teksten kriteriene ble laget fra (forrige versjon, innholdsspråket), og om det fantes
  // kriterier. Leses FØR lagringen, fordi lagringen laster modulen på nytt.
  // ⚠️ EKSAKT språk, uten reservespråk. Med reserve ble bokmål sammenlignet med nynorsk første gang
  // en oversettelse ble lagret, og likheten ble lav selv om innholdet var det samme (QA 2.93.0).
  // En ren streng er «ett språk, ikke oversatt» — bokmål (#905). Den teller bare når innholdsspråket
  // er bokmål; ellers ble bokmål sammenlignet med oversettelsen (QA 2.93.0, runde 2).
  const exactLocaleText = (value) => {
    if (value && typeof value === "object") return typeof value[contentLocale] === "string" ? value[contentLocale] : "";
    return typeof value === "string" && contentLocale === "nb" ? value : "";
  };
  // Felt for felt: bare felt som HADDE tekst på språket, sammenlignes. Et felt som får sin første
  // tekst på et nytt språk (en oversettelse), er ikke en endring av noe kriteriene ble laget fra.
  const previousVersion = bundle?.selectedConfiguration?.moduleVersion ?? null;
  const previousFieldsForDrift = previousVersion
    ? [previousVersion.taskText, previousVersion.assessorExpectedContent, previousVersion.candidateTaskConstraints].map(exactLocaleText)
    : ["", "", ""];
  const textsForDrift = (task, expected, constraints) => {
    const next = [task, expected, constraints].map(exactLocaleText);
    const kept = previousFieldsForDrift.map((text, i) => [text, next[i]]).filter(([text]) => text.trim() !== "");
    return [kept.map(([text]) => text).join(" "), kept.map(([, text]) => text).join(" ")];
  };
  const hadCriteriaBeforeSave = Object.keys(bundle?.selectedConfiguration?.rubricVersion?.criteria ?? {}).length > 0;
  // #555: MCQ-only drafts have no taskText/rubric/prompt — they save a single MCQ_ONLY module
  // version with a pass-mark policy. assessmentMode/mcqMinPercent are flagged on sessionDraft by
  // createMcqOnlyModuleThenGenerate.
  // #896 S4 QA: fall back to the STORED mode. Reading only `sessionDraft` meant any save that
  // started without a session draft — the gap-fill flow, but also anything else that patches one
  // field on a loaded module — treated a FREETEXT_ONLY or MCQ_ONLY module as FREETEXT_PLUS_MCQ.
  // For FREETEXT_ONLY that hits the MCQ-required guard and the save silently never happens; for
  // MCQ_ONLY it would have written a version of the wrong type. The direct-edit path already
  // resolved the mode this way; the save path did not.
  const storedAssessmentMode = bundle?.selectedConfiguration?.moduleVersion?.assessmentMode;
  const effectiveAssessmentMode = sessionDraft?.assessmentMode ?? storedAssessmentMode;
  const isMcqOnly = effectiveAssessmentMode === "MCQ_ONLY";
  // #578: FREETEXT_ONLY drafts have taskText + rubric + prompt but NO MCQ set.
  const isFreetextOnly = effectiveAssessmentMode === "FREETEXT_ONLY";
  // Same fallback chain as the mode above: session draft, then the stored policy, then the
  // platform default. Skipping the stored value silently reset the pass threshold on any save
  // that did not go through the revision flow.
  const storedMcqMinPercent = bundle?.selectedConfiguration?.moduleVersion?.assessmentPolicy?.passRules?.mcqMinPercent;
  const mcqMinPercent = Number.isFinite(sessionDraft?.mcqMinPercent)
    ? sessionDraft.mcqMinPercent
    : Number.isFinite(storedMcqMinPercent)
      ? storedMcqMinPercent
      : SHELL_MCQ_ONLY_MIN_PERCENT;
  // Stage 18.09 (produkteier): «Spørsmål per forsøk» = 3 ble borte da nye spørsmål ble lagret fra
  // Rediger. Årsaken var eldre enn #1062: denne lagringen sendte `{ passRules: { mcqMinPercent } }`
  // for rene flervalgsmoduler — HELE policyen erstattet av ett felt — og ingen policy i det hele
  // tatt for de andre typene, så samlet beståttgrense, grensesone, KI-innflytelse og nå mcq.*
  // forsvant ved hver lagring fra Rediger. Policyen bæres hel fra den lagrede versjonen; Rediger
  // eier bare flervalgsgrensen for en ren flervalgsmodul (utkastets verdi, ellers lagret, ellers
  // standarden) — samme regel som Innstillinger-fanen følger.
  const resolveAssessmentPolicyPayload = () => {
    const stored = bundle?.selectedConfiguration?.moduleVersion?.assessmentPolicy ?? null;
    const policy = stored ? JSON.parse(JSON.stringify(stored)) : {};
    const passRules = { ...(policy.passRules ?? {}) };
    if (isFreetextOnly) {
      delete passRules.mcqMinPercent;
      delete policy.mcq;
    } else if (isMcqOnly || Number.isFinite(sessionDraft?.mcqMinPercent)) {
      passRules.mcqMinPercent = mcqMinPercent;
    }
    if (Object.keys(passRules).length > 0) policy.passRules = passRules; else delete policy.passRules;
    return Object.keys(policy).length > 0 ? policy : null;
  };
  const assessmentPolicyPayload = resolveAssessmentPolicyPayload();
  // Produkteier 13.09: ingenting som står i handlingsraden skal gjentas som valg i samtalen.
  // Meldingen sier hva som mangler; veien videre er knappene i hodet og feltene i skjemaet.
  // Skjemaet ble revet ved bekreftelsen; en stoppet lagring skal la forfatteren stå i det igjen.
  const backToForm = () => {
    if (activeTab !== "edit") switchToTab("edit");
    if (!isEditFormOpen()) enterPreviewEditMode({ force: true });
    showDraftReadyActions({ quiet: true });
  };
  if (!isMcqOnly && !localizeValueForLocale(taskText, contentLocale).trim()) {
    logBot(() => t("shell.save.taskRequired"));
    showToast(t("shell.save.taskRequired"), "error");
    backToForm();
    document.getElementById("previewEditTaskText")?.focus();
    return;
  }
  // #578: FREETEXT_ONLY modules have no MCQ — skip the MCQ-required guard for them.
  if (!isFreetextOnly && !mcqQuestions.length) {
    logBot(() => t("shell.save.mcqRequired"));
    showToast(t("shell.save.mcqRequired"), "error");
    backToForm();
    document.getElementById("previewEditAddQuestion")?.focus();
    return;
  }
  // #1077: samme sjekk som skjemaet gjør før oversettelsen, for lagringer som ikke kommer derfra.
  const badMultiple = isFreetextOnly ? -1 : firstBadMultipleIndex(mcqQuestions);
  if (badMultiple >= 0) {
    const message = t("shell.save.mcqMultipleNeedsCorrect").replace("{n}", String(badMultiple + 1));
    logBot(() => escapeHtml(message));
    showToast(message, "error");
    backToForm();
    return;
  }
  const badOrder = isFreetextOnly ? -1 : firstBadOrderIndex(mcqQuestions);
  if (badOrder >= 0) {
    const message = tf("shell.save.mcqOrderNeedsItems", { n: badOrder + 1, min: ORDER_MIN_ITEMS, max: ORDER_MAX_ITEMS });
    logBot(() => escapeHtml(message));
    showToast(message, "error");
    backToForm();
    return;
  }
  const badFill = isFreetextOnly ? -1 : firstBadFillIndex(mcqQuestions);
  if (badFill >= 0) {
    const message = tf("shell.save.mcqFillNeedsBlank", { n: badFill + 1, max: FILL_MAX_ANSWERS });
    logBot(() => escapeHtml(message));
    showToast(message, "error");
    backToForm();
    return;
  }

  const slot = logProgress("shell.save.progress");
  slot.abortBtn.remove();

  try {
    const promptPayload = resolveCurrentPromptPayload();

    // #555: MCQ-only save path — MCQ set plus an MCQ_ONLY version with a pass-mark policy, no
    // rubric/prompt/taskText. #906: one composed call, so the rename, the MCQ set and the
    // version share a transaction instead of committing one at a time.
    if (isMcqOnly) {
      const composed = await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/versions`, getHeaders, {
        method: "POST",
        body: JSON.stringify({
          // #1177 skive 3: det fanen lastet (409 `module_changed` når noen har lagret siden).
          ...(bundle?.module?.id === moduleId ? moduleRevisionFromBundle(bundle) : {}),
          // Tittelen og beskrivelsen (textPayload over).
          ...textPayload,
          assessmentMode: "MCQ_ONLY",
          mcqSet: { title: resolveMcqTitlePayload(), questions: mcqQuestions },
          ...(assessmentPolicyPayload ? { assessmentPolicy: assessmentPolicyPayload } : {}),
        }),
      });

      latestSavedModuleVersionId = composed?.moduleVersion?.id ?? null;
      sessionDraft = null;
      previewDraft = null;
      await loadModule(moduleId);
      logResolveSlot(slot, () => `<strong>${escapeHtml(t("shell.save.success"))}</strong>`);
      announceSaved(composed);
      announceStatus(t("shell.save.success"));
      if (afterSave) afterSave();
      return;
    }

    // Rubric: two paths.
    //   - Explicit criteria from direct edit (#449) travel INSIDE the composed save below, so
    //     they land in the same transaction as the version.
    //   - Otherwise ensure-rubric (#447) runs first. It cannot join the transaction: it may
    //     call the LLM to generate a rubric, and an HTTP round trip has no business holding a
    //     database transaction open. It is idempotent by design, so a later failure just leaves
    //     a reusable rubric behind rather than an orphan.
    let inlineRubric = null;
    let rubricBody;
    let criteriaFailedLocales = [];
    if (criteria && Object.keys(criteria).length > 0) {
      const existingScaling = bundle?.selectedConfiguration?.rubricVersion?.scalingRule ?? {};
      const scalingRule = { ...existingScaling, max_total: criteriaMaxTotal(criteria, contentLocale), practical_weight: existingScaling.practical_weight ?? 70 };
      // #1217: nye og endrede kriterier oversettes med lagringen. «Fyll inn det som mangler» har alt gjort det (`criteriaTranslated`);
      // her ville språkene den fylte, sett ut som forfatterens endring og blitt oversatt tilbake over originalen.
      const savedCriteria = bundle?.selectedConfiguration?.rubricVersion?.criteria;
      let translated = { criteria, failedLocales: [] };
      if (!criteriaTranslated) {
        formPage?.setBusy(true);
        try {
          translated = await translateChangedCriteria(criteria, savedCriteria, { editLocale: contentLocale, getHeaders });
        } finally {
          formPage?.setBusy(false);
        }
      }
      criteriaFailedLocales = translated.failedLocales;
      inlineRubric = { criteria: translated.criteria, scalingRule };
    } else {
      let blueprintObject = null;
      if (assessmentBlueprint) {
        if (typeof assessmentBlueprint === "string") {
          try { blueprintObject = JSON.parse(assessmentBlueprint); } catch { blueprintObject = null; }
        } else if (typeof assessmentBlueprint === "object") {
          blueprintObject = assessmentBlueprint;
        }
      }
      // ⚠️ translateLocalizedText returnerer et SPRÅKKART, ikke en streng. `String(kart)` gir
      // "[object Object]" — og dette endepunktet genererer rubrikken fra teksten, så den fikk
      // servert nettopp den strengen i stedet for scenarioet. Bruk lokale-oppslaget: dette
      // endepunktet tar ren tekst i ETT språk, og sender allerede `locale` ved siden av.
      const ensureRubricBody = {
        taskText: String(localizeValueForLocale(taskText, contentLocale) ?? "").trim(),
        assessorExpectedContent: String(localizeValueForLocale(assessorExpectedContent, contentLocale) ?? "").trim(),
        candidateTaskConstraints: String(localizeValueForLocale(candidateTaskConstraints, contentLocale) ?? "").trim() || undefined,
        certificationLevel: certificationLevelForGeneration(),
        locale: contentLocale,
        ...(blueprintObject ? { blueprint: blueprintObject } : {}),
      };
      rubricBody = await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/rubric-versions/ensure`, getHeaders, {
        method: "POST",
        body: JSON.stringify(ensureRubricBody),
      });
    }

    // #906: one call. Rename, rubric, prompt template, MCQ set and the version that ties them
    // together now share a transaction — either the module has a complete new version or it is
    // untouched. Five separate commits used to leave orphaned component versions behind when
    // the last one failed, and a retry made a second set.
    const composed = await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/versions`, getHeaders, {
      method: "POST",
      body: JSON.stringify({
        // #1177 skive 3: det fanen lastet (409 `module_changed` når noen har lagret siden).
        ...(bundle?.module?.id === moduleId ? moduleRevisionFromBundle(bundle) : {}),
        // Tittelen og beskrivelsen (textPayload over).
        ...textPayload,
        assessmentMode: isFreetextOnly ? "FREETEXT_ONLY" : "FREETEXT_PLUS_MCQ",
        // #905: send the value as it is. translateLocalizedText used to blow a plain string up
        // into three identical locales here - not because the API demanded it, but out of
        // habit - which stored the source language under every locale and made an untranslated
        // field indistinguishable from a translated one. The schema accepts a plain string
        // ("one language, not translated yet") and now also a partial map.
        // Blank locales stripped from ALL of them, not just the optional one. A blank locale is
        // rejected wherever it appears, and the field that happened to hit it first was only the
        // first to be noticed.
        taskText: dropBlankLocales(taskText) ?? taskText,
        assessorExpectedContent: dropBlankLocales(assessorExpectedContent) ?? assessorExpectedContent,
        candidateTaskConstraints: dropBlankLocales(candidateTaskConstraints),
        // #1124 del 2: eksempelsvaret redigeres i Innstillinger; her bare når en oversettelse ved
        // publisering har lagt det i utkastet. Utelatt beholder tjeneren det fra forrige versjon.
        ...(sessionDraft?.modelAnswer !== undefined
          ? { modelAnswer: dropBlankLocales(sessionDraft.modelAnswer) ?? sessionDraft.modelAnswer }
          : {}),
        assessmentBlueprint: assessmentBlueprint || undefined,
        // Explicit criteria ride along; a rubric from ensure-rubric is referenced by id.
        ...(inlineRubric ? { rubric: inlineRubric } : { rubricVersionId: rubricBody?.rubricVersion?.id }),
        promptTemplate: promptPayload,
        // #578: FREETEXT_ONLY has no MCQ set.
        ...(isFreetextOnly ? {} : { mcqSet: { title: resolveMcqTitlePayload(), questions: mcqQuestions } }),
        submissionSchema: resolveSubmissionSchemaPayload(),
        // Policyen bæres hel — se resolveAssessmentPolicyPayload. Før ble den ikke sendt her i det
        // hele tatt, og den nye versjonen sto uten beståttregler.
        ...(assessmentPolicyPayload ? { assessmentPolicy: assessmentPolicyPayload } : {}),
      }),
    });

    latestSavedModuleVersionId = composed?.moduleVersion?.id ?? null;
    sessionDraft = null;
    previewDraft = null;
    await loadModule(moduleId);
    logResolveSlot(slot, () => `<strong>${escapeHtml(t("shell.save.success"))}</strong>`);
    announceSaved(composed, rubricBody?.rubricWarnings);
    noteCriteriaNotTranslated(criteriaFailedLocales);
    announceStatus(t("shell.save.success"));
    // #928: kriteriene fulgte ikke med (de ble gjenbrukt), og teksten er vesentlig endret. Valgte
    // forfatteren kriterier i samme lagring, er spørsmålet besvart alt.
    if (!isMcqOnly && hadCriteriaBeforeSave && !inlineRubric
      && isSubstantialTextChange(...textsForDrift(taskText, assessorExpectedContent, candidateTaskConstraints))) {
      offerCriteriaRefresh();
    }
    if (afterSave) afterSave();
  } catch (err) {
    const errMsg = apiErrorText(err);
    const issueLines = apiIssueLines(err);
    const issuesHtml = issueLines.length
      ? `<div class="save-error-issues">${issueLines.map((line) => escapeHtml(line)).join("<br>")}</div>`
      : "";
    // #1151 skive 3c: modulen ble arkivert mens forfatteren skrev (i en annen fane, eller av en medeier). «Prøv igjen»
    // kan ikke lykkes; det som er skrevet, står i skjemaet, så det kan kopieres før sida lastes på nytt. Meldingen
    // står i en toast. `503 content_busy` (kriteriene, ledeteksten og flervalgssettet tas under innholdslåsen) får
    // fortsatt «Prøv igjen»: der hjelper det å vente.
    // #1177 skive 3: «Prøv igjen» etter `module_changed` sender det samme og får 409 igjen; meldingen sier hva som må gjøres.
    const noRetry = isArchivedRejection(err) || apiErrorCode(err) === "module_changed";
    logResolveSlot(slot, () => `${escapeHtml(t("shell.save.errorPrefix"))}${escapeHtml(errMsg)}${issuesHtml}`, noRetry ? [] : [
      { labelKey: "shell.action.retry", action: () => saveDraftBundleInBackground(options) },
    ]);
  }
}
function confirmHighImpactAction(promptKey, confirmKey, action, cancelAction = showModuleActions, vars = {}) {
  logBot(() => escapeHtml(tf(promptKey, vars)), [
    { labelKey: confirmKey, action },
    { labelKey: "shell.action.cancel", action: cancelAction },
  ]);
}

// #1046 A1: lag modulen på tjeneren fra utkastets navn. Returnerer false (og sier hvorfor) når navnet
// mangler eller opprettingen feilet. Adressen byttes til den ekte, så oppfrisking og tilbake-lenker
// virker som for et element som fantes fra før.
async function createModuleFromDraft() {
  const title = sessionDraft?.title;
  const hasTitle = typeof title === "string" ? title.trim().length > 0
    : !!title && Object.values(title).some((v) => typeof v === "string" && v.trim().length > 0);
  if (!hasTitle) {
    logBot(() => t("shell.save.titleRequired"));
    showToast(t("shell.save.titleRequired"), "error");
    return false;
  }
  const slot = logProgress("shell.newModule.creating", { quiet: true });
  slot.abortBtn.remove();
  try {
    const body = await apiFetch("/api/admin/content/modules", getHeaders, {
      method: "POST",
      body: JSON.stringify({
        title: typeof title === "string" ? titleInContentLocale(title) : title,
        ...(sessionDraft?.certificationLevel ? { certificationLevel: sessionDraft.certificationLevel } : {}),
      }),
    });
    const created = body?.module ?? body;
    const id = created?.id ?? created?.moduleId;
    if (!id) throw new Error("no module id");
    selectedModuleId = id;
    newModulePlaceholder = false;
    // #1170: bare stien byttes (`new` → id-en); `?returnTo`, `?tab` og `history.state` (merket i return-to.js) står.
    window.history.replaceState(window.history.state, "", `/admin-content/module/${encodeURIComponent(id)}/conversation${window.location.search}${window.location.hash}`);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.newModule.created"))} <strong>${escapeHtml(localizeValue(title))}</strong>`);
    return true;
  } catch (err) {
    const errMsg = apiErrorText(err);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.newModule.createError"))} ${escapeHtml(errMsg)}`);
    showToast(`${t("shell.newModule.createError")} ${errMsg}`, "error");
    return false;
  }
}

// ---------------------------------------------------------------------------
// Chat flows
// ---------------------------------------------------------------------------

function startIdle() {
  sessionState = "idle";
  bundle = null;
  selectedModuleId = null;
  sessionDraft = null;
  sessionDraftFromForm = false;
  generatedTextBaseline = null;
  newModulePlaceholder = false;
  previewDraft = null;
  latestSavedModuleVersionId = null;
  renderPreview();
  // Uten modul er lista stedet: «Ny modul» og åpning skjer der (#1046 A1). Ingen samtalevalg her.
  logBot(() => t("shell.idle.prompt"));
}


async function loadModule(moduleId, options = {}) {
  const { resumeEditing = false } = options;
  sessionState = "loading-module";
  selectedModuleId = moduleId;
  sessionDraft = null;
  sessionDraftFromForm = false;
  // #1177 skive 4: «sist lagret» er bundelen som lastes nå (savedTextBaseline).
  generatedTextBaseline = null;
  newModulePlaceholder = false;
  previewDraft = null;
  latestSavedModuleVersionId = null;
  settingsTab.resetSettingsPanelState();
  const slot = logProgress("shell.module.loading", { quiet: true });

  try {
    const exportData = await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/export`, getHeaders);
    bundle = exportData?.moduleExport ?? null;
  } catch {
    // Stage-tilbakemelding 2026-08-17: send forfatteren til modul-lista i stedet for å bygge en
    // ny, lang liste inne i samtalen. Lista har søk og filtre; dette hadde ingen av delene.
    logResolveSlot(slot, () => t("shell.module.loadError"), [
      { labelKey: opphavFraUrl() ? "shell.module.backToCourse" : "shell.module.goToLibrary", action: tilOpphavEllerLista },
      { labelKey: "shell.action.cancel", action: startIdle },
    ]);
    return;
  }

  sessionState = "module-loaded";

  // B3 (#450): recompute blueprint hash so the drift banner can be classified on first render.
  await refreshBlueprintHash();

  // `resumeEditing`: the module list and old links use it to mean "open this module ready to edit".
  // #1151 skive 3c: ikke for en arkivert modul — et utkast der står som «ulagret» uten noe sted å lagre det.
  // #1165: heller ikke for en annens modul (skrivebeskyttet).
  const resumedIntoDraft = resumeEditing && !moduleIsLocked() && createSessionDraftFromLoadedModule();
  renderPreview();
  // QA round 6: reloading on `?tab=settings` selected the tab, drew the panel before the module
  // had arrived — "load a module to see the settings" — and then never drew it again. The author
  // had to switch tabs and back. Only the preview was re-rendered here.
  settingsTab.renderSettingsPanel();
  // Rediger is the default tab, so a module opened from its URL lands here — and it has to land in
  // an editable state, not a read-only one behind a button.
  if (activeTab === "edit") enterPreviewEditMode();

  // Capture data for retranslatable closure
  const capturedTitle = localizeValue(bundle?.module?.title) || moduleId;
  const capturedIsLive = !!bundle?.module?.activeVersionId;
  const capturedIsArchived = !!bundle?.module?.archivedAt;
  const capturedVersionNo = moduleVersionNumber(bundle?.selectedConfiguration?.moduleVersion) ?? bundle?.selectedConfiguration?.moduleVersion?.versionNo ?? "?";
  logResolveSlot(slot, () => {
    const statusNote = capturedIsArchived
      ? t("shell.module.archivedStatus")
      : capturedIsLive
        ? tf("shell.module.liveStatus", { versionNo: capturedVersionNo })
        : t("shell.module.noPublishedVersion");
    return `<strong>${escapeHtml(capturedTitle)}</strong> ${escapeHtml(t("shell.module.loaded"))}<br><span style="color:var(--color-meta);font-size:13px">${escapeHtml(statusNote)}</span>`;
  });
  if (resumedIntoDraft) {
    logBot(() => t("shell.module.resumeEditingReady"));
    showDraftReadyActions();
    return;
  }
  showModuleActions();
}
function describeStructuredEditIntent(intent) {
  if (intent.kind === "title") {
    return tf("shell.revision.intent.title", { title: intent.title });
  }
  if (intent.kind === "translate") {
    return t("shell.revision.intent.translate");
  }
  if (intent.kind === "revision" && intent.draft && intent.mcq) {
    return t("shell.revision.intent.draftAndMcq");
  }
  if (intent.kind === "revision" && intent.draft) {
    return t("shell.revision.intent.draft");
  }
  if (intent.kind === "revision" && intent.mcq) {
    return t("shell.revision.intent.mcq");
  }
  return "";
}

// #357: instrumentering. Hver intent-klassifisering sendes til serveren så ekte ordbruk kan samles.
// Best-effort — feil i loggingen skal aldri påvirke forfatterens flyt.
function logIntentClassificationToServer(rawInput, intent, ctx) {
  apiFetch(
    "/api/admin/content/intent-log",
    getHeaders,
    {
      method: "POST",
      body: JSON.stringify({
        rawInput,
        intentKind: intent?.kind ?? null,
        targets: { draft: !!intent?.draft, mcq: !!intent?.mcq },
        locale: currentLocale,
        moduleId: selectedModuleId ?? null,
        hasDraft: ctx.hasDraft,
        hasMcq: ctx.hasMcq,
      }),
    },
  ).catch(() => { /* intentional — instrumentation must never block user flow */ });
}

async function runUnifiedRevision(instruction) {
  const classifyCtx = {
    hasDraft: !!(sessionDraft?.taskText || sessionDraft?.assessorExpectedContent),
    hasMcq: (sessionDraft?.mcqQuestions?.length ?? 0) > 0,
    hasSelectedModule: !!(selectedModuleId || sessionDraft?.title || bundle?.module?.title),
  };
  const intent = classifyShellEditInstruction(instruction, classifyCtx);
  logIntentClassificationToServer(instruction, intent, classifyCtx);

  if (intent.kind === "unsupported") {
    logBot(
      () => `${escapeHtml(t("shell.revision.unsupported"))}<br><span style="font-size:13px;color:var(--color-meta)">${escapeHtml(t("shell.revision.unsupportedHint"))}</span>`,
      [
        { labelKey: "shell.directEdit.action", action: () => startDirectEditFlow() },
      ],
    );
    return;
  }

  if (intent.kind === "clarify") {
    logBot(() => escapeHtml(t("shell.revision.clarify")), [
      { labelKey: "shell.revision.tryAgain", action: () => openReviseDialog() },
      { labelKey: "shell.directEdit.action", action: () => startDirectEditFlow() },
    ]);
    return;
  }

  const summary = describeStructuredEditIntent(intent);
  if (summary) {
    logBot(() => escapeHtml(summary));
  }

  if (intent.kind === "title") {
    await applyStructuredTitleEditInBackground(intent.title);
    showDraftReadyActions();
    return;
  }

  if (intent.kind === "translate") {
    await refreshLocalizedDraftInBackground({ draft: intent.draft, mcq: intent.mcq });
    showDraftReadyActions();
    return;
  }

  if (intent.kind !== "revision") {
    logBot(() => t("shell.revision.unavailable"));
    return;
  }

  if (intent.draft) {
    await reviseDraftInBackground(intent.instruction);
  }
  if (intent.mcq) {
    await reviseMcqInBackground(intent.instruction);
  }
  showDraftReadyActions();
}


function startDirectEditFlow() {
  enterPreviewEditMode();
}

// B2 (#449 redesign): builds inline criteria-editor HTML for use inside preview-edit-mode.
// criteria is an array of { id, label, description, maxScore, candidateVisible }. Renders
// as .vk-* cards (same classes the chat-bubble editor used; styles now sized for the wider
// preview pane). Total weight + add/regenerate buttons at the bottom.


/**
 * #896 S3c: the criteria editor's event behaviour, extracted so it can be mounted anywhere.
 *
 * It was ~110 lines inlined in `enterPreviewEditMode`, closing over five local variables. The
 * caller now supplies the container and a state accessor pair; everything else — slider echo,
 * aria upkeep, add/remove/regenerate — is identical, because a second copy of this behaviour is
 * exactly what the epic is trying to get rid of.
 */
// #1049: nivåets standard for svarlengde, vist som plassholder når forfatteren ikke har satt noe.
//
// ⚠️ En kopi av LEVEL_SCOPE på serveren, og det er en bevisst en: klienten trenger tallet for å vise
// hva som gjelder når feltet står tomt, og den kan ikke importere serverens TypeScript.
// `test/unit/level-budget-copies-guard.test.ts` holder den i takt med kilden.
const LEVEL_SCOPE_DEFAULTS = {
  basic: { minWords: 100, maxWords: 200 },
  intermediate: { minWords: 250, maxWords: 450 },
  advanced: { minWords: 400, maxWords: 700 },
};

const CERTIFICATION_LEVELS = ["basic", "intermediate", "advanced"];

/**
 * The certification level as a single plain value.
 *
 * The level is a FIXED SCALE — easy, medium, hard — and one module has one of them. It is not
 * prose, and it is not translated per module: the three labels are translated once, in
 * `shell.certLevel.*`, and the stored value is the key.
 *
 * I got that wrong. QA round 2 reported that an UNTOUCHED level was being overwritten, and the
 * actual cause was a locale mix-up in the comparison. I fixed that, but also made the save merge
 * the field per locale — which produced values like `{"en-GB":"advanced","nb":"basic"}`, i.e. "the
 * module is advanced in English and basic in Norwegian". That is not a translation, it is
 * contradictory data, and it broke the `generate/*` endpoints, which validate an enum. This
 * function reads whatever shape is already stored and gives back one value.
 */
function certificationLevelValue(raw) {
  if (typeof raw === "string") return raw.trim();
  if (!raw || typeof raw !== "object") return "";
  const values = Object.values(raw).map((v) => String(v ?? "").trim()).filter(Boolean);
  // A legacy locale object can disagree with itself; a canonical level wins over free text.
  return values.find((v) => CERTIFICATION_LEVELS.includes(v)) ?? values[0] ?? "";
}

/**
 * The level as the GENERATION endpoints want it: one of the three enum values, never a container.
 *
 * Five call sites used to send `bundle.module.certificationLevel` raw, so a locale object — or the
 * free text older modules were invited to type — gave a 400 and no criteria at all. Anything
 * outside the scale falls back to `intermediate`: the generators use it to pitch difficulty, so a
 * wrong-but-valid level degrades the output while an invalid one fails the whole call.
 */
/**
 * #1049: forfatterens omfang, hvis modulen har et. Utelates helt når hen ikke har satt noe — da
 * bruker serveren nivåets standard, og det er ETT sted den regnes ut.
 */
function scopeForGeneration() {
  const mod = bundle?.module ?? {};
  const min = typeof mod.scopeMinWords === "number" ? mod.scopeMinWords : null;
  const max = typeof mod.scopeMaxWords === "number" ? mod.scopeMaxWords : null;
  return min === null && max === null ? {} : { scope: { minWords: min, maxWords: max } };
}

function certificationLevelForGeneration() {
  // The level chosen in Innstillinger wins over the stored one while the panel is open. QA round 7:
  // picking `advanced` and then regenerating asked the service for `basic`, and the same save then
  // filed the module as `advanced` — the criteria and the level described different difficulties.
  const selected = document.getElementById("settingsCertLevel")?.value?.trim();
  if (selected && CERTIFICATION_LEVELS.includes(selected)) return selected;
  const value = certificationLevelValue(bundle?.module?.certificationLevel);
  return CERTIFICATION_LEVELS.includes(value) ? value : "intermediate";
}


/**
 * @param force rebuild even when the open form holds unsaved text. Only for the callers that MEAN
 *   to replace it — a language switch shows the other language, Avbryt re-reads the stored values.
 *
 * Rebuilding re-reads every field from the bundle, so doing it over a form the author is typing
 * into silently deletes their work. While the form only existed after "Rediger direkte" that could
 * not happen; now that it is open the whole time Rediger is, any async completion that reaches
 * here would do it. The guard belongs in one place rather than in each caller — I already got one
 * caller's check wrong (it asked "is it dirty" where it meant "does it exist").
 */
// #1062: over dette antallet står spørsmålene i Rediger sammenfoldet (stammen som overskrift).
const MCQ_FOLD_THRESHOLD = 5;
function mcqSummaryText(stem) {
  const text = String(stem ?? "").replace(/\s+/g, " ").trim();
  if (!text) return t("shell.directEdit.newQuestion");
  return text.length > 90 ? `${text.slice(0, 88).trimEnd()}…` : text;
}

function enterPreviewEditMode({ force = false } = {}) {
  if (!force && hasOpenEditForm()) return;
  const editingLocale = contentLocale;
  const currentTitle = localizeValueForLocale(sessionDraft?.title ?? bundle?.module?.title ?? "", editingLocale) || "";
  const currentTaskText = localizeValueForLocale(
    sessionDraft?.taskText ?? bundle?.selectedConfiguration?.moduleVersion?.taskText ?? "",
    editingLocale,
  );
  const currentGuidanceText = localizeValueForLocale(
    sessionDraft?.assessorExpectedContent ?? bundle?.selectedConfiguration?.moduleVersion?.assessorExpectedContent ?? "",
    editingLocale,
  );
  const currentCandidateTaskConstraints = localizeValueForLocale(
    sessionDraft?.candidateTaskConstraints ?? bundle?.selectedConfiguration?.moduleVersion?.candidateTaskConstraints ?? "",
    editingLocale,
  );
  const currentMcqQuestions = resolveEditableMcqQuestions(editingLocale);
  // #665: the module type must survive direct-edit. For a loaded MCQ-only/free-text-only module
  // sessionDraft is null, so read assessmentMode (and the MCQ pass threshold) from the loaded
  // module version. Without this the rebuilt draft loses its mode → save/publish wrongly demands
  // scenario text, and the editor shows free-text fields that an MCQ-only module never has.
  const editAssessmentMode = sessionDraft?.assessmentMode ?? bundle?.selectedConfiguration?.moduleVersion?.assessmentMode;
  const editIsMcqOnly = editAssessmentMode === "MCQ_ONLY";
  const editMcqMinPercent = Number.isFinite(sessionDraft?.mcqMinPercent)
    ? sessionDraft.mcqMinPercent
    : bundle?.selectedConfiguration?.moduleVersion?.assessmentPolicy?.passRules?.mcqMinPercent;
  // #896 S2 baseline, #896 S3c: what the criteria were when the form opened, so Lagre can tell
  // "nothing changed" from an edit. The form no longer EDITS them — the baseline exists only so
  // criteria that arrive from the conversation mid-session are recognised as a change worth
  // saving.
  const existingCriteriaRecord = sessionDraft?.criteria ?? null;

  // Lock locale bar and signal edit mode visually
  const previewPaneEl = document.querySelector(".preview-pane");
  if (previewPaneEl) previewPaneEl.classList.add("preview-pane--editing");

  // Build edit-mode HTML using same visual classes as preview
  const escapedTitle = escapeHtml(currentTitle);
  // The description is participant-visible in the module list, so it is content and belongs in
  // Rediger — not in Innstillinger with the setup (#896 S3b).
  const currentDescription = localizeValueForLocale(
    sessionDraft?.description ?? bundle?.module?.description ?? "",
    editingLocale,
  ) || "";
  const escapedDescription = escapeHtml(currentDescription);
  const labelDescription = escapeHtml(t("adminContent.module.description"));
  const escapedTask = escapeHtml(currentTaskText);
  const escapedGuidance = escapeHtml(currentGuidanceText);
  const escapedCandidateConstraints = escapeHtml(currentCandidateTaskConstraints);
  const labelTask = escapeHtml(t("adminContent.moduleVersion.taskText"));
  const labelCandidateConstraints = escapeHtml(t("adminContent.moduleVersion.candidateTaskConstraints"));
  const labelGuidance = escapeHtml(t("adminContent.moduleVersion.assessorExpectedContent"));
  const mcqSectionLabel = escapeHtml(t("shell.preview.mcqSection"));
  const optionsLabel = escapeHtml(t("adminContent.dialog.mcq.options"));
  const correctAnswerLabel = escapeHtml(t("shell.preview.correctAnswer"));
  const rationaleLabel = escapeHtml(t("adminContent.dialog.mcq.rationale"));
  const mcqHelp = escapeHtml(t("adminContent.help.mcqQuestions"));
  // Produkteier 13.09: spørsmål kan legges til og fjernes her, ikke bare genereres i samtalen.
  // Seksjonen vises alltid når typen har flervalg — også tom, med «Legg til spørsmål».
  const hasMcqPart = editAssessmentMode !== "FREETEXT_ONLY";
  const mcqHtml = hasMcqPart
    ? `
      <div class="preview-section-label">${mcqSectionLabel}</div>
      <div class="preview-edit-mcq-list">
        ${currentMcqQuestions.map((question, questionIndex) => {
          const questionLabel = escapeHtml(tf("shell.preview.questionNumber", { number: questionIndex + 1 }));
          const options = Array.isArray(question.options) ? question.options : [];
          // #1077: «velg alle som stemmer» har flere riktige — avkrysning i stedet for ett valg.
          const multiple = question.questionType === "multiple";
          // Leveranse 2: «sett i rekkefølge» har ingen valg av fasit — elementene står nummerert, i
          // riktig rekkefølge. Alltid minst tre felt å fylle ut.
          const order = question.questionType === "order";
          // Leveranse 3: «fyll inn» — feltene er de godkjente svarene for lukka i spørsmålet. Minst ett.
          const fill = question.questionType === "fill";
          const correctPositions = new Set(multiple ? mcqCorrectPositions(question) : [Math.max(0, options.findIndex((option) => option === question.correctAnswer))]);
          const orderItems = order ? [...options, ...Array(Math.max(0, ORDER_MIN_ITEMS - options.length)).fill("")] : [];
          const fillAnswers = fill ? (options.length > 0 ? options : [""]) : [];
          const fillHtml = fillAnswers
            .map((answer, answerIndex) => `
                <label class="preview-edit-mcq-option">
                  <input
                    type="text"
                    id="previewEditMcqOption${questionIndex}_${answerIndex}"
                    class="preview-edit-input"
                    data-preview-edit-option
                    value="${escapeHtml(answer)}"
                    aria-label="${escapeHtml(`${questionLabel} ${tf("adminContent.dialog.mcq.fillAnswer", { n: answerIndex + 1 })}`)}"
                  />
                </label>`.trim())
            .join("");
          const orderHtml = orderItems
            .map((item, itemIndex) => `
                <label class="preview-edit-mcq-option">
                  <span class="preview-edit-order-number" aria-hidden="true">${itemIndex + 1}.</span>
                  <input
                    type="text"
                    id="previewEditMcqOption${questionIndex}_${itemIndex}"
                    class="preview-edit-input"
                    data-preview-edit-option
                    value="${escapeHtml(item)}"
                    aria-label="${escapeHtml(`${questionLabel} ${tf("adminContent.dialog.mcq.orderItem", { n: itemIndex + 1 })}`)}"
                  />
                </label>`.trim())
            .join("");
          const optionsHtml = fill ? fillHtml : order ? orderHtml : options
            .map((option, optionIndex) => {
              const optionLetter = String.fromCharCode(65 + optionIndex);
              return `
                <label class="preview-edit-mcq-option">
                  <input
                    type="${multiple ? "checkbox" : "radio"}"
                    name="previewEditCorrectAnswer${questionIndex}"
                    value="${optionIndex}"
                    data-preview-edit-correct
                    ${correctPositions.has(optionIndex) ? "checked" : ""}
                    aria-label="${escapeHtml(`${questionLabel} ${correctAnswerLabel} ${optionLetter}`)}"
                  />
                  <input
                    type="text"
                    id="previewEditMcqOption${questionIndex}_${optionIndex}"
                    class="preview-edit-input"
                    data-preview-edit-option
                    value="${escapeHtml(option)}"
                    aria-label="${escapeHtml(`${questionLabel} ${optionsLabel} ${optionLetter}`)}"
                  />
                </label>
              `.trim();
            })
            .join("");

          // #1062: en bank kan bli lang. Over MCQ_FOLD_THRESHOLD spørsmål står hvert spørsmål
          // sammenfoldet med stammen som overskrift; nye (tomme) står åpne. Feltene er i DOM-en
          // uansett, så lagringen leser dem som før.
          const folded = currentMcqQuestions.length > MCQ_FOLD_THRESHOLD && String(question.stem ?? "").trim() !== "";
          return `
            <details class="preview-edit-mcq-item" data-preview-edit-question="${questionIndex}"${folded ? "" : " open"}>
              <summary class="preview-edit-mcq-summary">
                <span class="preview-mcq-question-header">${questionLabel}</span>
                <span class="preview-edit-mcq-summary-stem" data-mcq-summary="${questionIndex}">${escapeHtml(mcqSummaryText(question.stem))}</span>
              </summary>
              <div class="preview-mcq-question-header" style="display:flex;justify-content:flex-end;align-items:center;gap:8px">
                <button type="button" class="row-action-btn destructive" data-remove-question="${questionIndex}">${escapeHtml(t("shell.directEdit.removeQuestion"))}</button>
              </div>
              <textarea
                id="previewEditMcqStem${questionIndex}"
                class="preview-edit-textarea preview-edit-textarea--compact"
                aria-label="${questionLabel}"
              >${escapeHtml(question.stem)}</textarea>
              <div class="preview-section-label">${optionsLabel}</div>
              <label class="preview-edit-mcq-multiple">
                <input type="checkbox" data-preview-edit-multiple="${questionIndex}" ${multiple ? "checked" : ""} />
                ${escapeHtml(t("adminContent.dialog.mcq.multiple"))}
              </label>
              <label class="preview-edit-mcq-multiple">
                <input type="checkbox" data-preview-edit-order="${questionIndex}" ${order ? "checked" : ""} />
                ${escapeHtml(t("adminContent.dialog.mcq.order"))}
              </label>
              <label class="preview-edit-mcq-multiple">
                <input type="checkbox" data-preview-edit-fill="${questionIndex}" ${fill ? "checked" : ""} />
                ${escapeHtml(t("adminContent.dialog.mcq.fill"))}
              </label>
              <div class="preview-edit-mcq-options">
                ${optionsHtml}
              </div>
              ${fill
                ? `<div class="preview-mcq-meta">
                    <span class="preview-edit-mcq-help">${escapeHtml(t("adminContent.help.mcqFill"))}</span>
                    ${fillAnswers.length < FILL_MAX_ANSWERS ? `<button type="button" class="row-action-btn" style="width:auto" data-add-fill-answer="${questionIndex}">${escapeHtml(t("adminContent.dialog.mcq.addFillAnswer"))}</button>` : ""}
                  </div>`
                : order
                ? `<div class="preview-mcq-meta">
                    <span class="preview-edit-mcq-help">${escapeHtml(t("adminContent.help.mcqOrder"))}</span>
                    ${orderItems.length < ORDER_MAX_ITEMS ? `<button type="button" class="row-action-btn" style="width:auto" data-add-order-item="${questionIndex}">${escapeHtml(t("adminContent.dialog.mcq.addOrderItem"))}</button>` : ""}
                  </div>`
                : `<div class="preview-mcq-meta">
                    <span class="preview-mcq-meta-label">${correctAnswerLabel}</span>
                    <span class="preview-edit-mcq-help">${mcqHelp}</span>
                  </div>`}
              <div class="preview-section-label">${rationaleLabel}</div>
              <textarea
                id="previewEditMcqRationale${questionIndex}"
                class="preview-edit-textarea preview-edit-textarea--secondary preview-edit-textarea--compact"
                aria-label="${escapeHtml(`${questionLabel} ${rationaleLabel}`)}"
              >${escapeHtml(question.rationale)}</textarea>
            </details>
          `.trim();
        }).join("")}
      </div>
      <div class="preview-edit-mcq-add">
        <button type="button" id="previewEditAddQuestion" class="row-action-btn">${escapeHtml(t("shell.directEdit.addQuestion"))}</button>
      </div>
    `
    : "";

  // When criteria-generation is in flight AND the editor has no criteria yet, show
  // a "Genererer…" placeholder instead of an empty editor. When generation completes,
  // criteriaReadyCallback fires and the placeholder is replaced with real editor cards.
  // #896 S3c: NO criteria editor here any more.
  //
  // The spec says the criteria move to Innstillinger *from Rediger* — and the reason is in the
  // spec too: "kriterieeditoren er en hel underredigerer som fyller mye plass, og endres sjelden
  // etter at den er satt. Den vanlige oppgaven — juster scenarioteksten og lagre — skal ikke
  // betale for den hver gang."
  //
  // An earlier pass mounted the editor in Innstillinger but left this one standing, which made
  // the criteria editable in two surfaces — the duplication the whole epic exists to remove
  // (reported from stage 2026-08-16: "vurderingskriteria ligger nå 4 steder").
  //
  // Criteria generated asynchronously from the conversation still land in `sessionDraft.criteria`
  // and are saved by either surface; only the EDITING lives in one place.
  const criteriaSectionHtml = "";

  // #665: free-text fields (task / candidate constraints / assessor guidance) only apply to
  // FREETEXT_PLUS_MCQ and FREETEXT_ONLY. For MCQ-only they are omitted entirely so the author
  // cannot edit fields the module does not have.
  const freetextFieldsHtml = editIsMcqOnly ? "" : `
    <div class="preview-section-label">${labelTask}</div>
    <textarea id="previewEditTaskText" class="preview-edit-textarea"
      aria-label="${labelTask}">${escapedTask}</textarea>
    <details id="privacyNotice" class="privacy-notice" role="note">
      <summary>⚠ ${escapeHtml(t("adminContent.privacy.warning.short"))}</summary>
      <p><strong>${escapeHtml(t("adminContent.privacy.warning.title"))}</strong> — ${escapeHtml(t("adminContent.privacy.warning.body"))}</p>
    </details>
    <div class="preview-section-label">${labelCandidateConstraints}</div>
    <textarea id="previewEditCandidateTaskConstraints" class="preview-edit-textarea preview-edit-textarea--secondary"
      aria-label="${labelCandidateConstraints}">${escapedCandidateConstraints}</textarea>
    <div class="preview-section-label">${labelGuidance}</div>
    <textarea id="previewEditGuidanceText" class="preview-edit-textarea preview-edit-textarea--secondary"
      aria-label="${labelGuidance}">${escapedGuidance}</textarea>`;

  // Fanebytte uten å lagre: det som står i feltene nå, mot det skjemaet ble åpnet med.
  const readEditFormFields = () => {
    const val = (id) => document.getElementById(id)?.value.trim();
    return {
      title: val("previewEditTitle") ?? currentTitle,
      description: val("previewEditDescription") ?? currentDescription,
      taskText: editIsMcqOnly ? "" : (val("previewEditTaskText") ?? currentTaskText),
      assessorExpectedContent: editIsMcqOnly ? "" : (val("previewEditGuidanceText") ?? currentGuidanceText),
      candidateTaskConstraints: editIsMcqOnly ? "" : (val("previewEditCandidateTaskConstraints") ?? currentCandidateTaskConstraints),
      mcqQuestions: readMcqQuestionsFromForm(currentMcqQuestions),
    };
  };
  // Prod 2.154.0: «endret» måles mot det SKJEMAET ga tilbake rett etter at det ble tegnet, ikke mot
  // verdiene det ble tegnet med. Leseren trimmer, et <textarea> gjør CRLF om til LF, og spørsmål av
  // typene «flere riktige», «sett i rekkefølge» og «fyll inn» leses tilbake med nøklene i en annen
  // rekkefølge — så et urørt skjema var «endret», fanebyttet laget et utkast ingen hadde skrevet,
  // og Innstillinger kunne ikke lagres (Lagre i hodet klikket en knapp som ikke var tegnet).
  let editFormBaseline = null;
  // #1177 skive 4: det samme, som verdier: et felt eller spørsmål som står slik, er urørt (captureEditFormIntoDraft og Lagre).
  let editFormOpened = null;
  editFormSnapshot = () => {
    const fields = readEditFormFields();
    const changed = editFormBaseline === null || JSON.stringify(fields) !== editFormBaseline;
    return { changed, editingLocale, opened: editFormOpened ?? {}, ...fields };
  };
  // #1177 skive 4: kartene skjemaet ble tegnet fra (ett språk vises). Lagringen legger feltene inn i dem.
  const openedBase = {
    title: sessionDraft?.title ?? bundle?.module?.title ?? "",
    description: sessionDraft?.description ?? bundle?.module?.description ?? "",
    taskText: sessionDraft?.taskText ?? bundle?.selectedConfiguration?.moduleVersion?.taskText ?? "",
    assessorExpectedContent: sessionDraft?.assessorExpectedContent ?? bundle?.selectedConfiguration?.moduleVersion?.assessorExpectedContent ?? "",
    candidateTaskConstraints: sessionDraft?.candidateTaskConstraints ?? bundle?.selectedConfiguration?.moduleVersion?.candidateTaskConstraints ?? "",
    mcqQuestions: sessionDraft?.mcqQuestions?.length ? sessionDraft.mcqQuestions : (bundle?.selectedConfiguration?.mcqSetVersion?.questions ?? []),
  };

  // Produkteier 13.09: navnet er et vanlig felt med etikett («Navn (påkrevd)»), ikke en understreket
  // tittel som ser ut som en overskrift. Tittelen på sida står i hodet.
  previewContent.innerHTML = `
    <div class="preview-section-label">${escapeHtml(t("shell.directEdit.nameLabel"))} <span class="required-note">${escapeHtml(t("shell.directEdit.required"))}</span></div>
    <input id="previewEditTitle" class="preview-edit-input" value="${escapedTitle}"
      aria-label="${escapeHtml(t("shell.directEdit.nameLabel"))}" placeholder="${escapeHtml(t("shell.directEdit.titlePlaceholder"))}" />
    <div class="preview-section-label">${labelDescription}</div>
    <textarea id="previewEditDescription" class="preview-edit-textarea preview-edit-textarea--compact"
      aria-label="${labelDescription}">${escapedDescription}</textarea>
    ${freetextFieldsHtml}
    ${mcqHtml}
    ${criteriaSectionHtml}
    <div class="preview-edit-actions">
      <button id="previewEditCancel" class="btn-secondary">${escapeHtml(t("shell.action.cancel"))}</button>
      <button id="previewEditConfirm" class="btn-primary">${escapeHtml(t("shell.directEdit.submit"))}</button>
    </div>
  `.trim();

  scrollPreviewToTop();
  // `hasOpenEditForm` compares against these, and the form is now open the whole time Rediger is,
  // so an unstamped field would read as changed from the first render.
  stampEditFormValues();
  editFormBaseline = JSON.stringify(readEditFormFields());
  editFormOpened = JSON.parse(editFormBaseline);
  // Legg til / fjern spørsmål: det som står i feltene tas med i utkastet, lista endres, skjemaet
  // tegnes på nytt fra utkastet. Ingenting går tapt, og tellingen stemmer.
  const rebuildWithQuestions = (mutate) => {
    captureEditFormIntoDraft({ force: true });
    const list = [...(sessionDraft?.mcqQuestions ?? [])];
    mutate(list);
    sessionDraft = { ...sessionDraft, mcqQuestions: list };
    newModulePlaceholder = false;
    enterPreviewEditMode({ force: true });
    refreshModuleHeaderState();
  };
  previewContent.querySelector("#previewEditAddQuestion")?.addEventListener("click", () => {
    rebuildWithQuestions((list) => list.push({ stem: "", options: ["", "", "", ""], correctAnswer: "", rationale: "" }));
  });
  // #1077 leveranse 2: «Sett i riktig rekkefølge» skifter hvordan spørsmålet skrives (nummererte
  // elementer i stedet for valg av fasit), så skjemaet tegnes på nytt med det som er skrevet. Den og
  // «Flere riktige svar» utelukker hverandre.
  for (const toggle of previewContent.querySelectorAll("[data-preview-edit-order]")) {
    toggle.addEventListener("change", () => {
      const index = Number(toggle.dataset.previewEditOrder);
      // Skjemaet tegnes på nytt med den nye typen; da står «Flere riktige svar» av seg selv uten kryss.
      rebuildWithQuestions((list) => {
        const question = list[index];
        if (!question) return;
        if (toggle.checked) {
          list[index] = { ...question, questionType: "order", correctAnswers: undefined };
        } else {
          const options = (question.options ?? []).length >= 2 ? question.options : [...(question.options ?? []), "", ""].slice(0, 4);
          list[index] = { stem: question.stem, options, correctAnswer: options[0] ?? "", rationale: question.rationale };
        }
      });
    });
  }
  // #1077 leveranse 3: «Fyll inn» skifter hvordan spørsmålet skrives (godkjente svar i stedet for
  // alternativer med fasit), så skjemaet tegnes på nytt — som for «Sett i riktig rekkefølge». De tre
  // typene utelukker hverandre: skjemaet tegnes fra typen, så de andre boksene står uten kryss.
  for (const toggle of previewContent.querySelectorAll("[data-preview-edit-fill]")) {
    toggle.addEventListener("change", () => {
      const index = Number(toggle.dataset.previewEditFill);
      rebuildWithQuestions((list) => {
        const question = list[index];
        if (!question) return;
        if (toggle.checked) {
          // Det som er skrevet, blir de første godkjente svarene — tomme felt er ikke svar.
          const answers = (question.options ?? []).filter((option) => String(localizeValueForLocale(option, contentLocale) ?? "").trim());
          list[index] = { stem: question.stem, questionType: "fill", options: answers.slice(0, FILL_MAX_ANSWERS), correctAnswer: answers[0] ?? "", rationale: question.rationale };
        } else {
          const options = (question.options ?? []).length >= 2 ? question.options : [...(question.options ?? []), "", ""].slice(0, 4);
          list[index] = { stem: question.stem, options, correctAnswer: options[0] ?? "", rationale: question.rationale };
        }
      });
    });
  }
  for (const btn of previewContent.querySelectorAll("[data-add-fill-answer]")) {
    btn.addEventListener("click", () => {
      const index = Number(btn.dataset.addFillAnswer);
      rebuildWithQuestions((list) => {
        const question = list[index];
        if (!question) return;
        const answers = (question.options ?? []).length > 0 ? [...question.options] : [""];
        if (answers.length < FILL_MAX_ANSWERS) answers.push("");
        list[index] = { ...question, options: answers };
      });
      previewContent.querySelector(`#previewEditMcqOption${index}_${(sessionDraft?.mcqQuestions?.[index]?.options?.length ?? 1) - 1}`)?.focus();
    });
  }
  for (const btn of previewContent.querySelectorAll("[data-add-order-item]")) {
    btn.addEventListener("click", () => {
      const index = Number(btn.dataset.addOrderItem);
      rebuildWithQuestions((list) => {
        const question = list[index];
        if (!question) return;
        const items = [...(question.options ?? [])];
        // Minst tre felt vises alltid; et nytt felt kommer etter dem.
        while (items.length < ORDER_MIN_ITEMS) items.push("");
        if (items.length < ORDER_MAX_ITEMS) items.push("");
        list[index] = { ...question, options: items };
      });
      previewContent.querySelector(`#previewEditMcqOption${index}_${(sessionDraft?.mcqQuestions?.[index]?.options?.length ?? 1) - 1}`)?.focus();
    });
  }
  // #1077: «Flere riktige svar» bytter valget av fasit mellom ett (radio) og flere (avkrysning) — på
  // stedet, så det som er skrevet i spørsmålet står. Fra flere til ett beholdes det første avkryssede.
  for (const toggle of previewContent.querySelectorAll("[data-preview-edit-multiple]")) {
    toggle.addEventListener("change", () => {
      // Leveranse 2: fra «sett i rekkefølge» til «flere riktige» tegnes skjemaet på nytt med valg av fasit.
      const orderToggle = toggle.closest("[data-preview-edit-question]")?.querySelector("[data-preview-edit-order]");
      const fillToggle = toggle.closest("[data-preview-edit-question]")?.querySelector("[data-preview-edit-fill]");
      if (toggle.checked && (orderToggle?.checked || fillToggle?.checked)) {
        const index = Number(toggle.dataset.previewEditMultiple);
        rebuildWithQuestions((list) => {
          const question = list[index];
          if (!question) return;
          const options = (question.options ?? []).length >= 2 ? question.options : [...(question.options ?? []), "", ""].slice(0, 4);
          list[index] = { stem: question.stem, questionType: "multiple", options, correctAnswers: [], correctAnswer: "", rationale: question.rationale };
        });
        return;
      }
      const container = toggle.closest("[data-preview-edit-question]");
      const inputs = Array.from(container?.querySelectorAll("[data-preview-edit-correct]") ?? []);
      const firstChecked = inputs.find((input) => input.checked) ?? inputs[0];
      for (const input of inputs) input.type = toggle.checked ? "checkbox" : "radio";
      // Fra avkrysning til radio settes valget ETTER typebyttet: en avkrysset boks som blir radio, er
      // en avkrysset radio, og den fjerner avkrysningen fra den forrige i gruppa. Satt underveis i
      // løkka sto ingen avkrysset til slutt.
      if (!toggle.checked && firstChecked) firstChecked.checked = true;
    });
  }
  for (const btn of previewContent.querySelectorAll("[data-remove-question]")) {
    btn.addEventListener("click", () => {
      const index = Number(btn.dataset.removeQuestion);
      rebuildWithQuestions((list) => list.splice(index, 1));
    });
  }
  // #1062: den sammenfoldede overskriften er stammen — følg feltet mens man skriver.
  for (const summary of previewContent.querySelectorAll("[data-mcq-summary]")) {
    const stemField = document.getElementById(`previewEditMcqStem${summary.dataset.mcqSummary}`);
    stemField?.addEventListener("input", () => { summary.textContent = mcqSummaryText(stemField.value); });
  }
  // No auto-focus any more. Moving the caret into the title made sense when opening the form was
  // a deliberate action; now the form opens on every tab switch, every save and every language
  // change, and grabbing focus each time takes it away from wherever the author actually is.

  // #896 S3c: criteria generated asynchronously from the conversation used to repaint an editor
  // that lived here. That editor is gone, so they are parked on the session draft instead — kept,
  // saveable, and visible the moment the author opens Innstillinger.
  //
  // #926 (§6 krav 2): fanen merkes nå. Kriteriene lander fortsatt stille på utkastet — det er
  // riktig, de har ingen editor her — men Innstillinger får en prikk så forfatteren vet at de
  // finnes, i stedet for å oppdage det ved et tilfeldig fanebytte.
  criteriaReadyCallback = (record) => {
    if (!record || Object.keys(record).length === 0) return;
    sessionDraft = { ...(sessionDraft ?? {}), criteria: record };
    markTabAttention("settings");
  };

  function exitEditMode() {
    if (previewPaneEl) previewPaneEl.classList.remove("preview-pane--editing");
    // Clear the criteriaReadyCallback so async generation that completes after
    // exit doesn't try to write into a torn-down DOM.
    criteriaReadyCallback = null;
    renderPreview();
  }

  document.getElementById("previewEditCancel").addEventListener("click", () => {
    exitEditMode();
    // On Rediger the form IS the tab, so leaving it would strand the author in a read-only view of
    // a tab called "Rediger". Re-opening re-reads the stored values, which is what "forkast" means
    // here: the typed text is dropped and the fields show what is saved.
    if (activeTab === "edit" && (bundle || sessionDraft)) {
      enterPreviewEditMode({ force: true });
      return;
    }
    if (sessionDraft) showDraftReadyActions(); else showModuleActions();
  });

  document.getElementById("previewEditConfirm").addEventListener("click", () => {
    const newTitle = document.getElementById("previewEditTitle").value.trim() || currentTitle;
    // #1046 A1: et nytt element kan ikke lages uten navn — si det FØR noe rives ned, så feltet står.
    if (!selectedModuleId && !newTitle) {
      showToast(t("shell.save.titleRequired"), "error");
      document.getElementById("previewEditTitle")?.focus();
      return;
    }
    // #665: free-text inputs are absent for MCQ-only — guard the reads and keep the fields empty.
    const newTaskText = editIsMcqOnly ? "" : (document.getElementById("previewEditTaskText")?.value.trim() || currentTaskText);
    const newGuidanceText = editIsMcqOnly ? "" : (document.getElementById("previewEditGuidanceText")?.value.trim() || currentGuidanceText);
    // ?? not ||: "Rammer for kandidaten" is optional, so an emptied field must stay empty.
    // With || an author who deleted it got the old text silently restored - and if that was
    // the only edit, the save reported "nothing changed".
    const newCandidateTaskConstraints = editIsMcqOnly
      ? ""
      : (document.getElementById("previewEditCandidateTaskConstraints")?.value.trim() ?? currentCandidateTaskConstraints);
    // B2 (#449 redesign): capture criteria-editor state into a normalized record before
    // exitEditMode tears down the DOM. transform to storage shape (id-keyed) with weight
    // derived from maxScore. Empty/blank labels are dropped (matching the validation in
    // the save flow). Returns null when criteria section wasn't rendered (no rubric).
    // #896 S3c: Rediger no longer edits criteria, so there is nothing to capture here. Whatever
    // is on the session draft — from the conversation, or from Innstillinger — carries through
    // untouched. `null` would mean "no override" and send the save to ensure-rubric, which would
    // discard criteria the author had just generated.
    const newCriteriaRecord = sessionDraft?.criteria ?? null;
    const newMcqQuestions = readMcqQuestionsFromForm(currentMcqQuestions);
    // Et spørsmål lagt til for hånd må være helt: tjeneren avviser tomme tekster etter at annet
    // kan være skrevet. Si det før noe sendes, og la skjemaet stå.
    const incomplete = newMcqQuestions.find((q) => !q.stem?.trim() || !q.rationale?.trim() || (q.options ?? []).some((o) => !o?.trim()));
    if (incomplete) {
      showToast(t("shell.directEdit.mcqIncomplete"), "error");
      previewContent.querySelector(`[data-preview-edit-question="${newMcqQuestions.indexOf(incomplete)}"] textarea`)?.focus();
      return;
    }
    // #1077: før oversettelsen — ellers venter forfatteren på KI-en for et spørsmål tjeneren avviser.
    const badMultiple = firstBadMultipleIndex(newMcqQuestions);
    if (badMultiple >= 0) {
      showToast(t("shell.save.mcqMultipleNeedsCorrect").replace("{n}", String(badMultiple + 1)), "error");
      previewContent.querySelector(`input[name="previewEditCorrectAnswer${badMultiple}"]`)?.focus();
      return;
    }
    const badOrder = firstBadOrderIndex(newMcqQuestions);
    if (badOrder >= 0) {
      showToast(tf("shell.save.mcqOrderNeedsItems", { n: badOrder + 1, min: ORDER_MIN_ITEMS, max: ORDER_MAX_ITEMS }), "error");
      previewContent.querySelector(`#previewEditMcqOption${badOrder}_0`)?.focus();
      return;
    }
    const badFill = firstBadFillIndex(newMcqQuestions);
    if (badFill >= 0) {
      showToast(tf("shell.save.mcqFillNeedsBlank", { n: badFill + 1, max: FILL_MAX_ANSWERS }), "error");
      previewContent.querySelector(`#previewEditMcqStem${badFill}`)?.focus();
      return;
    }

    // #896 S2: one commitment. "Bekreft" used to stop here and hand the author a separate
    // "Lagre utkast" step, which meant the translation round was paid on every confirm even
    // when nothing was ever saved. Now Lagre translates AND writes the version.
    //
    // Order is load-bearing: translate first (abortable, nothing written), then persist
    // (not abortable). Abort therefore means nothing was written - and because the form is
    // left standing until the translation resolves, the author keeps every typed value.
    const criteriaUnchanged = JSON.stringify(newCriteriaRecord) === JSON.stringify(existingCriteriaRecord);
    const newDescription = document.getElementById("previewEditDescription")?.value.trim() ?? currentDescription;
    const nothingChanged =
      newDescription === currentDescription
      && newTitle === currentTitle
      && newTaskText === currentTaskText
      && newGuidanceText === currentGuidanceText
      && newCandidateTaskConstraints === currentCandidateTaskConstraints
      && JSON.stringify(newMcqQuestions) === JSON.stringify(currentMcqQuestions)
      && criteriaUnchanged;
    // Et utkast som kom fra skjemaet via et fanebytte er ulagret selv om feltene nå er like det.
    if (nothingChanged && !sessionDraftFromForm) {
      // No edit means no LLM round and no new version - saving an identical copy would
      // spend a translation and leave a version nobody asked for.
      exitEditMode();
      logBot(() => escapeHtml(t("shell.directEdit.noChanges")));
      // Same rule as Avbryt: on Rediger the form IS the tab, so it has to come back rather than
      // leave the author looking at a read-only version of the tab they are editing in.
      if (activeTab === "edit" && (bundle || sessionDraft)) {
        enterPreviewEditMode({ force: true });
        return;
      }
      if (sessionDraft) showDraftReadyActions(); else showModuleActions();
      return;
    }

    const editActions = previewContent.querySelector(".preview-edit-actions");
    const setFormBusy = (busy) => {
      for (const button of editActions?.querySelectorAll("button") ?? []) button.disabled = busy;
      // The locale picker rebuilds the chat AND the edit form (retranslateChat), which would
      // leave the in-flight save writing the OLD values over a freshly rebuilt form. One save
      // owns the session until it resolves or is aborted.
      if (uiLocaleSelect) uiLocaleSelect.disabled = busy;
      formPage?.setBusy(busy);
    };
    setFormBusy(true);

    const abort = startGeneration();
    const slot = logProgress(() => t("shell.directEdit.translatingAndSaving"), { abortable: true });
    // The AbortController is not wired through to the localize requests, so the in-flight call
    // cannot be stopped - it is ORPHANED instead. Because nothing is written until the
    // translation resolves, and `commit` refuses to run once aborted, the stray response lands
    // nowhere. Hang the restore off the SIGNAL, not the button, so a programmatic abort (a tab
    // switch discarding the form, a locale change) unwinds exactly the same way.
    abort.signal.addEventListener("abort", () => {
      slot.abortBtn.disabled = true;
      generationAbort = null;
      setFormBusy(false);
      logResolveSlot(slot, () => escapeHtml(t("shell.directEdit.saveAborted")));
    }, { once: true });
    slot.abortBtn.addEventListener("click", () => abort.abort());

    // #1177 skive 4 (prinsipp 3): lagringen oversetter bare det som er endret siden sist lagret, fra språket som ble endret
    // (`changedFieldTranslations`, som seksjonene og kursene). Først det forfatteren har nå, felt for felt som hele språkkart:
    // kartet skjemaet ble tegnet fra, med skjemaets tekst på redigeringsspråket. Et urørt felt står som det er; skjemaet viser et
    // reservespråk når språket mangler, og den teksten er ikke skrevet på dette språket (formValueIntoLocaleMap).
    const opened = editFormOpened ?? {};
    const current = {
      title: formValueIntoLocaleMap(openedBase.title, editingLocale, newTitle, opened.title),
      description: formValueIntoLocaleMap(openedBase.description, editingLocale, newDescription, opened.description, { optional: true }),
      taskText: formValueIntoLocaleMap(openedBase.taskText, editingLocale, newTaskText, opened.taskText),
      assessorExpectedContent: formValueIntoLocaleMap(openedBase.assessorExpectedContent, editingLocale, newGuidanceText, opened.assessorExpectedContent),
      candidateTaskConstraints: formValueIntoLocaleMap(openedBase.candidateTaskConstraints, editingLocale, newCandidateTaskConstraints, opened.candidateTaskConstraints, { optional: true }),
    };
    const descriptionTouched = newDescription !== opened.description;
    // Tømt beskrivelse: borte på alle språk (`description: null`), som før.
    const descriptionCleared = Object.keys(current.description).length === 0 && Object.keys(asLocaleMap(openedBase.description)).length > 0;
    // Spørsmålene språk for språk (#902-klassen): et urørt spørsmål står som det er lagret i utkastet.
    const currentQuestions = newMcqQuestions.map((question, index) => mcqQuestionFromForm(openedBase.mcqQuestions[index], editingLocale, question, opened.mcqQuestions?.[index]));
    const baseline = savedTextBaseline();
    const plan = changedFieldTranslations(
      Object.fromEntries(MODULE_TEXT_FIELDS.map((field) => [field, { current: current[field], saved: baseline[field] }])),
      { editLocale: editingLocale, locales: supportedLocales },
    );

    const commit = ({ values, mcqQuestions: savedQuestions, failedLocales }) => {
      // The author has the discard dialog open and has not answered yet. Do not commit - the
      // values may be about to be discarded - but do not abort either: aborting would throw
      // away a translation that already succeeded, so "Bli vaerende" would leave them with
      // nothing saved. Hold it until the dialog is answered.
      generationAbort = null;
      // Release the locale controls before the form is torn down. Only the abort path used to
      // do this, so a SUCCESSFUL save left the UI language selector disabled for the rest of
      // the session - with no failing test and no error to explain it.
      setFormBusy(false);
      // The form goes away only now, once there is something to save.
      exitEditMode();
      // #1177 skive 4 (prinsipp 5): fanen får det forfatteren skrev, UTEN oversettelsene. De sendes med lagringen
      // (`textOverride`) og kommer inn i fanen når den lyktes (modulen lastes på nytt). Avvises lagringen (409 `module_changed`,
      // nettverket), står fanen som forfatteren hadde den, og neste lagring oversetter det samme igjen.
      // Brødtekstfeltene og spørsmålene tar et delvis språkkart (#930), og tittelen og beskrivelsen sendes som hele kart
      // (`replaceText`), så et språk som ikke ble oversatt, står tomt der det lagres (#892, #905).
      const draft = buildPreviewCandidate({
        title: Object.keys(current.title).length > 0 ? current.title : "",
        ...(descriptionTouched ? { description: current.description } : {}),
        taskText: current.taskText,
        assessorExpectedContent: current.assessorExpectedContent,
        candidateTaskConstraints: current.candidateTaskConstraints,
        mcqQuestions: currentQuestions,
        // Only send criteria when they were actually edited: rewriting an untouched rubric on
        // every save collapses its localized labels to one language (#902). OMIT the key -
        // passing null would overwrite criteria the draft is already carrying (generated or
        // edited) and the save would fall back to the old persisted rubric.
        ...(editIsMcqOnly ? { criteria: null } : (criteriaUnchanged ? {} : { criteria: newCriteriaRecord })),
        // #665: keep the module type (and MCQ threshold) on the draft so save/publish uses the
        // right mode instead of falling back to FREETEXT_PLUS_MCQ and demanding scenario text.
        ...(editAssessmentMode ? { assessmentMode: editAssessmentMode } : {}),
        ...(Number.isFinite(editMcqMinPercent) ? { mcqMinPercent: editMcqMinPercent } : {}),
      });
      sessionDraft = draft;
      // Utkastet er skjemaets, uten oversettelser: avvises lagringen, går neste Lagre veien om oversettingen igjen (saveFromHeader).
      sessionDraftFromForm = true;
      sessionState = "draft-pending";
      newModulePlaceholder = false;
      clearPreviewCandidate();
      // A locale that failed to translate stays UNTRANSLATED rather than being filled with a
      // copy of the source text (#892). The hole is named here and blocks publishing in S4.
      // #1016: samme tekst som alle andre veier — lokalen slippes, altså står språket tomt.
      const warning = failedLocales?.length
        ? ` ${tf("shell.generating.draftNotTranslated", {
            locales: failedLocales.join(", "),
            source: editingLocale,
          })}`
        : "";
      logResolveSlot(slot, () => `<strong>${escapeHtml(t("shell.directEdit.saving"))}</strong>${escapeHtml(warning)}`);
      saveDraftBundleInBackground({
        textOverride: {
          draft,
          title: values.title,
          description: descriptionCleared ? null : (Object.keys(values.description).length > 0 ? values.description : undefined),
          taskText: values.taskText,
          assessorExpectedContent: values.assessorExpectedContent,
          candidateTaskConstraints: values.candidateTaskConstraints,
          mcqQuestions: savedQuestions,
        },
      });
    };

    // Ingen endret tekst gir ingen KI-kall: planen er tom, og ingen spørsmål er endret.
    Promise.all([
      Object.keys(plan).length > 0 ? translateModuleTextForSave(plan, current) : Promise.resolve({ values: current, failedLocales: [] }),
      translateChangedMcqForSave(currentQuestions, editingLocale),
    ])
      .then(([text, mcq]) => {
        if (abort.signal.aborted) return;
        // #1014: MCQ-veien kan feile for ETT språk uten at tekstveien gjorde det. Språkene fra begge slås sammen, ellers
        // rapporterer flaten bare halve sannheten.
        commit({ values: text.values, mcqQuestions: mcq.questions, failedLocales: [...new Set([...text.failedLocales, ...mcq.failedLocales])] });
      })
      .catch(() => {
        // Already handled by the abort listener above - the form is back and the slot is
        // resolved. Nothing was written, so there is nothing to undo here.
        if (abort.signal.aborted) return;
        // Oversettingen feilet helt. Det endrede sendes på språkene forfatteren endret (et ett-nøkkels kart, ikke en ren
        // streng: den leses som bokmål), målene står tomme og meldes; det uendrede sendes som det er lagret.
        const values = Object.fromEntries(Object.entries(current).map(([field, map]) => [field, { ...map }]));
        const failed = new Set();
        for (const [field, { targetLocales }] of Object.entries(plan)) {
          for (const locale of targetLocales) {
            delete values[field][locale];
            failed.add(locale);
          }
        }
        const questions = currentQuestions.slice();
        for (const { index, sourceLocale } of changedMcqQuestions(currentQuestions, baseline.mcqQuestions, { editLocale: editingLocale, locales: supportedLocales })) {
          const copy = JSON.parse(JSON.stringify(currentQuestions[index]));
          for (const locale of supportedLocales) {
            if (locale === sourceLocale) continue;
            dropMcqQuestionLocale(copy, locale);
            failed.add(locale);
          }
          questions[index] = copy;
        }
        commit({ values, mcqQuestions: questions, failedLocales: [...failed] });
      });
  });

  // «Rediger feltene til venstre …» loggen på hver åpning av skjemaet — og skjemaet åpnes ved hvert
  // fanebytte. Ruta er dessuten skjult. Linja er borte.
}

// #1046 (13.09): handlingsraden i hodet, med samme regel som listene og de andre skjemasidene —
// maks fire i raden, resten under «Mer» (rowActionsHtml). Knappene er HTML, så handlingene slås
// opp via indeks ved klikk (én lytter, satt én gang).
let workspaceActionChoices = [];

// Produkteier 13.09: Lagre og Avbryt står FØRST i raden, som på de andre skjemasidene (form-page.js).
// Én Lagre for hele modulen: den lagrer det som er ulagret der du står — feltene i Rediger, feltene
// i Innstillinger, eller et generert utkast som ikke er lagret som versjon ennå. Knappene i selve
// skjemaet (previewEditConfirm/settingsSave) er skjult og klikkes herfra, så lagreflyten er den samme.
// #1046 A1: et nytt, tomt element har et plassholder-utkast som ikke teller som «ulagret» før noe
// er skrevet. Flagget slås av når skjemaet bekreftes, assistenten fyller utkastet, eller modulen lages.
let newModulePlaceholder = false;
// #1189: Publiser og Avpubliser bruker det som er lagret og laster modulen på nytt. Ulagrede endringer forsvant uten et ord
// (kurset lagrer først, seksjon og klasse spør). Spør, som importen gjør. Alle slags ulagret teller: også et utkast, som er der
// Rediger legger endringene når forfatteren går til Forhåndsvisning (QA 2026-11-23).
function confirmDiscardUnsavedEdits(key) {
  if (!moduleDirtyKind()) return true;
  return window.confirm(t(key));
}

function moduleDirtyKind() {
  if (activeTab === "settings" && settingsTab.hasUnsavedSettingsEdits()) return "settings";
  if (hasOpenEditForm()) return "form";
  if (settingsTab.hasUnsavedSettingsEdits()) return "settings";
  if (sessionDraft && !newModulePlaceholder) return "draft";
  return null;
}

// «Alt lagret / Ulagrede endringer», Lagre og Avbryt i hodet leser moduleDirtyKind() via form-page.js
// (`isDirty`). Mens noe genereres står knappene og språkpillene stille.
function refreshModuleHeaderState() {
  formPage?.setBusy(generationAbort !== null);
}

// B2: navnet er tittelen på sida. Følger feltet mens man skriver; ellers det som er lastet/utkastet.
function moduleHeaderTitle() {
  // Bare når skjemaet er det man ser: det kan stå tegnet i den skjulte Rediger-fanen mens navnet
  // skrives under Innstillinger (ny modul).
  const field = activeTab === "edit" ? document.getElementById("previewEditTitle") : null;
  if (field) return field.value.trim();
  return localizeValue(sessionDraft?.title ?? previewDraft?.title ?? bundle?.module?.title) || "";
}

// Versjonsfaktaene som merker i hodet — «Publisert v2» (live nå) og «Utkast v4» (det du
// redigerer, når det ikke er den som er live). Produkteier 13.09.
function moduleStatusBadgesHtml() {
  if (!bundle && !sessionDraft) return "";
  const chains = bundle ? deriveModuleStatusChains(bundle) : null;
  const loaded = bundle?.selectedConfiguration?.moduleVersion ?? null;
  const loadedIsLive = !!loaded?.id && loaded.id === bundle?.module?.activeVersionId;
  // #934 skive 5b: «Publisert v2.1». Serveren uten nummer gir det merket viste før, «v5».
  const liveVersion = (bundle?.versions?.moduleVersions ?? []).find((version) => version.id === bundle?.module?.activeVersionId);
  const liveNo = moduleVersionNumber(liveVersion) ?? chains?.liveChain?.[0]?.versionNo ?? null;
  const parts = [];
  if (bundle?.module?.archivedAt) parts.push(lifecycleBadge({ lifecycle: "archived" }, t));
  // #1171: «Publisert» og versjonen som egen brikke, likt kurs og seksjon (før «Publisert v2.1» i ett merke).
  else if (liveNo != null) parts.push(lifecycleStatusBadge("published", t) + versionChipHtml(`v${liveNo}`, { className: "module-version-chip", title: t("library.versionChipTitle") }));
  // Et utkast som aldri er publisert, har ikke noe nummer. Rekkefølgen av lagringer ved siden av «v2.1» ville sett ut som en høyere versjon.
  const editingNo = moduleVersionNumber(loaded);
  // #1171: «Utkast», samme ord som overalt ellers (før «Arbeidsutkast»).
  if (sessionDraft && !loaded) parts.push(lifecycleStatusBadge("draft", t));
  // En tidligere publisert versjon som ikke er den publiserte nå (avpublisert, eller en eldre åpnet): «Utkast» og versjonen som
  // brikke, som ellers (QA-porten 27.11.2026; før «Utkast v2.1» i ett merke).
  else if (editingNo != null && !loadedIsLive) parts.push(lifecycleStatusBadge("draft", t) + versionChipHtml(`v${editingNo}`, { className: "module-version-chip", title: t("library.versionChipTitle") }));
  // Produkteier 13.11.2026: ved siden av «Publisert v1.2» sa «Utkast» for lite — forfatteren så ikke at skjemaet viste en
  // nyere, upublisert lagring. Samme ord og samme brikke som kurs og seksjoner bruker: «Nyere utkast». Uten en live versjon
  // er det fortsatt bare «Utkast».
  else if (loaded && !loadedIsLive) parts.push(liveNo != null
    ? `<span class="status-chip">${escapeHtml(t("adminContent.lifecycle.newerDraft"))}</span>`
    : lifecycleBadge({ lifecycle: "draft" }, t));
  else if (liveNo == null && bundle) parts.push(lifecycleBadge({ lifecycle: "draft" }, t));
  return parts.join(" ") + moduleArchivedNoticeHtml() + moduleDraftLineHtml(loaded, loadedIsLive, liveNo);
}

/**
 * #1163: stripen under merket, som på kurset og seksjonen: «Utkast lagret … Deltakerne ser versjon X til utkastet er publisert.»
 * Bare når det lastede utkastet er nyere enn en publisert versjon. Kursets tekst uten navn (`lineNoName`): ingen
 * versjonstabell vet hvem som lagret.
 */
function moduleDraftLineHtml(loaded, loadedIsLive, liveNo) {
  if (!bundle || moduleIsArchived() || !loaded || loadedIsLive || liveNo == null) return "";
  const time = loaded.createdAt ? formatModuleDraftTime(loaded.createdAt) : "";
  return `<p class="course-draft-line" data-module-draft-line>${escapeHtml(tf("courses.draft.lineNoName", { time, version: liveNo }))}</p>`;
}

// ---------------------------------------------------------------------------
// #1151 skive 3c: en arkivert modul er urørlig. Tjeneren avviser alt som skriver (`module_archived`, doc/design/
// CONTENT_LIFECYCLE.md G5); sida tilbyr det derfor ikke. Samme mønster som det arkiverte kurset (#1150 skive 2b,
// `courseIsArchived` i admin-content-courses.js): linja under merket, ingen Lagre/Avbryt, feltene i en `<fieldset
// disabled>` i alle fanene, og i handlingsraden bare det som er lov — «Eksporter», «Gjenopprett» og «Slett».
// Eierpanelet står utenfor sperren (det lagrer for seg).
// ---------------------------------------------------------------------------

/** Er den lastede modulen arkivert? Leses hver gang (hodet, handlingsraden, «ulagret»), aldri lagret for seg. */
function moduleIsArchived() {
  return Boolean(bundle?.module?.archivedAt);
}

/**
 * #1165 (produkteier 14.11.2026, «Produsenter bør kunne se hverandres innhold»): en annens modul åpnes skrivebeskyttet. Tjeneren
 * sier `canManage` (eier eller administrator) i `/export`; skriverutene avviser den som ikke kan. Sida bruker den samme sperren
 * som for en arkivert modul (#1151), med sin egen linje. Uten feltet (eldre tjener) regnes modulen som redigerbar, som lista.
 */
function moduleCanManage() {
  return bundle?.canManage !== false;
}

/** Feltene og Lagre er sperret: modulen er arkivert, eller den som ser den, kan ikke endre den. */
function moduleIsLocked() {
  return moduleIsArchived() || (Boolean(bundle) && !moduleCanManage());
}

function moduleArchivedNoticeHtml() {
  if (moduleIsArchived()) {
    return `<p class="archived-notice" role="status" data-module-archived-notice>${escapeHtml(t("shell.module.archivedNotice"))}</p>`;
  }
  if (bundle && !moduleCanManage()) {
    return `<p class="archived-notice" role="status" data-module-readonly-notice>${escapeHtml(t("adminContent.readOnlyNotice"))}</p>`;
  }
  return "";
}

/**
 * Sperren ligger RUNDT innholdet i Rediger/Forhåndsvisning og Innstillinger (`data-module-archived-lock` i
 * admin-content.html), ikke i det som tegnes: skjemaet, spørsmålene og kriteriene tegnes på nytt fra mange steder, og alt
 * som havner inni en sperret `<fieldset>`, er sperret uten at noen av dem må huske det.
 */
function applyModuleArchivedLock() {
  const on = moduleIsLocked();
  // Rediger og Forhåndsvisning deler boksen. I Forhåndsvisning skal forfatteren prøve øvelsene («Sjekk deg selv») slik en
  // deltaker gjør — det skriver ingenting (QA-porten #1151). `renderPreview` kalles ved hvert bytte inn og ut av Forhåndsvisning.
  for (const lock of document.querySelectorAll("[data-module-archived-lock]")) {
    lock.disabled = on && !(activeTab === "preview" && lock.hasAttribute("data-lock-shared-with-preview"));
  }
}

/** Handlingsraden for en arkivert modul: lese og ta med seg, gjenopprette, slette. Ikke «Dupliser» (produkteier 13.11). */
function archivedModuleActions() {
  // #1165: den som ikke kan endre modulen, kan bare ta den med seg. Gjenopprett og Slett er eiernes.
  // #1169 skive 4: en annens modul som ikke er arkivert, kan også dupliseres herfra, som i lista; kopien er hens egen.
  if (!moduleCanManage()) {
    return [
      moduleIsArchived() ? null : { key: "duplicate", labelKey: "ui.action.duplicate", action: () => duplicateModuleFromHeader() },
      { key: "export", labelKey: "shell.module.exportPackage", action: () => exportModulePackageInBackground() },
    ].filter(Boolean);
  }
  return [
    { key: "export", labelKey: "shell.module.exportPackage", action: () => exportModulePackageInBackground() },
    { key: "restore", labelKey: "ui.action.restore", action: () => restoreArchivedModule() },
    { key: "delete", labelKey: "ui.action.delete", destructive: true, action: () => deleteArchivedModule() },
  ];
}

// Én livssyklushandling om gangen: et dobbeltklikk skal ikke sende to kall.
let moduleLifecycleBusy = false;

function moduleLifecycleErrorToast(err) {
  const { headline, detail } = describeApiError(err, t);
  showToast(headline, "error", detail);
}

/** «Gjenopprett»: modulen lastes på nytt, og sida blir redigerbar igjen (sperren og handlingene følger `archivedAt`). */
/**
 * #1169 skive 4: «Dupliser» fra hodet. Kopien lages av det som er lagret (samme kopi som fra lista, content-duplicate.js), og
 * åpnes etterpå. Ulagrede endringer tas ikke med; spør først, som Publiser gjør (#1189).
 */
async function duplicateModuleFromHeader() {
  const moduleId = selectedModuleId;
  if (!moduleId || moduleLifecycleBusy) return;
  if (!confirmDiscardUnsavedEdits("shell.module.duplicateConfirmDiscardEdits")) return;
  moduleLifecycleBusy = true;
  try {
    // Kopien lages av versjonen sida viser (et nyere lagret utkast), ikke den publiserte — som eksporten (QA-porten 2.190.0).
    const moduleVersionId = bundle?.selectedConfiguration?.moduleVersion?.id ?? null;
    const copyId = await duplicateModuleCopy({ moduleId, moduleVersionId, apiFetch, getHeaders, t });
    queueToast(tf("library.duplicatedToast", { title: localizeValue(bundle?.module?.title) || moduleId }), "success");
    // Forfatteren har alt svart ja på de ulagrede endringene; nettleseren skal ikke spørre igjen (da kunne «Bli» latt kopien stå
    // uten et ord, og et nytt forsøk laget en kopi til).
    formPage?.leaveAnswered();
    // QA 2.190.0: sperren står til den nye sida har tatt over (som «Slett»), så et klikk til før den kommer ikke lager en kopi til.
    window.location.href = `/admin-content/module/${encodeURIComponent(copyId)}/conversation`;
  } catch (err) {
    moduleLifecycleBusy = false;
    moduleLifecycleErrorToast(err);
  }
}

/** #1169 skive 4: «Arkiver» fra hodet, med samme forhåndsvisning og dialog som i lista (#1168). Etterpå vises den arkiverte modulen. */
async function archiveModuleFromHeader() {
  const moduleId = selectedModuleId;
  if (!moduleId || moduleLifecycleBusy) return;
  if (!confirmDiscardUnsavedEdits("shell.module.archiveConfirmDiscardEdits")) return;
  const title = localizeValue(bundle?.module?.title) || moduleId;
  moduleLifecycleBusy = true;
  try {
    const trigger = document.querySelector('#moduleFormHead [data-ws-key="archive"]');
    const answer = await confirmModuleArchive({ moduleId, title, t, tf, apiFetch, getHeaders, returnFocusTo: trigger });
    if (answer.error) { moduleLifecycleErrorToast(answer.error); return; }
    if (!answer.confirmed) return;
    await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/archive`, getHeaders, { method: "POST" });
    showToast(t("library.archived"), "success");
    await loadModule(moduleId);
  } catch (err) {
    moduleLifecycleErrorToast(err);
  } finally {
    moduleLifecycleBusy = false;
  }
}

async function restoreArchivedModule() {
  const moduleId = selectedModuleId;
  if (!moduleId || moduleLifecycleBusy) return;
  moduleLifecycleBusy = true;
  try {
    await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/restore`, getHeaders, { method: "POST" });
    // #1168: si hva som kom tilbake: et utkast, som må publiseres igjen (som kurset).
    showToast(tf("library.restoredAsDraft", { title: localizeValue(bundle?.module?.title) || moduleId }), "success");
    await loadModule(moduleId);
  } catch (err) {
    moduleLifecycleErrorToast(err);
  } finally {
    moduleLifecycleBusy = false;
  }
}

/** «Slett»: bare for en arkivert modul (tjeneren krever det, `delete_requires_archived`). Etterpå er lista stedet. */
async function deleteArchivedModule() {
  const moduleId = selectedModuleId;
  if (!moduleId || moduleLifecycleBusy) return;
  const title = localizeValue(bundle?.module?.title) || moduleId;
  // #1168: sidas egen dialog, den samme som i biblioteket, i stedet for nettleserens spørreboks. Opptatt mens den står åpen.
  moduleLifecycleBusy = true;
  const confirmed = await confirmModuleDelete({ title, t, tf, returnFocusTo: document.querySelector('#moduleFormHead [data-ws-key="delete"]') });
  if (!confirmed) {
    moduleLifecycleBusy = false;
    return;
  }
  try {
    await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}`, getHeaders, { method: "DELETE" });
    // I kø, ikke vist: sida byttes i neste linje (som modulimporten, #1119).
    queueToast(t("library.deleted"), "success");
    window.location.href = "/admin-content";
  } catch (err) {
    moduleLifecycleErrorToast(err);
    moduleLifecycleBusy = false;
  }
}

function createModuleFormPage() {
  if (!moduleFormHost) return;
  // #1170: åpnet fra et kurs sier hodet «← Tilbake til kurset» og går dit (ett steg tilbake når kurset ligger rett under), som
  // seksjonen. Ellers modullista, som før.
  const opphav = opphavFraUrl();
  formPage = createFormPage({
    host: moduleFormHost,
    texts: () => ({
      ...formPageTexts(t, { back: opphav ? t("shell.header.backToCourse") : t("shell.header.back"), typeLabel: t("shell.page.title"), untitled: t("shell.newModule.defaultTitle") }),
      required: "",
    }),
    // Fra modullista (ligger den rett under) går «← Tilbake til moduler» ett steg tilbake, som nettleserens tilbake.
    ...(opphav ? { onBack: () => goBackToCourse(opphav) } : { backHref: "/admin-content", backSteps: () => isOverList() }),
    title: moduleHeaderTitle,
    statusHtml: moduleStatusBadgesHtml,
    // #1153: «Kopi av «…»» og «Kopiert til» under navnet.
    titleNote: () => copyHeaderNoteHtml(bundle, { hrefFor: (id) => `/admin-content/module/${encodeURIComponent(id)}/conversation`, t }),
    t,
    // `data-ws-key`: hvilken handling knappen er (testene og #1151 leser den); klikket slås fortsatt opp på indeksen.
    actions: () => moduleHeaderSlots(),
    languages: { locales: supportedLocales, labels: localeLabels, current: () => contentLocale, onChange: switchContentLocale },
    tabs: {
      label: t("shell.tab.listLabel"),
      items: () => TAB_ORDER.map((id) => ({ id, label: t(`shell.tab.${id}`), panel: id === "settings" ? "tabPanelSettings" : "tabPanelModule" })),
      initial: activeTab,
      onChange: onTabSelected,
    },
    // Lagre-flyten kjøres av skallet (saveFromHeader); «false» lar form-page.js la tilstanden stå til
    // skallet melder fra gjennom isDirty.
    // #1151 skive 3c: en arkivert modul har ingen Lagre/Avbryt. Leses hver gang hodet tegnes (som kursets).
    save: { onSave: async () => { saveFromHeader(); return false; }, onDiscard: discardFromHeader, get hidden() { return moduleIsLocked(); } },
    isDirty: () => moduleDirtyKind() !== null,
    isNew: () => !selectedModuleId,
    body: () => "",
  });
  moduleFormHost.addEventListener("click", (event) => {
    const btn = event.target instanceof Element ? event.target.closest("[data-ws-action]") : null;
    if (btn) workspaceActionChoices[Number(btn.dataset.wsAction)]?.action?.();
  });
  formPage.render();
  formPage.installGuards();
}

// #1169 skive 2 (doc/DECISIONS.md 28.11.2026): plassene i hodet. Hovedhandlingen for tilstanden (Publiser / Publiser utkastet,
// Gjenopprett) som fylt knapp · innholdsverktøyene (på smal skjerm under «Mer», form-page.js) · «Mer» i fast rekkefølge:
// Eksporter · Erstatt fra fil · Avpubliser · Slett. Klikket slås fortsatt opp på indeksen i `workspaceActionChoices`.
const MODULE_SLOT = {
  publish: "primary", restore: "primary",
  generateContent: "tools", resumeChatEdit: "tools", revise: "tools", generateMcq: "tools",
  duplicate: "more", export: "more", import: "more", discardDraft: "more", unpublish: "more", archive: "more", delete: "more",
};
const MODULE_MORE_ORDER = ["duplicate", "export", "import", "discardDraft", "unpublish", "archive", "delete"];
function moduleHeaderSlots() {
  const slots = { primary: [], tools: [], more: [] };
  const more = [];
  workspaceActionChoices.forEach((choice, i) => {
    const slot = MODULE_SLOT[choice.key] ?? "more";
    // Publisert med et nyere, lagret utkast: «Publiser utkastet», som kurset og seksjonen.
    const label = choice.key === "publish" && bundle?.module?.activeVersionId ? t("courses.draft.publishAction") : resolveChoiceLabel(choice);
    const cls = `row-action-btn workspace-action-btn${slot === "primary" ? " is-primary" : ""}${choice.destructive ? " destructive" : ""}`;
    const html = `<button type="button" class="${cls}" data-ws-action="${i}" data-ws-key="${escapeHtml(choice.key ?? "")}"${choice.hintKey ? ` title="${escapeHtml(t(choice.hintKey))}"` : ""}>${escapeHtml(label)}</button>`;
    if (slot === "more") more.push({ key: choice.key, html });
    else slots[slot].push(html);
  });
  more.sort((a, b) => {
    const ia = MODULE_MORE_ORDER.indexOf(a.key), ib = MODULE_MORE_ORDER.indexOf(b.key);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  slots.more = more.map((m) => m.html);
  return slots;
}

function saveFromHeader() {
  const kind = moduleDirtyKind();
  if (kind === "settings") {
    if (activeTab !== "settings") switchToTab("settings");
    const settingsSave = document.getElementById("settingsSave");
    if (settingsSave) { settingsSave.click(); return; }
    // Prod 2.154.0: med et ulagret utkast fra Rediger tegner Innstillinger ingen Lagre-knapp (en
    // innstillingslagring ville skrevet det lagrede innholdet over utkastet), og klikket herfra traff
    // ingenting — ingen lagring, ingen melding. Si hvorfor.
    showToast(t("shell.settings.draftBlocks"), "warning");
    return;
  }
  // Innholdslagringen tar ikke med ulagrede innstillinger, og modulen lastes på nytt etterpå — da er
  // de borte. Si det FØR noe forsvinner (prod 2.154.0: avkrysningen forsvant uten et ord).
  if ((kind === "form" || kind === "draft") && settingsTab.hasUnsavedSettingsEdits()
    && !window.confirm(t("shell.save.settingsLostConfirm"))) return;
  if (kind === "form") { document.getElementById("previewEditConfirm")?.click(); return; }
  if (kind === "draft") {
    // #1177 skive 4: også etter en lagring som ble avvist (skjemaet er revet, fanen har det forfatteren skrev, uten oversettelser):
    // skjemaets Lagre oversetter det som er endret og lagrer tittelen som hele kartet.
    if (activeTab === "edit" && sessionDraftFromForm) {
      if (!isEditFormOpen()) enterPreviewEditMode({ force: true });
      document.getElementById("previewEditConfirm")?.click();
      return;
    }
    void saveDraftBundleInBackground();
  }
}

// Avbryt i hodet (form-page.js har alt spurt): vis det som er lagret.
function discardFromHeader() {
  const kind = moduleDirtyKind();
  if (!kind) return;
  if (kind === "settings") { settingsTab.clearDraftValues(); settingsTab.renderSettingsPanel(); refreshModuleHeaderState(); return; }
  // Skjema og utkast er samme sak når modulen finnes: alt ulagret bort, modulen inn fra det lagrede.
  // (Et skjema som bare ble skrevet i, uten utkast bak seg, er dekket av det samme — loadModule
  // tegner skjemaet på nytt. Å bare lukke skjemaet holdt ikke: etter en tur innom Innstillinger
  // står det skrevne også i utkastet, og skjemaet ville åpnet igjen med det.)
  if (selectedModuleId) { void loadModule(selectedModuleId); return; }
  // Nytt element: skjemaet tilbake til utkastet (navn, type, nivå fra Innstillinger står).
  if (kind === "form") { document.getElementById("previewEditCancel")?.click(); refreshModuleHeaderState(); return; }
  // Et nytt utkast uten modul har ingenting å gå tilbake til — da er lista stedet.
  window.location.href = "/admin-content";
}

// Skriving i et felt gjør modulen ulagret — merket og knappene i hodet følger med.
document.addEventListener("input", (event) => {
  const el = event.target instanceof Element ? event.target : null;
  // Feltene i dialogene (kilde, plan, instruks) er ikke modulens skjema.
  if (!el || !el.matches("input, textarea, select") || el.closest("dialog")) return;
  refreshModuleHeaderState();
  // Navnet er tittelen på sida (B2) — følg feltet mens man skriver.
  if (el.id === "previewEditTitle") formPage?.refreshTitle();
});
document.addEventListener("change", (event) => {
  const el = event.target instanceof Element ? event.target : null;
  if (el && el.matches("input, textarea, select") && !el.closest("dialog")) refreshModuleHeaderState();
});

// Rekkefølgen i raden: det som endrer hva deltakerne ser først (Publiser/Avpubliser), så resten.
const WS_ACTION_ORDER = ["publish", "unpublish", "generateContent", "resumeChatEdit", "revise", "generateMcq", "export", "import", "discardDraft"];
function renderWorkspaceActions(actions) {
  // #1151 skive 3c: for en arkivert modul er raden alltid den samme, uansett hvilken flyt som tegner den (modulen lastet,
  // et utkast klart, språkbytte). Ett sted, så ingen vei inn kan tegne «Publiser» eller «Erstatt fra fil» på den.
  // #1165: det samme for en annens modul: bare «Eksporter» (`archivedModuleActions`).
  if (moduleIsLocked()) {
    workspaceActionChoices = archivedModuleActions();
    formPage?.refreshHeader();
    refreshModuleHeaderState();
    return;
  }
  // saveDraft og restart er Lagre og Avbryt i hodet.
  const live = (actions ?? []).filter(Boolean).filter((a) => a.key !== "saveDraft" && a.key !== "restart");
  live.sort((a, b) => {
    const ia = WS_ACTION_ORDER.indexOf(a.key), ib = WS_ACTION_ORDER.indexOf(b.key);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  workspaceActionChoices = live;
  formPage?.refreshHeader();
  refreshModuleHeaderState();
}

/** Nothing to act on — used when a module is unloaded or the flow takes over the conversation. */
function showModuleActions() {
  const hasDraft = !!sessionDraft;
  const hasMcq = (sessionDraft?.mcqQuestions?.length ?? 0) > 0;
  const canResumeEditing = !hasDraft && !!bundle?.selectedConfiguration?.moduleVersion;
  const selectedModuleVersionId = bundle?.selectedConfiguration?.moduleVersion?.id ?? null;
  const isLiveVersion = !!bundle?.module?.activeVersionId && selectedModuleVersionId === bundle.module.activeVersionId;
  const canUnpublish = !hasDraft && !!bundle?.module?.activeVersionId;
  const canPublish = !!latestSavedModuleVersionId || (!!selectedModuleVersionId && !isLiveVersion);
  const moduleLabel = localizeValue(bundle?.module?.title) || selectedModuleId || "";
  const model = deriveShellModuleActionModel({
    hasDraft,
    hasMcq,
    canResumeEditing,
    canPublish,
    canUnpublish,
  });
  const actionMap = {
    generateContent: { labelKey: "shell.module.generateContent", action: () => openGenerateDialog() },
    generateMcq: { labelKey: "shell.module.generateMcq", action: () => openGenerateDialog({ mcqOnly: true }) },
    resumeChatEdit: { labelKey: "shell.module.resumeChatEdit", action: () => openReviseDialog() },
    saveDraft: { labelKey: "shell.draftReady.saveDraft", action: saveDraftBundleInBackground },
    publish: {
      // Direct publish — author already confirmed by clicking "Publish". The prior
      // double-confirm dialog was redundant friction. (2026-05-18 author feedback)
      labelKey: "shell.draftReady.publish",
      hintKey: "shell.draftReady.publishHint",
      // #997: kalles uten argumenter — funksjonen tar valget «erstatter tidligere bestått» som
      // parameter, og en klikkhendelse skal ikke havne der.
      // Sier forfatteren nei, tegnes handlingene på nytt (som importen): valget kan ha slått av menyen.
      action: () => {
        if (!confirmDiscardUnsavedEdits("shell.module.publishConfirmDiscardEdits")) { showModuleActions(); return; }
        publishFlow.publishLatestDraftInBackground();
      },
    },
    unpublish: {
      labelKey: "shell.module.unpublish",
      action: () => (confirmDiscardUnsavedEdits("shell.module.unpublishConfirmDiscardEdits") ? true : (showModuleActions(), false)) && confirmHighImpactAction("shell.unpublish.confirmPrompt", "shell.unpublish.confirmAction", publishFlow.unpublishModuleInBackground, showModuleActions, { module: moduleLabel }),
    },
  };
  const actions = model.actionKeys.map((key) => actionMap[key] && { key, ...actionMap[key] }).filter(Boolean);
  // #1062: banken fylles på over tid — «Generer spørsmål» skal finnes så snart modulen har flervalg,
  // ikke bare mens et utkast er åpent.
  if (effectiveModuleMode() !== "FREETEXT_ONLY" && !actions.some((a) => a.key === "generateMcq")) {
    actions.push({ key: "generateMcq", ...actionMap.generateMcq });
  }
  // #896 S6: export/import belong on the module page too, not only on the list. Appended rather
  // than folded into `actionKeys` because they are not part of the authoring progression the
  // status model describes — they are available whenever a module is.
  if (selectedModuleId) {
    actions.push(
      // #1169 skive 4: Dupliser og Arkiver i hodet også, som i lista (før bare der).
      { key: "duplicate", labelKey: "ui.action.duplicate", action: () => duplicateModuleFromHeader() },
      { key: "export", labelKey: "shell.module.exportPackage", action: () => exportModulePackageInBackground() },
      { key: "import", labelKey: "shell.module.importPackage", action: () => startImportPackageFlow() },
      { key: "archive", labelKey: "ui.action.archive", action: () => archiveModuleFromHeader() },
    );
    // #1179: bare når tjeneren sier at noe kan forkastes (publisert, med et upublisert utkast over). En arkivert modul og en annens
    // modul får `archivedModuleActions` i stedet (renderWorkspaceActions), så knappen kommer aldri dit.
    if (bundle?.module?.discardable && moduleCanManage()) {
      actions.push({ key: "discardDraft", labelKey: "ui.action.discardDraft", action: () => discardModuleDraftFromHeader() });
    }
  }
  renderWorkspaceActions(actions);
}

/** #1179: versjonen deltakerne fortsatt ser etter forkastingen, med samme nummer som merket i hodet («2.1»; eldre svar: «5»). */
function keptModuleVersionLabel(keepsVersionNo) {
  const kept = (bundle?.versions?.moduleVersions ?? []).find((version) => version?.versionNo === keepsVersionNo);
  return moduleVersionNumber(kept) ?? String(keepsVersionNo);
}

/**
 * #1179: «Forkast utkast» fra hodet. Tjeneren sletter de upubliserte versjonene over den publiserte og setter tittelen og
 * beskrivelsen tilbake; deltakerne merker ingenting. Kroppen er det fanen lastet (`moduleRevisionFromBundle`): har noen lagret
 * siden, svarer tjeneren 409 `module_changed`. Det ulagrede i fanen er en del av utkastet og går med (bekreftelsen sier det).
 * Etterpå lastes modulen på nytt, og alt ulagret tømmes, også id-en for sist lagrede versjon: ellers ville «Publiser» pekt på
 * en slettet versjon.
 */
async function discardModuleDraftFromHeader() {
  const moduleId = selectedModuleId;
  const discardable = bundle?.module?.discardable ?? null;
  if (!moduleId || !discardable || moduleLifecycleBusy) return;
  const question = [tf("modules.discardDraft.confirm", { version: keptModuleVersionLabel(discardable.keepsVersionNo) })];
  if (moduleDirtyKind()) question.push(t("ui.discardDraft.unsavedToo"));
  if (!window.confirm(question.join(" "))) return;
  moduleLifecycleBusy = true;
  const resetUnsaved = () => {
    sessionDraft = null;
    sessionDraftFromForm = false;
    latestSavedModuleVersionId = null;
    settingsTab.discardSettingsEdits();
    settingsTab.clearDraftValues();
  };
  try {
    await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/discard-draft`, getHeaders, {
      method: "POST",
      body: JSON.stringify(moduleRevisionFromBundle(bundle)),
    });
    resetUnsaved();
    showToast(t("modules.discardDraft.done"), "success");
    await loadModule(moduleId);
  } catch (err) {
    moduleLifecycleErrorToast(err);
    // Lagret et annet sted, eller ingenting å forkaste lenger: vis det som er lagret nå. Forfatteren har alt svart ja til å miste
    // det ulagrede.
    if (apiErrorCode(err) === "module_changed") {
      resetUnsaved();
      await loadModule(moduleId);
    }
  } finally {
    moduleLifecycleBusy = false;
  }
}

/**
 * #896 S6: export the module as a portable package.
 *
 * `export-package`, not `/export`. The two are not a pair: `/export` returns the live editing
 * bundle, while the import endpoint only accepts the `a2-content-export/v1` envelope this one
 * produces. Exporting from the wrong endpoint gives a file that cannot be imported.
 */
async function exportModulePackageInBackground() {
  const moduleId = selectedModuleId;
  if (!moduleId) return;

  const slot = logProgress("shell.module.exportProgress");
  slot.abortBtn.remove();

  try {
    // Export the version this workspace is SHOWING. Without it the endpoint packages the live
    // version, so an author looking at an unpublished v2 exported v1 and their newest work
    // silently did not travel.
    const shownVersionId = bundle?.selectedConfiguration?.moduleVersion?.id ?? null;
    const query = shownVersionId ? `?moduleVersionId=${encodeURIComponent(shownVersionId)}` : "";
    const body = await apiFetch(
      `/api/admin/content/modules/${encodeURIComponent(moduleId)}/export-package${query}`,
      getHeaders,
    );
    const envelope = body?.envelope;
    if (!envelope) throw new Error("empty envelope");

    const title = localizeValueForLocale(bundle?.module?.title ?? "module", contentLocale);
    const safeTitle =
      String(title).replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "module";
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(envelope, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `module-${safeTitle}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    logResolveSlot(slot, () => escapeHtml(t("shell.module.exportSuccess")));
    showToast(t("shell.module.exportSuccess"), "success");
    // Choosing a chat action disables the whole menu. Without putting it back, downloading a file
    // left the author on Rediger with no actions at all until they reloaded the page.
    showModuleActions();
  } catch (err) {
    const errMsg = apiErrorText(err);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.module.exportError"))}${escapeHtml(errMsg)}`, [
      { labelKey: "shell.action.retry", action: () => exportModulePackageInBackground() },
    ]);
  }
}

/**
 * #896 S6: import a package INTO this module, as a new unpublished version.
 *
 * Not "create a new module" — that is the module list's job. Here the package becomes just another
 * «Mellomlagring» in this module's version chain: reviewable, discardable by restoring an earlier
 * version, and publishable only by the ordinary explicit act. Same rule as course import.
 *
 * The module's own title and description are NOT taken from the package. The module keeps its
 * identity; only its content gains a version.
 */
function startImportPackageFlow() {
  const moduleId = selectedModuleId;
  if (!moduleId) return;

  // Same combined guard as restore: the settings inputs are DOM-only until Lagre, so `sessionDraft`
  // alone does not know whether the reload after import would throw work away.
  // #1189: også et åpent, endret skjema i Rediger — importen laster modulen på nytt, og det som var skrevet forsvant.
  if ((sessionDraft || hasOpenEditForm() || settingsTab.hasUnsavedSettingsEdits()) && !window.confirm(t("shell.module.importConfirmDiscardDraft"))) {
    // Choosing this action already disabled the menu. Declining must not leave the workspace with
    // no actions at all.
    showModuleActions();
    return;
  }

  const input = document.createElement("input");
  input.type = "file";
  input.accept = "application/json,.json";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) void importModulePackageInBackground(moduleId, file);
    else showModuleActions();
  });
  // A cancelled file chooser fires `cancel` in modern browsers and nothing at all in older ones.
  // Either way the menu has to come back; `cancel` covers the common case.
  input.addEventListener("cancel", () => showModuleActions());
  input.click();
}

async function importModulePackageInBackground(moduleId, file, idempotencyKey = null) {
  const slot = logProgress("shell.module.importProgress");
  slot.abortBtn.remove();
  // One key per import ACTION, reused by a retry: a lost response must not turn one package into
  // two complete versions.
  const key = idempotencyKey ?? `import-${moduleId}-${Date.now()}`;

  try {
    const text = await file.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(t("shell.module.importNotJson"));
    }
    // A course package imported here would either fail deep inside the importer or, worse, be
    // half-understood. Say so before sending it.
    if (payload?.scope === "course") throw new Error(t("shell.module.importIsCourse"));

    const result = await apiFetch(`/api/admin/content/modules/import`, getHeaders, {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: JSON.stringify({
        payload,
        // Into THIS module, appending a version — not a new module beside it.
        mode: "replaceExisting",
        // `targetId`, not `targetModuleId`. The route renames it on the way to the service, and
        // the schema strips unknown keys — so `targetModuleId` here produced a 400 on every single
        // import, invisibly, because the e2e mocked the endpoint instead of exercising it.
        targetId: moduleId,
        // #896 §9: import always lands unpublished, whatever the source's state was.
        autoPublish: false,
      }),
    });

    sessionDraft = null;
    previewDraft = null;
    await loadModule(moduleId);
    switchToTab("edit");

    // loadModule swallows its own fetch errors, so getting here does not prove the workspace shows
    // the imported version. Announcing success over the old content would be the worst outcome:
    // the change happened, and the screen says otherwise.
    const importedId = result?.moduleVersionId ?? null;
    const shown = bundle?.selectedConfiguration?.moduleVersion?.id ?? null;
    if (importedId && shown !== importedId) {
      logResolveSlot(slot, () => escapeHtml(t("shell.module.importReloadFailed")), [
        { labelKey: "shell.action.retry", action: () => loadModule(moduleId) },
      ]);
      showToast(t("shell.module.importReloadFailed"), "error");
      return;
    }

    logResolveSlot(slot, () => `<strong>${escapeHtml(t("shell.module.importSuccess"))}</strong>`);
    showToast(t("shell.module.importSuccess"), "success");
    announceStatus(t("shell.module.importSuccess"));
  } catch (err) {
    const errMsg = apiErrorText(err);
    logResolveSlot(slot, () => `${escapeHtml(t("shell.module.importError"))}${escapeHtml(errMsg)}`, [
      // Two different recoveries, because there are two different failures. A transient one
      // (network, 502) is fixed by retrying the SAME file with the SAME key — no double import.
      // A deterministic one (wrong package, malformed JSON) is not: retrying re-sends the file
      // that was just rejected, and with the action menu disabled the author had no way to pick
      // another one short of reloading the page.
      { labelKey: "shell.action.retry", action: () => importModulePackageInBackground(moduleId, file, key) },
      { labelKey: "shell.module.importPickAnother", action: () => startImportPackageFlow() },
      { labelKey: "shell.module.backToActions", action: () => showModuleActions() },
    ]);
  }
}

// ---------------------------------------------------------------------------
// #896 S1: view tabs (Forhaandsvisning / Rediger / Innstillinger)
//
// Rediger is the default and is where the shell has always lived: chat plus the
// preview pane, which doubles as the edit surface. The tabs do not re-render the
// preview or touch session state - they only change which panes are visible - so
// switching back and forth cannot lose a generated draft.
//
// The one thing a switch CAN destroy is an open direct-edit form, whose field
// values live only in the DOM (enterPreviewEditMode rewrites previewContent).
// That case, and only that case, is guarded by a confirm dialog. A saved-but-
// unpublished sessionDraft needs no warning: it survives in memory and is what
// Forhaandsvisning renders.
// ---------------------------------------------------------------------------

// Declared before `activeTab` is computed at module scope - a const in the temporal dead zone
// would throw on load and take the whole shell with it.
const TAB_ORDER = ["edit", "preview", "settings"];

// #1170: fanen i adressen (`?tab=`) eies av form-page.js for alle fire skjemasidene; den skrives der ved fanebytte
// (replaceState: tilbake betyr forrige side, ikke forrige fane).
let activeTab = tabFromSearch(location.search, TAB_ORDER);

/**
 * Does the edit form hold work a tab switch would destroy?
 *
 * Not "is the form on screen": Rediger IS the form, so mere existence says nothing, and asking
 * about an untouched form on every tab switch is a warning people learn to click through — worse
 * than none.
 *
 * Each field is stamped with what it was rendered with (`stampEditFormValues`), so "dirty" is a
 * comparison, exactly as it is in the settings panel.
 */
/**
 * Is the edit form on screen at all? Distinct from `hasOpenEditForm`, which asks whether it holds
 * unsaved work. Callers that auto-open the form must use THIS one: asking the dirty question and
 * getting "no" led `showDraftReadyActions` to rebuild a form the author was typing into, which
 * re-reads every field from the bundle and throws the typed text away.
 */
function isEditFormOpen() {
  return !!document.getElementById("previewEditConfirm");
}

function hasOpenEditForm() {
  const form = document.getElementById("previewEditConfirm");
  if (!form) return false;
  const fields = previewContent?.querySelectorAll("[data-rendered-value]") ?? [];
  for (const el of fields) {
    // Same accessor the stamp used, so the two halves of the comparison can never disagree about
    // what "the value" of a field is (#973).
    if (fieldStateValue(el) !== el.dataset.renderedValue) return true;
  }
  return false;
}

/**
 * The module type the settings panel is currently showing — the dropdown's value while the panel
 * is open, the stored one otherwise. Everything whose visibility depends on the type reads this,
 * so the panel and the save agree about what is about to happen.
 */
function settingsSelectedMode() {
  const selected = document.getElementById("settingsModuleType")?.value;
  if (selected) return selected;
  return bundle?.selectedConfiguration?.moduleVersion?.assessmentMode ?? "FREETEXT_PLUS_MCQ";
}

/**
 * What a form control HOLDS right now, as one comparable string.
 *
 * The type is read off the ELEMENT, never off a list of selectors. #973: the stamp used `el.value`
 * for everything, and for a tickable input `value` is a constant — `"on"` for a checkbox, the
 * option index for a radio — so its state was invisible to every dirty check no matter which
 * selector list it appeared in. The MCQ correct-answer radios are exactly that case: the author
 * picked a different correct answer, switched tab, got no warning, and the form was rebuilt from
 * the bundle with the choice gone. Asking the element what kind of field it is means the NEXT
 * tickable field is covered the day it is added, without anyone remembering a list.
 */
function fieldStateValue(el) {
  if (el.type === "checkbox" || el.type === "radio") return el.checked ? "checked" : "unchecked";
  return el.value;
}

/** The inverse of `fieldStateValue`, so a stamped/cached state can be put back on the element. */
function applyFieldStateValue(el, state) {
  if (el.type === "checkbox" || el.type === "radio") el.checked = state === "checked";
  else el.value = state;
}

// Controls that hold no author input: stamping them would compare a constant with itself, and a
// file input cannot be restamped from a string at all.
const UNSTAMPED_INPUT_TYPES = new Set(["button", "submit", "reset", "image", "file", "hidden"]);

/**
 * Record what every edit-form field was drawn with, so `hasOpenEditForm` can tell a touched field
 * from an untouched one.
 *
 * Every control inside the form is stamped — the query asks the DOM what is there rather than
 * naming classes, because a class list can only cover the fields someone remembered to add to it,
 * and the two that were missing (#973) were missing precisely because nobody thought of them.
 * Tickable inputs are stamped with their checked state, per `fieldStateValue`.
 */
function stampEditFormValues() {
  const fields = previewContent?.querySelectorAll("input, select, textarea") ?? [];
  for (const el of fields) {
    if (UNSTAMPED_INPUT_TYPES.has(el.type)) continue;
    el.dataset.renderedValue = fieldStateValue(el);
  }
}


/**
 * #920 (§7): the guard the two language switchers share.
 *
 * §7 asks for the same warning on a language change as on a tab change, and the reason is the
 * same in both places: the surfaces that hold work only in the DOM are torn down and rebuilt from
 * the other language — an open form with typed text would otherwise be replaced by the stored text
 * of the new language without a word.
 *
 * Same `unsavedTabSwitchKind()` as the tab switch, with one deliberate difference: `"draft"` does
 * NOT ask. A tab switch warns about a draft because it is unsaved; a language switch does not
 * endanger it at all — both re-renders read FROM the draft. Warning here would put a dialog in
 * front of every language switch for the whole life of a draft, and a warning the author knows is
 * wrong is one they learn to click through.
 *
 * Returns true to proceed, false to stay.
 */
function confirmLocaleSwitchDiscard() {
  // Et åpent skjema med endringer, eller endrede innstillinger, tegnes om fra det andre språket.
  // Et utkast er trygt: begge tegningene leser FRA det.
  const kind = activeTab === "edit" && hasOpenEditForm() ? "form"
    : (activeTab === "edit" || activeTab === "settings") && settingsTab.hasUnsavedSettingsEdits() ? "settings"
    : null;
  if (kind !== "form" && kind !== "settings") return true;
  return window.confirm(t(kind === "form" ? "shell.tab.unsaved.body" : "shell.tab.unsaved.settingsBody"));
}

// ---------------------------------------------------------------------------
// #926 (#896 §6 krav 2): merk fanen når noe lander i en fane forfatteren ikke ser på.
//
// Kriterier genereres asynkront og lander i Innstillinger. Står forfatteren i Rediger, kom de
// uten et eneste tegn — koden innrømmet det selv i en TODO. Nå settes en prikk på fanen, og
// merkingen fjernes idet fanen åpnes: den betyr «noe har skjedd du ikke har sett», ikke «noe er
// galt», så den skal ikke kunne bli hengende.
//
// Merkingen er ikke bare farge. `aria-label` får «(endret)» i tillegg, ellers finnes signalet
// bare for den som ser prikken.
// ---------------------------------------------------------------------------
const tabAttention = new Set();

/**
 * #928: én beskjed der forfatteren står, etter en lagring som endret oppgaveteksten vesentlig.
 * «Foreslå nye kriterier» åpner forskjellsvisningen (forslaget fra den nye teksten, godta alle eller
 * noen); å lukke beskjeden er å beholde kriteriene. Neste lagring måler mot den nye versjonen, så
 * samme endring spør ikke igjen. Innstillinger-fanen merkes uansett, til forfatteren har vært der.
 */
function offerCriteriaRefresh() {
  markTabAttention("settings");
  showToast(t("shell.drift.changed"), "warning", "", {
    sticky: true,
    actionLabel: t("shell.drift.changed.action"),
    onAction: () => {
      // Forslaget lages fra den LAGREDE teksten, og «Godta» lagrer. Ulagret i skjemaet eller i
      // Innstillinger ville forsvunnet uten melding (QA 2.93.0); be om lagring først, og la
      // spørsmålet stå til forfatteren er klar.
      if (unsavedOutsideDraft()) {
        showToast(t("shell.drift.saveFirst"), "warning");
        // Etter at denne toasten er fjernet (toast.js fjerner den ETTER onAction, og like meldinger
        // vises ikke to ganger).
        window.setTimeout(offerCriteriaRefresh, 0);
        return;
      }
      void criteriaTools.handleDriftShowDiff();
    },
  });
}

/** Ulagret i det åpne skjemaet eller i Innstillinger — det en lagring av utkastet ikke tar med. */
function unsavedOutsideDraft() {
  const kind = moduleDirtyKind();
  return kind === "form" || kind === "settings";
}

function markTabAttention(tab) {
  // Ingen grunn til å merke fanen forfatteren står i — der ER endringen synlig.
  if (tab === activeTab) return;
  const button = formPage?.tabButton(tab);
  if (!button) return;
  tabAttention.add(tab);
  button.dataset.attention = "1";
  applyTabAttentionLabel(tab);
  // Prikken er lett å gå glipp av hvis blikket står i venstre kolonne. Skjermleseren får det
  // uansett; dette er den synlige halvparten.
  announceStatus(tf("shell.tab.attention.announce", { tab: t(`shell.tab.${tab}`) }));
}

function clearTabAttention(tab) {
  if (!tabAttention.delete(tab)) return;
  const button = formPage?.tabButton(tab);
  if (!button) return;
  delete button.dataset.attention;
  applyTabAttentionLabel(tab);
}

// The tab's accessible name is its own label plus, when marked, the reason. Rebuilt from the
// label each time rather than appended to, so repeated marking cannot stack the suffix.
function applyTabAttentionLabel(tab) {
  const button = formPage?.tabButton(tab);
  if (!button) return;
  const base = t(`shell.tab.${tab}`);
  if (tabAttention.has(tab)) button.setAttribute("aria-label", `${base} (${t("shell.tab.attention.suffix")})`);
  else button.removeAttribute("aria-label");
}

// Produkteier 13.09: samtaleruta er til overs i Rediger til assistenten trenger et svar. Den åpnes
// når en flyt spør (valg, skjema, avbrytbar framdrift) og lukkes med «Skjul samtalen». Skjult rute
// = skjemaet i full bredde.

function applyTabState(tab) {
  // Opening the tab IS seeing what landed in it.
  clearTabAttention(tab);
  // Forhaandsvisning renders the same module for a different audience, so crossing that
  // boundary needs a re-render. Edit <-> Innstillinger does not - both are the author view,
  // and re-rendering there would be wasted work on every settings visit.
  const audienceChanges = (activeTab === "preview") !== (tab === "preview");
  // QA 2026-08-16: last chance to read the criteria editor — after this the panel is hidden and
  // re-rendered from the bundle. Typing into a label never reaches `settingsCriteriaState`, so a
  // criteria edit made on a fresh draft would otherwise be gone by the time the draft is
  // confirmed, and the GENERATED criteria would be saved instead. No-op unless a draft exists.
  if (activeTab === "settings" && tab !== "settings") settingsTab.syncSettingsCriteriaToDraft();
  activeTab = tab;
  // setHidden, not the .hidden class: workspace-shell sets display:grid and the panels
  // are .card (display:block), so a class-based toggle loses the cascade (CLAUDE.md).
  setHidden(tabPanelModule, tab === "settings");
  setHidden(tabPanelSettings, tab !== "settings");
  const ownerHostEl = document.getElementById("moduleOwnerPanelHost");
  if (ownerHostEl) ownerHostEl.hidden = tab !== "settings" || !ownerHostEl.dataset.moduleId;
  // Forhaandsvisning and Rediger share this panel, so point it at whichever tab owns it now.
  if (tab !== "settings") tabPanelModule?.setAttribute("aria-labelledby", `formTab-${tab}`);
  // Safe here: an open edit form is torn down before any switch away from Rediger, so this
  // cannot discard typed values. No bundle guard - a new module has a draft and no bundle,
  // and its preview needs the audience swap just as much.
  if (audienceChanges) renderPreview();
  // Rendered on entry rather than kept in sync: the panel is a read-out of the loaded
  // bundle, and the bundle cannot change while Innstillinger is the visible tab.
  if (tab === "settings") settingsTab.renderSettingsPanel();
  // Stage-tilbakemelding 2026-08-18: the special-category warning belongs where the assignment
  // text is WRITTEN. On Forhåndsvisning and Innstillinger there is nothing to reword, so it is
  // noise — and a warning that shows everywhere stops being read where it matters.
  // GDPR-linja ligger inne i redigeringsskjemaet (under oppgavefeltet) og følger det.

  // A tab called Rediger must let you edit on arrival: the fields are open, there is no separate
  // "start editing" action — one way in, not two (stage-tilbakemelding 17.08).
  //
  // Forhåndsvisning shares this pane and must stay read-only: it is the participant's view.
  if (tab === "edit") {
    if (!isEditFormOpen() && (bundle || sessionDraft)) enterPreviewEditMode();
  } else {
    // Leaving Rediger tears the form down. The discard path clicks Avbryt while `activeTab` is
    // still "edit", so the cancel handler re-opens the form a moment before the switch lands —
    // and `renderPreview` replaces the pane's CONTENT but not this class, so it lingered and the
    // participant view stayed styled as if it were being edited.
    document.querySelector(".preview-pane")?.classList.remove("preview-pane--editing");
  }
}

// Fra kode (Lagre som må til Innstillinger, lenker): gå via form-page, så fanelinja følger med.
function switchToTab(tab) {
  if (tab === activeTab) return;
  if (formPage) { formPage.showTab(tab); return; }
  onTabSelected(tab);
}

// Fanen er valgt (klikk, piltast eller showTab) — form-page.js har alt merket knappen.
function onTabSelected(tab) {
  if (tab === activeTab) return;
  // Produkteier 13.09: fanebytte er ikke navigering og spør ikke — samme regel som kurs, seksjon og
  // klasse (form-page.js). Det som er skrevet i Rediger legges i utkastet og kommer tilbake;
  // Forhåndsvisning viser utkastet; Innstillinger-verdiene fanges og settes tilbake ved neste
  // tegning. Én Lagre lagrer det som er ulagret der du står.
  if (activeTab === "edit") captureEditFormIntoDraft();
  if (activeTab === "settings") {
    settingsTab.captureSettingsDraftValues();
    // Kriterieeditoren lever i DOM-en til noe leser den; neste tegning kaster den. Les den ut nå,
    // så et byttet «synlig for kandidat» eller en ny etikett står der når man kommer tilbake.
    settingsTab.captureCriteriaStateFromDom();
  }
  applyTabState(tab);
  // Uten skjemasida (ingen #moduleFormHost) skriver ingen andre fanen i adressen.
  if (!formPage) history.replaceState(history.state, "", hrefWithTab(location.href, tab, TAB_ORDER));
  if (tab === "settings") scrollPreviewToTop();
}

// ---------------------------------------------------------------------------
// New module creation flow
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// #1046 (produkteier 13.09): «Generer innhold» og «Be om endring» som dialoger. Type og nivå kommer
// fra Innstillinger og spørres ikke om. Resultatet legges i skjemaet som ulagret utkast.
// ---------------------------------------------------------------------------
// Antallene fra «Generer innhold»-dialogen, lest av MCQ-genereringen etter planen.
let pendingMcqCounts = null;
function effectiveModuleMode() {
  return sessionDraft?.assessmentMode ?? bundle?.selectedConfiguration?.moduleVersion?.assessmentMode ?? "FREETEXT_PLUS_MCQ";
}
function effectiveCertLevel() {
  return sessionDraft?.certificationLevel ?? bundle?.module?.certificationLevel ?? "intermediate";
}

async function openGenerateDialog({ mcqOnly = false } = {}) {
  const dialog = document.getElementById("dialogGenerate");
  if (!dialog) return;
  // Et nytt element må finnes på tjeneren før innhold kan genereres til det (navn kreves).
  if (!selectedModuleId && sessionDraft) {
    const created = await createModuleFromDraft();
    if (!created) return;
  }
  const mode = effectiveModuleMode();
  const hasMcq = mcqOnly || mode !== "FREETEXT_ONLY";
  const context = document.getElementById("dialogGenerateContext");
  if (context) {
    context.textContent = tf("shell.generateDialog.context", {
      type: t(`shell.settings.mode.${mode}`),
      level: t(`shell.certLevel.${effectiveCertLevel()}`),
    });
  }
  setHidden(document.getElementById("dialogGenerateMcq"), !hasMcq);
  // #1062: «Generer spørsmål» fyller på banken; «Generer innhold» lager nytt. Dialogen sier hvilket.
  const bankSize = currentMcqBank().length;
  const bankNote = document.getElementById("dialogGenerateBankNote");
  if (bankNote) {
    bankNote.textContent = mcqOnly && bankSize > 0 ? tf("shell.generateDialog.bankNote", { count: bankSize }) : "";
    setHidden(bankNote, !(mcqOnly && bankSize > 0));
  }
  const countLabel = document.getElementById("dialogGenerateQuestionCountLabel");
  if (countLabel) countLabel.textContent = t(mcqOnly && bankSize > 0 ? "shell.generateDialog.newQuestionCount" : "shell.generateDialog.questionCount");
  setHidden(document.getElementById("dialogGenerateStep1"), false);
  setHidden(document.getElementById("dialogGeneratePlan"), true);
  setGenerateDialogStatus(null);
  // Det som står i skjemaet tas med i utkastet før noe genereres — det genererte legges oppå.
  if (isEditFormOpen()) captureEditFormIntoDraft();
  const host = document.getElementById("dialogGenerateSource");
  const entry = {
    kind: "form", formType: "source-material", placeholderKey: "shell.source.placeholder",
    submitKey: "shell.generateDialog.submit", submitted: false, initialValue: "", context: {}, mount: host,
    onSubmit: (sourceMaterial) => {
      pendingMcqCounts = hasMcq
        ? {
            questionCount: Number(document.getElementById("dialogGenerateQuestionCount")?.value ?? 5),
            optionCount: Number(document.getElementById("dialogGenerateOptionCount")?.value ?? 4),
          }
        : null;
      const cert = effectiveCertLevel();
      const counts = pendingMcqCounts ?? { questionCount: 5, optionCount: 4 };
      pendingMcqCounts = null;
      if (mcqOnly) {
        dialog.close();
        generateMcqInBackground(sourceMaterial, cert, contentLocale, "thorough", counts.questionCount, counts.optionCount, () => showDraftReadyActions({ quiet: true }), { append: true });
        return;
      }
      if (mode === "MCQ_ONLY") {
        dialog.close();
        startMcqOnlyRegen(sourceMaterial, cert, counts);
        return;
      }
      // Fritekst: planen kommer som steg 2 i samme dialog; «Bruk denne planen» lukker og genererer.
      pendingMcqCounts = counts;
      generateBlueprintAndConfirm(null, selectedModuleId, sourceMaterial, cert, contentLocale, "thorough", "auto", mode === "FREETEXT_ONLY");
    },
  };
  _domFormFields(entry);
  dialog.showModal();
}

const REVISE_EXAMPLE_KEYS = ["shorter", "sharper", "moreQuestions", "guidance", "example"];
function openReviseDialog() {
  const dialog = document.getElementById("dialogRevise");
  if (!dialog) return;
  // Endringen gjøres på utkastet; finnes det ikke, lages det fra det som er lastet.
  if (!sessionDraft && !createSessionDraftFromLoadedModule()) {
    showToast(t("shell.revision.unavailable"), "info");
    return;
  }
  if (!sessionDraft?.taskText && !sessionDraft?.assessorExpectedContent && (sessionDraft?.mcqQuestions?.length ?? 0) === 0) {
    showToast(t("shell.revision.unavailable"), "info");
    return;
  }
  const input = document.getElementById("dialogReviseInput");
  const examples = document.getElementById("dialogReviseExamples");
  if (examples) {
    examples.innerHTML = REVISE_EXAMPLE_KEYS.map((k) =>
      `<button type="button" class="row-action-btn revise-example" data-example="${k}">${escapeHtml(t(`shell.reviseDialog.example.${k}`))}</button>`).join("");
  }
  if (input) input.value = "";
  dialog.showModal();
  setTimeout(() => input?.focus(), 50);
}

function bindGenerateAndReviseDialogs() {
  document.getElementById("dialogGenerateCancel")?.addEventListener("click", () => document.getElementById("dialogGenerate")?.close());
  // Lukkes dialogen (Avbryt, Esc) mens noe pågår, går resten som toast — statuslinja skal ikke stå igjen til neste gang.
  document.getElementById("dialogGenerate")?.addEventListener("close", () => setGenerateDialogStatus(null));
  // Kildeverktøyet rives når dialogen lukkes, så det ikke ligger igjen som et «aktivt» skjema i DOM-en.
  document.getElementById("dialogGenerate")?.addEventListener("close", () => { document.getElementById("dialogGenerateSource")?.replaceChildren(); });
  document.getElementById("dialogReviseCancel")?.addEventListener("click", () => document.getElementById("dialogRevise")?.close());
  document.getElementById("dialogReviseExamples")?.addEventListener("click", (event) => {
    const btn = event.target instanceof Element ? event.target.closest("[data-example]") : null;
    if (!btn) return;
    const input = document.getElementById("dialogReviseInput");
    if (input) { input.value = t(`shell.reviseDialog.example.${btn.dataset.example}`); input.focus(); }
  });
  document.getElementById("dialogReviseSubmit")?.addEventListener("click", () => {
    const input = document.getElementById("dialogReviseInput");
    const instruction = input?.value.trim();
    if (!instruction) { input?.focus(); return; }
    document.getElementById("dialogRevise")?.close();
    if (isEditFormOpen()) captureEditFormIntoDraft();
    runUnifiedRevision(instruction);
  });
  document.getElementById("dialogReviseInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); document.getElementById("dialogReviseSubmit")?.click(); }
  });
}
bindGenerateAndReviseDialogs();

// #1046 A1 (avgjørelse 1b): «Ny modul» åpner et tomt skjema — ingen dialog, ingen spørsmål først.
// Utkastet er tomt, av typen fritekst (uten flervalg kan ikke FREETEXT_PLUS_MCQ lagres); typen kan
// endres under Innstillinger etter første Lagre. `saveDraftBundleInBackground` lager modulen på
// tjeneren når den ikke finnes ennå, og adressen byttes til den ekte.
function startNewEmptyModule() {
  sessionState = "draft-pending";
  bundle = null;
  selectedModuleId = null;
  previewDraft = null;
  latestSavedModuleVersionId = null;
  generatedTextBaseline = null;
  sessionDraft = buildPreviewCandidate({
    title: "",
    taskText: "",
    assessorExpectedContent: "",
    candidateTaskConstraints: "",
    mcqQuestions: [],
    assessmentMode: "FREETEXT_ONLY",
  });
  newModulePlaceholder = true;
  renderPreview();
  updateStateRail();
  // Produkteier 13.09: det første valget for en modul er typen (fritekst, flervalg eller begge) — så
  // et nytt element åpner på Innstillinger: navn, type og nivå. Lagre oppretter modulen; Rediger
  // viser deretter feltene for valgt type.
  showDraftReadyActions({ quiet: true });
  if (activeTab !== "settings") switchToTab("settings"); else settingsTab.renderSettingsPanel();
}


// ---------------------------------------------------------------------------
// Scenario mode → source material → cert level → locale → generate
// ---------------------------------------------------------------------------


function startMcqOnlyRegen(sourceMaterial, knownCertLevel, counts = { questionCount: 5, optionCount: 4 }) {
  // Flag the in-progress draft as MCQ_ONLY so saveDraftBundleInBackground emits the MCQ_ONLY
  // module version (no rubric/prompt/taskText). Cert level is reused from the existing module.
  sessionDraft = {
    ...(sessionDraft ?? {}),
    title: sessionDraft?.title ?? bundle?.module?.title,
    assessmentMode: "MCQ_ONLY",
    mcqMinPercent: SHELL_MCQ_ONLY_MIN_PERCENT,
    mcqQuestions: [],
  };
  renderPreview();
  const certLevel = knownCertLevel ?? bundle?.module?.certificationLevel ?? "intermediate";
  generateMcqInBackground(sourceMaterial, certLevel, contentLocale, "thorough", counts.questionCount, counts.optionCount, () => showDraftReadyActions({ quiet: true }));
}


// Default pass mark for new MCQ-only modules (the author can change it under Innstillinger).
// Mirrors DEFAULT_MCQ_ONLY_MIN_PERCENT on the server (decisionService).
const SHELL_MCQ_ONLY_MIN_PERCENT = 70;


// #454 Phase 4 (v1.2.4): condense source material once before blueprint generation if it
// exceeds 50K chars. Avoids paying full-context cost 4× (blueprint, draft, MCQ, rubric).
const SOURCE_CONDENSE_THRESHOLD = 50_000;
async function maybeCondenseSourceMaterial(sourceMaterial, certLevel, locale) {
  if (!sourceMaterial || sourceMaterial.length < SOURCE_CONDENSE_THRESHOLD) {
    return sourceMaterial;
  }
  const slot = logProgress("shell.source.condensing");
  slot.abortBtn.remove();
  try {
    const result = await apiFetch(
      "/api/admin/content/source-material/condense",
      getHeaders,
      {
        method: "POST",
        body: JSON.stringify({ sourceMaterial, certificationLevel: certLevel, locale }),
      },
    );
    const condensed = String(result?.condensedText ?? "").trim();
    if (!condensed) {
      // Condensation failed silently — fall back to raw, log a warning bubble.
      logResolveSlot(slot, () => escapeHtml(t("shell.source.condenseFallback")));
      return sourceMaterial;
    }
    logResolveSlot(slot, () =>
      escapeHtml(tf("shell.source.condensed", {
        from: result.originalLength ?? sourceMaterial.length,
        to: result.condensedLength ?? condensed.length,
      })),
    );
    return condensed;
  } catch (err) {
    // On condense failure, fall through to raw source — generation still works, just costlier.
    logResolveSlot(slot, () => escapeHtml(t("shell.source.condenseFallback")));
    return sourceMaterial;
  }
}

async function generateBlueprintAndConfirm(moduleTitle, existingModuleId, sourceMaterial, certLevel, locale, generationMode, scenarioMode = "auto", freetextOnly = false) {
  // Condense source material over the threshold; the condensed text replaces the raw one for ALL
  // downstream calls (blueprint → draft → MCQ → rubric).
  const effectiveSourceMaterial = await maybeCondenseSourceMaterial(sourceMaterial, certLevel, locale);

  const abort = startGeneration();
  const slot = logProgress("shell.blueprint.progress", { abortable: true });
  slot.abortBtn.addEventListener("click", () => { abort.abort(); slot.abortBtn.disabled = true; });

  let blueprintResult = null;
  try {
    blueprintResult = await apiFetch(
      "/api/admin/content/generate/blueprint",
      getHeaders,
      {
        method: "POST",
        body: JSON.stringify({ sourceMaterial: effectiveSourceMaterial, certificationLevel: certLevel, locale }),
        signal: abort.signal,
      },
    );
  } catch (err) {
    generationAbort = null;
    sessionState = selectedModuleId ? (sessionDraft ? "draft-pending" : "module-loaded") : "idle";
    if (err?.name === "AbortError" || String(err).includes("abort")) {
      logResolveSlot(slot, () => escapeHtml(t("shell.blueprint.aborted")));
      return;
    }
    logResolveSlot(slot, () => escapeHtml(t("shell.blueprint.errorFallback")));
    document.getElementById("dialogGenerate")?.close();
    confirmAndGenerate(moduleTitle, existingModuleId, sourceMaterial, certLevel, locale, generationMode, null, scenarioMode, freetextOnly);
    return;
  }

  generationAbort = null;
  sessionState = selectedModuleId ? (sessionDraft ? "draft-pending" : "module-loaded") : "idle";
  logResolveSlot(slot, () => escapeHtml(t("shell.blueprint.ready")), []);

  const bp = blueprintResult?.blueprint;
  // effectiveSourceMaterial (possibly condensed) goes to every downstream call, so none re-pays for
  // the raw text. Planen står i «Generer innhold»-dialogen (steg 2 i den), ikke i en samtalerute.
  const planHost = document.getElementById("dialogGeneratePlan");
  const dialog = document.getElementById("dialogGenerate");
  if (planHost) {
    setHidden(document.getElementById("dialogGenerateStep1"), true);
    setHidden(planHost, false);
    if (dialog && !dialog.open) dialog.showModal();
    renderEditableBlueprint(planHost, bp, { moduleTitle, existingModuleId, sourceMaterial: effectiveSourceMaterial, certLevel, locale, generationMode, scenarioMode, freetextOnly });
  }
}

// B1 (#448): editable Vurderingsplan card replaces the static accept/skip preview. Lærer
// can add, edit, and remove læringsmål and sentrale temaer before continuing. "Bruk denne
// planen" captures current inputs and passes them to confirmAndGenerate. "Generer på nytt"
// re-runs blueprint generation, warning first if the user made manual edits.
function renderEditableBlueprint(host, initialBlueprint, ctx) {
  // Local mutable working copy — never mutates the original bundle/sessionDraft until
  // the user clicks "Bruk denne planen".
  const working = {
    learningObjectives: Array.isArray(initialBlueprint?.learningObjectives) ? [...initialBlueprint.learningObjectives] : [],
    keyTopics: Array.isArray(initialBlueprint?.keyTopics) ? [...initialBlueprint.keyTopics] : [],
    complexityBudget: initialBlueprint?.complexityBudget ?? null,
    mcqProfile: initialBlueprint?.mcqProfile ?? null,
    notes: initialBlueprint?.notes ?? "",
  };
  let hasManualEdits = false;

  const renderHtml = () => {
    // B4 (#451) a11y: each input gets a positional aria-label ("Læringsmål 2") so screen
    // readers can navigate without relying on the section header alone. Remove buttons
    // include the item value when present ("Fjern: Analysér tekst") and fall back to
    // positional ("Fjern læringsmål 3") when the field is empty.
    const objectiveItems = working.learningObjectives.map((o, i) => {
      const itemAriaLabel = escapeHtml(tf("shell.blueprint.objectiveAria", { index: i + 1 }));
      const removeAria = escapeHtml(
        String(o ?? "").trim()
          ? tf("shell.blueprint.removeObjectiveWithLabel", { label: o })
          : tf("shell.blueprint.removeObjectivePositional", { index: i + 1 })
      );
      return `<li class="bp-row" data-objective-index="${i}">`
        + `<input class="bp-objective-input chat-textarea" type="text" value="${escapeHtml(o)}" data-index="${i}" aria-label="${itemAriaLabel}" />`
        + `<button type="button" class="bp-objective-remove" data-index="${i}" aria-label="${removeAria}">×</button>`
        + `</li>`;
    }).join("");
    const topicItems = working.keyTopics.map((tp, i) => {
      const itemAriaLabel = escapeHtml(tf("shell.blueprint.topicAria", { index: i + 1 }));
      const removeAria = escapeHtml(
        String(tp ?? "").trim()
          ? tf("shell.blueprint.removeTopicWithLabel", { label: tp })
          : tf("shell.blueprint.removeTopicPositional", { index: i + 1 })
      );
      return `<li class="bp-row" data-topic-index="${i}">`
        + `<input class="bp-topic-input chat-textarea" type="text" value="${escapeHtml(tp)}" data-index="${i}" aria-label="${itemAriaLabel}" />`
        + `<button type="button" class="bp-topic-remove" data-index="${i}" aria-label="${removeAria}">×</button>`
        + `</li>`;
    }).join("");
    const mcqCount = working.mcqProfile?.suggestedCount ?? "–";
    const notes = working.notes ? `<p class="bp-notes">${escapeHtml(working.notes)}</p>` : "";
    return `<strong>${escapeHtml(t("shell.blueprint.ready"))}</strong>
      <div class="bp-editor">
        <p class="bp-section-label">${escapeHtml(t("shell.blueprint.objectives"))}</p>
        <ul class="bp-objectives">${objectiveItems}</ul>
        <button type="button" class="bp-add-objective bp-add-btn">+ ${escapeHtml(t("shell.blueprint.addObjective"))}</button>
        <p class="bp-section-label">${escapeHtml(t("shell.blueprint.keyTopics"))}</p>
        <ul class="bp-topics">${topicItems}</ul>
        <button type="button" class="bp-add-topic bp-add-btn">+ ${escapeHtml(t("shell.blueprint.addTopic"))}</button>
        <p class="bp-mcq-suggestion"><strong>${escapeHtml(t("shell.blueprint.mcqSuggestion"))}</strong> ${escapeHtml(String(mcqCount))}</p>
        ${notes}
      </div>`;
  };

  const captureInputs = () => {
    const objInputs = host.querySelectorAll(".bp-objective-input");
    const topInputs = host.querySelectorAll(".bp-topic-input");
    working.learningObjectives = Array.from(objInputs).map((i) => i.value.trim()).filter(Boolean);
    working.keyTopics = Array.from(topInputs).map((i) => i.value.trim()).filter(Boolean);
  };

  const renderAndWire = () => {
    host.innerHTML = `${renderHtml()}
      <div class="row" style="justify-content:flex-end;gap:var(--space-1);margin-top:var(--space-2)">
        <button type="button" class="btn-secondary" data-bp-action="regenerate">${escapeHtml(t("shell.blueprint.regenerate"))}</button>
        <button type="button" class="btn-primary" data-bp-action="use">${escapeHtml(t("shell.blueprint.usePlan"))}</button>
      </div>`;
    host.querySelector('[data-bp-action="use"]')?.addEventListener("click", () => {
      captureInputs();
      if (working.learningObjectives.length === 0) {
        showToast(t("shell.blueprint.objectivesRequired"), "error");
        return;
      }
      const blueprintJson = JSON.stringify(working);
      document.getElementById("dialogGenerate")?.close();
      confirmAndGenerate(ctx.moduleTitle, ctx.existingModuleId, ctx.sourceMaterial, ctx.certLevel, ctx.locale, ctx.generationMode, blueprintJson, ctx.scenarioMode, ctx.freetextOnly);
    });
    host.querySelector('[data-bp-action="regenerate"]')?.addEventListener("click", () => {
      captureInputs();
      if (hasManualEdits && !window.confirm(t("shell.blueprint.regenerateWarning"))) return;
      generateBlueprintAndConfirm(ctx.moduleTitle, ctx.existingModuleId, ctx.sourceMaterial, ctx.certLevel, ctx.locale, ctx.generationMode, ctx.scenarioMode, ctx.freetextOnly);
    });

    const editor = host.querySelector(".bp-editor");
    if (!editor) return;
    editor.addEventListener("input", (e) => {
      hasManualEdits = true;
      // B4 (#451) a11y: keep remove-button aria-label in sync with the input value so the
      // announced text matches what's visible. Without this, screen readers would read the
      // stale label from initial render.
      const target = e.target;
      if (target?.classList?.contains("bp-objective-input")) {
        const row = target.closest("[data-objective-index]");
        const btn = row?.querySelector(".bp-objective-remove");
        if (btn) {
          const idx = Number(row.dataset.objectiveIndex ?? 0) + 1;
          const value = String(target.value ?? "").trim();
          btn.setAttribute(
            "aria-label",
            value
              ? tf("shell.blueprint.removeObjectiveWithLabel", { label: value })
              : tf("shell.blueprint.removeObjectivePositional", { index: idx }),
          );
        }
      } else if (target?.classList?.contains("bp-topic-input")) {
        const row = target.closest("[data-topic-index]");
        const btn = row?.querySelector(".bp-topic-remove");
        if (btn) {
          const idx = Number(row.dataset.topicIndex ?? 0) + 1;
          const value = String(target.value ?? "").trim();
          btn.setAttribute(
            "aria-label",
            value
              ? tf("shell.blueprint.removeTopicWithLabel", { label: value })
              : tf("shell.blueprint.removeTopicPositional", { index: idx }),
          );
        }
      }
    });
    editor.addEventListener("click", (e) => {
      const target = e.target.closest("button");
      if (!target) return;
      hasManualEdits = true;
      if (target.classList.contains("bp-objective-remove")) {
        captureInputs();
        const idx = Number(target.dataset.index);
        working.learningObjectives.splice(idx, 1);
        renderAndWire();
      } else if (target.classList.contains("bp-topic-remove")) {
        captureInputs();
        const idx = Number(target.dataset.index);
        working.keyTopics.splice(idx, 1);
        renderAndWire();
      } else if (target.classList.contains("bp-add-objective")) {
        captureInputs();
        working.learningObjectives.push("");
        renderAndWire();
        const inputs = host.querySelectorAll(".bp-objective-input");
        inputs[inputs.length - 1]?.focus();
      } else if (target.classList.contains("bp-add-topic")) {
        captureInputs();
        working.keyTopics.push("");
        renderAndWire();
        const inputs = host.querySelectorAll(".bp-topic-input");
        inputs[inputs.length - 1]?.focus();
      }
    });
  };

  renderAndWire();
}

// B2 helpers — used by enterPreviewEditMode and regenerateCriteriaFromTask. Hoisted as
// function declarations so they're visible across the file. The chat-bubble criteria editor
// (openCriteriaEditor + renderEditableCriteria) was removed in v1.1.77 when B2 was moved into
// the preview pane / direct-edit flow — these two utilities are all that remained worth keeping.

function slugifyLabel(label) {
  if (typeof label !== "string") return null;
  const slug = label.trim().toLowerCase()
    .replace(/[æÆ]/g, "ae").replace(/[øØ]/g, "o").replace(/[åÅ]/g, "a")
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return slug || null;
}


async function confirmAndGenerate(moduleTitle, existingModuleId, sourceMaterial, certLevel, locale, generationMode, blueprint = null, scenarioMode = "auto", freetextOnly = false) {
  // #578: after the free-text draft is generated, FREETEXT_ONLY skips MCQ generation entirely and
  // flags the draft so saveDraftBundleInBackground emits a FREETEXT_ONLY version (no mcqSet).
  const onDraftReady = () => {
    if (freetextOnly) {
      sessionDraft = { ...(sessionDraft ?? {}), assessmentMode: "FREETEXT_ONLY", mcqQuestions: [] };
      // Rediger er skjemaet: tegn det på nytt fra utkastet, ikke forhåndsvisningen over det.
      if (activeTab === "edit") enterPreviewEditMode({ force: true }); else renderPreview();
      showDraftReadyActions();
    } else {
      askForMcqGeneration(sourceMaterial, certLevel, locale, generationMode);
    }
  };

  if (existingModuleId) {
    const capturedTitle = localizeValue(bundle?.module?.title) || existingModuleId;
    const levelKey = `shell.certLevel.${certLevel}`;
    const genLocale = locale;
    logBot(() =>
      `${escapeHtml(t("shell.generating.startingFor"))} <strong>${escapeHtml(capturedTitle)}</strong>…<br>` +
      `<span style="font-size:13px;color:var(--color-meta)">${escapeHtml(t("shell.certLevel.label"))}: ${escapeHtml(t(levelKey) || certLevel)} · ${escapeHtml(t("shell.locale.label"))}: ${escapeHtml(localeLabels[genLocale] ?? genLocale)}</span>`,
    );
    generateDraftInBackground(sourceMaterial, certLevel, locale, generationMode, onDraftReady, blueprint, scenarioMode);
    return;
  }

  // New module: create shell first, then generate
  const capturedTitle = moduleTitle;
  const slot = logProgress(() => `${t("shell.newModule.creating").replace(/\u2026$/, "")} \u00ab${moduleTitle}\u00bb\u2026`);
  slot.abortBtn.remove(); // creation is not abortable

  let newModule;
  try {
    // #918 sluttet å fylle tre språk med samme tekst. #930 legger til hvilket språk teksten
    // faktisk er skrevet i — en ren streng leses som bokmål, så en engelsk tittel ble lagret som
    // norsk.
    //
    // ⚠️ Fjerde og siste opprettelsessti. De tre andre ble rettet først, og bare denne testen
    // fanget at den fantes. Fire veier til samme endepunkt er én for mange.
    const body = await apiFetch(
      "/api/admin/content/modules",
      getHeaders,
      { method: "POST", body: JSON.stringify({ title: titleInContentLocale(moduleTitle), certificationLevel: certLevel }) },
    );
    newModule = body?.module ?? body;
  } catch (err) {
    logResolveSlot(
      slot,
      () => `${escapeHtml(t("shell.newModule.createError"))}<br><span style="font-size:13px;color:var(--color-meta)">${escapeHtml(t("shell.newModule.createErrorHint"))}</span>`,
      [
        // Etiketten sier hvor lenka går (#352).
        { labelKey: opphavFraUrl() ? "shell.module.backToCourse" : "shell.module.goToLibrary", action: tilOpphavEllerLista },
        { labelKey: "shell.action.retry", action: () => confirmAndGenerate(moduleTitle, null, sourceMaterial, certLevel, locale, generationMode, blueprint, scenarioMode, freetextOnly) },
        { labelKey: "shell.action.cancel", action: startIdle },
      ],
    );
    return;
  }

  selectedModuleId = newModule?.id ?? newModule?.moduleId;
  const capturedId = selectedModuleId;
  logResolveSlot(slot, () =>
    `${escapeHtml(t("shell.newModule.created"))} <strong>${escapeHtml(capturedTitle)}</strong>` +
    `<br><span style="font-size:13px;color:var(--color-meta)">ID: ${escapeHtml(capturedId)}</span>`,
  );

  sessionDraft = { title: moduleTitle, taskText: "", assessorExpectedContent: "", candidateTaskConstraints: "", assessmentBlueprint: blueprint ?? undefined, mcqQuestions: [], ...(freetextOnly ? { assessmentMode: "FREETEXT_ONLY" } : {}) };
  // QA 2026-08-16 round 3: the new-module flow set `selectedModuleId` and `sessionDraft` but never
  // loaded `bundle`, and `renderSettingsPanel` refuses without one. Before S3c that cost nothing —
  // the criteria were in Rediger. Now they are ONLY in Innstillinger, so the documented flow
  // "create a module, check the criteria, adjust one, then save" ended at "load a module to see
  // the settings". Attach the freshly created module's envelope so the tab works.
  //
  // Deliberately NOT loadModule(): that clears `sessionDraft`, which is the draft being generated.
  await attachBundleForNewModule(selectedModuleId);
  renderPreview();

  generateDraftInBackground(sourceMaterial, certLevel, locale, generationMode, onDraftReady, blueprint, scenarioMode);
}

/**
 * Load a just-created module's export envelope into `bundle`, leaving everything else alone.
 *
 * A brand-new module has no versions yet, so the envelope is nearly empty — but it is enough for
 * Innstillinger to render, which is the point: the criteria editor lives there now, and the author
 * is meant to be able to look at the criteria before the first save.
 *
 * Failure is silent and non-fatal: the panel falls back to "load a module", which is what it did
 * before. Generation must not be blocked by a settings panel that could not be drawn.
 */
async function attachBundleForNewModule(moduleId) {
  if (!moduleId) return;
  // QA round 4: `loadModule` was the only path that cleared the settings panel state, and this one
  // deliberately bypasses it. Visiting module A's settings, going back to idle and creating module
  // B therefore showed A's criteria on B — and leaving the tab synced them into B's draft. The
  // state belongs to whichever module the panel last drew; a different module means none of it.
  settingsTab.resetSettingsPanelState();
  try {
    const exportData = await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/export`, getHeaders);
    bundle = exportData?.moduleExport ?? bundle;
  } catch {
    // Left as it was.
  }
}

function askForMcqGeneration(sourceMaterial, certLevel, locale, generationMode) {
  // Antallene ble valgt i «Generer innhold»-dialogen; ingen spørsmål her.
  const counts = pendingMcqCounts ?? { questionCount: 5, optionCount: 4 };
  pendingMcqCounts = null;
  generateMcqInBackground(sourceMaterial, certLevel, locale, generationMode, counts.questionCount, counts.optionCount, () => showDraftReadyActions({ quiet: true }));
}

// Auto-generate criteria into sessionDraft so the preview pane shows them during
// creation (before save). B2 (#449 redesign) made criteria "content" — they belong in the
// preview pane, not gated behind save+publish+reopen. Fires once per session-draft when:
//   - sessionDraft exists with taskText + assessor (otherwise LLM has nothing to work with)
//   - sessionDraft.criteria not already set (idempotent — an edit may pre-populate it)
// On success, sessionDraft.criteria becomes the storage-shape record that saveDraftBundle
// then POSTs as a new RubricVersion (the "explicit criteria" branch, not ensure-rubric).
async function populateSessionDraftCriteriaInBackground() {
  if (!sessionDraft) return;
  if (sessionDraft.criteria) return;
  // #1104: bare når modulen IKKE har kriterier fra før. Etter «Be om endring» eller «Oversett» på en
  // modul med kriterier ble det laget nye her, og lagringen sendte dem med (inlineRubric) — de
  // lagrede, også håndredigerte, ble byttet ut uten å spørre, og de nye fantes bare på ett språk.
  // Nå beholdes de; er teksten vesentlig endret, spør #928 etter lagringen (offerCriteriaRefresh).
  if (Object.keys(bundle?.selectedConfiguration?.rubricVersion?.criteria ?? {}).length > 0) return;
  // translateLocalizedText returns a locale MAP, so String() on it produced the literal
  // "[object Object]" - and the criteria generator was asked to build a rubric for a task it
  // never saw. localizeValue picks the text for the active locale, which is what was meant.
  const taskText = localizeValue(sessionDraft.taskText ?? "").trim();
  const assessorText = localizeValue(sessionDraft.assessorExpectedContent ?? "").trim();
  if (!taskText || !assessorText) return;
  const constraintsText = localizeValue(sessionDraft.candidateTaskConstraints ?? "").trim();

  let blueprintObject = null;
  const bp = sessionDraft.assessmentBlueprint ?? bundle?.selectedConfiguration?.moduleVersion?.assessmentBlueprint;
  if (bp) {
    if (typeof bp === "string") {
      try { blueprintObject = JSON.parse(bp); } catch { blueprintObject = null; }
    } else if (typeof bp === "object") {
      blueprintObject = bp;
    }
  }

  criteriaGenerationInFlight = true;
  // QA round 6: captured BEFORE the call. The author can switch UI language while generation runs,
  // and tagging the reply with the live locale files English text as Norwegian — which then looks
  // like a translation that exists.
  const generationLocale = contentLocale;
  // #926: never repaint over an open Rediger form. `renderPreview` writes straight into
  // `previewContent.innerHTML`, so an unconditional repaint here would throw away whatever the
  // author had typed — content changing without the author asking, by a job nobody saw start.
  //
  // The completion handler at the bottom already makes exactly this distinction. It only ever
  // held for the way OUT; the way IN had no guard at all.
  if (!isEditFormOpen()) renderPreview();
  try {
    const result = await apiFetch("/api/admin/content/generate/rubric", getHeaders, {
      method: "POST",
      body: JSON.stringify({
        taskText,
        assessorExpectedContent: assessorText,
        candidateTaskConstraints: constraintsText || undefined,
        certificationLevel: certificationLevelForGeneration(),
        locale: generationLocale,
        ...(blueprintObject ? { blueprint: blueprintObject } : {}),
      }),
    });
    const generated = Array.isArray(result?.rubric?.criteria) ? result.rubric.criteria : [];
    const record = criteriaTools.llmCriteriaArrayToStorageRecord(generated, generationLocale);
    // QA round 7: the author can open Innstillinger while this is in flight and edit the criteria,
    // and those edits are synced into the draft as they are made. Overwriting the draft here threw
    // them away — and because the sync also used to move the dirty baseline, the guard below then
    // saw a "clean" editor and replaced it with the generated list too. Their work wins.
    if (sessionDraft && Object.keys(record).length > 0 && !settingsTab.settingsCriteriaEdited()) {
      sessionDraft = { ...sessionDraft, criteria: record };
    }
  } catch {
    // Silent fail — save-time ensure-rubric will still produce a rubric. Users just won't
    // see the criteria in preview until after save in that case.
  } finally {
    criteriaGenerationInFlight = false;
    // An open edit form must not be re-rendered (it would wipe the typed text); it is told through
    // criteriaReadyCallback instead, so its placeholder becomes editor cards. The edit-mode state
    // is read from the live DOM — the pane element itself is scoped inside enterPreviewEditMode.
    const previewPaneNow = document.querySelector(".preview-pane");
    const inEditMode = previewPaneNow?.classList.contains("preview-pane--editing");
    if (inEditMode) {
      if (criteriaReadyCallback && sessionDraft?.criteria) {
        criteriaReadyCallback(sessionDraft.criteria);
      }
    } else {
      renderPreview();
    }
    // QA 2026-08-16 round 3: since S3c the criteria live in Innstillinger, and its editor state is
    // seeded ONCE — on the first render. An author who opened Innstillinger while generation was
    // still running seeded it to an empty list, and this completion only re-rendered the preview.
    // The panel then kept showing "no criteria" over a draft that had them, and would have saved
    // that emptiness. Discard the stale seed so the next render reads the generated criteria.
    // ...but ONLY when the author has not started editing. QA round 4: an unconditional reset
    // erased criteria they had added or changed while generation was still running — trading one
    // silent loss for another. If the editor is dirty, their work wins and the generated criteria
    // stay on the draft, where the save still reads them.
    if (sessionDraft?.criteria && !settingsTab.settingsCriteriaEdited()) {
      settingsTab.resetLocaleBoundState();
      if (activeTab === "settings") settingsTab.renderSettingsPanel();
      // #926 §6 krav 2: dette er selve tilfellet saken beskriver. Kriteriene er generert
      // asynkront og ligger nå i Innstillinger; står forfatteren i Rediger, kom de uten et
      // eneste tegn. Merkingen er betinget av `activeTab` inne i `markTabAttention`, så den
      // uteblir når panelet er synlig — der endringen allerede kan ses.
      markTabAttention("settings");
    }
  }
}

function showDraftReadyActions({ quiet = false } = {}) {
  sessionState = "draft-pending";
  // Kick off criteria-generation in the background so the preview shows them.
  // Idempotent — does nothing if sessionDraft.criteria is already populated.
  populateSessionDraftCriteriaInBackground();
  // A freshly generated draft lands on Rediger, and Rediger is editable — the invariant has to
  // hold on the new-module flow too, or the tab is editable everywhere except where a new author
  // meets it first.
  if (activeTab === "edit" && !isEditFormOpen() && (bundle || sessionDraft)) enterPreviewEditMode();
  const model = deriveShellDraftReadyActionModel({ hasSelectedModule: !!selectedModuleId });
  const actionMap = {
    revise: { labelKey: "shell.draftReady.editInChat", action: () => openReviseDialog() },
    restart: { labelKey: "shell.draftReady.restart", action: startIdle },
    saveDraft: { labelKey: "shell.draftReady.saveDraft", action: saveDraftBundleInBackground },
  };
  // The message is conversation and stays in the log; the actions go to the fixed bar, where they
  // do not sink out of reach as the log grows. `quiet`: et tomt nytt element har ikke noe utkast
  // å melde om.
  // Ingen egen «utkastet er klart»-melding her: flyten som la utkastet inn har alt sagt det
  // (commitOrProposeGenerated). To toaster om det samme var støy (stage 17.09).
  if (!quiet) newModulePlaceholder = false;
  const actions = model.actionKeys.map((key) => actionMap[key] && { key, ...actionMap[key] }).filter(Boolean);
  // Produkteier 13.09 (stage-funn): med et utkast sto bare «Be om endring» igjen — ingen vei til
  // kilder eller generering. Generer innhold (og Generer spørsmål når typen har flervalg) er alltid
  // med; dialogen henter type og nivå fra Innstillinger.
  actions.push({ key: "generateContent", labelKey: "shell.module.generateContent", action: () => openGenerateDialog() });
  if (effectiveModuleMode() !== "FREETEXT_ONLY") {
    actions.push({ key: "generateMcq", labelKey: "shell.module.generateMcq", action: () => openGenerateDialog({ mcqOnly: true }) });
  }
  renderWorkspaceActions(actions);
}






// ---------------------------------------------------------------------------
// Nav / version / locale
// ---------------------------------------------------------------------------

function renderWorkspaceNavigation() {
  if (!workspaceNav) return;
  const roles = activeUserRoles.join(",") || participantRuntimeConfig.identityDefaults?.roles?.join(",") || "SUBJECT_MATTER_OWNER";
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
  // #787 QA r3: role-gate the content-area sub-nav's Kalibrering link (same accessRoles as the
  // calibration workspace) so the Samtale editor shows the same top menu as courses/sections.
  const navKalibrering = document.getElementById("navKalibrering");
  if (navKalibrering) {
    const calibrationRoles = ["SUBJECT_MATTER_OWNER", "ADMINISTRATOR"];
    const current = new Set(activeUserRoles.length ? activeUserRoles : (participantRuntimeConfig.identityDefaults?.roles ?? []));
    navKalibrering.hidden = !calibrationRoles.some((role) => current.has(role));
  }
}

// Translates static text that lives in the HTML source (not rendered by chat flow).
function translatePageStaticText() {
  // #1173: HTML-en sier lang="en-GB"; uten dette leste skjermleseren norske menyer med engelsk uttale.
  document.documentElement.lang = menuLocale();
  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(key);
  }
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) {
    const key = el.getAttribute("data-i18n-placeholder");
    if (key) el.placeholder = t(key);
  }
  // #896 S1: accessible names need translating too. Without this an aria-label stays in
  // whatever language it was authored in, so a screen reader announces a Norwegian group
  // name around English tabs.
  for (const el of document.querySelectorAll("[data-i18n-aria-label]")) {
    const key = el.getAttribute("data-i18n-aria-label");
    if (key) el.setAttribute("aria-label", t(key));
  }
}


function populateUiLocaleSelect() {
  if (!uiLocaleSelect) return;
  uiLocaleSelect.innerHTML = "";
  for (const loc of supportedLocales) {
    const opt = document.createElement("option");
    opt.value = loc;
    opt.textContent = localeLabels[loc] ?? loc;
    opt.selected = loc === currentLocale;
    uiLocaleSelect.appendChild(opt);
  }
  uiLocaleSelect.addEventListener("change", () => {
    const chosen = uiLocaleSelect.value;
    if (!supportedLocales.includes(chosen)) return;
    // #896 S6 QA: switching UI language re-renders the settings panel further down, which destroys
    // the DOM-only inputs. This is the second exit from Innstillinger and it had no guard at all —
    // a typed validity date vanished the instant the language changed. Ask before, and put the
    // selector back if the author says no.
    //
    // #920: and the same for Rediger. `renderPreview()` further down rebuilds the pane the edit
    // form is built INTO, so an open form's fields are just as DOM-only as the settings inputs —
    // the guard was simply asking about the wrong tab.
    if (!confirmLocaleSwitchDiscard()) {
      uiLocaleSelect.value = currentLocale;
      return;
    }
    localStorage.setItem("participant.locale", chosen);
    currentLocale = chosen;
    // QA 2026-08-16: the criteria editor holds the text of ONE language plus the locale it was
    // read in, and it only seeds itself when the state is null. Switching language therefore left
    // the previous language's text on screen, tagged with the previous language — so a "Norwegian"
    // edit was merged into the English locale. The guard above has already established that there
    // is nothing unsaved to lose, so discarding and re-seeding is safe.
    //
    // Round 5: the folded-section cache had to go too, and this is the dangerous case. Its values
    // were typed in the OLD language; leaving them behind laid English text over a Norwegian field
    // the moment the section was reopened, and the next save filed it as `nb`.
    //
    // Round 7: but NOT `settingsTab.discardSettingsEdits()`, which also rolls the draft back to what it held
    // before the panel opened. Criteria already absorbed into a draft are the author's work, not
    // something they asked to throw away — the guard above only established that nothing is at
    // risk of being LOST, which is true precisely because the draft is keeping it.
    settingsTab.resetLocaleBoundState();
    // The content language does NOT follow. Stage-tilbakemelding 2026-08-17: it used to, until the
    // author touched the selector — after which it silently stopped, with nothing on screen saying
    // so. Changing the menu language now changes the menus; the content stays in the language it
    // is written in, which is the only rule that can be stated in one sentence.
    // Direkte redigering bygges INN i forhåndsvisningsruten, så renderPreview() river den — åpne
    // skjemaet igjen etterpå (rapportert fra stage 13.08: man havnet i lesemodus uten vei videre).
    const wasEditing = !!document.getElementById("previewEditConfirm");
    const wasDirty = hasOpenEditForm();
    translatePageStaticText();
    // Hodet (form-page.js) bygges fra t(): tegn det på nytt, og legg fanemerkingen (#926) tilbake —
    // suffikset i aria-label er også oversatt tekst.
    formPage?.render();
    for (const tab of tabAttention) {
      const button = formPage?.tabButton(tab);
      if (button) button.dataset.attention = "1";
      applyTabAttentionLabel(tab);
    }
    renderPreview();
    renderWorkspaceNavigation();
    // #896 S3b: the settings panel is built in JS, so translatePageStaticText cannot reach it.
    // Without this the module types, the "missing component" reasons and the save button stay
    // in the previous language while the page around them switches.
    settingsTab.renderSettingsPanel();
    // Handlingsraden og merkene i hodet bygges også i JS (#1046): tegn dem om med samme valg.
    renderWorkspaceActions(workspaceActionChoices);
    // #1173 (rest): eierpanelet tegnes bare når modulen byttes (vakta på `dataset.moduleId`), så det sto på det forrige
    // språket til noen klikket i det. Glem hvilken modul det ble tegnet for, så updateStateRail tegner det på nytt.
    const ownerHost = document.getElementById("moduleOwnerPanelHost");
    if (ownerHost) ownerHost.dataset.moduleId = "";
    updateStateRail();
    if (wasEditing) {
      enterPreviewEditMode({ force: true });
      // Feltene fylles fra det nye språket. Det som var skrevet i det forrige — og ikke bekreftet
      // — er borte, og det skal man få vite, ikke oppdage.
      if (wasDirty) {
        logBot(() => escapeHtml(t("shell.directEdit.localeSwitched")));
        showToast(t("shell.directEdit.localeSwitched"), "warning");
      }
    }
  });
}

async function loadConsoleConfig() {
  try {
    const body = await getConsoleConfig();
    if (body) {
      participantRuntimeConfig = {
        ...participantRuntimeConfig,
        ...body,
        navigation: { ...participantRuntimeConfig.navigation, ...(body?.navigation ?? {}) },
        identityDefaults: { ...participantRuntimeConfig.identityDefaults, ...(body?.identityDefaults ?? {}) },
      };
    }
  } catch {
    // use defaults
  }

  try {
    const me = await apiFetch("/api/me", getHeaders);
    activeUserRoles = Array.isArray(me?.user?.roles) ? me.user.roles : [];
  } catch {
    activeUserRoles = [];
  }
  renderWorkspaceNavigation();
  if (workspaceNav) {
    fetchQueueCounts(getHeaders).then((counts) => applyNavReviewBadge(workspaceNav, counts)).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
async function initShell() {
  populateUiLocaleSelect();
  translatePageStaticText();
  // #1119: en melding lagt i kø av siden som navigerte hit (modulimporten) — som kurssiden (#1095).
  flushQueuedToast();
  // #1170: åpnet rett fra kurset? Da merkes oppføringen, og «← Tilbake til kurset» går ett steg tilbake.
  // Uten kurs: åpnet rett fra modullista? Da går hodets tilbake ett steg tilbake dit.
  if (opphavFraUrl()) markIfOverCourse(opphavFraUrl());
  else markIfOverListPage("/admin-content");
  createModuleFormPage();
  applyTabState(activeTab);
  renderPreview();
  loadVersion(appVersionLabel);
  await loadConsoleConfig();

  // Path-based moduleId: /admin-content/module/:moduleId/conversation
  const pathModuleId = window.location.pathname.match(/\/admin-content\/module\/([^/]+)\//)?.[1] ?? null;
  const queryModuleId = new URLSearchParams(location.search).get("moduleId");
  const autoModuleId = pathModuleId ?? queryModuleId;
  const resumeEditing = new URLSearchParams(location.search).get("resumeEditing") === "1";
  // #1046 A1: /module/new — et tomt element. Modulen lages på tjeneren ved første Lagre.
  if (autoModuleId === "new") {
    startNewEmptyModule();
    return;
  }
  if (autoModuleId) {
    await loadModule(autoModuleId, { resumeEditing });
    // #1169 skive 4: «Publiser» / «Publiser utkastet» i modullista åpner modulen med `?publish=1`. Flagget fjernes, så en omlasting
    // ikke spør på nytt. QA 2.190.0: adressen med flagget kan komme tilbake fra nettleserens historikk eller et bokmerke, og ingenting
    // publiseres uten at et menneske klikker — sida spør derfor først i sin egen dialog, og så kjøres hodets Publiser med sine
    // spørsmål. Er det ingenting å publisere (lista var gammel), sier sida det i stedet for å gjøre ingenting.
    const params = new URLSearchParams(location.search);
    if (params.has("publish")) {
      params.delete("publish");
      const query = params.toString();
      // #1170: `history.state` står (merket i return-to.js).
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
      const publish = workspaceActionChoices.find((choice) => choice.key === "publish");
      if (!publish) {
        showToast(t("shell.module.publishNothing"), "info");
      } else {
        const title = localizeValue(bundle?.module?.title) || autoModuleId;
        const label = bundle?.module?.activeVersionId ? t("courses.draft.publishAction") : t("ui.action.publish");
        const confirmed = await confirmLifecycleStep({
          kind: "publish",
          title: tf("shell.module.publishFromListTitle", { title }),
          text: t("shell.module.publishFromListText"),
          confirmLabel: label,
          t,
          returnFocusTo: document.querySelector('#moduleFormHead [data-ws-key="publish"]'),
        });
        if (confirmed) publish.action?.();
      }
    }
    return;
  }

  startIdle();
}

// ---------------------------------------------------------------------------
// #1046 punkt 2: Innstillinger-fanen bor i admin-content-settings-tab.js. Den får tilstanden som
// get/set-egenskaper (så begge sider ser samme verdi) og skallets funksjoner som referanser.
// ---------------------------------------------------------------------------
const criteriaTools = createCriteriaTools({
  get sessionDraft() { return sessionDraft; }, set sessionDraft(v) { sessionDraft = v; },
  get selectedModuleId() { return selectedModuleId; },
  get bundle() { return bundle; },
  get contentLocale() { return contentLocale; },
  get currentBlueprintHash() { return currentBlueprintHash; },
  t, tf, logProgress, logResolveSlot, apiErrorText, getHeaders, loadModule, renderPreview, refreshBlueprintHash, getActiveBlueprint, slugifyLabel, certificationLevelForGeneration,
  saveDraftBundleInBackground,
  unsavedOutsideDraft,
  offerCriteriaRefresh,
});

const publishFlow = createPublishFlow({
  get sessionDraft() { return sessionDraft; }, set sessionDraft(v) { sessionDraft = v; },
  get previewDraft() { return previewDraft; }, set previewDraft(v) { previewDraft = v; },
  get latestSavedModuleVersionId() { return latestSavedModuleVersionId; }, set latestSavedModuleVersionId(v) { latestSavedModuleVersionId = v; },
  get selectedModuleId() { return selectedModuleId; },
  get bundle() { return bundle; },
  get contentLocale() { return contentLocale; },
  t, tf, logBot, logProgress, logResolveSlot, announceStatus, apiErrorText, getHeaders, loadModule, saveDraftBundleInBackground, showModuleActions, startDirectEditFlow, commitSessionDraftPatch,
});

const settingsTab = createSettingsTab({
  get currentLocale() { return currentLocale; },
  get selectedModuleId() { return selectedModuleId; },
  get bundle() { return bundle; },
  get contentLocale() { return contentLocale; },
  get sessionDraft() { return sessionDraft; }, set sessionDraft(v) { sessionDraft = v; },
  get previewDraft() { return previewDraft; }, set previewDraft(v) { previewDraft = v; },
  get latestSavedModuleVersionId() { return latestSavedModuleVersionId; }, set latestSavedModuleVersionId(v) { latestSavedModuleVersionId = v; },
  get formPage() { return formPage; },
  // #1151 skive 3c: Innstillinger for en arkivert modul — lesbare, uten Lagre og uten «Gjenopprett» på versjonene.
  // #1165: også en annens modul (skrivebeskyttet) — samme sperre.
  get moduleArchived() { return moduleIsLocked(); },
  get newModulePlaceholder() { return newModulePlaceholder; }, set newModulePlaceholder(v) { newModulePlaceholder = v; },
  get LEVEL_SCOPE_DEFAULTS() { return LEVEL_SCOPE_DEFAULTS; },
  get CERTIFICATION_LEVELS() { return CERTIFICATION_LEVELS; },
  get SHELL_MCQ_ONLY_MIN_PERCENT() { return SHELL_MCQ_ONLY_MIN_PERCENT; },
  t, tf, logProgress, noteCriteriaNotTranslated, buildCriteriaRecordFromEditorState: criteriaTools.buildCriteriaRecordFromEditorState, announceStatus, applyTabState, dropBlankLocales, logResolveSlot, apiErrorText, loadModule, settingsSelectedMode, getHeaders, switchToTab, certificationLevelValue, localizeValue, wireCriteriaEditor: criteriaTools.wireCriteriaEditor, parsePercentInRange, refreshModuleHeaderState, applyFieldStateValue, fieldStateValue, buildDefaultSubmissionSchema, regenerateCriteriaFromTask: criteriaTools.regenerateCriteriaFromTask,
});

initShell().catch(() => {
  startIdle();
});
