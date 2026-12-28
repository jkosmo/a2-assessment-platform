import { renderWorkspaceNavigationWithProfile } from "/static/workspace-nav.js";
import { moduleVersionLabel } from "/static/version-label.js";
import { applyIdentityDefaults as delApplyIdentityDefaults } from "/static/identity-defaults.js";
import { renderRolePresetControl as delRenderRolePresetControl } from "/static/role-preset-control.js";
import { runWithBusyButton } from "/static/busy-button.js";
import { pickLocalizedText, resolveInitialLocale } from "/static/i18n-locale.js";
import { localizeDecisionReason } from "/static/decision-reason.js";
import { apiErrorCode, apiErrorStatus, describeApiError } from "/static/api-error.js";
import {
  buildHeadline,
  planRows,
  readDetailsOpen,
  resolveOutcome,
  writeDetailsOpen,
} from "/static/result-summary.js";
import { createNumberFormatter, createDateTimeFormatter } from "/static/format-display.js";
const formatDateTime = createDateTimeFormatter(() => currentLocale);
const formatNumber = createNumberFormatter(() => currentLocale);
import { escapeHtml as escapeHtmlP } from "/static/html-escape.js";
import { renderCourseProgress, launchCourseBoatCelebration, COURSE_BOAT_CELEBRATION_MS } from "/static/course-progress-boat.js";
import { sanitizeSectionHtml } from "/static/sanitize.js";
import { certLevelKey, localizeCertLevel } from "/static/cert-level.js";
import { setSectionLocked } from "/static/section-lock.js";
import { mountDiscussionPanel } from "/static/discussion-panel.js";
import { localeLabels, supportedLocales, translations } from "/static/i18n/participant-translations.js";
import { apiFetch, buildConsoleHeaders, getConsoleConfig, fetchQueueCounts, applyNavReviewBadge, hydrateContentAssetImages } from "/static/api-client.js";
import { initConsentGuard } from "/static/consent-guard.js";
import { hideLoading, showEmpty, showLoading } from "/static/loading.js";
import {
  OUTCOME_FAILED,
  OUTCOME_PASSED,
  OUTCOME_PENDING,
  deriveOutcome,
  hasPassingDecision,
  isAppealableFail,
  isSettledPass,
  outcomeClass as outcomeClassFor,
} from "/static/outcome.js";
import { showToast } from "/static/toast.js";
import { setHidden } from "/static/dom-visibility.js";
import { buildCriteriaPanel, buildCriterionScoreList } from "/static/assessment-criteria.js";
import { groupCoursesByTheme, hasAnyTheme } from "/static/course-theme-groups.js";
import {
  buildParticipantUrl,
  findSequenceEntry,
  itemOfOpenEntry,
  readParticipantLocation,
  sameParticipantItem,
} from "/static/participant-location.js";
import {
  buildModuleCardViewModels,
  courseRetakeApplies,
  deriveParticipantFlowGateState,
  aiReviewRoutingLive,
  AI_DECLARATION_DRAFT_KEY,
  markCourseModuleStarted,
  courseStillRequiresRetake,
  earlierResultToShow,
  isAssessmentResultReady,
  findMatchingPreset,
  parseDraftEnvelope,
  pruneExpiredModuleDrafts,
  resolveRoleSwitchState,
  resolveWorkspaceNavigationItems,
  resolveSelectedModule,
  upsertModuleDraft,
  orphanedDraftTexts,
  // #992: kurssekvensens tilgjengelighets- og ferdig-predikater. Se modulen for hvorfor de
  // bor der og ikke her: de er rene funksjoner, og skal kunne testes som det.
  isEntryAvailable,
  isEntryDone,
  isEntryOutstanding,
  resumableMcqDraft,
  classifyMcqResume,
} from "/static/participant-console-state.js";

const output = document.getElementById("output");
const outputStatus = document.getElementById("outputStatus");
const debugOutputSection = document.getElementById("debugOutputSection");
const previewModeBanner = document.getElementById("previewModeBanner");
const previewModeMessage = document.getElementById("previewModeMessage");
const moduleList = document.getElementById("moduleList");
const mcqQuestions = document.getElementById("mcqQuestions");
const localeSelect = document.getElementById("localeSelect");
const rolesInput = document.getElementById("roles");
const workspaceNav = document.getElementById("workspaceNav");
const mockRolePresetContainer = document.getElementById("mockRolePresetContainer");
const mockRolePresetSelect = document.getElementById("mockRolePreset");
const mockRolePresetHint = document.getElementById("mockRolePresetHint");

const selectedModuleIdInput = document.getElementById("selectedModuleId");
const selectedModuleDisplay = document.getElementById("selectedModuleDisplay");
const selectedModuleTitle = document.getElementById("selectedModuleTitle");
const selectedModuleDescription = document.getElementById("selectedModuleDescription");
const selectedModuleStatus = document.getElementById("selectedModuleStatus");
const selectedModuleBrief = document.getElementById("selectedModuleBrief");
const selectedModuleTaskText = document.getElementById("selectedModuleTaskText");
const selectedModuleCandidateConstraintsSection = document.getElementById("selectedModuleCandidateConstraintsSection");
const selectedModuleCandidateTaskConstraints = document.getElementById("selectedModuleCandidateTaskConstraints");
const selectedModuleCriteria = document.getElementById("selectedModuleCriteria");
const submissionIdLabel = document.getElementById("submissionId");
const attemptIdLabel = document.getElementById("attemptId");
// #940: flytkrommet rundt resultatet. Se `applyResultChrome`.
const attemptIdLine = document.getElementById("attemptIdLine");
const submissionIdLine = document.getElementById("submissionIdLine");
const resultSummaryLabel = document.getElementById("resultSummaryLabel");
const appealIdLabel = document.getElementById("appealId");
const appVersionLabel = document.getElementById("appVersion");
const resultSummary = document.getElementById("resultSummary");
const historySummary = document.getElementById("historySummary");
const draftStatus = document.getElementById("draftStatus");
const draftBrowserNote = document.getElementById("draftBrowserNote");
const loadMeButton = document.getElementById("loadMe");
const loadModulesButton = document.getElementById("loadModules");
const createSubmissionButton = document.getElementById("createSubmission");
const submitMcqButton = document.getElementById("submitMcq");
const loadHistoryButton = document.getElementById("loadHistory");
const submissionFieldsContainer = document.getElementById("submissionFields");
const orphanedDraftPanel = document.getElementById("orphanedDraftTexts");
const ackCheckbox = document.getElementById("ack");
// #475: pre-submit attestation group — responsibility tile + KI declaration (config-gated).
const attestGroup = document.getElementById("attestGroup");
const ackTile = document.getElementById("ackTile");
const aiDeclarationBlock = document.getElementById("aiDeclaration");
const aiDeclarationOptions = document.getElementById("aiDeclarationOptions");
const aiDeclarationHowtoWrap = document.getElementById("aiDeclarationHowtoWrap");
const aiDeclarationText = document.getElementById("aiDeclarationText");
const aiDeclarationHint = document.getElementById("aiDeclarationHint");
const appealReasonInput = document.getElementById("appealReason");
const assessmentSection = document.getElementById("assessmentSection");
const appealSection = document.getElementById("appealSection");
const submissionSection = document.getElementById("submissionSection");
const mcqSection = document.getElementById("mcqSection");
const moduleSelectionHint = document.getElementById("moduleSelectionHint");
const submissionValidationHint = document.getElementById("submissionValidationHint");
const assessmentGateHint = document.getElementById("assessmentGateHint");
const checkAssessmentHint = document.getElementById("checkAssessmentHint");
const assessmentProgressStatus = document.getElementById("assessmentProgressStatus");
const assessmentProgressSeconds = document.getElementById("assessmentProgressSeconds");
const appealGateHint = document.getElementById("appealGateHint");
const appealSubmittedStatus = document.getElementById("appealSubmittedStatus");
const appealNextSteps = document.getElementById("appealNextSteps");
const queueAssessmentButton = document.getElementById("queueAssessment");
const checkAssessmentButton = document.getElementById("checkAssessment");
const checkResultButton = document.getElementById("checkResult");
const createAppealButton = document.getElementById("createAppeal");
const resetSubmissionFlowButton = document.getElementById("resetSubmissionFlow");
const historySection = document.getElementById("historySection");
const submissionAckLabel = ackCheckbox?.closest("label") ?? null;
const submissionIdRow = submissionIdLabel?.parentElement ?? null;

const submissionValidationTargets = [
  { fieldElement: selectedModuleDisplay, hintElement: moduleSelectionHint },
  { fieldElement: ackCheckbox },
];
const rawDebugEnabled = new URLSearchParams(window.location.search).get("debug") === "1";
const previewModeEnabled = new URLSearchParams(window.location.search).get("preview") === "1";
const PARTICIPANT_PREVIEW_STORAGE_KEY = "adminContent.participantPreview.v1";
const COMPLETED_MODULE_STATUSES = new Set(["COMPLETED"]);

let currentQuestions = [];
// #1160: versjonen innleveringen og flervalgsforsøket ble startet på. Står i kladden, så et forsøk på en eldre versjon ikke
// fortsettes etter at modulen er endret (andre spørsmål → avkrysningene ville vært svar på noe annet).
let mcqAttemptVersionId = null;
// #1160 (QA-porten): språket spørsmålene i forsøket ble hentet på. Avkrysningene lagres som alternativenes tekst, så et
// forsøk fortsettes på det samme språket — ellers ville «Beta» ikke funnet igjen «Bravo» etter et språkbytte.
let mcqAttemptLocale = null;
let currentLocale = resolveInitialLocale(supportedLocales);
// ⚠️ Anything `setLocale` touches MUST be declared here, with the boot state — not next to the code
// that uses it. setLocale runs during startup, so a `let` further down the file is still in its
// temporal dead zone and throws, which kills the whole script. This has now bitten twice (#893).
let courseDetailCache = {};        // courseId -> CourseDetail (resolved under the fetching locale)
let courseAccordionInitialized = false;
// #1158: elementet adressen ber om å åpne når kurset er tegnet (lenke, oppfriskning, fram/tilbake). Se openPendingItem.
let pendingItemOpen = null;
// #1216: diskusjonen som vises alene, uten kurset (`{ courseId, threadId }`). Se openSharedDiscussion.
let sharedDiscussion = null;
let sharedDiscussionRequest = 0;
// #1158: «Lukk» gikk ett steg tilbake i historikken. Popstate-en som kommer etterpå, er vår egen.
let awaitingCloseBack = false;
let latestResult = null;
// #549: ensures the pass celebration (confetti + banner) fires once per submission, not on every
// result poll. Reset when the module context changes / a new submission starts.
let celebrationShown = false;
let latestHistory = null;
let participantRuntimeConfig = {
  authMode: "mock",
  debugMode: true,
  mockRoleSwitchEnabled: true,
  mockRolePresets: [],
  navigation: { items: [] },
  drafts: {
    storageKey: "participant.moduleDrafts.v1",
    ttlMinutes: 240,
    maxModules: 30,
  },
  appealWorkspace: {
    availableStatuses: ["OPEN", "IN_REVIEW", "RESOLVED"],
    defaultStatuses: ["OPEN", "IN_REVIEW"],
  },
  flow: {
    autoStartAfterMcq: true,
    pollIntervalSeconds: 2,
    maxWaitSeconds: 90,
  },
  // #475: default OFF so the declaration UI stays dormant until the server enables it.
  aiInfluence: { enabled: false, shadowMode: true },
  identityDefaults: {
    participant: {
      userId: "participant-1",
      email: "participant@company.com",
      name: "Platform Participant",
      department: "Consulting",
      roles: ["PARTICIPANT"],
    },
  },
};
let roleSwitchState = resolveRoleSwitchState(participantRuntimeConfig);
let loadedModules = [];
let hasLoadedModules = false;
let selectedModuleId = "";
// #934 skive 5a-3: modulen er åpnet fra et kurs som sier at den må tas på nytt (`retakeRequired`). Står til et nytt vedtak kommer.
let courseRetakeModuleId = null;
let courseRetakeCourseId = null;
// #1140 etappe 1: kurset `loadedModules` ble hentet for. Kurset modulen åpnes fra, bestemmer hvilken versjon deltakeren får, så
// modullista hentes for kurset (`?courseId=`), og innleveringen sender det samme kurset. `null`: lista er hentet uten kurs, og
// serveren bruker reserven. Settes bare av `loadModulesForCourse`, sammen med lista.
let moduleContextCourseId = null;
// Løpenummer: bare svaret på den siste hentingen av modullista tas i bruk, og bare det siste klikket på en modul i et kurs åpner.
let moduleListFetchSeq = 0;
let courseModuleOpenSeq = 0;
let autosaveTimer = null;
let flowState = {
  hasSubmission: false,
  hasMcqSubmission: false,
  assessmentQueued: false,
  resultStatus: null,
  resultPassFail: null,
};
let latestAppeal = null;
let assessmentProgressKey = "assessment.progress.idle";
let assessmentProgressDetailKey = "";
let assessmentProgressDetailCountdown = null;
let autoAssessmentTicker = null;
let autoAssessmentSubmissionId = "";
let autoAssessmentElapsedSeconds = 0;
let autoAssessmentNextPollInSeconds = 0;
let autoAssessmentRequestInFlight = false;

const defaultFieldBindings = [
  { id: "appealReason", key: "defaults.appealReason" },
];

const DEFAULT_SUBMISSION_FIELDS = [
  { id: "response", label: "Your answer", labelKey: "submission.rawText", type: "textarea", rows: 24, required: true },
];

let currentSubmissionFields = DEFAULT_SUBMISSION_FIELDS;


function t(key) {
  return translations[currentLocale][key] ?? translations["en-GB"][key] ?? key;
}

function tForLocale(locale, key) {
  return translations[locale]?.[key] ?? translations["en-GB"][key] ?? key;
}

function isLocaleObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function localizePreviewText(value) {
  if (typeof value === "string") {
    return value;
  }

  if (!isLocaleObject(value)) {
    return "";
  }

  return pickLocalizedText(value, currentLocale);
}

function shouldShowModuleDebugMeta() {
  return isRawDebugEnabled();
}

function normalizePreviewQuestions(questions) {
  if (!Array.isArray(questions)) {
    return [];
  }

  return questions
    .map((question, index) => {
      if (!question || typeof question !== "object") {
        return null;
      }

      const stem = localizePreviewText(question.stem).trim();
      const options = Array.isArray(question.options)
        ? question.options
          .map((option) => localizePreviewText(option).trim())
          .filter(Boolean)
        : [];

      if (!stem || options.length === 0) {
        return null;
      }

      return {
        id: typeof question.id === "string" && question.id.trim().length > 0 ? question.id : `preview-q-${index + 1}`,
        questionType: ["multiple", "order", "fill"].includes(question.questionType) ? question.questionType : "single",
        stem,
        options,
      };
    })
    .filter(Boolean);
}

function readParticipantPreviewPayload() {
  if (!previewModeEnabled) {
    return null;
  }

  const rawValue = localStorage.getItem(PARTICIPANT_PREVIEW_STORAGE_KEY);
  if (!rawValue) {
    return null;
  }

  try {
    const parsed = JSON.parse(rawValue);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function buildPreviewModuleFromPayload(payload) {
  const previewModule = payload?.module;
  if (!previewModule || typeof previewModule !== "object") {
    return null;
  }

  const title = localizePreviewText(previewModule.title).trim();
  if (!title) {
    return null;
  }

  return {
    id:
      typeof previewModule.id === "string" && previewModule.id.trim().length > 0
        ? previewModule.id.trim()
        : "draft-preview",
    title,
    description: localizePreviewText(previewModule.description).trim(),
    taskText: localizePreviewText(previewModule.taskText).trim(),
    assessorExpectedContent: localizePreviewText(previewModule.assessorExpectedContent).trim(),
    candidateTaskConstraints: localizePreviewText(previewModule.candidateTaskConstraints).trim(),
    previewQuestions: normalizePreviewQuestions(previewModule.questions),
    submissionSchema:
      previewModule.submissionSchema && typeof previewModule.submissionSchema === "object" && !Array.isArray(previewModule.submissionSchema)
        ? previewModule.submissionSchema
        : null,
  };
}

function setLocale(locale) {
  const previousLocale = currentLocale;
  currentLocale = supportedLocales.includes(locale) ? locale : "en-GB";
  localStorage.setItem("participant.locale", currentLocale);
  document.documentElement.lang = currentLocale;
  applyTranslations();
  if (previewModeEnabled) {
    loadPreviewModules({ notify: false });
  } else if (hasLoadedModules) {
    // Re-fetch modules so server-resolved titles and descriptions reflect the new locale.
    // Intentionally fire-and-forget — locale switch must not block or disrupt flow state.
    loadModulesForCourse(moduleContextCourseId)
      .then(({ applied }) => {
        // #1140: åpnet deltakeren en modul fra et annet kurs i mellomtiden, er den hentingen nyere, og den tegner selv.
        if (!applied) return;
        renderModules();
        renderSelectedModuleSummary();
      })
      .catch(() => {/* silent — stale titles are preferable to an error on locale switch */});
  }
  // #893: course titles are resolved SERVER-side per request (`localizeContentText` in
  // routes/courses.ts), so a cached CourseDetail belongs to the locale it was fetched under.
  // The cache is keyed by courseId alone, so without this the course list kept the previous
  // language until the participant happened to press "Last kurs" — which they have no reason to.
  refreshOpenCourseDetailsForLocale();
  setDefaultFieldValues(previousLocale, currentLocale);
  renderSubmissionFields(getSubmissionFields(resolveSelectedModule(loadedModules, selectedModuleId)));
  renderResultSummary(latestResult);
  renderHistorySummary(latestHistory);
}

function applyTranslations() {
  for (const element of document.querySelectorAll("[data-i18n]")) {
    const key = element.getAttribute("data-i18n");
    if (!key) {
      continue;
    }
    element.textContent = t(key);
  }

  applyOutputVisibility();
  if (!output.dataset.hasContent) {
    output.textContent = t("defaults.ready");
  }
  if (outputStatus && !outputStatus.dataset.hasContent) {
    outputStatus.textContent = t("defaults.ready");
  }
  if (!resultSummary.dataset.hasResult) {
    resultSummary.textContent = t("defaults.noResult");
  }
  // #767: «Min historikk» removed — guard the default-text seeding for the now-absent element.
  if (historySummary && !historySummary.dataset.hasHistory) {
    historySummary.textContent = t("defaults.noHistory");
  }

  renderModules();
  renderSelectedModuleSummary();
  renderRolePresetControl();
  renderWorkspaceNavigation();
  const selectedTitle = resolveSelectedModule(loadedModules, selectedModuleId)?.title ?? "";
  setDraftStatus(draftStatus.dataset.state ?? "none", selectedTitle);
  renderAssessmentProgress();
  renderAppealState();
  updateCreateSubmissionAvailability();
  renderFlowGating();
  applyPreviewModeUi();
}

function applyPreviewModeUi() {
  if (!previewModeBanner || !previewModeMessage) {
    return;
  }

  previewModeBanner.classList.toggle("hidden", !previewModeEnabled);
  if (!previewModeEnabled) {
    return;
  }

  previewModeMessage.textContent = t("preview.description");
  loadModulesButton.textContent = t("preview.reload");
  if (historySection) {
    historySection.classList.add("hidden");
  }
}

function isRawDebugEnabled() {
  return rawDebugEnabled;
}

function applyOutputVisibility() {
  if (debugOutputSection) {
    debugOutputSection.hidden = !isRawDebugEnabled();
  }
  output.hidden = !isRawDebugEnabled();
}

// #983: DENNE ER IKKE EN FEILOVERSETTER, OG SKAL IKKE BLI DET.
//
// `data.message` under ser ut som den samme feilen som resten av #983 rettet, men den er det ikke:
// `formatOutputStatus` er siste utvei i `summarizeParticipantResponse`, og den kjører bare på
// VELLYKKEDE svar. Feilveien går gjennom `humanizeApiError` FØR vi kommer hit — `log()` velger
// `humanized.headline` når det finnes et svar å oversette, og bare ellers oppsummeringen.
//
// ⚠️ Målt mot rutene deltakerkonsollet faktisk kaller (`/api/modules`, `/api/me`, `/api/submissions`,
// `/api/submissions/history`, `/api/courses`, `/api/courses/completions`, `/version`): ingen av dem
// legger `message` i et 2xx-svar. Grenen er en forsvarlig reserve for et vilkårlig svar i et
// feilsøkingskonsoll, ikke en vei serverens prosa når brukeren på i dag.
//
// Å sende den gjennom `describeApiError` ville vært feil medisin: den oversetteren slår opp en
// FEILKODE, og et vellykket svar har ingen. Skulle en rute en dag svare 2xx med prosa, er fiksen på
// SERVEREN — svaret trenger en nøkkel klienten kan slå opp, ikke en ferdig setning på ett språk.
function formatOutputStatus(data) {
  if (typeof data === "string") {
    return data;
  }
  if (data && typeof data === "object") {
    if (typeof data.message === "string" && data.message.trim().length > 0) {
      return data.message;
    }
    if (typeof data.status === "string" && data.status.trim().length > 0) {
      return `Status: ${data.status}`;
    }
    const preferredKeys = ["submission", "appeal", "history", "modules", "module", "assessment", "decision"];
    const matchedKey = preferredKeys.find((key) => key in data);
    if (matchedKey) {
      return `Updated: ${matchedKey}`;
    }
  }
  return "Request completed.";
}

function formatOutputDetail(data) {
  return typeof data === "string" ? data : JSON.stringify(data, null, 2);
}

function summarizeParticipantResponse(data) {
  if (typeof data === "string") {
    return data;
  }

  if (data?.selectedModule?.title) {
    return `${t("submission.selectedModule")}: ${data.selectedModule.title}`;
  }

  if (Array.isArray(data?.modules)) {
    return `${t("modules.title")}: ${data.modules.length}`;
  }

  if (data?.submission?.id && data?.mcqStarted?.attemptId) {
    return `${t("submission.create")}: ${data.submission.id}`;
  }

  if (data?.assessment?.latestJob || typeof data?.submissionStatus === "string") {
    return t("assessment.checkAssessment");
  }

  if (Array.isArray(data?.history)) {
    return `${t("history.title")}: ${data.history.length}`;
  }

  if (data?.appeal?.id) {
    return `${t("appeal.submittedPrefix")}: ${data.appeal.id}`;
  }

  if (data?.scoreComponents || data?.decision || typeof data?.status === "string") {
    return t("assessment.checkResult");
  }

  return formatOutputStatus(data);
}

function inferParticipantToastType(data) {
  if (typeof data === "string") {
    return "error";
  }

  if (data?.selectedModule) {
    return "info";
  }

  return "success";
}

function setDefaultFieldValues(previousLocale, nextLocale) {
  for (const field of defaultFieldBindings) {
    const element = document.getElementById(field.id);
    const previousDefault = tForLocale(previousLocale, field.key);
    const nextDefault = tForLocale(nextLocale, field.key);
    const englishDefault = tForLocale("en-GB", field.key);
    const currentValue = element.value;

    const shouldUpdate =
      !currentValue ||
      currentValue === previousDefault ||
      currentValue === englishDefault;

    if (shouldUpdate) {
      element.value = nextDefault;
    }
  }

  for (const field of currentSubmissionFields) {
    if (!field.defaultValueKey) continue;
    const element = submissionFieldsContainer.querySelector(`[data-field-id="${field.id}"]`);
    if (!element) continue;
    const previousDefault = tForLocale(previousLocale, field.defaultValueKey);
    const nextDefault = tForLocale(nextLocale, field.defaultValueKey);
    const englishDefault = tForLocale("en-GB", field.defaultValueKey);
    const currentValue = element.value;
    if (!currentValue || currentValue === previousDefault || currentValue === englishDefault) {
      element.value = nextDefault;
    }
  }

  updateCreateSubmissionAvailability();
}

function populateLocaleSelect() {
  localeSelect.innerHTML = "";
  for (const locale of supportedLocales) {
    const option = document.createElement("option");
    option.value = locale;
    option.textContent = localeLabels[locale] ?? locale;
    option.selected = locale === currentLocale;
    localeSelect.appendChild(option);
  }
}

// #525: a module taken by the participant is MCQ-only when its active version has no free-text
// assessment. Such modules skip the submission/free-text step entirely (module → MCQ → result).
function moduleIsMcqOnly(module) {
  return module?.assessmentMode === "MCQ_ONLY";
}

function selectedModuleIsMcqOnly() {
  return moduleIsMcqOnly(resolveSelectedModule(loadedModules, selectedModuleId));
}

// #578: FREETEXT_ONLY — free-text + LLM assessment, no MCQ. The participant fills in the free-text
// answer (like FREETEXT_PLUS_MCQ) but there is no MCQ section, and the assessment can run as soon
// as the submission exists (no MCQ gate).
function moduleIsFreetextOnly(module) {
  return module?.assessmentMode === "FREETEXT_ONLY";
}

function selectedModuleIsFreetextOnly() {
  return moduleIsFreetextOnly(resolveSelectedModule(loadedModules, selectedModuleId));
}

function getSubmissionFields(selectedModule) {
  // MCQ-only modules have no free-text deliverable — no submission fields to fill (#525).
  if (moduleIsMcqOnly(selectedModule)) {
    return [];
  }
  const schemaFields = selectedModule?.submissionSchema?.fields;
  if (Array.isArray(schemaFields) && schemaFields.length > 0) {
    return schemaFields.map((f) => ({
      id: f.id,
      label: f.label ?? f.id,
      type: f.type ?? "textarea",
      rows: f.type === "text" ? 1 : 9,
      required: f.required ?? false,
      ...(f.defaultValue !== undefined && f.defaultValue !== "" && { defaultValue: f.defaultValue }),
      ...(f.placeholder !== undefined && f.placeholder !== "" && { placeholder: f.placeholder }),
    }));
  }
  return DEFAULT_SUBMISSION_FIELDS;
}

function applySubmissionReadMode() {
  const readOnly = flowState.hasSubmission;
  for (const el of submissionFieldsContainer.querySelectorAll("[data-field-id]")) {
    el.readOnly = readOnly;
    el.classList.toggle("submission-field-readonly", readOnly);
    if (readOnly) {
      if (!el.dataset.editRows) {
        el.dataset.editRows = String(el.rows || 1);
      }
      el.rows = 1;
      el.setAttribute("aria-readonly", "true");
      syncSubmissionFieldReadHeight(el);
    } else {
      if (el.dataset.editRows) {
        el.rows = Number(el.dataset.editRows) || 1;
      }
      el.removeAttribute("aria-readonly");
      el.style.height = "";
      el.style.overflowY = "";
    }
  }

  // MCQ-only modules have no free-text deliverable, so the acknowledgement + draft + validation
  // affordances stay hidden regardless of read mode (#525).
  const mcqOnly = selectedModuleIsMcqOnly();
  const hideAck = readOnly || mcqOnly;
  if (ackCheckbox) {
    ackCheckbox.disabled = readOnly;
    // #975: `.inline{display:inline-block}` slår `hidden`-attributtet, så denne linja skjulte
    // ingenting — avkrysningsboksen ble bare usynlig fordi <label>-en rundt ble skjult (under).
    // En linje som ser ut som den gjør jobben, men ikke gjør den, er verre enn ingen linje.
    setHidden(ackCheckbox, hideAck);
  }
  if (draftStatus) draftStatus.hidden = hideAck;
  if (draftBrowserNote) draftBrowserNote.hidden = hideAck;
  if (submissionValidationHint) submissionValidationHint.hidden = hideAck;
  // #525: <label>-en rundt må skjules for seg — den er en egen boks med ramme, ikke bare et hylster
  // rundt avkrysningsboksen. #975: den brukte allerede style.display, som er riktig mekanisme;
  // setHidden gjør det samme og holder `hidden`-attributtet i takt.
  setHidden(submissionAckLabel, hideAck);
  // #475: the whole "Før du leverer" group (label + ack tile + KI) follows the ack's visibility.
  if (attestGroup) attestGroup.style.display = hideAck ? "none" : "";
  if (submissionIdRow) submissionIdRow.hidden = readOnly;
}

function syncSubmissionFieldReadHeight(textarea) {
  if (!textarea || textarea.tagName !== "TEXTAREA") {
    return;
  }
  textarea.style.height = "auto";
  textarea.style.overflowY = "hidden";
  textarea.style.height = `${Math.max(textarea.scrollHeight, 48)}px`;
}

function renderSubmissionFields(fields) {
  // Preserve any values already typed or restored from draft before wiping the container.
  const preserved = {};
  for (const el of submissionFieldsContainer.querySelectorAll("[data-field-id]")) {
    preserved[el.dataset.fieldId] = el.value;
  }

  submissionFieldsContainer.innerHTML = "";
  currentSubmissionFields = fields;

  // MCQ-only modules (#525): no free-text fields — show a short note and the participant proceeds
  // straight to the multiple-choice questions. Acknowledgement/validation affordances are hidden
  // centrally in applySubmissionReadMode().
  if (selectedModuleIsMcqOnly()) {
    const note = document.createElement("p");
    note.className = "small";
    note.textContent = t("submission.mcqOnlyNote");
    submissionFieldsContainer.appendChild(note);
    return;
  }

  for (const field of fields) {
    const wrapper = document.createElement("div");
    const label = document.createElement("label");
    label.textContent = field.labelKey ? t(field.labelKey) : localizePreviewText(field.label);
    const textarea = document.createElement("textarea");
    textarea.setAttribute("data-field-id", field.id);
    textarea.rows = field.rows ?? 3;
    textarea.className = "submission-field-input";
    if (field.placeholder) {
      textarea.placeholder = localizePreviewText(field.placeholder);
    }
    if (preserved[field.id] !== undefined) {
      textarea.value = preserved[field.id];
    }
    textarea.addEventListener("input", () => {
      if (textarea.readOnly) {
        syncSubmissionFieldReadHeight(textarea);
      }
    });
    wrapper.appendChild(label);
    wrapper.appendChild(textarea);
    if (field.required) {
      const charHint = document.createElement("div");
      charHint.className = "small";
      charHint.setAttribute("aria-live", "polite");
      const updateCharHint = () => {
        const len = textarea.value.trim().length;
        const warn = len > 0 && len < 10;
        charHint.textContent = warn ? t("submission.validation.rawTextMin") : "";
        charHint.classList.toggle("field-warning", warn);
      };
      textarea.addEventListener("input", () => {
        updateCharHint();
        scheduleDraftAutosave();
        updateCreateSubmissionAvailability();
      });
      updateCharHint();
      wrapper.appendChild(charHint);
    } else {
      textarea.addEventListener("input", () => {
        scheduleDraftAutosave();
        updateCreateSubmissionAvailability();
      });
    }
    submissionFieldsContainer.appendChild(wrapper);
  }
  applySubmissionReadMode();
}

function renderSelectedModuleStatus(selectedModule) {
  // #934 skive 5a-3: «Fullført» ville stått feil her. Kurset sier at modulen må tas på nytt.
  const statusSummary = selectedModule && courseRetakeModuleId === selectedModule.id
    ? t("courses.module.revisedRetakeHint")
    : formatModuleStatusSummary(selectedModule);
  selectedModuleStatus.textContent = statusSummary;
  selectedModuleStatus.classList.toggle("hidden", statusSummary.length === 0);
}

function renderSelectedModuleSummary() {
  const selectedModule = resolveSelectedModule(loadedModules, selectedModuleId);
  selectedModuleIdInput.value = selectedModule?.id ?? "";
  selectedModuleTitle.textContent = selectedModule?.title ?? t("submission.selectedModuleNone");
  selectedModuleDescription.textContent = selectedModule?.description ?? "";
  selectedModuleDescription.classList.toggle("hidden", !(selectedModule?.description ?? "").trim());
  renderSelectedModuleStatus(selectedModule);
  // ⚠️ #1051: HTML-EN ER RENDRET OG SANITERT PÅ SERVEREN, som for seksjoner. Skill-en skriver
  // oppgaveteksten i markdown, og `textContent` viste den som rå tegn: «## Oppgave» og «**uthevet**».
  //
  // Serveren har vært gjennom `renderSectionMarkdown` (`marked` + sanitisering). Klienten sanerer
  // LIKEVEL på nytt før `innerHTML` — samme forsvar i dybden som seksjonsleseren fikk i #814. Et
  // innerHTML-sluk skal aldri stole på at det som kommer inn allerede er trygt.
  //
  // Råteksten er reserve for en eldre server som ikke sender HTML ennå. `is-rendered`-klassen
  // slår av `white-space: pre-wrap`, som var riktig for ren tekst men gir doble mellomrom når
  // linjeskiftene MELLOM taggene også bevares.
  const taskHtml = typeof selectedModule?.taskTextHtml === "string" ? selectedModule.taskTextHtml : "";
  if (taskHtml.length > 0) {
    selectedModuleTaskText.innerHTML = sanitizeSectionHtml(taskHtml);
    selectedModuleTaskText.classList.add("is-rendered");
  } else {
    selectedModuleTaskText.textContent = selectedModule?.taskText ?? "";
    selectedModuleTaskText.classList.remove("is-rendered");
  }
  const constraints = selectedModule?.candidateTaskConstraints ?? "";
  if (selectedModuleCandidateTaskConstraints) {
    const constraintsHtml = typeof selectedModule?.candidateTaskConstraintsHtml === "string" ? selectedModule.candidateTaskConstraintsHtml : "";
    if (constraintsHtml.length > 0) {
      selectedModuleCandidateTaskConstraints.innerHTML = sanitizeSectionHtml(constraintsHtml);
      selectedModuleCandidateTaskConstraints.classList.add("is-rendered");
    } else {
      selectedModuleCandidateTaskConstraints.textContent = constraints;
      selectedModuleCandidateTaskConstraints.classList.remove("is-rendered");
    }
  }
  // .module-brief / .module-brief-section set `display: grid`, which overrides the `.hidden`
  // class (defined earlier in the cascade, no !important). Gate via inline style.display so an
  // MCQ-only module (taskText == null) doesn't show an empty OPPGAVE/VEILEDNING brief (#525 follow-up).
  if (selectedModuleCandidateConstraintsSection) {
    setHidden(selectedModuleCandidateConstraintsSection, !constraints);
  }
  // #1124: «Slik vurderes svaret ditt» — kriteriene med trinnene, under oppgaveteksten. Serveren har
  // allerede holdt tilbake skjulte kriterier; ingen kriterier å vise gir ingen panel.
  if (selectedModuleCriteria) {
    const panel = buildCriteriaPanel(document, selectedModule?.assessmentCriteria, { t, labelFor: localizeCriterionName });
    selectedModuleCriteria.replaceChildren(...(panel ? [panel] : []));
    setHidden(selectedModuleCriteria, !panel);
  }
  setHidden(selectedModuleBrief, !(selectedModule && selectedModule.taskText));
  renderSubmissionFields(getSubmissionFields(selectedModule));
  updateModuleSelectionVisibility(Boolean(selectedModule));
}

// #976: setSectionLocked bor i /static/section-lock.js — trukket ut for å kunne testes for seg.

function updateModuleSelectionVisibility(hasSelectedModule) {
  submissionSection.classList.toggle("hidden", !hasSelectedModule);
  moduleSelectionHint.hidden = hasSelectedModule;
  updateCreateSubmissionAvailability();
  renderFlowGating();
}

function validateSubmissionInputState() {
  const selectedModule = resolveSelectedModule(loadedModules, selectedModuleId);
  const hasModule = Boolean(selectedModule);
  const hasAcknowledgement = ackCheckbox.checked === true;

  if (!hasModule) {
    return {
      valid: false,
      hintKey: "submission.validation.selectModule",
      invalidFieldElement: selectedModuleDisplay,
      invalidHintElement: moduleSelectionHint,
    };
  }

  // MCQ-only modules have no free-text deliverable and no acknowledgement step (#525) — ready to
  // start the MCQ as soon as a module is selected.
  if (moduleIsMcqOnly(selectedModule)) {
    return { valid: true, hintKey: "submission.validation.ready" };
  }

  for (const field of currentSubmissionFields) {
    if (!field.required) continue;
    const element = submissionFieldsContainer.querySelector(`[data-field-id="${field.id}"]`);
    if (!element || element.value.trim().length < 10) {
      return {
        valid: false,
        hintKey: "submission.validation.rawTextMin",
        invalidFieldElement: element,
      };
    }
  }

  if (!hasAcknowledgement) {
    return {
      valid: false,
      hintKey: "submission.validation.ackRequired",
      invalidFieldElement: ackCheckbox,
    };
  }

  // #475: when the AI-use declaration is enabled it is required for free-text submissions. Keeps the
  // submit button disabled until the participant chooses an option (mirrors the ack gate). No
  // `invalidFieldElement` — we don't want the red `.is-invalid` box around the tiles; the disabled
  // button + the standard hint communicate it gently.
  if (aiDeclarationApplies() && !getSelectedAiDeclaration()) {
    return {
      valid: false,
      hintKey: "ai.declaration.required",
    };
  }

  return { valid: true, hintKey: "submission.validation.ready" };
}

function resetSubmissionValidationVisuals() {
  for (const el of submissionFieldsContainer.querySelectorAll(".is-invalid")) {
    el.classList.remove("is-invalid");
    el.setAttribute("aria-invalid", "false");
  }
  for (const target of submissionValidationTargets) {
    target.fieldElement?.classList.remove("is-invalid");
    target.fieldElement?.setAttribute("aria-invalid", "false");
    if (!target.hintElement) {
      continue;
    }

    target.hintElement.classList.remove("field-error", "field-success");
    target.hintElement.classList.add("hint");
    target.hintElement.removeAttribute("role");

    const hintKey = target.hintElement.dataset.hintKey;
    if (hintKey) {
      target.hintElement.textContent = t(hintKey);
    }
  }
}

function applySubmissionValidationFeedback(validation) {
  resetSubmissionValidationVisuals();

  submissionValidationHint.classList.remove("field-error", "field-success");
  submissionValidationHint.classList.add("hint");
  submissionValidationHint.removeAttribute("role");

  if (validation.valid) {
    submissionValidationHint.classList.remove("hint");
    submissionValidationHint.classList.add("field-success");
    submissionValidationHint.textContent = t("submission.validation.ready");
    return;
  }

  validation.invalidFieldElement?.classList.add("is-invalid");
  validation.invalidFieldElement?.setAttribute("aria-invalid", "true");

  if (validation.invalidHintElement) {
    validation.invalidHintElement.classList.remove("hint", "field-success");
    validation.invalidHintElement.classList.add("field-error");
    validation.invalidHintElement.setAttribute("role", "alert");
    validation.invalidHintElement.textContent = t(validation.hintKey);
  }

  submissionValidationHint.classList.remove("hint", "field-success");
  submissionValidationHint.classList.add("field-error");
  submissionValidationHint.setAttribute("role", "alert");
  submissionValidationHint.textContent = t(validation.hintKey);
}

function updateCreateSubmissionAvailability() {
  const validation = validateSubmissionInputState();
  const isBusy = createSubmissionButton.dataset.busy === "true";
  createSubmissionButton.disabled = isBusy || flowState.hasSubmission || !validation.valid;
  applySubmissionValidationFeedback(validation);
  applySubmissionReadMode();
  applyAiDeclarationVisibility();
}

// #475: AI-use declaration helpers ------------------------------------------------------------
function aiDeclarationEnabled() {
  // Samme regel som serveren: modulens egen innstilling først, så den globale.
  const own = resolveSelectedModule(loadedModules, selectedModuleId)?.assessmentPolicy?.aiInfluence;
  return (own?.enabled ?? participantRuntimeConfig?.aiInfluence?.enabled) === true;
}

// Live routing/nudge only when enabled AND not in shadow mode. In shadow mode we still collect the
// declaration (the pilot dataset) but show no nudge and route no one.
function aiDeclarationNudgeLive() {
  // 2.134.1: samme regel som serveren, med modulens egen innstilling. Dialogen, teksten og rutingen kan ikke si hver sin ting.
  return aiReviewRoutingLive(participantRuntimeConfig?.aiInfluence, resolveSelectedModule(loadedModules, selectedModuleId));
}

// The declaration applies to free-text submissions only (MCQ-only modules have no deliverable).
function aiDeclarationApplies() {
  return aiDeclarationEnabled() && !selectedModuleIsMcqOnly();
}

function getSelectedAiDeclaration() {
  const checked = aiDeclarationBlock?.querySelector('input[name="aiDeclaration"]:checked');
  return checked ? checked.value : null;
}

// The "how did you use it" label is display:block when shown; managed via inline style so the
// initial `display:none` (set in the HTML) is what we toggle — no `.hidden`-class cascade trap.
function setAiHowtoVisible(visible) {
  if (aiDeclarationHowtoWrap) aiDeclarationHowtoWrap.style.display = visible ? "block" : "none";
}

// Reflect the checked radio onto the tile labels (blue "selected" state) — mirrors the tile styling.
function syncAiTileSelection() {
  for (const tile of aiDeclarationOptions?.querySelectorAll(".ai-declaration-opt") ?? []) {
    tile.classList.toggle("sel", tile.querySelector('input[name="aiDeclaration"]')?.checked === true);
  }
}

// 2.136.1: svaret hører til modulen og står i kladden, sammen med resten av besvarelsen.
function currentAiDeclarationDraft() {
  const value = getSelectedAiDeclaration();
  return value ? { value, text: value === "none" ? "" : aiDeclarationText?.value ?? "" } : null;
}

// Et svar fra en innlevering som er levert, gjelder ikke neste forsøk. Der spørsmålet er slått av, tømmer applyAiDeclarationVisibility det igjen.
function restoreAiDeclarationFromDraft(draft) {
  const saved = draft?.submittedAs ? null : draft?.[AI_DECLARATION_DRAFT_KEY];
  if (!saved?.value) return;
  const input = [...(aiDeclarationBlock?.querySelectorAll('input[name="aiDeclaration"]') ?? [])].find((one) => one.value === saved.value);
  if (!input) return;
  input.checked = true;
  if (aiDeclarationText) aiDeclarationText.value = typeof saved.text === "string" ? saved.text : "";
  syncAiTileSelection();
  setAiHowtoVisible(saved.value !== "none");
}

function clearAiDeclarationSelection() {
  for (const input of aiDeclarationBlock?.querySelectorAll('input[name="aiDeclaration"]') ?? []) {
    input.checked = false;
  }
  if (aiDeclarationText) aiDeclarationText.value = "";
  setAiHowtoVisible(false);
  syncAiTileSelection();
  aiDeclarationHint?.classList.add("hidden");
}

// Show/hide the declaration block for the current module. Called whenever the selected module or the
// submission read-mode changes.
function applyAiDeclarationVisibility() {
  if (!aiDeclarationBlock) return;
  const applies = aiDeclarationApplies();
  setHidden(aiDeclarationBlock, !applies);
  if (!applies) clearAiDeclarationSelection();
  const reviewNotice = document.getElementById("aiDeclarationReviewNotice");
  if (reviewNotice) setHidden(reviewNotice, !aiDeclarationNudgeLive());
}

async function confirmAiNudge() {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "ai-nudge-overlay";
    const titleId = "aiNudgeTitle";
    overlay.innerHTML = `
      <div class="ai-nudge" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
        <div class="ai-nudge-top">
          <h3 id="${titleId}">${escapeHtmlP(t("ai.nudge.title"))}</h3>
          <p>${escapeHtmlP(t("ai.nudge.subtitle"))}</p>
        </div>
        <div class="ai-nudge-body">
          <p>${escapeHtmlP(t("ai.nudge.body"))}</p>
          <p>${escapeHtmlP(t("ai.nudge.review"))}</p>
          <div class="why">${escapeHtmlP(t("ai.nudge.why"))}</div>
        </div>
        <div class="ai-nudge-foot">
          <button type="button" class="btn-primary" data-nudge="back">${escapeHtmlP(t("ai.nudge.back"))}</button>
          <button type="button" class="ai-nudge-insist" data-nudge="insist">${escapeHtmlP(t("ai.nudge.insist"))}</button>
        </div>
      </div>`;
    function close(result) {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      resolve(result);
    }
    function onKey(event) {
      if (event.key === "Escape") close(false);
    }
    overlay.addEventListener("click", (event) => {
      const action = event.target?.dataset?.nudge;
      if (action === "back") close(false);
      else if (action === "insist") close(true);
      else if (event.target === overlay) close(false);
    });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(overlay);
    overlay.querySelector('[data-nudge="back"]')?.focus();
  });
}

function hasMeaningfulStoredDraft(draft) {
  if (!draft || typeof draft !== "object") {
    return false;
  }

  // 2.136.4: en forklaring er tekst deltakeren har skrevet, så forrige resultat skal ikke legge seg over den.
  if (draft[AI_DECLARATION_DRAFT_KEY]?.text?.trim()) {
    return true;
  }

  for (const field of currentSubmissionFields) {
    const value = typeof draft[field.id] === "string" ? draft[field.id].trim() : "";
    const defaultValue = localizePreviewText(field.defaultValue).trim();
    if (value.length > 0 && value !== defaultValue) {
      return true;
    }
  }

  const responses = draft.mcq?.responses;
  return Boolean(
    responses &&
    typeof responses === "object" &&
    // #1077: et «velg alle» lagres som en liste med valg.
    Object.values(responses).some((value) => (typeof value === "string" && value.trim().length > 0) || (Array.isArray(value) && value.length > 0)),
  );
}

function renderModules() {
  hideLoading(moduleList);
  moduleList.innerHTML = "";
  const moduleDrafts = readModuleDraftMap();

  const modules = buildModuleCardViewModels(loadedModules, selectedModuleId);
  if (modules.length === 0) {
    const emptyKey = previewModeEnabled
      ? "preview.empty"
      : hasLoadedModules
        ? "modules.empty"
        : "modules.emptyInitial";
    showEmpty(moduleList, t(emptyKey));
    return;
  }

  const compact = modules.length >= 6;
  moduleList.classList.toggle("compact", compact);

  for (const module of modules) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = module.selected ? "btn-secondary module-card selected" : "btn-secondary module-card";
    button.classList.toggle("completed", module.completed === true);
    // If the latest decision was a fail, mark the card so the green-success styling
    // doesn't visually mislead students who haven't passed yet.
    // #978: presentasjon — samme regel som resultatbanneret. En modul som fortsatt vurderes
    // skal ikke males rød på kortet mens banneret holder den nøytral.
    const latestFailed = module.completed === true
      && deriveOutcome({
        passFailTotal: module.participantStatus?.latestDecision?.passFailTotal,
        submissionStatus: module.participantStatus?.latestStatus,
      }) === OUTCOME_FAILED;
    button.classList.toggle("failed", latestFailed);
    button.setAttribute("aria-pressed", module.selected ? "true" : "false");
    button.addEventListener("click", () => {
      // #865: the standalone module path uses the workspace at its home location. If it was moved
      // inline under a course row, collapse that and bring it home first (no-op in course-only mode).
      closeInlineItem();
      restoreModuleWorkspaceHome();
      activateParticipantModule(module.id);
    });

    const title = document.createElement("div");
    title.className = "module-title";
    title.textContent = module.title;
    // v1.2.20 (#461): vis modul-versjon diskret etter tittelen så support kan reprodusere
    // hvilken versjon en deltaker har fått servert. Publiseringsdato vises i tooltip.
    // #934 skive 5b: «v2.1», ikke lenger rekkefølgen av lagringer.
    const versionLabel = moduleVersionLabel(module.activeVersion);
    if (versionLabel) {
      const versionTag = document.createElement("span");
      versionTag.className = "module-version-tag";
      versionTag.textContent = ` · ${versionLabel}`;
      if (module.activeVersion?.publishedAt) {
        try {
          const d = new Date(module.activeVersion.publishedAt);
          versionTag.title = `Publisert ${d.toLocaleDateString()}`;
        } catch { /* fall through — no tooltip */ }
      }
      title.appendChild(versionTag);
    }
    button.appendChild(title);

    if (!compact && typeof module.description === "string" && module.description.trim().length > 0) {
      const description = document.createElement("div");
      description.className = "module-meta";
      description.textContent = module.description;
      button.appendChild(description);
    }

    const badges = document.createElement("div");
    badges.className = "module-badges";
    let hasBadges = false;

    // Show certification level so students can tell modules at different levels apart.
    // module.certificationLevel may be a plain string ("basic"/"intermediate"/"advanced")
    // or a localized object — normalise to a key we can label. See #372 follow-up.
    // #1045: normaliseringen som sto her er nå den delte `certLevelKey`, og ordet kommer fra
    // `certLevel.*` i basen — samme som kursbevis og profil. Før sa badgen «Middels» der
    // kursbeviset sa «Videregående», for samme nivå.
    const levelKey = certLevelKey(module.certificationLevel);
    if (levelKey) {
      const levelBadge = document.createElement("div");
      levelBadge.className = `module-status-badge level level-${levelKey}`;
      levelBadge.textContent = localizeCertLevel(module.certificationLevel, t);
      badges.appendChild(levelBadge);
      hasBadges = true;
    }

    if (module.completed) {
      const completedBadge = document.createElement("div");
      completedBadge.className = "module-status-badge completed";
      completedBadge.textContent = t("modules.completedBadge");
      badges.appendChild(completedBadge);
      hasBadges = true;

      if (!compact) {
        const retakeBadge = document.createElement("div");
        retakeBadge.className = "module-status-badge retake";
        retakeBadge.textContent = t("modules.retakeBadge");
        badges.appendChild(retakeBadge);
        hasBadges = true;
      }
    }

    if (hasMeaningfulStoredDraft(moduleDrafts[module.id])) {
      const draftBadge = document.createElement("div");
      draftBadge.className = "draft-badge";
      draftBadge.textContent = t("modules.draftBadge");
      badges.appendChild(draftBadge);
      hasBadges = true;
    }

    if (hasBadges) {
      button.appendChild(badges);
    }

    if (!compact) {
      const statusSummary = formatModuleStatusSummary(module);
      if (statusSummary.length > 0) {
        const statusMeta = document.createElement("div");
        statusMeta.className = "module-meta";
        statusMeta.textContent = statusSummary;
        button.appendChild(statusMeta);
      }
    }

    if (shouldShowModuleDebugMeta()) {
      const moduleMeta = document.createElement("div");
      moduleMeta.className = "module-meta";
      moduleMeta.textContent = `${t("modules.debugId")}: ${module.id}`;
      button.appendChild(moduleMeta);
    }

    if (!compact && module.selected) {
      const selectedBadge = document.createElement("div");
      selectedBadge.className = "selected-badge";
      selectedBadge.textContent = t("modules.selectedBadge");
      button.appendChild(selectedBadge);
    }

    moduleList.appendChild(button);
  }
}

function syncParticipantModuleWorkspace(options = {}) {
  const { restoreDraft = false } = options;

  if (selectedModuleId && !resolveSelectedModule(loadedModules, selectedModuleId)) {
    selectedModuleId = "";
    resetFlowStateForModuleContext();
  }

  renderModules();
  renderSelectedModuleSummary();

  if (restoreDraft && selectedModuleId) {
    restoreDraftForSelectedModule(false);
  }

  updateCreateSubmissionAvailability();
}

function activateParticipantModule(moduleId, options = {}) {
  const { scrollIntoView = false, logSelection = true, retakeRequired = false, retakeCourseId = null } = options;
  const nextModule = loadedModules.find((module) => module?.id === moduleId) ?? null;
  if (!nextModule) {
    return false;
  }

  const previousModuleId = selectedModuleId;
  const savedDraft = persistCurrentModuleDraft(false);
  // En lås satt mens forrige moduls resultat ble hentet, gjelder ikke denne modulen.
  releaseEarlierResultLock();
  releaseMcqResumeLock();
  selectedModuleId = moduleId;
  courseRetakeModuleId = retakeRequired ? moduleId : null;
  courseRetakeCourseId = retakeRequired ? retakeCourseId : null;
  // 2.136.1: svaret om KI gjaldt forrige modul eller et levert forsøk. Blir det stående, kan det sendes med, og «KI skrev det meste» går til sensor.
  // Et svar som ikke er levert, står i kladden og hentes tilbake under.
  clearAiDeclarationSelection();
  resetFlowStateForModuleContext();
  renderModules();
  renderSelectedModuleSummary();
  restoreDraftForSelectedModule(true);
  updateCreateSubmissionAvailability();

  // #546 feedback: MCQ-only modules have no free-text step — go straight to the questions by
  // creating the (empty) submission + starting the MCQ immediately, so the participant never sees
  // a "create submission" step. Covers both entry points (module card + course → openCourseModule).
  // #2 fix: don't auto-start for an already-passed module (avoids a needless retake / 409).
  // #978: ⚠️ dette er det ENE stedet som med vilje ser bort fra statusen. En bestått-men-under-
  // vurdering modul skal ikke autostarte et nytt forsøk. Se begrunnelsen i /static/outcome.js.
  // #934 skive 5a-3: unntaket er en bestått som ikke lenger teller i kurset modulen ble åpnet fra. Da skal et nytt forsøk starte.
  continueModuleFlow(nextModule, retakeRequired);

  // v1.2.22 (#465): kollaps modullisten så modul-innholdet får mer plass. Bruker kan
  // ekspandere igjen ved å klikke «Last moduler»-knappen.
  document.getElementById("moduleListSection")?.classList.add("module-list-collapsed");

  if (savedDraft.saved && savedDraft.meaningful && previousModuleId && previousModuleId !== moduleId) {
    showToast(t("draft.savedSwitchToast").replace("{module}", savedDraft.title), "info");
  }

  if (scrollIntoView) {
    selectedModuleDisplay?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  if (logSelection) {
    log({ selectedModule: { id: nextModule.id, title: nextModule.title } }, { notify: false });
  }

  return true;
}

/**
 * Hva modulen gjør når den er åpnet: viser forrige resultat, fortsetter et påbegynt flervalgsforsøk, eller starter et nytt
 * (ren flervalg). Står for seg selv fordi #1160 kaller den en gang til når et påbegynt forsøk ikke kunne fortsettes.
 */
function continueModuleFlow(nextModule, retakeRequired) {
  const retakeNow = courseRetakeApplies(retakeRequired, nextModule.participantStatus);
  const alreadyPassed = !retakeNow && hasPassingDecision(nextModule.participantStatus?.latestDecision?.passFailTotal);
  const draft = readModuleDraftMap()[nextModule.id];
  // 2.126.0: har deltakeren et resultat, vises det — med anke-knappen ved stryk — i stedet for at et nytt
  // forsøk starter av seg selv. «Prøv igjen» står ved resultatet.
  const earlierSubmissionId = previewModeEnabled || retakeNow ? null : earlierResultToShow(
    nextModule.participantStatus,
    draft,
    // #934 skive 5a-1: å vise forrige resultat ville merket kladden som levert, og teksten som ikke passer i feltene, ville gått tapt.
    hasMeaningfulStoredDraft(draft)
      || orphanedDraftTexts(draft, renderedSubmissionFieldIds()).length > 0,
  );
  // #1160: et flervalgsforsøk som er påbegynt i denne nettleseren, på den versjonen modulen har nå, fortsetter med
  // avkrysningene. Før startet modulen et nytt forsøk hver gang den ble åpnet, og alt deltakeren hadde krysset av, var borte.
  const resumable = earlierSubmissionId || previewModeEnabled
    ? null
    : resumableMcqDraft(draft, { moduleVersionId: nextModule.activeVersion?.id });
  if (earlierSubmissionId) {
    showEarlierResult(nextModule.id, earlierSubmissionId).catch((error) => logApiError(error));
  } else if (resumable) {
    resumeMcqAttempt(nextModule, resumable, retakeRequired).catch((error) => logApiError(error));
  } else if (moduleIsMcqOnly(nextModule) && !alreadyPassed && !previewModeEnabled && !flowState.hasSubmission && !createSubmissionButton.disabled) {
    createSubmissionButton.click();
  }
}

// #1160: mens det påbegynte forsøket hentes, er «Opprett innlevering» låst (et klikk der ville startet et nytt forsøk ved
// siden av), og kladden lagres ikke (den lagrede er den riktige; siden har ennå ikke innleveringen). Gjelder bare modulen den
// ble satt for — samme mønster som `earlierResultLoading`.
let mcqResumeLoading = null;

function releaseMcqResumeLock() {
  if (!mcqResumeLoading) return;
  mcqResumeLoading = null;
  createSubmissionButton.dataset.busy = "";
}

/** #1160: flervalgsdelen av kladden gjelder ikke lenger (forsøket er levert, borte eller tilhører noen andre). Resten står. */
function forgetMcqDraft(moduleId) {
  const moduleDrafts = readModuleDraftMap();
  if (moduleDrafts[moduleId]?.mcq) {
    moduleDrafts[moduleId] = { ...moduleDrafts[moduleId], mcq: null };
    writeModuleDraftMap(moduleDrafts);
  }
  if (selectedModuleId === moduleId) {
    currentQuestions = [];
    attemptIdLabel.textContent = "-";
    mcqAttemptVersionId = null;
    mcqAttemptLocale = null;
    renderQuestions();
  }
}

/**
 * #1160: fortsetter forsøket fra kladden. Serveren gir det ÅPNE forsøket på innleveringen tilbake (`mcq/start` er idempotent
 * så lenge forsøket ikke er levert), med de samme spørsmålene, så avkrysningene settes inn igjen mot spørsmålene forsøket
 * faktisk har. Ingen svar sendes. Svarer serveren med et annet forsøk, eller avviser den innleveringen (levert, vurdert, en
 * annen deltaker), glemmes flervalgsdelen av kladden, og modulen åpnes som om den var ny.
 */
let mcqResumeSeq = 0;

async function resumeMcqAttempt(module, saved, retakeRequired) {
  const moduleId = module.id;
  const request = ++mcqResumeSeq;
  mcqResumeLoading = moduleId;
  createSubmissionButton.dataset.busy = "true";
  createSubmissionButton.disabled = true;
  // QA-porten 2.164.0: spørsmålene hentes på språket forsøket ble besvart på, så avkrysningene (alternativenes tekst) finner
  // igjen sine alternativer også etter et språkbytte. Rekkefølgen tjeneren gir er tilfeldig for hvert kall og alternativene har
  // ingen id, så en språkuavhengig nøkkel finnes ikke uten en endring i forsøket på tjeneren.
  const locale = saved.locale && supportedLocales.includes(saved.locale) ? saved.locale : currentLocale;
  let outcome;
  try {
    const body = await apiFetch(
      `/api/modules/${encodeURIComponent(moduleId)}/mcq/start?submissionId=${encodeURIComponent(saved.submissionId)}`,
      headers,
      { headers: { "x-locale": locale } },
    );
    outcome = { ok: true, body };
  } catch (error) {
    outcome = { ok: false, status: apiErrorStatus(error) };
    console.warn("[participant] påbegynt flervalgsforsøk ble ikke hentet", error);
  }
  // Et nyere kall (modulen åpnet på nytt, eller en annen modul) eier modulen og låsen nå.
  if (request !== mcqResumeSeq || selectedModuleId !== moduleId) return;
  const verdict = classifyMcqResume(outcome, saved.attemptId);
  if (verdict === "retry") {
    // QA-porten 2.164.0: en feil som kan gå over (nettverket, en 5xx, for mange forespørsler) skal ikke koste svarene. Kladden
    // står, låsen står (ingen ny innlevering, og ingen lagring som tar innleveringen ut av kladden), og modulen lukkes som når
    // en åpning feiler: deltakeren åpner testen igjen fra kurset, og forsøket hentes på nytt.
    showToast(t("mcq.resumeFailed"), "error");
    closeInlineItem();
    return;
  }
  releaseMcqResumeLock();
  if (verdict === "forget") {
    forgetMcqDraft(moduleId);
    updateCreateSubmissionAvailability();
    continueModuleFlow(module, retakeRequired);
    return;
  }
  const body = outcome.body;
  submissionIdLabel.textContent = saved.submissionId;
  attemptIdLabel.textContent = body.attemptId;
  mcqAttemptVersionId = saved.moduleVersionId;
  mcqAttemptLocale = locale;
  currentQuestions = body.questions;
  flowState = { ...flowState, hasSubmission: true };
  renderQuestions(saved.responses);
  updateCreateSubmissionAvailability();
  renderFlowGating();
  persistCurrentModuleDraft(false);
}

async function ensureParticipantModuleAvailable(moduleId) {
  if (loadedModules.some((module) => module?.id === moduleId)) {
    return true;
  }

  if (previewModeEnabled) {
    loadPreviewModules({ notify: false });
    return loadedModules.some((module) => module?.id === moduleId);
  }

  await loadModulesForCourse(moduleContextCourseId);
  syncParticipantModuleWorkspace();

  return loadedModules.some((module) => module?.id === moduleId);
}

/** #1140 etappe 1: adressen til modullista for et kurs. Uten kurs: lista uten kurs, og serveren bruker reserven. */
function modulesListUrl(courseId) {
  const base = "/api/modules?includeCompleted=true";
  return courseId ? `${base}&courseId=${encodeURIComponent(courseId)}` : base;
}

/**
 * #1140 etappe 1: DET ENE STEDET modullista hentes. Lista tas i bruk sammen med kurset den ble hentet for, i samme øyeblikk, så
 * `moduleContextCourseId` alltid er kurset `loadedModules` gjelder — også når hentingen feiler (da står begge som de var), og
 * når to hentinger krysser hverandre: bare svaret på den SISTE tas i bruk (QA-porten 2.154.0). Innleveringen sender versjonen
 * fra lista og dette kurset, og serveren regner ut versjonen for det samme kurset.
 *
 * Svarer `applied: false` når en nyere henting er startet i mellomtiden; den tar da lista i bruk.
 */
async function loadModulesForCourse(courseId) {
  const request = ++moduleListFetchSeq;
  const body = await apiFetch(modulesListUrl(courseId), headers);
  if (request !== moduleListFetchSeq) return { applied: false, body };
  loadedModules = Array.isArray(body.modules) ? body.modules : [];
  moduleContextCourseId = courseId || null;
  hasLoadedModules = true;
  return { applied: true, body };
}

/**
 * #1140 etappe 1: en modul åpnes fra et annet kurs enn lista gjelder. Kurset bestemmer versjonen, så lista hentes på nytt for
 * det kurset FØR modulen velges. Kladden for modulen som står valgt, lagres først, så ingenting som er skrevet, går tapt i
 * omtegningen.
 */
async function enterModuleCourseContext(courseId) {
  if (previewModeEnabled || !courseId || moduleContextCourseId === courseId) return;
  persistCurrentModuleDraft(false);
  const { applied } = await loadModulesForCourse(courseId);
  if (applied) syncParticipantModuleWorkspace({ restoreDraft: true });
}

/**
 * Åpner modulen fra kurset. Svarer `false` når et nyere klikk (en annen modul eller et annet kurs) kom mens modullista ble
 * hentet: det klikket åpner sin modul, og dette gjør ingenting. Uten det ville den først klikkede modulen blitt åpnet til
 * slutt, og en ren flervalgsmodul ville startet en innlevering deltakeren ikke ba om (QA-porten 2.154.0).
 */
async function openCourseModule(courseId, moduleId, retakeRequired) {
  const request = ++courseModuleOpenSeq;
  await enterModuleCourseContext(courseId);
  // Sjekkes FØR noe mer hentes: et forbigått klikk skal ikke starte en henting som skyver til side den riktige.
  if (request !== courseModuleOpenSeq) return false;
  if (!previewModeEnabled && moduleContextCourseId !== courseId) {
    // En annen henting (språkbyttet) kom imellom og tok lista i bruk for et annet kurs. Én gang til, så modulen aldri åpnes
    // fra en liste som gjelder et annet kurs enn det den ble åpnet fra.
    await enterModuleCourseContext(courseId);
    if (request !== courseModuleOpenSeq) return false;
    if (moduleContextCourseId !== courseId) throw new Error(t("courses.module.unavailable"));
  }
  const available = await ensureParticipantModuleAvailable(moduleId);
  if (request !== courseModuleOpenSeq) return false;
  if (!available) {
    throw new Error(t("courses.module.unavailable"));
  }

  // #934 skive 5a-3: kursets status, ikke bare siste vedtak. Samme modul kan telle i ett kurs og ikke i et annet.
  // 2.136.4: fra raden deltakeren klikket. En oppfrisket kursliste kan ha tømt `courseDetailCache` mens modulene ble hentet, og da ville siden sagt «Fullført».
  activateParticipantModule(moduleId, { scrollIntoView: true, retakeRequired, retakeCourseId: courseId });

  if (courseDetailCache[courseId]) {
    renderCourseDetailModules(courseId, courseDetailCache[courseId]);
  }
  return true;
}

/**
 * 2.134.1: modulen er ikke lenger «ikke startet» når innleveringen er opprettet. Bare merkelappene byttes. Å tegne kursdetaljen på nytt ville
 * slettet en usendt tekst i kursdiskusjonen (QA-porten).
 */
function courseModuleBadge(courseId, moduleId) {
  const entry = courseDetailCache[courseId]?.items?.find((item) => item?.type === "MODULE" && item.moduleId === moduleId);
  if (!entry) return null;
  return document.getElementById(`courseDetail_${courseId}`)?.querySelector(`.course-item[data-key="${courseItemKey(entry)}"] .module-status-badge`) ?? null;
}

function showCourseModuleStarted(moduleId) {
  for (const courseId of markCourseModuleStarted(courseDetailCache, moduleId)) {
    const badge = courseModuleBadge(courseId, moduleId);
    if (badge) {
      badge.textContent = t("courses.module.inProgress");
      badge.classList.add("retake");
    }
    const course = participantCourses.find((one) => one.id === courseId);
    if (course?.progress?.courseStatus !== "NOT_STARTED") continue;
    course.progress.courseStatus = "IN_PROGRESS";
    for (const item of document.querySelectorAll(`.course-accordion-item[data-course-id="${courseId}"]`)) {
      const pill = item.querySelector(".course-accordion-header .module-status-badge:not(.course-new-version-badge)");
      if (!pill) continue;
      pill.textContent = t("courses.status.inProgress");
      pill.classList.add("retake");
    }
  }
}

/** 2.126.0: hold modulens siste innlevering oppdatert i denne økta (statusen hentes bare ved sidelasting). */
function noteLatestSubmission(moduleId, patch) {
  const module = loadedModules.find((m) => m?.id === moduleId);
  if (!module) return;
  module.participantStatus = { ...(module.participantStatus ?? {}), ...patch };
  showCourseModuleStarted(moduleId);
}

/**
 * 2.136.1: bare serveren vet om en bestått dekker kravet i et kurs. Kravet er per kurs og gjelder hovedversjonen, og en ny versjon kan ha kommet
 * mens vurderingen pågikk. Siden henter kurset på nytt etter en bestått, og vedtaket er skrevet før klienten ser det, så svaret er oppdatert.
 * Beskjeden gjelder kurset modulen ble åpnet fra, så et annet kurs uten kravet tar den ikke bort.
 */
function syncCourseRetakeHint(courseId, course) {
  if (!courseRetakeModuleId || courseRetakeCourseId !== courseId) return;
  if (courseStillRequiresRetake(course, courseRetakeModuleId)) return;
  const moduleId = courseRetakeModuleId;
  courseRetakeModuleId = null;
  courseRetakeCourseId = null;
  if (selectedModuleId === moduleId) renderSelectedModuleStatus(loadedModules.find((m) => m?.id === moduleId));
}

// 2.126.0: modulen slik den sto rett etter vurderingen — det leverte svaret (skrivebeskyttet), resultatet,
// og anke-knappen ved et avgjort stryk. Bestått gir ingen konfetti her: den hører til øyeblikket det skjer.
//
// Mens resultatet hentes, er «Opprett innlevering» låst: et klikk der ville startet et nytt forsøk som
// resultatet så la seg over (QA-porten 2026-11-01). Låsen gjelder bare modulen den ble satt for.
let earlierResultLoading = null;

function releaseEarlierResultLock() {
  if (!earlierResultLoading) return;
  earlierResultLoading = null;
  createSubmissionButton.dataset.busy = "";
}

async function showEarlierResult(moduleId, submissionId) {
  earlierResultLoading = moduleId;
  createSubmissionButton.dataset.busy = "true";
  createSubmissionButton.disabled = true;
  try {
    await loadEarlierResult(moduleId, submissionId);
  } finally {
    if (earlierResultLoading === moduleId) {
      releaseEarlierResultLock();
      updateCreateSubmissionAvailability();
      renderFlowGating();
    }
  }
}

async function loadEarlierResult(moduleId, submissionId) {
  const [resultBody, submissionBody] = await Promise.all([
    apiFetch(`/api/submissions/${encodeURIComponent(submissionId)}/result`, headers),
    apiFetch(`/api/submissions/${encodeURIComponent(submissionId)}`, headers).catch(() => null),
  ]);
  // Deltakeren kan ha gått videre til en annen modul mens svaret var på vei.
  if (selectedModuleId !== moduleId) return;
  const response = submissionBody?.submission?.response;
  if (response && typeof response === "object") {
    let placed = false;
    for (const field of currentSubmissionFields) {
      const element = submissionFieldsContainer.querySelector(`[data-field-id="${field.id}"]`);
      if (element && typeof response[field.id] === "string") {
        element.value = response[field.id];
        placed = true;
      }
    }
    // Har modulen fått nytt svarskjema siden svaret ble levert, finnes ingen av feltene lenger. Da står
    // svaret i det første feltet, del for del — heller det enn et tomt felt ved siden av resultatet.
    const first = currentSubmissionFields[0] && submissionFieldsContainer.querySelector(`[data-field-id="${currentSubmissionFields[0].id}"]`);
    const parts = Object.values(response).filter((value) => typeof value === "string" && value.trim());
    if (!placed && first && parts.length > 0) first.value = parts.join("\n\n");
  }
  submissionIdLabel.textContent = submissionId;
  celebrationShown = true;
  flowState = {
    ...flowState,
    hasSubmission: true,
    hasMcqSubmission: !selectedModuleIsFreetextOnly(),
    resultStatus: typeof resultBody?.status === "string" ? resultBody.status : null,
  };
  renderResultSummary(resultBody);
  renderFlowGating();
}

function resetFlowStateForModuleContext() {
  stopAutoAssessmentLoop(true);
  flowState = {
    hasSubmission: false,
    hasMcqSubmission: false,
    assessmentQueued: false,
    resultStatus: null,
  };
  celebrationShown = false;
  latestAppeal = null;
  assessmentProgressKey = "assessment.progress.idle";
  setAssessmentProgressDetail();
  submissionIdLabel.textContent = "-";
  attemptIdLabel.textContent = "-";
  mcqAttemptVersionId = null;
  mcqAttemptLocale = null;
  appealIdLabel.textContent = "-";
  renderResultSummary(null);
  renderAssessmentProgress();
  renderAppealState();
  renderFlowGating();
}

function renderFlowGating() {
  // #578: FREETEXT_ONLY has no MCQ — the assessment unlocks on the free-text submission alone.
  const freetextOnly = selectedModuleIsFreetextOnly();
  const gate = deriveParticipantFlowGateState(flowState, { requiresMcq: !freetextOnly });
  const hasAssessmentContext =
    flowState.hasMcqSubmission || flowState.assessmentQueued || Boolean(flowState.resultStatus)
    || (freetextOnly && flowState.hasSubmission);
  const autoAssessmentEnabled = getFlowSettings().autoStartAfterMcq;
  const hasSelectedModule = Boolean(resolveSelectedModule(loadedModules, selectedModuleId));
  const hasPreviewQuestions = currentQuestions.length > 0;

  assessmentSection.classList.toggle("hidden", !hasAssessmentContext);
  // FREETEXT_ONLY has no MCQ section.
  //
  // Produkteier 2026-08-28, med skjermbilde: flervalgskortet sto igjen TOMT etter innsending — bare
  // en overskrift og luft, rett over vurderingskortet.
  //
  // ⚠️ Forhaandsvisningsstien loeste dette allerede (se `previewModeEnabled`-grenen under), den
  // vanlige flyten gjorde det ikke. To steder svarte ulikt paa samme spoersmaal; regelen er nå
  // den samme begge steder: er testen levert og det ikke er noe aa vise, er kortet borte.
  const mcqHasNothingToShow = flowState.hasMcqSubmission && currentQuestions.length === 0;
  mcqSection.classList.toggle(
    "hidden",
    !hasSelectedModule || !flowState.hasSubmission || freetextOnly || mcqHasNothingToShow,
  );
  setSectionLocked(assessmentSection, !gate.assessmentUnlocked);
  setSectionLocked(appealSection, !gate.appealUnlocked);
  queueAssessmentButton.classList.toggle("hidden", autoAssessmentEnabled);
  createSubmissionButton.classList.toggle("hidden", flowState.hasSubmission);
  submitMcqButton.classList.toggle("hidden", !flowState.hasSubmission || flowState.hasMcqSubmission || freetextOnly);

  const hasResultStatus = isAssessmentResultReady(flowState.resultStatus);
  resetSubmissionFlowButton.classList.toggle("hidden", !hasResultStatus);
  // Feedback (#549): once the participant has passed, retry/«delete & start over» should be a
  // discreet secondary action — not compete with the pass celebration. A failed result keeps it
  // at normal prominence so a retake is easy.
  // #978 F3: dette var en STATUSBLIND avledning som overlevde konverteringen, fordi verdien er
  // aliasert til `resultPassFail` og vakta lette etter `passFailTotal`. Resultatet var
  // selvmotsigende: banneret holdt en bestått-under-vurdering noeytral uten konfetti, mens den
  // samme renderingen gjorde retake-knappen diskret som om utfallet var endelig.
  //
  // #940: regelen snudd, og gjort til det den alltid handlet om. Knappen skal være FREMTREDENDE
  // bare når et nytt forsøk er det åpenbare neste steget — altså etter en avgjort stryk. Alt annet
  // er diskret.
  //
  // ⚠️ Funnet ved å SE på den ekte siden: under «Ingenting mer å gjøre nå» sto en rød knapp som
  // ropte høyest på skjermen. Den motsier beskjeden, og et nytt forsøk er dessuten ikke mulig mens
  // en sensor har saken.
  const settledFail = deriveOutcome({
    passFailTotal: flowState.resultPassFail,
    submissionStatus: flowState.resultStatus,
  }) === "failed";
  resetSubmissionFlowButton.classList.toggle("reset-flow-discreet", hasResultStatus && !settledFail);

  const createSubmissionBusy = createSubmissionButton.dataset.busy === "true";
  const submitMcqBusy = submitMcqButton.dataset.busy === "true";
  const queueBusy = queueAssessmentButton.dataset.busy === "true";
  const checkAssessmentBusy = checkAssessmentButton.dataset.busy === "true";
  const checkResultBusy = checkResultButton.dataset.busy === "true";
  const createAppealBusy = createAppealButton.dataset.busy === "true";
  const resetFlowBusy = resetSubmissionFlowButton.dataset.busy === "true";

  if (previewModeEnabled) {
    assessmentSection.classList.toggle("hidden", !flowState.hasMcqSubmission);
    mcqSection.classList.toggle("hidden", !hasSelectedModule || !flowState.hasSubmission || (!hasPreviewQuestions && flowState.hasMcqSubmission));
    setSectionLocked(assessmentSection, false);
    appealSection.classList.add("hidden");
    if (historySection) {
      historySection.classList.add("hidden");
    }
    queueAssessmentButton.classList.add("hidden");
    checkAssessmentButton.classList.add("hidden");
    checkResultButton.classList.add("hidden");
    createAppealButton.classList.add("hidden");
    createSubmissionButton.classList.toggle("hidden", flowState.hasSubmission);
    submitMcqButton.classList.toggle("hidden", !flowState.hasSubmission || flowState.hasMcqSubmission || !hasPreviewQuestions);
    createSubmissionButton.disabled =
      createSubmissionBusy ||
      flowState.hasSubmission ||
      !validateSubmissionInputState().valid;
    submitMcqButton.disabled =
      submitMcqBusy ||
      !flowState.hasSubmission ||
      flowState.hasMcqSubmission ||
      !hasPreviewQuestions;
    resetSubmissionFlowButton.classList.toggle("hidden", !(flowState.hasSubmission || flowState.hasMcqSubmission));
    resetSubmissionFlowButton.disabled = resetFlowBusy || !(flowState.hasSubmission || flowState.hasMcqSubmission);
    assessmentGateHint.textContent = flowState.hasMcqSubmission
      ? t("preview.assessmentUnavailable")
      : t("preview.completeMcqFirst");
    checkAssessmentHint.textContent = "";
    appealGateHint.textContent = "";
    return;
  }

  createSubmissionButton.disabled =
    createSubmissionBusy ||
    flowState.hasSubmission ||
    !validateSubmissionInputState().valid;
  submitMcqButton.disabled =
    submitMcqBusy ||
    !flowState.hasSubmission ||
    flowState.hasMcqSubmission ||
    currentQuestions.length === 0;
  const isAutoLoopActive = autoAssessmentEnabled && autoAssessmentTicker !== null;
  queueAssessmentButton.disabled = isAutoLoopActive || queueBusy || !gate.assessmentUnlocked;
  checkResultButton.disabled = isAutoLoopActive || checkResultBusy || !gate.assessmentUnlocked;
  checkAssessmentButton.disabled = isAutoLoopActive || checkAssessmentBusy || !gate.checkAssessmentUnlocked;
  createAppealButton.disabled = createAppealBusy || !gate.appealUnlocked;
  resetSubmissionFlowButton.disabled = resetFlowBusy || !hasResultStatus;

  assessmentGateHint.textContent = t(gate.assessmentHintKey);
  checkAssessmentHint.textContent = t(gate.checkAssessmentHintKey);
  appealGateHint.textContent = t(gate.appealHintKey);
  // #940: gating kjører på hver tilstandsendring. Uten dette ville et nytt forsøk etter et
  // resultat starte med kontrollene fortsatt skjult — de skal tilbake når resultatet er borte.
  applyResultChrome(resultSummary?.dataset.hasResult === "true");
  renderAppealState();
  applySubmissionReadMode();
}

function getFlowSettings() {
  const configured = participantRuntimeConfig?.flow ?? {};
  const pollIntervalSeconds = Math.max(1, Math.min(30, Number(configured.pollIntervalSeconds) || 2));
  const maxWaitSeconds = Math.max(pollIntervalSeconds, Math.min(600, Number(configured.maxWaitSeconds) || 90));
  return {
    autoStartAfterMcq: configured.autoStartAfterMcq !== false,
    pollIntervalSeconds,
    maxWaitSeconds,
  };
}

function setAssessmentProgressDetail(detailKey = "", countdown = null) {
  assessmentProgressDetailKey = detailKey;
  assessmentProgressDetailCountdown = typeof countdown === "number" ? Math.max(0, Math.floor(countdown)) : null;
}

function stopAutoAssessmentLoop(clearDetail = true) {
  if (autoAssessmentTicker) {
    clearInterval(autoAssessmentTicker);
    autoAssessmentTicker = null;
  }
  autoAssessmentSubmissionId = "";
  autoAssessmentElapsedSeconds = 0;
  autoAssessmentNextPollInSeconds = 0;
  autoAssessmentRequestInFlight = false;

  if (clearDetail) {
    setAssessmentProgressDetail();
    renderAssessmentProgress();
  }
}

async function startAutomaticAssessmentFlow(submissionId) {
  const settings = getFlowSettings();
  if (!settings.autoStartAfterMcq || !submissionId || submissionId === "-") {
    return;
  }

  stopAutoAssessmentLoop(true);
  autoAssessmentSubmissionId = submissionId;
  autoAssessmentElapsedSeconds = 0;
  autoAssessmentNextPollInSeconds = settings.pollIntervalSeconds;

  assessmentProgressKey = "assessment.progress.waiting";
  setAssessmentProgressDetail("assessment.auto.starting");
  renderAssessmentProgress();

  try {
    await apiFetch(`/api/assessments/${submissionId}/run`, headers, {
      method: "POST",
      body: JSON.stringify({}),
    });
  } catch (error) {
    setAssessmentProgressDetail("assessment.auto.failedStart");
    renderAssessmentProgress();
    throw error;
  }

  flowState = {
    ...flowState,
    assessmentQueued: true,
  };
  setAssessmentProgressDetail("assessment.auto.started");
  renderAssessmentProgress();
  renderFlowGating();

  autoAssessmentTicker = setInterval(async () => {
    if (autoAssessmentRequestInFlight || autoAssessmentSubmissionId !== submissionId) {
      return;
    }

    autoAssessmentElapsedSeconds += 1;
    const remainingWaitSeconds = settings.maxWaitSeconds - autoAssessmentElapsedSeconds;
    if (remainingWaitSeconds <= 0) {
      stopAutoAssessmentLoop(false);
      setAssessmentProgressDetail("assessment.auto.timeout");
      renderAssessmentProgress();
      renderFlowGating();
      return;
    }

    autoAssessmentNextPollInSeconds = Math.max(0, autoAssessmentNextPollInSeconds - 1);
    renderAssessmentProgress();

    if (autoAssessmentNextPollInSeconds > 0) {
      return;
    }

    autoAssessmentNextPollInSeconds = settings.pollIntervalSeconds;
    autoAssessmentRequestInFlight = true;

    try {
      const assessmentBody = await apiFetch(`/api/assessments/${submissionId}`, headers);
      assessmentProgressKey = deriveAssessmentProgressKeyFromSubmissionStatus(
        assessmentBody.submissionStatus,
        assessmentBody.latestJob?.status,
      );
      renderAssessmentProgress();

      if (!isAssessmentResultReady(assessmentBody.submissionStatus)) {
        return;
      }

      const resultBody = await apiFetch(`/api/submissions/${submissionId}/result`, headers);
      renderResultSummary(resultBody);
      flowState = {
        ...flowState,
        resultStatus: typeof resultBody.status === "string" ? resultBody.status : null,
      };
      setAssessmentProgressDetail("assessment.auto.resultLoaded");
      renderAssessmentProgress();
      renderFlowGating();
      stopAutoAssessmentLoop(false);
    } catch (error) {
      logApiError(error);
    } finally {
      autoAssessmentRequestInFlight = false;
    }
  }, 1000);
}

function getDraftSettings() {
  const configured = participantRuntimeConfig?.drafts ?? {};
  return {
    storageKey: configured.storageKey || "participant.moduleDrafts.v1",
    ttlMinutes: Number(configured.ttlMinutes) > 0 ? Number(configured.ttlMinutes) : 240,
    maxModules: Number(configured.maxModules) > 0 ? Number(configured.maxModules) : 30,
  };
}

function readModuleDraftMap() {
  const settings = getDraftSettings();
  const envelope = parseDraftEnvelope(localStorage.getItem(settings.storageKey));
  const pruned = pruneExpiredModuleDrafts(envelope.modules, settings.ttlMinutes);
  if (Object.keys(pruned).length !== Object.keys(envelope.modules).length) {
    localStorage.setItem(settings.storageKey, JSON.stringify({ modules: pruned }));
  }
  return pruned;
}

function writeModuleDraftMap(moduleDrafts) {
  const settings = getDraftSettings();
  localStorage.setItem(settings.storageKey, JSON.stringify({ modules: moduleDrafts }));
}

function setDraftStatus(kind, moduleTitle) {
  const safeTitle = moduleTitle || t("submission.selectedModuleNone");

  if (kind === "saved") {
    draftStatus.textContent = `${t("draft.savedPrefix")}: ${safeTitle}`;
    draftStatus.dataset.state = "saved";
    return;
  }

  if (kind === "restored") {
    draftStatus.textContent = `${t("draft.restoredPrefix")}: ${safeTitle}`;
    draftStatus.dataset.state = "restored";
    return;
  }

  if (kind === "cleared") {
    draftStatus.textContent = `${t("draft.clearedPrefix")}: ${safeTitle}`;
    draftStatus.dataset.state = "cleared";
    return;
  }

  draftStatus.textContent = t("draft.none");
  draftStatus.dataset.state = "none";
}

function resetModuleDraftInputsToDefaultLocaleValues() {
  for (const field of currentSubmissionFields) {
    const element = submissionFieldsContainer.querySelector(`[data-field-id="${field.id}"]`);
    if (element) {
      element.value = localizePreviewText(field.defaultValue);
    }
  }
}

function collectCurrentMcqDraft() {
  if (!Array.isArray(currentQuestions) || currentQuestions.length === 0) {
    return null;
  }

  const responses = {};
  for (const question of currentQuestions) {
    const selected = selectedForQuestion(question);
    if (selected) {
      responses[question.id] = selected;
    }
  }

  const attemptId = attemptIdLabel.textContent;
  if (attemptId && attemptId !== "-") {
    // #1160: innleveringen og versjonen forsøket hører til, så det kan fortsettes etter en oppfriskning eller en pause.
    const submissionId = submissionIdLabel.textContent;
    return {
      attemptId,
      submissionId: submissionId && submissionId !== "-" ? submissionId : null,
      moduleVersionId: mcqAttemptVersionId,
      locale: mcqAttemptLocale,
      questions: currentQuestions,
      responses,
    };
  }

  if (Object.keys(responses).length > 0) {
    return {
      attemptId: null,
      questions: currentQuestions,
      responses,
    };
  }

  return null;
}

function persistCurrentModuleDraft(showStatus = false) {
  const selectedModule = resolveSelectedModule(loadedModules, selectedModuleId);
  if (!selectedModule) {
    return { saved: false, meaningful: false, title: "" };
  }
  // 2.126.0: mens forrige resultat hentes, står det leverte svaret ennå ikke i feltene, og kladden som
  // ligger lagret er den riktige. Å lagre nå ville erstattet den med en uten merket — og resultatet
  // ville forsvunnet neste gang modulen ble åpnet (QA-porten 2026-11-01).
  if (earlierResultLoading === selectedModule.id) {
    return { saved: false, meaningful: false, title: selectedModule.title };
  }
  // #1160: det samme mens et påbegynt forsøk hentes: siden har ennå ikke innleveringen, og en lagring nå ville tatt den ut av
  // kladden, så forsøket ikke kunne fortsettes neste gang.
  if (mcqResumeLoading === selectedModule.id) {
    return { saved: false, meaningful: false, title: selectedModule.title };
  }

  const settings = getDraftSettings();
  const existing = readModuleDraftMap();

  // #934 skive 5a-1: tekst til felt siden ikke har lenger, følger med videre. Lagringen erstatter hele kladden.
  const data = Object.fromEntries(
    orphanedDraftTexts(existing[selectedModule.id], renderedSubmissionFieldIds()).map(({ id, text }) => [id, text]),
  );
  for (const field of currentSubmissionFields) {
    const element = submissionFieldsContainer.querySelector(`[data-field-id="${field.id}"]`);
    data[field.id] = element?.value ?? "";
  }
  data.mcq = collectCurrentMcqDraft();
  const aiDeclaration = currentAiDeclarationDraft();
  if (aiDeclaration) data[AI_DECLARATION_DRAFT_KEY] = aiDeclaration;
  // 2.126.0: en kladd lagret mens et svar er levert, er restene av det svaret — ikke et nytt forsøk.
  // Merket lar modulen vise resultatet igjen neste gang den åpnes (earlierResultToShow).
  const submittedAs = submissionIdLabel.textContent;
  if (flowState.hasSubmission && submittedAs && submittedAs !== "-") data.submittedAs = submittedAs;

  const updated = upsertModuleDraft(existing, selectedModule.id, data, Date.now(), settings.maxModules);
  writeModuleDraftMap(updated);

  if (showStatus) {
    setDraftStatus("saved", selectedModule.title);
  }

  return {
    saved: true,
    meaningful: hasMeaningfulStoredDraft(updated[selectedModule.id]),
    title: selectedModule.title,
  };
}

function scheduleDraftAutosave() {
  if (!selectedModuleId) {
    return;
  }

  if (autosaveTimer) {
    clearTimeout(autosaveTimer);
  }

  autosaveTimer = setTimeout(() => {
    persistCurrentModuleDraft(true);
  }, 250);
}

function renderedSubmissionFieldIds() {
  return [...submissionFieldsContainer.querySelectorAll("[data-field-id]")].map((element) => element.dataset.fieldId);
}

// #934 skive 5a-1: teksten står urørt ved siden av de nye feltene. Deltakeren avgjør selv hva som kan brukes; de nye
// feltene kan spørre om noe annet, så den fylles ikke inn i dem.
function renderOrphanedDraftTexts(draft) {
  const texts = orphanedDraftTexts(draft, renderedSubmissionFieldIds());
  orphanedDraftPanel.replaceChildren();
  orphanedDraftPanel.hidden = texts.length === 0;
  if (texts.length === 0) {
    return;
  }
  const heading = document.createElement("div");
  heading.className = "module-brief-label";
  heading.textContent = t("draft.orphaned.heading");
  const hint = document.createElement("p");
  hint.className = "small";
  hint.textContent = t("draft.orphaned.hint");
  orphanedDraftPanel.append(heading, hint);
  for (const { text } of texts) {
    const textarea = document.createElement("textarea");
    textarea.readOnly = true;
    textarea.rows = 6;
    textarea.value = text;
    textarea.setAttribute("aria-label", t("draft.orphaned.heading"));
    orphanedDraftPanel.append(textarea);
  }
}

function restoreDraftForSelectedModule(showStatus = true) {
  const selectedModule = resolveSelectedModule(loadedModules, selectedModuleId);
  if (!selectedModule) {
    renderOrphanedDraftTexts(null);
    setDraftStatus("none", "");
    return;
  }

  const moduleDrafts = readModuleDraftMap();
  const draft = moduleDrafts[selectedModule.id];
  renderOrphanedDraftTexts(draft);

  if (!draft) {
    resetModuleDraftInputsToDefaultLocaleValues();
    currentQuestions = [];
    attemptIdLabel.textContent = "-";
    mcqAttemptVersionId = null;
    renderQuestions();
    updateCreateSubmissionAvailability();
    if (showStatus) {
      setDraftStatus("none", selectedModule.title);
    }
    return;
  }

  for (const field of currentSubmissionFields) {
    const element = submissionFieldsContainer.querySelector(`[data-field-id="${field.id}"]`);
    if (element) {
      element.value = typeof draft[field.id] === "string" ? draft[field.id] : "";
    }
  }

  const mcqDraft = draft.mcq;
  if (mcqDraft && Array.isArray(mcqDraft.questions)) {
    currentQuestions = mcqDraft.questions;
    attemptIdLabel.textContent = mcqDraft.attemptId || "-";
    mcqAttemptVersionId = mcqDraft.moduleVersionId ?? null;
    mcqAttemptLocale = mcqDraft.locale ?? null;
    renderQuestions(mcqDraft.responses ?? {});
  } else {
    currentQuestions = [];
    attemptIdLabel.textContent = "-";
    mcqAttemptVersionId = null;
    renderQuestions();
  }

  restoreAiDeclarationFromDraft(draft);

  if (showStatus) {
    setDraftStatus("restored", selectedModule.title);
  }
  updateCreateSubmissionAvailability();
}

function renderRolePresetControl() {
  // #1046: fire identiske kopier, to ulike oppforsler. Se `/static/role-preset-control.js`.
  delRenderRolePresetControl({
    select: mockRolePresetSelect,
    hint: mockRolePresetHint,
    container: mockRolePresetContainer,
    roleSwitchState,
    currentRoles: rolesInput.value,
    t,
  });
}

function renderWorkspaceNavigation() {
  if (!workspaceNav) {
    return;
  }
  const items = resolveWorkspaceNavigationItems(
    participantRuntimeConfig?.navigation?.items,
    rolesInput.value,
    window.location.pathname,
  );
  renderWorkspaceNavigationWithProfile({
    workspaceNav,
    localePicker: document.querySelector(".locale-picker"),
    items,
    buildLabel: (item) => t(item.labelKey),
  });
}

async function loadParticipantConsoleConfig() {
  try {
    const body = await getConsoleConfig();
    participantRuntimeConfig = {
      ...participantRuntimeConfig,
      ...body,
      navigation: {
        ...participantRuntimeConfig.navigation,
        ...(body?.navigation ?? {}),
      },
      drafts: {
        ...participantRuntimeConfig.drafts,
        ...(body?.drafts ?? {}),
      },
      flow: {
        ...participantRuntimeConfig.flow,
        ...(body?.flow ?? {}),
      },
    };
    roleSwitchState = resolveRoleSwitchState(participantRuntimeConfig);
  } catch {
    roleSwitchState = resolveRoleSwitchState(participantRuntimeConfig);
  }

  document.body.classList.toggle("auth-entra", roleSwitchState.authMode === "entra");
  // Auth-modus er nå kjent → fjern «resolving»-tilstanden (dev-kortet vises kun i ekte mock-modus,
  // aldri som et blink i prod/stage). Se shared.css `body.auth-resolving .mock-identity-card`.
  document.body.classList.remove("auth-resolving");
  applyOutputVisibility();
  applyIdentityDefaults();
  applyCourseOnlyMode();
  renderRolePresetControl();

  if (roleSwitchState.authMode === "entra") {
    try {
      const me = await apiFetch("/api/me", headers);
      if (Array.isArray(me?.user?.roles) && me.user.roles.length > 0) {
        rolesInput.value = me.user.roles.join(",");
      }
    } catch {
      // nav renders with empty roles if /api/me fails
    }
  }

  renderWorkspaceNavigation();
  await initConsentGuard(headers, currentLocale);
  fetchQueueCounts(headers).then((counts) => applyNavReviewBadge(workspaceNav, counts));

  // #921: kurslista henter seg selv. «Hvilke kurs har jeg?» er hele grunnen til at deltakeren er
  // her, og svaret lå bak et klikk på «Last kurs». Lastingen må skje ETTER at identiteten er
  // populert (#541), ellers går forespørselen med tom x-user-id og 403-er. Knappen blir stående
  // som en eksplisitt oppfrisking (og som stabil e2e-inngang), men er ikke lenger et krav.
  // Forhåndsvisning viser en admin-kladd, ikke deltakerens egne kurs — der skal ingenting hentes.
  if (!previewModeEnabled) {
    loadParticipantCourses().catch(() => {/* stille — knappen er fortsatt der å prøve med */});
  }
}

// #495-follow-up: når PARTICIPANT_COURSE_ONLY er på, når deltakere moduler kun via kurs — skjul den
// frittstående modul-seksjonen. Modul åpnet via course player bruker submission-/MCQ-seksjonene
// (ikke denne lista), så den flyten er upåvirket.
function applyCourseOnlyMode() {
  // #495: the standalone module section is hidden by DEFAULT (inline style in participant.html) so it no
  // longer flashes-then-hides (FOUC) while the runtime config loads. Reveal it only when course-only mode
  // is OFF — i.e. the legacy standalone flow is explicitly enabled (dev/test). In prod (courseOnly) it
  // simply stays hidden from first paint.
  const courseOnly = Boolean(participantRuntimeConfig?.courseOnly);
  // #865: in course-only mode the module workspace only ever appears inline under a course row, so
  // its "home" location is hidden (CSS). The standalone (dev/test) flow keeps the home workspace.
  document.body.classList.toggle("participant-course-only", courseOnly);
  if (!courseOnly) {
    setHidden(document.getElementById("moduleListSection"), false);
  }
}

function applyIdentityDefaults() {
  // #1046: se `/static/identity-defaults.js`. HVILKEN rolle som leses er flatens eget valg.
  delApplyIdentityDefaults(participantRuntimeConfig?.identityDefaults?.participant , rolesInput);
}

function headers() {
  const roles = rolesInput
    .value.split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .join(",");

  return buildConsoleHeaders({
    userId: document.getElementById("userId").value,
    email: document.getElementById("email").value,
    name: document.getElementById("name").value,
    department: document.getElementById("department").value,
    roles,
    locale: currentLocale,
  });
}

// #988: `apiFetch` bygger `error.message` som `"<status>: <hele JSON-kroppen>"` (api-client.js:167).
// Havner den strengen i `log()`, ser DELTAKEREN rå JSON — og på denne flaten er det verst: en
// kandidat midt i en test fikk `{"code":"too_small","path":["responses",3]}` og kunne ikke vite at
// det betydde «du glemte spørsmål 4».
//
// ⚠️ Oversettelsen ligger HER, i den delte loggeren, ikke i den ene knappen som utløste saken.
// participant.js har tre kjente steder som sender `error.message` videre (baselinen i
// test/raw-server-error-guard.test.js). Å fikse kallstedet ville løst ett av tre og latt de to
// andre stå — nøyaktig «riktig fiks, ufullstendig flate».
//
// ⚠️ #992: detaljene går IKKE i toastens detaljfelt. Det var min første fiks, og den løste
// ingenting: `showToast` rendrer `detail` som et synlig `<p class="toast__detail">` (toast.js:84),
// så kandidaten så fortsatt hele Zod-dumpen — bare i grått, under den lokaliserte overskriften.
//
// Forskjellen mot forfatterflaten er hvem som leser. En forfatter kan bruke `path: ["bodyMarkdown"]`
// til noe; en kandidat midt i en test kan ikke, og for hen er dumpen bare støy som ser ut som en
// systemfeil. Derfor beholder admin-flatene detaljfeltet (`section-portability-916.spec.ts`), mens
// deltakerflaten sender det til `diagnostic` — konsollet, og råpanelet når feilsøking er slått på.
// #983: deltakerkonsollet hadde SIN EGEN feiloversetter. Den kjente to nøkler —
// `errors.apiValidation` og `errors.apiGeneric` — og slo aldri opp `errors.api.<kode>`.
//
// ⚠️ Den delte tabellen fantes hele tiden, med `rate_limited` på tre språk. Konsollet spurte den
// bare aldri. Resultatet: en deltaker med bokmål som leverte to ganger raskt fikk «Too many
// submission requests. Retry in 60 seconds.» — og modul-lista ble tømt og erstattet av den
// engelske setningen. Tomtilstand og feilmelding i ett, på feil språk.
//
// ⚠️ Deltakerkonsollet var den ENESTE skjermen som ikke brukte `describeApiError`. Alle de andre
// gjorde det. En andre kopi av en oversetter driver alltid fra originalen; denne rakk å bli to
// nøkler bak.
//
// `diagnostic` beholder navnet sitt: `showToast(msg, type, detail)` tar en `detail` som tredje
// argument, og et felt med det navnet inviterer neste kaller til å sende det rett dit.
function humanizeApiError(text) {
  const described = describeApiError(text?.body ? text : { message: text }, t);
  if (!described.code) return null;
  return { headline: described.headline, diagnostic: described.detail ?? described.headline };
}

// #988: samme oversettelse som `log()` bruker, for de kallstedene som går rett til showToast.
// De tre i kursflytene under er baselinen for participant.js i test/raw-server-error-guard.test.js.
function participantErrorToast(error, fallbackKey) {
  const humanized = typeof error?.message === "string" ? humanizeApiError(error.message) : null;
  if (humanized) {
    console.warn("[participant] API error", humanized.diagnostic);
    showToast(humanized.headline, "error");
    return;
  }
  showToast(error instanceof Error ? error.message : t(fallbackKey), "error");
}

/**
 * En API-feil vist i utdataruta — samme vei som `log()`, men kallstedet slipper å vite HVORDAN en
 * feil bærer teksten sin.
 *
 * ⚠️ Ti kallsteder skrev `log(error.message)`. De var trygge (log oversetter selv gjennom den
 * delte tabellen), men hvert av dem gjentok kunnskapen om at teksten ligger i `.message` — og
 * vakta `raw-server-error-guard` kan ikke se forskjell på det og en rå utskrift. Nå står den
 * kunnskapen ett sted, og de ti sier hva de mener i stedet for hvordan de gjør det.
 */
function logApiError(error, options = {}) {
  log(typeof error?.message === "string" ? error.message : String(error), options);
}

function log(data, options = {}) {

  const { notify = true, detail = "" } = options;
  const humanized = typeof data === "string" ? humanizeApiError(data) : null;
  const statusText = humanized ? humanized.headline : summarizeParticipantResponse(data);
  // #992: `detail` fra kalleren er vår egen, lokaliserte prosa og hører hjemme i toasten. Serverens
  // JSON gjør ikke det — den går til konsollet, og til råpanelet under når feilsøking er på.
  if (humanized) console.warn("[participant] API error", humanized.diagnostic);
  const toastDetail = detail || "";

  output.dataset.hasContent = "true";
  outputStatus.dataset.hasContent = "true";
  outputStatus.textContent = statusText;

  // #1161: et VELLYKKET svar gir ingen toast. Oppsummeringen av det («Opprett innlevering: <id>», «Request completed.»,
  // «Updated: submission») er en linje for feilsøkingspanelet, ikke en beskjed til deltakeren: det deltakeren trenger å se,
  // står på siden (spørsmålene, framdriften, resultatet, anken). Feil, og tekster kalleren har skrevet selv, vises som før.
  // En ny toast for noe som gikk bra, skrives som en menneskelig, oversatt tekst der den hører hjemme (showToast(t(…))).
  if (notify && (humanized || typeof data === "string")) {
    showToast(statusText, humanized ? "error" : inferParticipantToastType(data), toastDetail);
  }

  if (!isRawDebugEnabled()) {
    output.textContent = "";
    return;
  }

  output.textContent = formatOutputDetail(data);
}


async function loadVersion() {
  try {
    const body = await apiFetch("/version", { headers: {} });
    const version = body.version ?? "unknown";
    appVersionLabel.textContent = `v${version}`;
  } catch {
    appVersionLabel.textContent = "unknown";
  }
}


function isCompletedModuleStatus(value) {
  return COMPLETED_MODULE_STATUSES.has(typeof value === "string" ? value.toUpperCase() : "");
}

function formatModuleStatusSummary(module) {
  const latestStatus = module?.participantStatus?.latestStatus;
  if (!isCompletedModuleStatus(latestStatus)) {
    return "";
  }

  const parts = [t("modules.completedBadge")];
  if (module?.participantStatus?.latestDecision && typeof module.participantStatus.latestDecision.totalScore === "number") {
    parts.push(
      `${t("modules.latestScoreLabel")}: ${formatNumber(module.participantStatus.latestDecision.totalScore)}`,
    );
  }
  if (module?.participantStatus?.latestSubmittedAt) {
    parts.push(
      `${t("modules.completedAtLabel")}: ${formatDateTime(module.participantStatus.latestSubmittedAt)}`,
    );
  }
  return parts.join(" · ");
}


function localizeSubmissionStatus(value) {
  const normalized = typeof value === "string" ? value.toUpperCase() : "";
  return t(`result.statusValue.${normalized || "UNKNOWN"}`);
}

function localizeAppealStatus(value) {
  const normalized = typeof value === "string" ? value.toUpperCase() : "";
  return t(`appeal.statusValue.${normalized || "UNKNOWN"}`);
}

// #978: regelen bor nå i /static/outcome.js. Denne var den ENESTE av de tre variantene i
// klienten som så statusen, og er derfor den som ble kanonisert.
function outcomeClass(passFailTotal, submissionStatus) {
  return outcomeClassFor(deriveOutcome({ passFailTotal, submissionStatus }));
}

function localizeDecisionType(value, submissionStatus, passFailTotal) {
  const outcome = deriveOutcome({ passFailTotal, submissionStatus });
  if (outcome === OUTCOME_PENDING) {
    return t("result.decisionValue.MANUAL_REVIEW_PENDING");
  }

  const normalized = typeof value === "string" ? value.toUpperCase() : "";
  if (normalized === "AUTOMATIC") {
    return outcome === OUTCOME_PASSED
      ? t("result.decisionValue.AUTOMATIC_PASS")
      : outcome === OUTCOME_FAILED
        ? t("result.decisionValue.AUTOMATIC_FAIL")
        : t("result.decisionValue.AUTOMATIC");
  }
  return t(`result.decisionValue.${normalized || "UNKNOWN"}`);
}

function localizeCriterionName(criterion) {
  const key = typeof criterion === "string" ? criterion : "";
  const translationKey = `result.criterion.${key}`;
  const localized = t(translationKey);
  if (localized !== translationKey) return localized;
  // Try snake_case normalization: "Technical Accuracy" / "technicalAccuracy" → "technical_accuracy"
  const snakeKey = key
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
  if (snakeKey && snakeKey !== key) {
    const snakeTranslationKey = `result.criterion.${snakeKey}`;
    const snakeLocalized = t(snakeTranslationKey);
    if (snakeLocalized !== snakeTranslationKey) return snakeLocalized;
  }
  // Format raw key: snake_case and camelCase → readable words
  return key
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

// #1024: her lå `localizeKnownContent` og to gjettekart — 19 engelske forbedringsråd og fem
// stub-begrunnelser — som slo opp modellens frie tekst mot en oversatt nøkkel.
//
// ⚠️ De var lag fra tiden FØR `buildResponseLanguageInstruction`. Serveren ber nå modellen skrive
// `improvement_advice` og `criterion_rationales` på deltakerens språk, og `responseLocale` er
// koblet til besvarelsens språk. Et engelsk oppslag kan da ikke treffe.
//
// Målt før fjerning: kriteriekartet lette etter «Stub: submission appears relevant to the module
// task.», mens serveren sender «Stub: assessed criterion <id>.» — teksten ble endret, kartet ikke,
// og oppslaget kunne aldri matche. Stubbens tre forbedringsråd traff 0 av de 19 oppføringene.
//
// Teksten vises nå slik den er lagret. Rader vurdert før språkinstruksjonen står med engelsk tekst
// i databasen, og det er den ærlige visningen av dem (produkteier 2026-09-04).

/**
 * #1019: forbeholdet fra vurderingen, på deltakerens språk.
 *
 * ⚠️ Dette gjettet tidligere på delstrenger i språkmodellens engelske frittekst — «low confidence»
 * pluss «sparse» eller «limited cues» — med et kart over fire setninger modellen kanskje skrev
 * ordrett. Bommet det, sto engelsk tekst i et norsk skjermbilde. Notatet er GENERERT og kan
 * formuleres om når som helst; en gjetning på fri tekst kan ikke være stabil.
 *
 * Serveren sender nå nivået som en verdi (`deriveConfidenceLevel`), og `null` når det ikke er noe
 * forbehold å melde — da vises ingen rad. Samme mønster som #950 innførte for begrunnelsen.
 */
function localizeConfidence(level) {
  if (level === "low") return t("result.confidenceValue.low");
  if (level === "medium") return t("result.confidenceValue.medium");
  return null;
}

function deriveAssessmentProgressKeyFromSubmissionStatus(status, latestJobStatus) {
  const normalizedStatus = typeof status === "string" ? status.toUpperCase() : "";
  const normalizedJobStatus = typeof latestJobStatus === "string" ? latestJobStatus.toUpperCase() : "";

  if (normalizedJobStatus === "FAILED") {
    return "assessment.progress.failed";
  }
  if (normalizedStatus === "COMPLETED") {
    return "assessment.progress.completed";
  }
  if (normalizedStatus === "UNDER_REVIEW") {
    return "assessment.progress.underReview";
  }
  if (normalizedStatus === "SCORED") {
    return "assessment.progress.completed";
  }
  if (normalizedStatus === "PROCESSING" || normalizedJobStatus === "RUNNING" || normalizedJobStatus === "PENDING") {
    return "assessment.progress.waiting";
  }
  if (normalizedStatus === "SUBMITTED") {
    return "assessment.progress.waiting";
  }
  return "assessment.progress.idle";
}

function renderAssessmentProgress() {
  hideLoading(assessmentProgressStatus);
  const base = t(assessmentProgressKey);
  let statusText = base;

  if (!assessmentProgressDetailKey) {
    statusText = base;
  } else {
    const detail = t(assessmentProgressDetailKey);
    if (typeof assessmentProgressDetailCountdown === "number") {
      statusText = `${base} ${detail} ${assessmentProgressDetailCountdown}s`;
    } else {
      statusText = `${base} ${detail}`;
    }
  }
  assessmentProgressStatus.textContent = statusText;

  const hasAutoTimer =
    autoAssessmentTicker !== null &&
    typeof autoAssessmentElapsedSeconds === "number" &&
    autoAssessmentElapsedSeconds >= 0;

  if (!hasAutoTimer) {
    assessmentProgressSeconds.textContent = "";
    assessmentProgressSeconds.classList.add("hidden");
    return;
  }

  assessmentProgressSeconds.textContent = `${t("assessment.auto.elapsedLabel")} ${autoAssessmentElapsedSeconds}s`;
  assessmentProgressSeconds.classList.remove("hidden");
}

function renderAppealState() {
  if (previewModeEnabled) {
    appealSection.classList.add("hidden");
    createAppealButton.classList.add("hidden");
    appealSubmittedStatus.textContent = "";
    appealNextSteps.textContent = "";
    appealIdLabel.textContent = "-";
    return;
  }

  const hasAppeal = latestAppeal && typeof latestAppeal.id === "string";
  // #978: to innganger til samme handling ga to svar. Divergensen er løst — i den PERMISSIVE
  // retningen: anke er tillatt også mens saken er under manuell vurdering, slik serveren alltid
  // har gjort. Se /static/outcome.js for hvorfor det ble omvendt av første utkast.
  const isNegativeResult = isAppealableFail({
    passFailTotal: latestResult?.decision?.passFailTotal,
    submissionStatus: latestResult?.status,
  });
  const shouldShowAppealSection = hasAppeal || isNegativeResult;

  appealSection.classList.toggle("hidden", !shouldShowAppealSection);

  if (!shouldShowAppealSection) {
    createAppealButton.classList.add("hidden");
    appealSubmittedStatus.textContent = "";
    appealNextSteps.textContent = "";
    appealIdLabel.textContent = "-";
    return;
  }

  if (hasAppeal) {
    createAppealButton.classList.add("hidden");
    createAppealButton.disabled = true;
    appealSubmittedStatus.textContent =
      `${t("appeal.submittedPrefix")}: ${latestAppeal.id} (${localizeAppealStatus(latestAppeal.appealStatus)})`;
    appealNextSteps.textContent = t("appeal.nextSteps");
    appealIdLabel.textContent = latestAppeal.id;
    return;
  }

  createAppealButton.classList.remove("hidden");
  appealIdLabel.textContent = "-";
  appealSubmittedStatus.textContent = t("appeal.readyForSubmission");
  appealNextSteps.textContent = "";
}

function clearSummaryContainer(element) {
  if (!element) {
    return;
  }

  element.innerHTML = "";
}

// ── #940: resultatskjermen ──────────────────────────────────────────────────────────────────────
//
// Åtte likestilte rader for å si «bestått, 100 %». Nå avgjør UTFALLET hva som står åpent, og resten
// ligger bak «Vis detaljer». Reglene selv bor i result-summary.js, fordi de ellers bare kunne prøves
// ved å rendre hele flaten (#982).

/**
 * Setter inn {navn}, samme konvensjon som resten av fila.
 *
 * ⚠️ TALL formateres med `formatNumber`, ikke med `String()`. QA-porten runde 3 målte at
 * overskrifta sa «Ikke bestått — 66.67 %» med PUNKTUM, mens delpoengene på SAMME underlinje sto med
 * komma — de gikk gjennom formatNumber, overskrifta ikke. Det rammer enhver flervalgsmodul der
 * antall spørsmål ikke går opp i 100.
 */
function fillPlaceholders(template, params) {
  let out = String(template ?? "");
  for (const [key, value] of Object.entries(params ?? {})) {
    const shown = typeof value === "number" ? formatNumber(value) : String(value);
    out = out.split(`{${key}}`).join(shown);
  }
  return out;
}

/** «Flervalg 28 · Praktisk 48» — delpoengene som én tekst, på deltakerens språk. */
function formatScoreParts(parts) {
  return (parts ?? []).map((part) => `${t(part.labelKey)} ${formatNumber(part.value)}`).join(" · ");
}

function buildHeadlineText(headline) {
  const text = fillPlaceholders(t(headline.key), headline.params);
  if (!headline.subKey) return { text, sub: "" };
  const subParams = { ...headline.subParams };
  if (Array.isArray(subParams.parts)) subParams.parts = formatScoreParts(subParams.parts);
  return { text, sub: fillPlaceholders(t(headline.subKey), subParams) };
}

/**
 * Verdien for én rad. Radene er navngitt i result-summary.js; her slås de opp.
 *
 * ⚠️ Returnerer null når raden ikke har noe å si. En rad som viser «–» bruker plass på å fortelle
 * at den er tom — det var ett av de åtte elementene som skulle bort.
 */
function resultRowContent(row, body) {
  // ⚠️ QA-porten runde 4: doc-kommentaren over lovet dette, men bare `submissionId`-grenen holdt
  // det. `formatNumber(null)` gir «-», så poengradene viste en strek i alle vente-tilstandene — og
  // siden utfellingen HUSKES, så en deltaker som hadde åpnet detaljene før dette uten å klikke.
  //
  // Min egen e2e for «ingen strek-rader» var falskt grønn: fiksturet var et BESTÅTT resultat, der
  // poengradene aldri planlegges i det hele tatt. Testen kunne ikke nå påstanden sin.
  const score = (key, labelKey) => {
    const value = body.scoreComponents?.[key];
    return typeof value === "number" ? { label: t(labelKey), value: formatNumber(value) } : null;
  };

  switch (row) {
    case "status":
      return { label: t("result.status"), value: localizeSubmissionStatus(body.status) };
    case "totalScore":
      return score("totalScore", "result.totalScore");
    case "mcqScore":
      return score("mcqScaledScore", "result.mcqScore");
    case "practicalScore":
      return score("practicalScaledScore", "result.practicalScore");
    case "decision":
      // Uten et vedtak sa raden «Ukjent», som er en rad som bruker plass på å si at den er tom.
      if (!body.decision) return null;
      return {
        label: t("result.decision"),
        value: localizeDecisionType(body.decision?.decisionType, body.status, body.decision?.passFailTotal),
        valueClass: outcomeClass(body.decision?.passFailTotal, body.status),
      };
    case "decisionReason":
      return { label: t("result.decisionReason"), value: localizeDecisionReason(body.participantGuidance, { translate: t, formatNumber }) };
    case "confidence": {
      const confidence = localizeConfidence(body.participantGuidance?.confidenceLevel);
      return confidence ? { label: t("result.confidence"), value: confidence } : null;
    }
    case "submissionId":
      // ⚠️ null, ikke "-". En rad som viser en strek bruker plass på å si at den er tom.
      // ⚠️ Dette er INNLEVERINGENS id, ikke forsøkets. «Forsøks-ID» er navnet på `attemptId` ellers
      // på siden, og to ulike verdier under samme navn er verre enn ingen av dem.
      return body.submissionId
        ? { label: t("result.submissionIdLabel"), value: body.submissionId, valueClass: "machine-id" }
        : null;
    default:
      return null;
  }
}

function appendPlannedRows(grid, rows, body) {
  for (const row of rows) {
    const content = resultRowContent(row, body);
    if (!content) continue;
    appendSummaryRow(grid, content.label, content.value, content.valueClass);
  }
}

const OUTCOME_MARKS = { passed: "\u2713", failed: "\u2715", review: "\u25F7", pending: "\u25F7" };

function buildResultCard(body) {
  const isMcqOnly = body.assessmentMode ? body.assessmentMode === "MCQ_ONLY" : selectedModuleIsMcqOnly();
  const isFreetextOnly = body.assessmentMode
    ? body.assessmentMode === "FREETEXT_ONLY"
    : selectedModuleIsFreetextOnly();

  const outcome = resolveOutcome(body.status, body.decision?.passFailTotal ?? null);
  lastResultOutcome = outcome;
  const headline = buildHeadline(outcome, {
    scoreComponents: body.scoreComponents ?? {},
    requirement: body.requirement ?? {},
    isMcqOnly,
    isFreetextOnly,
  });

  const reasonText = localizeDecisionReason(body.participantGuidance, { translate: t, formatNumber });
  const confidenceText = localizeConfidence(body.participantGuidance?.confidenceLevel);
  const plan = planRows(outcome, {
    isMcqOnly,
    isFreetextOnly,
    hasDecisionReason: Boolean(reasonText) && reasonText !== "-",
    // #1019: null betyr «ingenting å melde». Raden planlegges da ikke i det hele tatt.
    hasConfidence: Boolean(confidenceText),
  });

  const card = createSummaryCard("");

  const verdict = document.createElement("div");
  verdict.className = "result-verdict";

  const mark = document.createElement("span");
  mark.className = `result-mark result-mark-${outcome}`;
  mark.textContent = OUTCOME_MARKS[outcome] ?? "";
  // Dekorativ: utfallet står i teksten ved siden av, og en skjermleser skal ikke lese «hake».
  mark.setAttribute("aria-hidden", "true");

  const texts = buildHeadlineText(headline);
  const headlineNode = document.createElement("span");
  headlineNode.className = "result-headline";
  headlineNode.textContent = texts.text;

  if (texts.sub) {
    const subNode = document.createElement("span");
    subNode.className = "result-subline";
    subNode.textContent = texts.sub;
    headlineNode.appendChild(subNode);
  }

  verdict.append(mark, headlineNode);
  card.appendChild(verdict);

  if (plan.open.length > 0) {
    const openGrid = document.createElement("div");
    openGrid.className = "summary-grid result-open";
    appendPlannedRows(openGrid, plan.open, body);
    card.appendChild(openGrid);
  }

  if (plan.detail.length > 0) {
    const details = document.createElement("details");
    details.className = "result-details";
    // Åpnet du detaljene på ett resultat, vil du sannsynligvis ha dem åpne på neste.
    details.open = readDetailsOpen(safeLocalStorage());
    // `toggle` er den riktige hendelsen: den fanger både klikk og tastatur.
    //
    // ⚠️ Et utkast la til en `click`-lytter i tillegg, fordi QA-porten målte at lagringen sto tom
    // rett etter et klikk. Men det var TESTEN som navigerte før den kølagte oppgaven rakk å kjøre —
    // ikke produktet som mistet valget. En mutasjon bekreftet det: fjernes click-lytteren, merker
    // ingen test det. To skrivemåter ingen kan skille fra hverandre er kompleksitet uten dekning,
    // og testen venter nå på at verdien FAKTISK er skrevet i stedet.
    details.addEventListener("toggle", () => writeDetailsOpen(safeLocalStorage(), details.open));

    const summary = document.createElement("summary");
    summary.textContent = t("result.details.show");
    details.appendChild(summary);

    // ⚠️ Teksten «Vis detaljer» er den samme enten panelet er åpent eller lukket. En seende bruker
    // ser pila snu; en skjermleserbruker hører bare det samme igjen. <details> eksponerer riktignok
    // expanded-tilstanden selv, men det er ikke sant i alle nettleser/skjermleser-par — og en
    // beskrivende etikett koster ingenting.
    const syncSummaryLabel = () => {
      summary.setAttribute("aria-label", t(details.open ? "result.details.hide" : "result.details.show"));
    };
    syncSummaryLabel();
    details.addEventListener("toggle", syncSummaryLabel);

    const detailGrid = document.createElement("div");
    detailGrid.className = "summary-grid";
    appendPlannedRows(detailGrid, plan.detail, body);
    details.appendChild(detailGrid);

    card.appendChild(details);
  }

  return card;
}

/**
 * ⚠️ Selve OPPSLAGET av localStorage kaster i en nettleser som har lagring avslått — ikke bare
 * kallene på den. Derfor er også dette pakket inn.
 */
function safeLocalStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * #940: når resultatet står på skjermen, er kontrollene som produserte det ferdige.
 *
 * ⚠️ QA-porten fant dette: første runde byttet ut INNHOLDET i resultatkortet og lot alt rundt stå.
 * Seks av de åtte elementene saken lister lå i flyten utenfor kortet, ikke i det — «Sjekk framdrift»
 * som ikke kan sjekke noe, hintet som forklarer den, «Vurdering er ferdig» rett over et kort som
 * sier utfallet, «Vis resultat» som ber deg vise det som allerede vises, og etiketten
 * «Resultatoppsummering:» over en boks som selv sier hva den er.
 *
 * Det er samme feil som i #982: jeg fikset stedet jeg så på, og sjekket ikke hvem andre som gjorde
 * det samme. Saken listet elementene eksplisitt, og jeg fjernet to av åtte.
 *
 * ⚠️ `setHidden`, ikke `.hidden` — knappene har klasser som setter `display`, og de vinner over
 * `[hidden]` i kaskaden.
 *
 * Det som IKKE skjules: «Slett innlevering og start på nytt» (#549 — den skal være der, bare
 * nedtonet), og ankeseksjonen, som er neste steg for den som er uenig.
 */
// Utfallet fra siste rendring. `applyResultChrome` trenger det, og gating kjører uavhengig av
// resultatrenderingen — derfor må det holdes her og ikke leses ut av DOM-en.
let lastResultOutcome = null;

function applyResultChrome(hasResult) {
  // ⚠️ QA-porten runde 2: første utkast nøklet på «står det et kort der», og det var en DØDLÅS.
  //
  // Et resultat som fortsatt BEHANDLES rendrer også et kort («Besvarelsen din blir vurdert»). Da
  // skjulte vi «Start vurdering», «Sjekk framdrift» og «Vis resultat» — samtidig som «Slett
  // innlevering og start på nytt» er skjult av gatingen fordi statusen ikke er ferdig
  // (participant.js:~1264/1380). Null kontroller igjen.
  //
  // Realistisk vei inn: autoløkka gir opp etter 90 sekunder — som er en helt vanlig LLM-tid på en
  // delt B1-instans — deltakeren klikker «Vis resultat», og sitter fast.
  //
  // Kontrollene skal derfor bare bort når det ikke er mer å gjøre: bestått, ikke bestått, ukjent
  // utfall, eller til manuell vurdering (der kortet lover en e-post som faktisk sendes,
  // manualReviewService.ts:155). ALDRI mens noe holder på.
  //
  // ⚠️ «unknown» regnes IKKE som avgjort. En avgjort status uten vedtak — REJECTED er den ene i
  // enumet — ville ellers fått krommet skjult mens reset-knappen også er skjult av gatingen, altså
  // samme dødlås en gang til. Ingen kodesti skriver REJECTED i dag (#953), men vet vi ikke hva som
  // skjedde, er kontrollene nettopp det ærlige å la stå.
  const settled = hasResult
    && lastResultOutcome !== null
    && lastResultOutcome !== "pending"
    && lastResultOutcome !== "unknown";
  applySettledChrome(settled);
}

function applySettledChrome(hasResult) {
  for (const node of [checkAssessmentButton, checkAssessmentHint, queueAssessmentButton, checkResultButton, resultSummaryLabel]) {
    if (node) setHidden(node, hasResult);
  }
  // Maskin-ID-ene: forsøks-ID-en ligger nå bak «Vis detaljer» i kortet, der den trengs når noe skal
  // ettergås (#939). To ID-linjer i tillegg er støy over et ferdig resultat.
  // #1161: og før resultatet er de bare feilsøking: «Forsøks-ID: <id>» under «Send test» sier deltakeren ingenting. De vises med
  // `?debug=1`. Elementene blir stående, for siden leser id-ene fra dem (`attemptIdLabel`, `submissionIdLabel`).
  for (const node of [attemptIdLine, submissionIdLine]) {
    if (node) setHidden(node, hasResult || !isRawDebugEnabled());
  }
  // «Vurderingshandlinger er tilgjengelige.» og «Vurdering er ferdig.» sier begge noe kortet
  // allerede har sagt tydeligere.
  if (assessmentGateHint) setHidden(assessmentGateHint, hasResult);
  if (assessmentProgressStatus) setHidden(assessmentProgressStatus, hasResult);
}

/**
 * #1020: «Slik kommer du videre» — svaret på spørsmålet resultatskjermen lot stå åpent.
 *
 * Deltakeren fikk vite AT hen ikke bestod, og hvor mange poeng som manglet. Ikke hva hen skulle
 * gjøre med det. Kortet står rett under utfallet, i den ene tilstanden der begrunnelsen er selve
 * poenget.
 *
 * ⚠️ BARE ved ikke bestått (produkteier 19.09). Den som besto, ser gjennomgangen og rådene som før
 * — uten en overskrift som antyder at noe mangler.
 *
 * ⚠️ Kortet finner opp ingen informasjon. Det peker på det som allerede finnes: gjennomgangen av
 * feil svar (#1061) når den er slått på, ellers modulinnholdet — og for fritekst flyttes rådene fra
 * vurderingen INN hit, i stedet for å stå som et eget kort lenger nede. Det er samme spørsmål fra
 * deltakerens side, og skal ha ett svar.
 *
 * Seksjonskoblingen saken skisserte (hvilken seksjon dekket spørsmålet du bommet på?) er IKKE med:
 * `MCQQuestion` har ingen referanse til en seksjon, og en utledet kobling som bommer sender
 * deltakeren til feil sted. Se doc/DESIGN_1020.md.
 */
let nextStepsHost = null;
let nextStepsLead = null;

function renderNextSteps(body, adviceItems) {
  if (nextStepsHost?.isConnected) nextStepsHost.remove();
  nextStepsHost = null;
  nextStepsLead = null;

  if (resolveOutcome(body.status, body.decision?.passFailTotal ?? null) !== "failed") return;

  const card = createSummaryCard(t("result.nextSteps.title"));
  const lead = document.createElement("p");
  lead.className = "small";
  // Startteksten er den vi kan stå for uten å vente på gjennomgangen. Kommer den, og har den feil
  // svar å vise, byttes setningen ut av `renderMcqReview`.
  lead.textContent = adviceItems.length > 0
    ? t("result.nextSteps.advice")
    : t("result.nextSteps.reviewContent");
  card.appendChild(lead);

  if (adviceItems.length > 0) {
    const list = document.createElement("ul");
    list.className = "summary-list";
    for (const value of adviceItems) {
      const item = document.createElement("li");
      item.textContent = value;
      list.appendChild(item);
    }
    card.appendChild(list);
  }

  nextStepsHost = card;
  nextStepsLead = lead;
  resultSummary.appendChild(card);
}

let mcqReviewHost = null;
async function renderMcqReview(submissionId) {
  if (!submissionId) return;
  // 2.126.0: deltakeren kan ha byttet modul mens svaret var på vei — da hører det ikke hjemme her.
  const shownFor = submissionIdLabel.textContent;
  let review;
  try {
    review = await apiFetch(`/api/submissions/${submissionId}/mcq-review`, headers);
  } catch {
    return; // Gjennomgangen er et tillegg til resultatet; feiler den, står resultatet.
  }
  if (submissionIdLabel.textContent !== shownFor) return;
  if (!review?.enabled || !Array.isArray(review.questions) || review.questions.length === 0) return;
  // Resultatet tegnes på nytt ved hver polling — ett kort, byttet ut, ikke stablet.
  if (mcqReviewHost?.isConnected) mcqReviewHost.remove();
  const wrong = review.questions.filter((q) => !q.isCorrect);
  // #1020: nå VET vi hva deltakeren skal gjøre først. Setningen i «Slik kommer du videre» byttes
  // ut — kortet står allerede der, så teksten skifter uten at noe hopper på skjermen.
  if (nextStepsLead?.isConnected && wrong.length > 0) {
    nextStepsLead.textContent = fillPlaceholders(t("result.nextSteps.reviewWrong"), {
      wrong: wrong.length,
      count: review.questions.length,
    });
  }
  const card = createSummaryCard(t("result.mcqReview.title"));
  const lead = document.createElement("p");
  lead.className = "small";
  lead.textContent = wrong.length === 0
    ? fillPlaceholders(t("result.mcqReview.allCorrect"), { count: review.questions.length })
    : fillPlaceholders(t("result.mcqReview.lead"), { wrong: wrong.length, count: review.questions.length });
  card.appendChild(lead);
  const list = document.createElement("ol");
  list.className = "mcq-review-list";
  // Feil først — det er dem man lærer av; de riktige står sammenfoldet under.
  for (const q of [...wrong, ...review.questions.filter((q) => q.isCorrect)]) {
    const item = document.createElement("li");
    item.className = q.isCorrect ? "mcq-review-item is-correct" : "mcq-review-item is-wrong";
    const stem = document.createElement("div");
    stem.className = "mcq-review-stem";
    stem.textContent = q.stem;
    item.appendChild(stem);
    const yours = document.createElement("div");
    yours.className = "mcq-review-line";
    // #1077: i «velg alle som stemmer» er svaret og fasiten flere alternativer; i «sett i rekkefølge»
    // er de en rekkefølge (leveranse 2).
    const multiple = q.questionType === "multiple";
    const order = q.questionType === "order";
    // Leveranse 3: «fyll inn» — det deltakeren skrev, og de godkjente svarene.
    const fill = q.questionType === "fill";
    const yourText = order
      ? (q.selectedOrder?.length ? q.selectedOrder.join(" → ") : null)
      : multiple ? (q.selectedAnswers?.length ? q.selectedAnswers.join(" · ") : null) : q.selectedAnswer;
    yours.textContent = `${t(order ? "result.mcqReview.yourOrder" : "result.mcqReview.yourAnswer")}: ${yourText ?? t("result.mcqReview.unanswered")}`;
    item.appendChild(yours);
    if (!q.isCorrect) {
      const correct = document.createElement("div");
      correct.className = "mcq-review-line mcq-review-correct";
      correct.textContent = order
        ? `${t("result.mcqReview.correctOrder")}: ${(q.correctOrder ?? []).join(" → ")}`
        : fill
          ? `${t("result.mcqReview.acceptedAnswers")}: ${(q.acceptedAnswers ?? []).join(" · ")}`
          : `${t("result.mcqReview.correctAnswer")}: ${multiple ? (q.correctAnswers ?? []).join(" · ") : q.correctAnswer}`;
      item.appendChild(correct);
    }
    if (q.rationale) {
      const why = document.createElement("div");
      why.className = "mcq-review-rationale";
      why.textContent = q.rationale;
      item.appendChild(why);
    }
    list.appendChild(item);
  }
  card.appendChild(list);
  mcqReviewHost = card;
  resultSummary.appendChild(card);
}

// #1124 del 2: eksempelsvaret etter fritekstvurderingen — eget kall, egen dør, som flervalgsgjennomgangen.
// Tjeneren svarer `modelAnswer: null` når modulen ikke har slått det på eller vurderingen ikke er ferdig.
//
// Nærhet (Clark & Mayer): eksempelsvaret står VED SIDEN AV deltakerens eget svar, ikke på en egen side.
// På mobil kommer det etter tilbakemeldingen per kriterium, og eget svar kan foldes ut; på bred skjerm
// står de to side om side, over kriteriene (prototypen godkjent 2026-10-26).
let modelAnswerHost = null;
const MODEL_ANSWER_WIDE = "(min-width: 900px)";

async function renderModelAnswer(submissionId) {
  if (!submissionId) return;
  // 2.126.0: deltakeren kan ha byttet modul mens svaret var på vei — da hører det ikke hjemme her.
  const shownFor = submissionIdLabel.textContent;
  let view;
  try {
    view = await apiFetch(`/api/submissions/${submissionId}/model-answer`, headers);
  } catch {
    return; // Et tillegg til resultatet; feiler det, står resultatet.
  }
  if (submissionIdLabel.textContent !== shownFor) return;
  if (modelAnswerHost?.isConnected) modelAnswerHost.remove();
  modelAnswerHost = null;
  if (!view?.enabled || typeof view.modelAnswer !== "string" || !view.modelAnswer.trim()) return;

  const wide = window.matchMedia?.(MODEL_ANSWER_WIDE)?.matches ?? false;
  const card = createSummaryCard(t(wide ? "result.modelAnswer.titleWide" : "result.modelAnswer.title"));
  card.classList.add("model-answer-card");
  const compare = document.createElement("div");
  compare.className = "model-answer-compare";

  const example = document.createElement("div");
  example.className = "model-answer-example";
  const exampleHead = document.createElement("div");
  exampleHead.className = "model-answer-head";
  exampleHead.textContent = t("result.modelAnswer.example");
  const exampleBody = document.createElement("div");
  exampleBody.className = "model-answer-text";
  exampleBody.textContent = view.modelAnswer;
  const exampleNote = document.createElement("div");
  exampleNote.className = "model-answer-note";
  exampleNote.textContent = t("result.modelAnswer.note");
  example.append(exampleHead, exampleBody, exampleNote);

  const own = Array.isArray(view.ownAnswer) ? view.ownAnswer.filter((text) => typeof text === "string" && text.trim()) : [];
  if (own.length > 0) {
    // Eget svar foldes ut på mobil, og står åpent ved siden av eksempelsvaret på bred skjerm.
    const yours = document.createElement("details");
    yours.className = "model-answer-own";
    if (wide) yours.open = true;
    const summary = document.createElement("summary");
    summary.textContent = t("result.modelAnswer.yours");
    const ownBody = document.createElement("div");
    ownBody.className = "model-answer-text";
    ownBody.textContent = own.join("\n\n");
    yours.append(summary, ownBody);
    compare.append(yours, example);
  } else {
    compare.append(example);
  }
  card.appendChild(compare);

  const criteriaCard = resultSummary.querySelector('[data-card="criteria"]');
  if (wide && criteriaCard) resultSummary.insertBefore(card, criteriaCard);
  else if (criteriaCard) criteriaCard.after(card);
  else resultSummary.appendChild(card);
  modelAnswerHost = card;
}

function createSummaryCard(title) {
  const card = document.createElement("section");
  card.className = "summary-card";

  if (title) {
    const heading = document.createElement("div");
    heading.className = "summary-card-title";
    heading.textContent = title;
    card.appendChild(heading);
  }

  return card;
}

function appendSummaryRow(container, label, value, valueClass) {
  const row = document.createElement("div");
  row.className = "summary-row";

  const labelNode = document.createElement("div");
  labelNode.className = "summary-label";
  labelNode.textContent = label;

  const valueNode = document.createElement("div");
  valueNode.className = valueClass ? `summary-value ${valueClass}` : "summary-value";
  valueNode.textContent = value;

  row.append(labelNode, valueNode);
  container.appendChild(row);
}

function appendSummaryList(container, title, values) {
  if (!Array.isArray(values) || values.length === 0) {
    return;
  }

  const card = createSummaryCard(title);
  const list = document.createElement("ul");
  list.className = "summary-list";

  for (const value of values) {
    const item = document.createElement("li");
    item.textContent = value;
    list.appendChild(item);
  }

  card.appendChild(list);
  container.appendChild(card);
}

function formatHistoryModuleValue(module) {
  const moduleTitle = module?.title ?? "-";
  if (!shouldShowModuleDebugMeta()) {
    return moduleTitle;
  }

  const moduleId = module?.id ?? "-";
  return `${moduleTitle} (${t("modules.debugId")}: ${moduleId})`;
}

// #549/#550: lightweight, dependency-free confetti for celebrating a pass / course completion.
// Decorative only — wrapped so it can never throw into the calling flow.
function launchConfetti() {
  try {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:9998";
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    document.body.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    const colors = ["#2563eb", "#16a34a", "#f59e0b", "#db2777", "#7c3aed"];
    const pieces = Array.from({ length: 140 }, () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * canvas.height * 0.3,
      r: 4 + Math.random() * 6,
      c: colors[Math.floor(Math.random() * colors.length)],
      vy: 2 + Math.random() * 3.5,
      vx: -1.5 + Math.random() * 3,
      rot: Math.random() * Math.PI,
      vr: -0.12 + Math.random() * 0.24,
    }));
    const start = performance.now();
    function frame(now) {
      const elapsed = now - start;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const p of pieces) {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.c;
        ctx.fillRect(-p.r / 2, -p.r / 2, p.r, p.r);
        ctx.restore();
      }
      if (elapsed < 2600) requestAnimationFrame(frame);
      else canvas.remove();
    }
    requestAnimationFrame(frame);
  } catch {
    /* confetti is decorative; never block the result flow on it */
  }
}

function renderResultSummary(body) {
  latestResult = body;
  latestAppeal = body?.latestAppeal ?? latestAppeal;

  if (!body) {
    resultSummary.dataset.hasResult = "";
    clearSummaryContainer(resultSummary);
    resultSummary.textContent = t("result.none");
    lastResultOutcome = null;
    applyResultChrome(false);
    renderAppealState();
    return;
  }

  assessmentProgressKey = deriveAssessmentProgressKeyFromSubmissionStatus(
    body.status,
    body?.assessment?.latestJob?.status,
  );
  renderAssessmentProgress();

  // Track the outcome so renderFlowGating can de-emphasise the retry button once passed.
  flowState.resultPassFail = body?.decision?.passFailTotal ?? null;
  // 2.126.0: modulens status ble hentet ved sidelasting. Uten dette ville et resultat fra denne økta
  // ikke vises igjen når deltakeren går tilbake til modulen (earlierResultToShow leser statusen).
  const shownSubmissionId = submissionIdLabel.textContent;
  if (shownSubmissionId && shownSubmissionId !== "-") {
    noteLatestSubmission(selectedModuleId, {
      latestSubmissionId: shownSubmissionId,
      latestStatus: typeof body.status === "string" ? body.status : null,
      latestDecision: body.decision ?? null,
    });
  }

  clearSummaryContainer(resultSummary);
  resultSummary.appendChild(buildResultCard(body));

  // #1020: rådene hører i «Slik kommer du videre» når deltakeren ikke bestod — ett svar på ett
  // spørsmål. Bestod hen, står de som før, i sitt eget kort.
  const adviceItems = Array.isArray(body.participantGuidance?.improvementAdvice)
    ? body.participantGuidance.improvementAdvice
    : [];
  renderNextSteps(body, adviceItems);
  if (!nextStepsHost) {
    appendSummaryList(resultSummary, t("result.improvementAdvice"), adviceItems);
  }

  const rationales = body.participantGuidance?.criterionRationales ?? {};
  // #1124: poengene per kriterium — «1 av 2» på kriteriets egen skala, begrunnelsen, og hva
  // toppnivået krever der deltakeren ikke fikk fullt. Begrunnelser for kriterier serveren ikke sendte
  // poeng for (skjulte, eller en eldre server), står i lista under som før.
  const { list: scoreList, covered } = buildCriterionScoreList(
    document,
    body.participantGuidance?.criterionScores,
    rationales,
    { t, labelFor: localizeCriterionName },
  );
  if (scoreList) {
    const scoreCard = createSummaryCard(t("result.criteria.title"));
    scoreCard.dataset.card = "criteria";
    // Poengene er KI-ens. Har en vurderer overstyrt vedtaket, sier merknaden det — ellers kan
    // «2 av 2» ved siden av «Ikke bestått» se ut som en feil.
    if (body.participantGuidance?.finalDecisionByAssessor === true) {
      const note = document.createElement("p");
      note.className = "criterion-score-note";
      note.textContent = t("result.criteria.byAssessorNote");
      scoreCard.appendChild(note);
    }
    scoreCard.appendChild(scoreList);
    resultSummary.appendChild(scoreCard);
  }
  const rationaleEntries = Object.entries(rationales).filter(([criterion]) => !covered.has(criterion));
  if (rationaleEntries.length > 0) {
    const rationaleCard = createSummaryCard(t("result.rationales"));
    const rationaleList = document.createElement("ul");
    rationaleList.className = "summary-list";

    for (const [criterion, rationale] of rationaleEntries) {
      const item = document.createElement("li");
      item.textContent = `${localizeCriterionName(criterion)}: ${String(rationale)}`;
      rationaleList.appendChild(item);
    }

    rationaleCard.appendChild(rationaleList);
    resultSummary.appendChild(rationaleCard);
  }

  // #1061: gjennomgangen av flervalgsdelen — eget kall, egen dør for fasiten. Tjeneren svarer tomt
  // når modulen ikke har slått den på; da vises ingenting.
  if (body.scoreComponents?.mcqPercentScore != null) void renderMcqReview(body.submissionId);
  // #1124 del 2: eksempelsvaret — bare der det finnes en fritekstdel.
  if (body.scoreComponents?.practicalScaledScore != null || scoreList) void renderModelAnswer(body.submissionId);

  // #549: celebrate an automatic/confirmed pass — confetti + a clear "passed" banner, shown once
  // per result (the result view re-renders on each poll). De-emphasising retry is handled in
  // renderFlowGating.
  // #978: bare et AVGJORT bestått. Konfetti på noe som fortsatt vurderes måtte i verste fall
  // trekkes tilbake.
  if (isSettledPass({ passFailTotal: body.decision?.passFailTotal, submissionStatus: body.status }) && !celebrationShown) {
    celebrationShown = true;
    const banner = document.createElement("div");
    banner.className = "celebrate-banner";
    banner.textContent = t("result.celebratePass");
    resultSummary.prepend(banner);
    launchConfetti();
    // #550 feedback: passing a module can complete a course — refresh the (possibly off-screen)
    // course list so its status updates and the course-completion confetti can fire.
    if (participantCourses.length > 0) {
      loadParticipantCourses().catch(() => {});
    }
  }

  resultSummary.dataset.hasResult = "true";
  applyResultChrome(true);
  renderAppealState();
}

function renderHistorySummary(body) {
  // #767: the «Min historikk» section was removed from the page; keep this a no-op if its container
  // is gone so the callers (submission flow, load button) don't throw on a missing element.
  if (!historySummary) return;
  hideLoading(historySummary);
  latestHistory = body;
  const history = body?.history ?? [];

  if (!Array.isArray(history) || history.length === 0) {
    historySummary.dataset.hasHistory = "";
    clearSummaryContainer(historySummary);
    showEmpty(historySummary, t("history.empty"));
    return;
  }

  clearSummaryContainer(historySummary);
  for (const item of history) {
    const card = createSummaryCard(`${t("history.submittedAt")}: ${formatDateTime(item.submittedAt)}`);
    const grid = document.createElement("div");
    grid.className = "summary-grid";
    if (shouldShowModuleDebugMeta()) {
      appendSummaryRow(grid, t("modules.debugId"), item.submissionId);
    }
    appendSummaryRow(grid, t("history.module"), formatHistoryModuleValue(item.module));
    appendSummaryRow(grid, t("history.latestStatus"), localizeSubmissionStatus(item.status));
    appendSummaryRow(
      grid,
      t("history.latestDecision"),
      localizeDecisionType(item.latestDecision?.decisionType, item.status, item.latestDecision?.passFailTotal),
      outcomeClass(item.latestDecision?.passFailTotal, item.status),
    );
    appendSummaryRow(grid, t("history.latestScore"), formatNumber(item.latestDecision?.totalScore));
    card.appendChild(grid);
    historySummary.appendChild(card);
  }

  historySummary.dataset.hasHistory = "true";
}

async function startMcqForSubmission(moduleId, submissionId, moduleVersionId = null) {
  if (!moduleId || !submissionId || submissionId === "-") {
    throw new Error(t("errors.createSubmissionFirst"));
  }

  const body = await apiFetch(
    `/api/modules/${moduleId}/mcq/start?submissionId=${encodeURIComponent(submissionId)}`,
    headers,
  );
  attemptIdLabel.textContent = body.attemptId;
  mcqAttemptVersionId = moduleVersionId;
  mcqAttemptLocale = currentLocale;
  currentQuestions = body.questions;
  renderQuestions();
  scheduleDraftAutosave();
  return body;
}

function clearCurrentModuleDraft() {
  const selectedModule = resolveSelectedModule(loadedModules, selectedModuleId);
  if (!selectedModule) {
    setDraftStatus("none", "");
    return;
  }

  const moduleDrafts = readModuleDraftMap();
  delete moduleDrafts[selectedModule.id];
  writeModuleDraftMap(moduleDrafts);
  renderOrphanedDraftTexts(null);

  resetModuleDraftInputsToDefaultLocaleValues();
  // 2.136.1: svaret om KI er en del av kladden. Blir det stående, følger det forrige forsøks svar med inn i det neste.
  clearAiDeclarationSelection();
  currentQuestions = [];
  attemptIdLabel.textContent = "-";
  mcqAttemptVersionId = null;
  renderQuestions();
  resetFlowStateForModuleContext();
  setDraftStatus("cleared", selectedModule.title);
}

function renderPreviewResultSummary(answeredCount, totalCount, hasMcq) {
  resultSummary.dataset.hasResult = "true";
  clearSummaryContainer(resultSummary);
  const card = createSummaryCard("");

  if (!hasMcq) {
    const message = document.createElement("div");
    message.className = "summary-value";
    message.textContent = t("preview.resultNoMcq");
    card.appendChild(message);
    resultSummary.appendChild(card);
    return;
  }

  const message = document.createElement("div");
  message.className = "summary-value";
  message.textContent = `${t("preview.resultPrefix")}: ${answeredCount}/${totalCount}. ${t("preview.resultSuffix")}`;
  card.appendChild(message);
  resultSummary.appendChild(card);
}

function loadPreviewModules(options = {}) {
  const { notify = true } = options;
  const previewPayload = readParticipantPreviewPayload();
  const previewModule = buildPreviewModuleFromPayload(previewPayload);

  hasLoadedModules = true;

  if (!previewModule) {
    loadedModules = [];
    selectedModuleId = "";
    resetFlowStateForModuleContext();
    renderModules();
    renderSelectedModuleSummary();
    updateCreateSubmissionAvailability();
    if (notify) {
      log(t("preview.empty"));
    }
    return null;
  }

  loadedModules = [previewModule];
  if (selectedModuleId !== previewModule.id) {
    selectedModuleId = previewModule.id;
    resetFlowStateForModuleContext();
  }

  renderModules();
  renderSelectedModuleSummary();
  restoreDraftForSelectedModule(false);
  updateCreateSubmissionAvailability();

  if (notify) {
    log({
      previewModule: {
        id: previewModule.id,
        title: previewModule.title,
        questionCount: previewModule.previewQuestions.length,
      },
    });
  }

  return previewModule;
}

loadMeButton.addEventListener("click", async () => {
  await runWithBusyButton(loadMeButton, async () => {
    try {
      const body = await apiFetch("/api/me", headers);
      log(body);
    } catch (error) {
      logApiError(error);
    }
  });
});

loadModulesButton.addEventListener("click", async () => {
  // v1.2.22 (#465): klikk på "Last moduler" ekspanderer modullisten igjen om den var
  // kollapset etter modul-aktivering.
  document.getElementById("moduleListSection")?.classList.remove("module-list-collapsed");
  await runWithBusyButton(loadModulesButton, async () => {
    try {
      showLoading(moduleList, { rows: 3, variant: "cards" });
      if (previewModeEnabled) {
        loadPreviewModules();
        return;
      }
      const { body } = await loadModulesForCourse(moduleContextCourseId);
      syncParticipantModuleWorkspace({ restoreDraft: true });
      log(body);
    } catch (error) {
      // #983: ⚠️ dette tømte lista OG satte serverens engelske setning i stedet — tomtilstand og
      // feilmelding i ett, på feil språk. Setningen er nå oversatt; er koden ukjent, faller
      // `describeApiError` tilbake til en lokalisert generisk med statuskoden i.
      showEmpty(moduleList, describeApiError(error, t).headline);
      logApiError(error);
    }
  });
});

createSubmissionButton.addEventListener("click", async () => {
  await runWithBusyButton(createSubmissionButton, async () => {
    try {
      const validation = validateSubmissionInputState();
      if (!validation.valid) {
        applySubmissionValidationFeedback(validation);
        validation.invalidFieldElement?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        throw new Error(t(validation.hintKey));
      }

      if (previewModeEnabled) {
        const selectedModule = resolveSelectedModule(loadedModules, selectedModuleId);
        if (!selectedModule) {
          throw new Error(t("errors.selectModuleFirst"));
        }

        submissionIdLabel.textContent = `preview-${selectedModule.id}`;
        attemptIdLabel.textContent = selectedModule.previewQuestions.length > 0 ? `preview-${selectedModule.id}-mcq` : "-";
        currentQuestions = selectedModule.previewQuestions;
        stopAutoAssessmentLoop(true);
        latestAppeal = null;
        assessmentProgressKey = selectedModule.previewQuestions.length > 0
          ? "assessment.progress.idle"
          : "assessment.progress.preview";
        setAssessmentProgressDetail();
        flowState = {
          hasSubmission: true,
          hasMcqSubmission: selectedModule.previewQuestions.length === 0,
          assessmentQueued: false,
          resultStatus: selectedModule.previewQuestions.length === 0 ? "PREVIEW" : null,
        };
        renderQuestions();
        if (selectedModule.previewQuestions.length === 0) {
          renderPreviewResultSummary(0, 0, false);
        } else {
          renderResultSummary(null);
        }
        renderAssessmentProgress();
        renderAppealState();
        renderFlowGating();
        log({
          previewSubmission: {
            moduleId: selectedModule.id,
            questionCount: selectedModule.previewQuestions.length,
          },
        });
        return;
      }

      const moduleId = selectedModuleId;
      // #934 skive 5a-1: versjonen siden viser, lest samtidig med svaret og før noe venter. Dialogen under kan stå åpen mens
      // `loadedModules` byttes (språkbytte), og da ville et svar på den gamle versjonen blitt sendt med den nye. Er versjonen
      // ikke lenger aktiv, svarer serveren 409. Svaret står i feltene og i kladden (autolagringen hvert kvarte sekund, og
      // `beforeunload`), så det er der etter at siden er lastet på nytt.
      const seenVersionId = resolveSelectedModule(loadedModules, moduleId)?.activeVersion?.id;
      // #1140 etappe 1: kurset lista ble hentet for, lest i samme øyeblikk som versjonen. Serveren regner ut versjonen for det
      // samme kurset, så de to stemmer også om et annet kurs åpnes mens dialogen under står oppe.
      const seenInCourseId = moduleContextCourseId;
      const responseJson = {};
      for (const field of currentSubmissionFields) {
        const element = submissionFieldsContainer.querySelector(`[data-field-id="${field.id}"]`);
        responseJson[field.id] = element?.value ?? "";
      }

      // #475: AI-use declaration + reflective nudge (free-text modules only, when enabled). When the
      // participant declares autonomous AI use and the nudge is live, offer them a chance to go back
      // and engage further; only if they insist do we mark the submission for review downstream.
      let processSignals;
      if (aiDeclarationApplies()) {
        const declaration = getSelectedAiDeclaration();
        // 2.136.4: lest før dialogen, som svaret. Et modulbytte bak dialogen bytter innholdet i feltet. Ved «Nei» er feltet skjult, og teksten skal ikke sendes.
        const declarationText = declaration === "none" ? "" : aiDeclarationText?.value.trim();
        let insistedAfterPrompt = false;
        if (declaration === "autonomous" && aiDeclarationNudgeLive()) {
          const proceed = await confirmAiNudge();
          if (!proceed) {
            return; // participant chose to go back and revise — nothing submitted
          }
          insistedAfterPrompt = true;
        }
        processSignals = {
          declaration,
          ...(declarationText ? { declarationText } : {}),
          insistedAfterPrompt,
        };
      }

      // MCQ-only modules send an empty submission (no free-text); acknowledgement is implicit
      // since there is no deliverable to take responsibility for (#525).
      const body = await apiFetch("/api/submissions", headers, {
        method: "POST",
        body: JSON.stringify({
          moduleId,
          moduleVersionId: seenVersionId,
          ...(seenInCourseId ? { courseId: seenInCourseId } : {}),
          deliveryType: "text",
          responseJson,
          responsibilityAcknowledged: selectedModuleIsMcqOnly() ? true : ackCheckbox.checked,
          ...(processSignals ? { processSignals } : {}),
        }),
      });
      submissionIdLabel.textContent = body.submission.id;
      noteLatestSubmission(moduleId, { latestSubmissionId: body.submission.id, latestStatus: body.submission.submissionStatus ?? "SUBMITTED", latestDecision: null });
      stopAutoAssessmentLoop(true);
      latestAppeal = null;
      assessmentProgressKey = "assessment.progress.idle";
      setAssessmentProgressDetail();
      renderResultSummary(null);
      flowState = {
        hasSubmission: true,
        hasMcqSubmission: false,
        assessmentQueued: false,
        resultStatus: null,
      };
      renderAssessmentProgress();
      renderAppealState();
      renderFlowGating();
      // 2.136.4: kladden er nå restene av et levert svar. Dreper mobilen fanen under vurderingen, går ikke `beforeunload`, og svaret om KI ville fulgt med til neste forsøk.
      if (selectedModuleId === moduleId) persistCurrentModuleDraft(false);
      // #578: FREETEXT_ONLY has no MCQ — don't start an MCQ attempt (the server would 400). The
      // assessment runs directly on the free-text submission (auto if enabled, otherwise via the
      // now-unlocked "Start assessment" button).
      if (selectedModuleIsFreetextOnly()) {
        await startAutomaticAssessmentFlow(body.submission.id);
        log({ submission: body.submission });
      } else {
        const mcqStartBody = await startMcqForSubmission(moduleId, body.submission.id, seenVersionId ?? null);
        log({
          submission: body.submission,
          mcqStarted: {
            attemptId: mcqStartBody.attemptId,
            questionCount: Array.isArray(mcqStartBody.questions) ? mcqStartBody.questions.length : 0,
          },
        });
      }
    } catch (error) {
      logApiError(error);
    }
  }, updateCreateSubmissionAvailability);
});

submitMcqButton.addEventListener("click", async () => {
  await runWithBusyButton(submitMcqButton, async () => {
    try {
      if (previewModeEnabled) {
        if (!flowState.hasSubmission) {
          throw new Error(t("errors.startMcqFirst"));
        }

        const unanswered = currentQuestions.some(
          (question) => !document.querySelector(`input[name='q_${question.id}']:checked`),
        );
        if (unanswered) {
          throw new Error(t("preview.mcqCompleteAll"));
        }

        flowState = {
          ...flowState,
          hasMcqSubmission: true,
          assessmentQueued: false,
          resultStatus: "PREVIEW",
        };
        assessmentProgressKey = "assessment.progress.preview";
        setAssessmentProgressDetail();
        renderPreviewResultSummary(currentQuestions.length, currentQuestions.length, true);
        renderAssessmentProgress();
        renderFlowGating();
        persistCurrentModuleDraft(true);
        log({
          previewMcq: {
            questionCount: currentQuestions.length,
          },
        });
        return;
      }

      const moduleId = selectedModuleId;
      const submissionId = submissionIdLabel.textContent;
      const attemptId = attemptIdLabel.textContent;
      if (!moduleId || !submissionId || !attemptId || attemptId === "-") {
        throw new Error(t("errors.startMcqFirst"));
      }

      // #988: ubesvarte spørsmål ble tidligere sendt som tom streng, og serveren avviste dem med
      // en Zod-dump deltakeren ikke kunne handle på. Kontrollen hører hjemme her: den vet HVILKET
      // spørsmål som mangler, og den koster ingen nettverksrundtur.
      //
      // Serversjekken (`selectedAnswer: z.string().min(1)`) beholdes uendret — den er siste
      // forsvarslinje, ikke den som skal snakke med brukeren.
      const answers = currentQuestions.map((q) => ({
        question: q,
        selected: selectedForQuestion(q),
      }));
      const missing = answers
        .map((a, index) => ({ ...a, number: index + 1 }))
        .filter((a) => !a.selected);

      markUnansweredQuestions(missing.map((m) => m.number));

      if (missing.length > 0) {
        const numbers = missing.map((m) => m.number);
        throw new Error(
          numbers.length === 1
            ? t("mcq.unansweredOne").replace("{n}", String(numbers[0]))
            : t("mcq.unansweredMany").replace("{list}", numbers.join(", ")),
        );
      }

      const responses = answers.map(({ question, selected }) => (
        isFillQuestion(question)
          ? { questionId: question.id, textAnswer: selected }
          : isOrderQuestion(question)
            ? { questionId: question.id, orderedAnswers: selected }
            : isMultipleQuestion(question)
              ? { questionId: question.id, selectedAnswers: selected }
              : { questionId: question.id, selectedAnswer: selected }
      ));

      const body = await apiFetch(`/api/modules/${moduleId}/mcq/submit`, headers, {
        method: "POST",
        body: JSON.stringify({
          submissionId,
          attemptId,
          responses,
        }),
      });
      currentQuestions = [];
      renderQuestions();
      // #2 fix: MCQ-only submissions are finalised synchronously (assessmentComplete) — the
      // assessment is already done, so we must NOT auto-run it (that 409s against the recert
      // re-run guard). Just fetch + show the ready result.
      const alreadyAssessed = body.assessmentComplete === true;
      flowState = {
        ...flowState,
        hasMcqSubmission: true,
        assessmentQueued: !alreadyAssessed && getFlowSettings().autoStartAfterMcq,
        resultStatus: null,
      };
      assessmentProgressKey = "assessment.progress.idle";
      setAssessmentProgressDetail();
      renderAssessmentProgress();
      renderFlowGating();
      persistCurrentModuleDraft(true);
      if (alreadyAssessed) {
        const resultBody = await apiFetch(`/api/submissions/${submissionId}/result`, headers);
        // Sync resultStatus from the fetched result so the flow knows the assessment is ready —
        // otherwise hasResultStatus stays false and the retry button never appears (also on fail).
        flowState = {
          ...flowState,
          resultStatus: typeof resultBody.status === "string" ? resultBody.status : "COMPLETED",
        };
        renderResultSummary(resultBody);
        renderFlowGating();
      } else if (getFlowSettings().autoStartAfterMcq) {
        await startAutomaticAssessmentFlow(submissionId);
      }
      log(body);
    } catch (error) {
      logApiError(error);
    }
  });
});

queueAssessmentButton.addEventListener("click", async () => {
  await runWithBusyButton(queueAssessmentButton, async () => {
    try {
      stopAutoAssessmentLoop(true);
      const submissionId = submissionIdLabel.textContent;
      if (!submissionId || submissionId === "-") {
        throw new Error(t("errors.createSubmissionFirst"));
      }
      const body = await apiFetch(`/api/assessments/${submissionId}/run`, headers, {
        method: "POST",
        body: JSON.stringify({}),
      });
      flowState = {
        ...flowState,
        assessmentQueued: true,
      };
      assessmentProgressKey = "assessment.progress.waiting";
      setAssessmentProgressDetail();
      renderAssessmentProgress();
      renderFlowGating();
      log(body);
    } catch (error) {
      logApiError(error);
    }
  }, renderFlowGating);
});

checkAssessmentButton.addEventListener("click", async () => {
  await runWithBusyButton(checkAssessmentButton, async () => {
    try {
      showLoading(assessmentProgressStatus, { rows: 1 });
      assessmentProgressSeconds.textContent = "";
      assessmentProgressSeconds.classList.add("hidden");
      const submissionId = submissionIdLabel.textContent;
      if (!submissionId || submissionId === "-") {
        throw new Error(t("errors.createSubmissionFirst"));
      }
      const body = await apiFetch(`/api/assessments/${submissionId}`, headers);
      assessmentProgressKey = deriveAssessmentProgressKeyFromSubmissionStatus(
        body.submissionStatus,
        body.latestJob?.status,
      );
      setAssessmentProgressDetail();
      renderAssessmentProgress();
      log(body);
    } catch (error) {
      showEmpty(assessmentProgressStatus, describeApiError(error, t).headline);
      assessmentProgressSeconds.textContent = "";
      assessmentProgressSeconds.classList.add("hidden");
      logApiError(error);
    }
  }, renderFlowGating);
});

checkResultButton.addEventListener("click", async () => {
  await runWithBusyButton(checkResultButton, async () => {
    try {
      stopAutoAssessmentLoop(true);
      const submissionId = submissionIdLabel.textContent;
      if (!submissionId || submissionId === "-") {
        throw new Error(t("errors.createSubmissionFirst"));
      }
      const body = await apiFetch(`/api/submissions/${submissionId}/result`, headers);
      renderResultSummary(body);
      flowState = {
        ...flowState,
        resultStatus: typeof body.status === "string" ? body.status : null,
      };
      renderFlowGating();
      log(body);
    } catch (error) {
      logApiError(error);
    }
  }, renderFlowGating);
});

createAppealButton.addEventListener("click", async () => {
  await runWithBusyButton(createAppealButton, async () => {
    try {
      const submissionId = submissionIdLabel.textContent;
      if (!submissionId || submissionId === "-") {
        throw new Error(t("errors.createSubmissionFirst"));
      }
      const appealReason = appealReasonInput.value;
      const body = await apiFetch(`/api/submissions/${submissionId}/appeals`, headers, {
        method: "POST",
        body: JSON.stringify({ appealReason }),
      });
      latestAppeal = body.appeal;
      appealIdLabel.textContent = body.appeal.id;
      renderAppealState();
      log(body);
    } catch (error) {
      logApiError(error);
    }
  }, renderFlowGating);
});

loadHistoryButton?.addEventListener("click", async () => {
  await runWithBusyButton(loadHistoryButton, async () => {
    try {
      showLoading(historySummary, { rows: 4 });
      const body = await apiFetch("/api/submissions/history?limit=20", headers);
      renderHistorySummary(body);
      log(body);
    } catch (error) {
      showEmpty(historySummary, describeApiError(error, t).headline);
      logApiError(error);
    }
  });
});

resetSubmissionFlowButton.addEventListener("click", async () => {
  await runWithBusyButton(resetSubmissionFlowButton, async () => {
    clearCurrentModuleDraft();
    updateCreateSubmissionAvailability();
  });
});

localeSelect.addEventListener("change", () => {
  setLocale(localeSelect.value);
});

mockRolePresetSelect.addEventListener("change", () => {
  if (!mockRolePresetSelect.value || !roleSwitchState.enabled) {
    return;
  }

  rolesInput.value = mockRolePresetSelect.value;
  renderWorkspaceNavigation();
});

rolesInput.addEventListener("input", () => {
  const matchingPreset = findMatchingPreset(rolesInput.value, roleSwitchState.presets);
  mockRolePresetSelect.value = matchingPreset;
  renderWorkspaceNavigation();
});


ackCheckbox.addEventListener("change", () => {
  // #475: reflect the checkbox onto its tile (blue "confirmed" state).
  ackTile?.classList.toggle("sel", ackCheckbox.checked);
  updateCreateSubmissionAvailability();
});

// #475: AI-use declaration — reveal the optional "how" field for any "used AI" answer, mark the chosen
// tile, and re-run availability so the submit button ungates once an option is chosen.
aiDeclarationBlock?.addEventListener("change", (event) => {
  if (event.target?.name !== "aiDeclaration") return;
  const declaration = getSelectedAiDeclaration();
  syncAiTileSelection();
  setAiHowtoVisible(Boolean(declaration) && declaration !== "none");
  aiDeclarationHint?.classList.add("hidden");
  updateCreateSubmissionAvailability();
  scheduleDraftAutosave();
});
aiDeclarationText?.addEventListener("input", () => scheduleDraftAutosave());

window.addEventListener("beforeunload", () => {
  stopAutoAssessmentLoop(false);
  persistCurrentModuleDraft(false);
});

// #988: marker de ubesvarte visuelt og rull til det første. En melding som sier «spørsmål 4» hjelper
// lite i en liste på tjue — deltakeren skal se hvor det er, ikke telle seg fram.
//
// ⚠️ Markeringen ryddes ved HVER innsending, ikke bare når den settes. Uten det ville et spørsmål
// deltakeren nettopp besvarte blitt stående rødt, og hen ville lett etter en feil som var borte.
function markUnansweredQuestions(numbers) {
  const cards = mcqQuestions.querySelectorAll(".mcq-question-card");
  const wanted = new Set(numbers);
  cards.forEach((card, index) => {
    card.classList.toggle("mcq-question-card--unanswered", wanted.has(index + 1));
  });
  if (numbers.length === 0) return;
  cards[numbers[0] - 1]?.scrollIntoView({ behavior: "smooth", block: "center" });
}

// #1077: «velg alle som stemmer» (questionType «multiple») svares med avkrysning, alt annet med ett valg.
// Antallet riktige oppgis ikke (produkteier 2026-10-24) — det ville vært et hint.
const isMultipleQuestion = (question) => question?.questionType === "multiple";
// Leveranse 2: «sett i riktig rekkefølge» (questionType «order») — elementene flyttes med «Flytt opp» /
// «Flytt ned» (tastatur og skjermleser), og kan dras med musa. De kommer stokket fra tjeneren, aldri i
// riktig rekkefølge, så rekkefølgen deltakeren ser, er alltid et svar.
const isOrderQuestion = (question) => question?.questionType === "order";
// Leveranse 3: «fyll inn ordet som mangler» (questionType «fill») — deltakeren skriver selv; tjeneren
// sender aldri alternativene, for de er de godkjente svarene.
const isFillQuestion = (question) => question?.questionType === "fill";

/** Det deltakeren har valgt på et spørsmål: én tekst, flere (multiple), alle i sin rekkefølge (order), det hun skrev (fill), eller ingenting. */
function selectedForQuestion(question) {
  if (isFillQuestion(question)) {
    const value = document.querySelector(`[data-fill-input="${CSS.escape(question.id)}"]`)?.value.trim() ?? "";
    return value || null;
  }
  if (isOrderQuestion(question)) {
    const items = [...document.querySelectorAll(`[data-order-list="${CSS.escape(question.id)}"] [data-order-item]`)].map((li) => li.dataset.orderItem);
    return items.length > 0 ? items : null;
  }
  const checked = [...document.querySelectorAll(`input[name='q_${question.id}']:checked`)].map((input) => input.value);
  if (isMultipleQuestion(question)) return checked.length > 0 ? checked : null;
  return checked[0] ?? null;
}

/**
 * Leveranse 2: lista for «sett i riktig rekkefølge». Hvert element har «Flytt opp» og «Flytt ned»; på
 * PC kan det også dras. Etter en flytting står fokus på samme knapp på det samme elementet, så en
 * tastaturbruker kan fortsette å flytte det.
 * @param {string[] | undefined} saved  rekkefølgen fra kladden, om noen
 */
function buildOrderList(question, saved) {
  const fragment = document.createDocumentFragment();
  const hint = document.createElement("p");
  hint.className = "mcq-question-hint small";
  hint.textContent = t("mcq.putInOrder");
  fragment.appendChild(hint);

  const list = document.createElement("ol");
  list.className = "mcq-order-list";
  list.dataset.orderList = question.id;
  // Kladden gjelder bare hvis den har nøyaktig de samme elementene.
  const items = Array.isArray(saved) && saved.length === question.options.length && saved.every((item) => question.options.includes(item))
    ? saved
    : question.options;

  const announce = document.createElement("p");
  announce.className = "sr-only";
  announce.setAttribute("aria-live", "polite");

  const changed = () => {
    list.closest(".mcq-question-card")?.classList.remove("mcq-question-card--unanswered");
    [...list.children].forEach((li, i) => {
      li.querySelector(".mcq-order-position").textContent = `${i + 1}.`;
      li.querySelector("[data-order-move='up']").disabled = i === 0;
      li.querySelector("[data-order-move='down']").disabled = i === list.children.length - 1;
    });
    scheduleDraftAutosave();
  };
  const move = (li, direction) => {
    const sibling = direction === "up" ? li.previousElementSibling : li.nextElementSibling;
    if (!sibling) return;
    if (direction === "up") list.insertBefore(li, sibling);
    else list.insertBefore(sibling, li);
    changed();
    const position = [...list.children].indexOf(li) + 1;
    announce.textContent = fillPlaceholders(t("mcq.orderMoved"), { item: li.dataset.orderItem, n: position });
    const button = li.querySelector(`[data-order-move='${direction}']`);
    (button && !button.disabled ? button : li.querySelector("[data-order-move]:not(:disabled)"))?.focus();
  };

  let dragged = null;
  for (const item of items) {
    const li = document.createElement("li");
    li.className = "mcq-order-item";
    li.dataset.orderItem = item;
    li.draggable = true;
    const position = document.createElement("span");
    position.className = "mcq-order-position";
    position.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.className = "mcq-order-text";
    text.textContent = item;
    const buttons = document.createElement("span");
    buttons.className = "mcq-order-buttons";
    for (const [direction, key, symbol] of [["up", "mcq.moveUp", "↑"], ["down", "mcq.moveDown", "↓"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mcq-order-move";
      button.dataset.orderMove = direction;
      button.textContent = symbol;
      button.setAttribute("aria-label", fillPlaceholders(t(key), { item }));
      button.addEventListener("click", () => move(li, direction));
      buttons.appendChild(button);
    }
    li.append(position, text, buttons);
    li.addEventListener("dragstart", (event) => {
      dragged = li;
      li.classList.add("is-dragging");
      event.dataTransfer?.setData("text/plain", item);
    });
    li.addEventListener("dragend", () => { li.classList.remove("is-dragging"); dragged = null; });
    li.addEventListener("dragover", (event) => {
      if (!dragged || dragged === li) return;
      event.preventDefault();
      const after = event.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2;
      list.insertBefore(dragged, after ? li.nextElementSibling : li);
    });
    li.addEventListener("drop", (event) => { event.preventDefault(); changed(); });
    list.appendChild(li);
  }
  fragment.appendChild(list);
  fragment.appendChild(announce);
  // Nummer og knapper settes én gang her, uten å lagre en kladd (ingenting er endret ennå).
  [...list.children].forEach((li, i) => {
    li.querySelector(".mcq-order-position").textContent = `${i + 1}.`;
    li.querySelector("[data-order-move='up']").disabled = i === 0;
    li.querySelector("[data-order-move='down']").disabled = i === list.children.length - 1;
  });
  return fragment;
}

function renderQuestions(selectedResponses = {}) {
  mcqQuestions.innerHTML = "";
  for (const [index, question] of currentQuestions.entries()) {
    const wrapper = document.createElement("fieldset");
    wrapper.className = "mcq-question-card";

    const titleRow = document.createElement("div");
    titleRow.className = "mcq-question-header";

    const numberBadge = document.createElement("span");
    numberBadge.className = "mcq-question-index";
    numberBadge.textContent = String(index + 1);
    titleRow.appendChild(numberBadge);

    const title = document.createElement("legend");
    title.className = "mcq-question-title";
    title.textContent = question.stem;
    titleRow.appendChild(title);
    wrapper.appendChild(titleRow);

    if (isOrderQuestion(question)) {
      wrapper.appendChild(buildOrderList(question, selectedResponses[question.id]));
      mcqQuestions.appendChild(wrapper);
      continue;
    }

    // Leveranse 3: «fyll inn» — ett tekstfelt for lukka i spørsmålet. Feltet har spørsmålet som
    // beskrivelse, så en skjermleser leser setningen med lukka før den ber om svaret.
    if (isFillQuestion(question)) {
      const label = document.createElement("label");
      label.className = "mcq-fill";
      const caption = document.createElement("span");
      caption.className = "mcq-fill-label small";
      caption.textContent = t("mcq.fillLabel");
      const input = document.createElement("input");
      input.type = "text";
      input.className = "mcq-fill-input";
      input.dataset.fillInput = question.id;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.maxLength = 200;
      title.id = `mcqStem_${question.id}`;
      input.setAttribute("aria-describedby", title.id);
      const saved = selectedResponses[question.id];
      if (typeof saved === "string") input.value = saved;
      input.addEventListener("input", () => {
        input.closest(".mcq-question-card")?.classList.remove("mcq-question-card--unanswered");
        scheduleDraftAutosave();
      });
      label.append(caption, input);
      wrapper.appendChild(label);
      mcqQuestions.appendChild(wrapper);
      continue;
    }

    const multiple = isMultipleQuestion(question);
    if (multiple) {
      const hint = document.createElement("p");
      hint.className = "mcq-question-hint small";
      hint.textContent = t("mcq.selectAll");
      wrapper.appendChild(hint);
    }

    const optionList = document.createElement("div");
    optionList.className = "mcq-option-list";

    for (const option of question.options) {
      const label = document.createElement("label");
      label.className = "mcq-option";
      const input = document.createElement("input");
      input.type = multiple ? "checkbox" : "radio";
      input.name = `q_${question.id}`;
      input.value = option;
      const saved = selectedResponses[question.id];
      input.checked = Array.isArray(saved) ? saved.includes(option) : saved === option;
      input.addEventListener("change", () => {
        // #988: svarer deltakeren på et spørsmål som er markert som ubesvart, forsvinner markeringen
        // med én gang. Uten dette ville kortet blitt stående rødt til neste innsending, og hen ville
        // lett etter en feil som allerede var rettet.
        input.closest(".mcq-question-card")?.classList.remove("mcq-question-card--unanswered");
        scheduleDraftAutosave();
      });
      input.className = "mcq-option-input";
      const text = document.createElement("span");
      text.className = "mcq-option-label";
      text.textContent = option;
      label.appendChild(input);
      label.appendChild(text);
      optionList.appendChild(label);
    }

    wrapper.appendChild(optionList);
    mcqQuestions.appendChild(wrapper);
  }

  // Re-evaluate button state after MCQ questions are loaded/cleared.
  renderFlowGating();
}

populateLocaleSelect();
setLocale(currentLocale);
loadVersion();
loadParticipantConsoleConfig();
if (previewModeEnabled) {
  loadPreviewModules({ notify: false });
}

// ============================================================
// Participant courses
// ============================================================

let participantCourses = [];
// 2.102.0: temaene deltakeren har kurs i, alfabetisk på deltakerens språk (tjeneren sorterer).
let participantThemes = [];
let participantCompletions = {};   // courseId -> completion for the course's CURRENT major version
// #934: courseId -> newest completion for an EARLIER major version, when there is none for the current.
let participantEarlierCompletions = {};
// #550: celebrate a course completion only when it happens during the session (e.g. the
// participant just passed the last module / read the last section), not for already-completed
// courses on first load.
const celebratedCompletedCourses = new Set();
// #1137 (QA 2.130.1): kurs som er fullført, men der båten ennå ikke har fått komme i mål fordi lista var
// skjult (deltakeren sto inne i et kurs). Feires når lista vises igjen.
const pendingBoatCelebrations = new Set();
// #1137: kurs der båten feirer akkurat nå → når feiringen startet (performance.now()). En omtegning av lista
// (språk- eller visningsbytte, ny lasting) bytter ut kortene og dermed båtene; da startes de igjen der de var,
// til den opprinnelige tiden er ute. Ikke på nytt fra start.
const runningBoatCelebrations = new Map();

function boatClock() {
  return window.performance?.now?.() ?? Date.now();
}

function boatReducedMotion() {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function courseCardsFor(container, courseId) {
  return container.querySelectorAll(`.course-accordion-item[data-course-id="${courseId}"]`);
}

// Feiringer som ble avbrutt av en omtegning, fortsetter på de nye kortene. Kalles bare rett etter en omtegning:
// på kort som fortsatt står, går båten allerede.
function resumeRunningBoatCelebrations(container) {
  if (focusedCourseId || runningBoatCelebrations.size === 0) return;
  const reducedMotion = boatReducedMotion();
  const now = boatClock();
  for (const [id, startedAt] of runningBoatCelebrations) {
    const elapsedMs = now - startedAt;
    if (elapsedMs >= COURSE_BOAT_CELEBRATION_MS) {
      runningBoatCelebrations.delete(id);
      continue;
    }
    for (const card of courseCardsFor(container, id)) {
      launchCourseBoatCelebration(card.querySelector(".course-progress"), { reducedMotion, elapsedMs });
    }
  }
}

// Tømmer køen av ventende båter mot kortene som står i lista nå: ruller til det første ventende kortet, og
// starter båten på hvert kort for hvert kurs, også temakopiene. Gjør ingenting mens lista er skjult.
//
// Rullingen skjer HER, når kortene vises — ikke i øyeblikket kursene ble fullført. Sto deltakeren da inne i et
// kurs, var kortene skjult, og rullingen gjorde ingenting (QA 2.130.1, runde 3): i en lang liste feiret båtene
// nederst i «Fullført», utenfor synsfeltet. Rullingen gjelder også med redusert bevegelse; det er bare båten
// som ikke vises.
function flushPendingBoatCelebrations(container) {
  if (!container || focusedCourseId || pendingBoatCelebrations.size === 0) return;
  const selector = [...pendingBoatCelebrations].map((id) => `.course-accordion-item[data-course-id="${id}"]`).join(", ");
  // #936/#929: kurset har nettopp flyttet seg ned under «Fullført». Uten rullingen skjer flyttingen utenfor
  // synsfeltet, og deltakeren står igjen med inntrykket av at ingenting hendte — nøyaktig klagen #929 kom fra.
  container.querySelector(selector)?.scrollIntoView({ behavior: "smooth", block: "center" });
  const reducedMotion = boatReducedMotion();
  const now = boatClock();
  for (const id of pendingBoatCelebrations) {
    for (const card of courseCardsFor(container, id)) {
      launchCourseBoatCelebration(card.querySelector(".course-progress"), { reducedMotion });
    }
    if (!reducedMotion) runningBoatCelebrations.set(id, now);
  }
  pendingBoatCelebrations.clear();
}


async function loadParticipantCourses() {
  const [coursesBody, completionsBody] = await Promise.all([
    apiFetch("/api/courses", headers),
    apiFetch("/api/courses/completions", headers),
  ]);
  participantCourses = Array.isArray(coursesBody.courses) ? coursesBody.courses : [];
  participantThemes = Array.isArray(coursesBody.themes) ? coursesBody.themes : [];
  participantCompletions = {};
  participantEarlierCompletions = {};
  if (Array.isArray(completionsBody.completions)) {
    for (const c of completionsBody.completions) {
      // #934: et kursbevis gjelder sin hovedversjon. Bare et bevis for kursets NÅVÆRENDE gjør kurset
      // fullført; et eldre står for seg (det nyeste av dem) og vises som «Kursbevis, versjon N».
      // `current` mangler fra eldre tjenere — da er beviset det eneste, og det gjelder.
      if (c.current !== false) participantCompletions[c.courseId] = c;
      else if (!participantEarlierCompletions[c.courseId] || c.versionMajor > participantEarlierCompletions[c.courseId].versionMajor) {
        participantEarlierCompletions[c.courseId] = c;
      }
    }
  }
  // Reloading the course list rebuilds the accordion with fresh "loading…" detail containers;
  // invalidate the per-course detail cache so expanding re-fetches into the new container instead
  // of skipping the fetch and leaving the placeholder stuck (#550 follow-up).
  courseDetailCache = {};
  renderParticipantCourseAccordion();
}

// #893: drop every cached CourseDetail (it was resolved under the old locale) and re-fetch the
// ones the participant currently has open, so the sequence switches language in place. Courses
// that are collapsed re-fetch on their next expand, as they already do.
//
// The workspace dance matters here: loadCourseDetail → renderCourseDetailModules wipes the
// container with innerHTML="", so an inline-open module would lose the singleton #moduleWorkspace.
// renderCourseDetailModules already calls restoreModuleWorkspaceHomeIfInside + reopenInlineAfterRender
// around that wipe (see doc/FEATURE_SURFACE_MAP.md § 6b), so going through it keeps an open item open.
function refreshOpenCourseDetailsForLocale() {
  // #1216: før vakta under, for den som får lenka, har ofte ingen kurs selv.
  if (sharedDiscussion) openSharedDiscussion(sharedDiscussion.courseId, sharedDiscussion.threadId);
  if (!courseAccordionInitialized) return;

  // The accordion HEADER is server-localized too — the course title comes from /api/courses, and
  // «Moduler x/y · Seksjoner x/y» + the status badge are t() calls baked in at build time by
  // buildCourseAccordionItem. Refreshing only the sequence rows left an English page showing a
  // Norwegian course title and «Påbegynt» (prod, 2026-08-12). Re-fetch the list and rebuild.
  //
  // renderParticipantCourseAccordion preserves which courses were open and calls loadCourseDetail
  // for them, so clearing the cache first is what makes the rows re-fetch in the new locale. The
  // workspace dance around innerHTML="" is handled inside renderCourseDetailModules (§ 6b).
  // loadParticipantCourses ends with renderParticipantCourseAccordion, so do NOT chain another one
  // here: it wiped and rebuilt the whole accordion a second time and re-fetched every open course.
  courseDetailCache = {};
  loadParticipantCourses()
    .catch(() => {/* silent — a failed refresh leaves the previous render rather than an error */});
}

// ───────────────────────────────────────────────────────────────────────────────
// #921/#922 — kurslista og det åpne kurset er TO TILSTANDER, ikke to ting side om side.
//
//   Lista:  alle kurs, ekspandert (tittel, progresjon, status, kursbevis). Ingen sekvens.
//   Kurset: ett kurs alene på flaten, med sekvensen, og en tydelig vei tilbake.
//
// Produkteier om lesevisningen: «optimalisert for lesning og konsentrasjon med færrest mulig
// distraksjoner». En liste over de andre kursene deltakeren kunne tatt i stedet er nettopp en slik
// distraksjon, så den viker helt — ikke krympes, ikke dempes.
// ───────────────────────────────────────────────────────────────────────────────

let focusedCourseId = null;

// Skjuling gjøres med en egen klasse som setter display:none på søsknene, ikke med .hidden —
// .hidden mangler !important og taper cascaden mot display-settende klasser (CLAUDE.md, § 7 i
// FEATURE_SURFACE_MAP). Tilbake-linja toggles med setHidden(), og flex-oppsettet ligger i
// .course-back-bar-KLASSEN fordi setHidden(el, false) nullstiller style.display.
function applyCourseFocusState() {
  const container = document.getElementById("courseAccordion");
  const focused = Boolean(focusedCourseId);
  if (container) {
    container.classList.toggle("course-accordion--focused", focused);
    for (const item of container.querySelectorAll(".course-accordion-item")) {
      // 2.102.0: et kurs med flere tema står flere ganger i lista. Bare den første forekomsten har
      // kursinnholdet (`courseDetail_<id>`), og det er den som får flaten alene.
      item.classList.toggle("is-focused", focused && item.dataset.courseId === focusedCourseId && !item.dataset.courseCopy);
    }
  }
  // #1216: diskusjonen alene tar plassen til lista, med samme vei tilbake.
  setHidden(container, sharedDiscussion !== null);
  setHidden(document.getElementById("sharedDiscussion"), sharedDiscussion === null);
  setHidden(document.getElementById("courseBackBar"), !focused && sharedDiscussion === null);
  // 2.121.0: «Kopier lenke» når kurset har en delingslenke. Et åpent kurs fjerner meldingen om en lenke
  // som ikke førte noe sted — deltakeren har gått videre.
  const focusedCourse = focused ? participantCourses.find((c) => c.id === focusedCourseId) : null;
  const copyLinkBtn = document.getElementById("courseCopyLinkBtn");
  if (copyLinkBtn) {
    // Knappen er bare et ikon: navnet skjermlesere og verktøytipset leser, settes her, på språket som gjelder nå.
    copyLinkBtn.setAttribute("aria-label", t("courses.link.copy"));
    copyLinkBtn.title = t("courses.link.copy");
  }
  setHidden(copyLinkBtn, !focusedCourse?.slug);
  if (focused || sharedDiscussion) setHidden(document.getElementById("courseLinkNotice"), true);
}

// ───────────────────────────────────────────────────────────────────────────────
// #1216: lenka i e-post om en diskusjon, åpnet av en som ikke har kurset i «Mine kurs»: kursets eier, eller en administrator når
// eieren mangler. Tjeneren avgjør om de får se tråden. Da vises diskusjonen alene, med kursets navn. Kurset selv vises ikke, og
// ingenting ved oppslaget gjør personen til deltaker. Tråden blir stående i adressen, så en oppfriskning åpner den igjen.
// ───────────────────────────────────────────────────────────────────────────────
async function openSharedDiscussion(courseId, threadId) {
  const request = ++sharedDiscussionRequest;
  const locale = currentLocale;
  let found;
  try {
    found = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/discussions/${encodeURIComponent(threadId)}`, headers);
  } catch (error) {
    // Vises den alt (språkbytte), blir den stående på det forrige språket.
    if (request !== sharedDiscussionRequest || sharedDiscussion) return;
    logApiError(error, { notify: false }); // beskjeden på siden sier det; en toast i tillegg ville sagt det to ganger
    showCourseLinkNotice(sharedDiscussionErrorKey(error));
    return;
  }
  // Har personen åpnet et kurs eller gått videre i mellomtiden (`closeSharedDiscussion`), skal svaret ikke ta over siden.
  if (request !== sharedDiscussionRequest) return;
  // Språket ble byttet mens den første hentingen gikk: navnet på kurset er på det forrige.
  if (locale !== currentLocale) return openSharedDiscussion(courseId, threadId);
  sharedDiscussion = { courseId, threadId };
  document.getElementById("sharedDiscussionTitle").textContent = found.course?.title ?? "";
  mountDiscussionPanel({
    container: document.getElementById("sharedDiscussionPanel"),
    courseId,
    courseItemId: null,
    apiFetch,
    headers,
    t,
    escapeHtml: escapeHtmlP,
    showToast,
    initialThread: found.thread,
    writingOff: found.course?.discussionsEnabled === false,
  });
  applyCourseFocusState();
}

/** Bare «ingen tilgang» får beskjeden om tilgang. `thread_not_found` kommer først når tjeneren har sluppet personen inn. */
function sharedDiscussionErrorKey(error) {
  if (apiErrorStatus(error) !== 404) return "courses.link.discussionFailed";
  return apiErrorCode(error) === "thread_not_found" ? "errors.api.thread_not_found" : "courses.link.unavailable";
}

function closeSharedDiscussion(options = {}) {
  sharedDiscussionRequest += 1; // et svar som er på vei, skal ikke åpne den igjen
  if (!sharedDiscussion) return;
  sharedDiscussion = null;
  document.getElementById("sharedDiscussionPanel").innerHTML = "";
  applyCourseFocusState();
  if (options.pushHistory === false) return;
  try {
    window.history.pushState({ participantCourseId: null }, "", buildParticipantUrl(window.location.href));
  } catch {/* historikk er en bekvemmelighet, ikke en forutsetning */}
}

// Nettleserens tilbakeknapp skal føre samme sted som tilbake-lenka (#922). Begge retninger legger
// en historikkoppføring, så Back/Forward vandrer mellom liste og kurs. ?courseId= er samme
// parameter som dyplenka allerede brukte, så en oppfriskning lander på samme sted.
// #1158: et åpent element (seksjon eller modul) hører til kurset, så det følger ikke med til et annet kurs eller lista.
function courseFocusUrl(courseId) {
  return buildParticipantUrl(window.location.href, { courseId });
}

function pushCourseFocusHistory(courseId) {
  try {
    window.history.pushState({ participantCourseId: courseId ?? null }, "", courseFocusUrl(courseId));
  } catch {/* historikk er en bekvemmelighet, ikke en forutsetning */}
}

function focusCourse(courseId, options = {}) {
  if (!courseId) return;
  closeSharedDiscussion({ pushHistory: false }); // #1216: kurset overtar, også for en diskusjon som er på vei
  const changed = focusedCourseId !== courseId;
  // Bytter vi kurs (f.eks. via Back/Forward) må et åpent element i det forrige kurset lukkes først,
  // ellers blir singleton-#moduleWorkspace liggende i et undertre som straks skjules (§ 6b).
  if (changed && inlineOpen && inlineOpen.courseId !== courseId) collapseInlineOpen();
  focusedCourseId = courseId;
  applyCourseFocusState();
  if (changed && options.pushHistory !== false) pushCourseFocusHistory(courseId);
  if (courseDetailCache[courseId]) renderCourseDetailModules(courseId, courseDetailCache[courseId]);
  else loadCourseDetail(courseId);
  if (changed) {
    try { document.getElementById("courseSection")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    catch {/* ignore */}
  }
}

function unfocusCourse(options = {}) {
  if (!focusedCourseId) return;
  // Et åpent element må lukkes FØR kurset skjules: en modul som står inline eier singleton-
  // #moduleWorkspace, og den kan ikke bli liggende i et skjult undertre (§ 6b).
  collapseInlineOpen();
  focusedCourseId = null;
  applyCourseFocusState();
  if (options.pushHistory !== false) pushCourseFocusHistory(null);
  // #1137 (QA 2.130.1, runde 3): båtene som ventet på at lista skulle vises, feirer nå, på kortene som allerede
  // står. Ikke først etter den nye lastingen: feiler den (feilen svelges med vilje), ville de aldri blitt vist.
  // Lykkes den, tegnes lista på nytt, og båtene fortsetter der de var (resumeRunningBoatCelebrations).
  flushPendingBoatCelebrations(document.getElementById("courseAccordion"));
  // Tilbake til lista er det naturlige tidspunktet å vise fersk progresjon på — og det er her
  // #550-feiringen lander når siste seksjon ble lest uten en «marker lest»-knapp (#924).
  loadParticipantCourses().catch(() => {/* stille */});
}

// ───────────────────────────────────────────────────────────────────────────────
// #1158: seksjonen og modulen står i adressen, ved siden av kurset (`&sectionId=` / `&moduleId=`, se
// /static/participant-location.js). Historikken har høyst ÉN elementoppføring over kursets:
//
//   [kurs] → åpne et element      → [kurs, element]   (pushState, merket `participantItemOverCourse`)
//   [kurs, element] → et annet    → [kurs, element']  (replaceState: tilbake skal til kurset, ikke gjennom alt som ble åpnet)
//   [kurs, element] → «Lukk»      → [kurs]            (history.back(), så appens og nettleserens tilbake gjør det samme)
//
// En lenke rett til et element (e-post, bokmerke) legger kurset under elementet, så tilbake lukker elementet og står i kurset
// også da. En oppfriskning har alt kurset under seg (merket overlever i history.state).
// ───────────────────────────────────────────────────────────────────────────────

function itemHistoryState(courseId, item, overCourse) {
  return { participantCourseId: courseId ?? null, participantItem: item, participantItemOverCourse: overCourse === true };
}

/** Deltakeren har åpnet et element: adressen får det. Står det alt der (fram/tilbake, lenke, oppfriskning), skjer ingenting. */
function recordOpenedItem() {
  const item = itemOfOpenEntry(inlineOpen);
  if (!item) return;
  const courseId = inlineOpen.courseId;
  const location = readParticipantLocation(window.location.search);
  if (location.courseId === courseId && sameParticipantItem(location.item, item)) return;
  try {
    const url = buildParticipantUrl(window.location.href, { courseId, item });
    if (location.item) {
      window.history.replaceState(itemHistoryState(courseId, item, window.history.state?.participantItemOverCourse), "", url);
    } else {
      window.history.pushState(itemHistoryState(courseId, item, true), "", url);
    }
  } catch {/* historikk er en bekvemmelighet, ikke en forutsetning */}
}

/**
 * Deltakeren har lukket elementet («Lukk», Escape, «Avslutt kurset»): adressen står i kurset igjen. Ligger kurset rett under i
 * historikken, går vi dit, så nettleserens fram-knapp åpner elementet igjen, akkurat som etter nettleserens tilbake.
 */
function recordClosedItem() {
  const location = readParticipantLocation(window.location.search);
  if (!location.item) return;
  try {
    if (window.history.state?.participantItemOverCourse === true) {
      awaitingCloseBack = true;
      window.history.back();
      return;
    }
    window.history.replaceState({ participantCourseId: location.courseId }, "", buildParticipantUrl(window.location.href, { courseId: location.courseId }));
  } catch {/* historikk er en bekvemmelighet */}
}

/** Elementet i adressen finnes ikke lenger (eller kan ikke åpnes): adressen står i kurset, uten et nytt steg i historikken. */
function dropItemFromUrl() {
  const location = readParticipantLocation(window.location.search);
  if (!location.item) return;
  try {
    window.history.replaceState({ participantCourseId: location.courseId }, "", buildParticipantUrl(window.location.href, { courseId: location.courseId }));
  } catch {/* historikk er en bekvemmelighet */}
}

/** Lukker det åpne elementet slik deltakeren ba om det, og fører adressen med. Interne lukkinger bruker collapseInlineOpen. */
function closeInlineItem() {
  collapseInlineOpen();
  recordClosedItem();
}

function showItemLinkNotice(type) {
  showCourseLinkNotice(type === "SECTION" ? "courses.link.sectionUnavailable" : "courses.link.moduleUnavailable");
}

function showCourseLinkNotice(key) {
  const notice = document.getElementById("courseLinkNotice");
  if (!notice) return;
  notice.setAttribute("data-i18n", key);
  notice.textContent = t(key);
  setHidden(notice, false);
}

/**
 * Åpner elementet adressen ba om, når kurset det står i er tegnet. Kalles fra renderCourseDetailModules (kurset ble tegnet) og
 * fra popstate (kurset står alt). Finnes ikke elementet i kurset, eller kan det ikke åpnes (arkivert, avpublisert, ikke i
 * kurset lenger), står deltakeren i kurset med meldingen, og adressen mister elementet.
 */
function openPendingItem(courseId) {
  const pending = pendingItemOpen;
  if (!pending || pending.courseId !== courseId || !courseSequences[courseId]) return;
  pendingItemOpen = null;
  if (inlineOpen?.courseId === courseId && sameParticipantItem(itemOfOpenEntry(inlineOpen), pending)) return;
  const entry = findSequenceEntry(courseSequences[courseId], pending);
  if (!entry || !isEntryAvailable(entry)) {
    collapseInlineOpen();
    showItemLinkNotice(pending.type);
    dropItemFromUrl();
    return;
  }
  openInlineItemByEntry(courseId, entry);
}

window.addEventListener("popstate", (event) => {
  const stateCourseId = event.state && typeof event.state === "object" ? event.state.participantCourseId : undefined;
  const location = readParticipantLocation(window.location.search);
  const target = stateCourseId ?? location.courseId;
  const item = target && location.item ? location.item : null;
  if (awaitingCloseBack) {
    awaitingCloseBack = false;
    // «Lukk» har alt lukket elementet. Ble et nytt åpnet før tilbake-steget kom fram, skal det stå i adressen.
    if (inlineOpen) {
      recordOpenedItem();
      return;
    }
  }
  // #1216: tilbake til (eller fram til) en diskusjon uten kurset. Kurset står ikke i lista, så det kan ikke åpnes.
  if (target && location.threadId && !participantCourses.some((c) => c.id === target)) {
    pendingItemOpen = null;
    unfocusCourse({ pushHistory: false });
    if (!sharedDiscussion) openSharedDiscussion(target, location.threadId);
    return;
  }
  closeSharedDiscussion({ pushHistory: false });
  pendingItemOpen = item ? { courseId: target, ...item } : null;
  if (!target) {
    unfocusCourse({ pushHistory: false });
    return;
  }
  if (target !== focusedCourseId) {
    // Tegningen av kurset åpner elementet (openPendingItem i renderCourseDetailModules).
    focusCourse(target, { pushHistory: false });
    return;
  }
  // Samme kurs: bare elementet har endret seg. Kurset tegnes ikke på nytt.
  if (!item) {
    collapseInlineOpen();
    return;
  }
  openPendingItem(target);
});

document.getElementById("courseBackBtn")?.addEventListener("click", () => {
  if (sharedDiscussion) closeSharedDiscussion();
  else unfocusCourse();
});

// 2.102.0: pågående først, så fullførte bak en navngitt grense (#936) — i hele lista, og i hvert tema.
// 2.152.0 (produkteier 2026-11-11, PLAN_1139 punkt 13): de fullførte står i ETT grønt kort med tette rader og én felles grønn
// linje nederst (`.course-done-group-bar`). Kursets egen linje står fortsatt i hvert kort, skjult i gruppen; den vises mens
// båten feirer (`course-progress--celebrating`) og når kurset er åpent alene.
function appendCourseGroup(container, ongoing, done, appendCourse) {
  for (const course of ongoing) appendCourse(container, course);
  if (done.length === 0) return;
  // Grensen vises bare når det FINNES noe på begge sider. En «Fullført»-overskrift over hele
  // lista til en deltaker som har fullført alt sier ingenting.
  if (ongoing.length > 0) {
    const divider = document.createElement("div");
    divider.className = "course-group-divider";
    divider.textContent = `${t("courses.list.completedGroup")} · ${done.length}`;
    container.appendChild(divider);
  }
  const group = document.createElement("div");
  group.className = "course-done-group";
  for (const course of done) appendCourse(group, course);
  const bar = document.createElement("div");
  bar.className = "course-done-group-bar";
  bar.setAttribute("aria-hidden", "true");
  group.appendChild(bar);
  container.appendChild(group);
}

// 2.102.0: valget mellom tema og alfabetisk huskes i nettleseren. Lagringen kan mangle (privat
// vindu, blokkerte data), og da er visningen etter tema.
const COURSE_LIST_VIEW_KEY = "a2.mineKurs.view";
let courseListView = (() => {
  try {
    return window.localStorage.getItem(COURSE_LIST_VIEW_KEY) === "alphabetical" ? "alphabetical" : "theme";
  } catch {
    return "theme";
  }
})();

function buildCourseViewToggle() {
  const group = document.createElement("div");
  group.className = "course-view-toggle";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", t("courses.view.label"));
  for (const [view, key] of [["theme", "courses.view.byTheme"], ["alphabetical", "courses.view.alphabetical"]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "course-view-btn";
    button.dataset.view = view;
    button.setAttribute("aria-pressed", String(courseListView === view));
    button.textContent = t(key);
    button.addEventListener("click", () => {
      if (courseListView === view) return;
      courseListView = view;
      try { window.localStorage.setItem(COURSE_LIST_VIEW_KEY, view); } catch {/* bekvemmelighet */}
      renderParticipantCourseAccordion();
      document.querySelector(`.course-view-btn[data-view="${view}"]`)?.focus();
    });
    group.appendChild(button);
  }
  return group;
}

function renderParticipantCourseAccordion() {
  const container = document.getElementById("courseAccordion");
  if (!container) return;
  // ⚠️ Både grenene under tømmer containeren med innerHTML="". Er en modul åpen inline, bor
  // singleton-#moduleWorkspace i det treet og blir SLETTET for godt — bare en sidelasting henter
  // den tilbake. Invarianten står i FEATURE_SURFACE_MAP § 6b: flytt arbeidsflaten hjem FØR hver
  // innerHTML="" i BÅDE renderCourseDetailModules og her. Språkbytte (#893) går nå gjennom denne
  // funksjonen, så det som før bare var nåbart fra bestått-feiringen er nå én knapp unna.
  restoreModuleWorkspaceHomeIfInside(container);
  if (participantCourses.length === 0) {
    container.innerHTML = `<p class="small" style="color:var(--color-meta);margin-top:4px">${escapeHtmlP(t("courses.empty"))}</p>`;
    // Uten kurs finnes det ikke noe kurs å stå inne i — tilbake-linja skal ikke bli stående igjen.
    focusedCourseId = null;
    applyCourseFocusState();
    // 2.121.0: en delingslenke til en som ikke har noen kurs, skal også få meldingen.
    resolveCourseLink();
    return;
  }
  const isFirstRender = !courseAccordionInitialized;

  container.innerHTML = "";
  // 2.102.0: «Mine kurs» etter tema eller alfabetisk. Valget vises bare når minst ett kurs har et
  // tema — uten tema ville grupperingen bare vært én gruppe, «Andre kurs».
  const themed = hasAnyTheme(participantCourses);
  if (themed) container.appendChild(buildCourseViewToggle());
  const placed = new Set();
  const appendCourse = (target, course) => {
    target.appendChild(buildCourseAccordionItem(course, { copy: placed.has(course.id) }));
    placed.add(course.id);
  };
  if (themed && courseListView === "theme") {
    for (const group of groupCoursesByTheme(participantCourses, participantThemes, isCourseCompleted)) {
      const heading = document.createElement("h2");
      heading.className = "course-theme-heading";
      heading.textContent = group.name ?? t("courses.theme.other");
      container.appendChild(heading);
      appendCourseGroup(container, group.ongoing, group.done, appendCourse);
    }
  } else {
    // #936: fullførte kurs samles NEDERST, bak en navngitt grense. Rekkefølgen INNAD i hver gruppe er
    // uendret — dette er en partisjonering, ikke en ny sortering, så backendens rekkefølge (og
    // dermed all sekundærsortering) overlever.
    appendCourseGroup(
      container,
      participantCourses.filter((c) => !isCourseCompleted(c)),
      participantCourses.filter((c) => isCourseCompleted(c)),
      appendCourse,
    );
  }

  // #922: fokuset overlever re-renderen (f.eks. etter at en seksjon ble markert lest), så
  // deltakeren ikke kastes ut til kurslista midt i lesingen. Detaljen hentes på nytt fordi
  // courseDetailCache ble tømt.
  if (focusedCourseId && !participantCourses.some((c) => c.id === focusedCourseId)) {
    focusedCourseId = null;
  }
  applyCourseFocusState();
  if (focusedCourseId) loadCourseDetail(focusedCourseId);

  // #550: confetti when a course becomes completed during this session.
  // 2.130.1 (QA): én bestått modul kan fullføre FLERE kurs på én gang. Alle skal feire, ikke bare det siste.
  const newlyCompletedIds = [];
  for (const course of participantCourses) {
    if (!isCourseCompleted(course)) continue;
    // #1145: et kurs registrert som tatt utenfor plattformen feires ikke: deltakeren gjorde ingenting her nå. Det merkes heller
    // ikke som feiret, så det feires når deltakeren senere fullfører det på plattformen (beviset blir da `platform`).
    if (participantCompletions[course.id]?.source === "external") continue;
    if (!celebratedCompletedCourses.has(course.id)) {
      celebratedCompletedCourses.add(course.id);
      if (courseAccordionInitialized) newlyCompletedIds.push(course.id);
    }
  }
  if (newlyCompletedIds.length > 0) {
    launchConfetti();
    showToast(t("courses.celebrateComplete"), "success");
  }
  // #1137: båten kommer i mål på den grønne linja, feirer og glir ut — på hvert kort for hvert kurs som ble
  // fullført, også temakopiene. Står deltakeren inne i et kurs, er lista skjult (en delt modul fullfører ofte
  // flere kurs der), så båtene venter til lista vises igjen. Med redusert bevegelse vises de ikke. Rullingen
  // til det fullførte kurset skjer i det køen tømmes (flushPendingBoatCelebrations), når kortene vises.
  // Omtegningen byttet ut kortene: feiringer som var i gang, fortsetter først, så feirer de nye.
  resumeRunningBoatCelebrations(container);
  for (const id of newlyCompletedIds) pendingBoatCelebrations.add(id);
  flushPendingBoatCelebrations(container);
  courseAccordionInitialized = true;

  // Deep link: ?courseId=xxx opens that course — only on the FIRST render, so a later re-render (e.g. after
  // marking a section read) doesn't re-toggle it and fight the open-state preservation above.
  if (isFirstRender) resolveCourseLink();
}

// Lenka i adressen leses én gang per sidelasting; senere omtegninger (lest seksjon, språkbytte) skal
// verken åpne kurset på nytt eller vise meldingen igjen.
let courseLinkResolved = false;

// 2.121.0: dyplenka — ?courseId=<id>, eller ?kurs=<navn> fra delingslenka /kurs/<navn>. «Mine kurs»
// inneholder bare kursene deltakeren har tilgang til, så det er den lista som avgjør: et treff åpner
// kurset, og alt annet gir ÉN melding, som ikke røper om et lukket kurs finnes. Før ble en lenke til et
// kurs uten tilgang bare stille ignorert, og mottakeren sto i kurslista uten å vite hvorfor.
function resolveCourseLink() {
  if (courseLinkResolved) return;
  courseLinkResolved = true;
  const params = new URLSearchParams(window.location.search);
  const slug = params.get("kurs");
  const linkedCourseId = params.get("courseId");
  const linkedModuleId = params.get("moduleId");
  if (!slug && !linkedCourseId) {
    if (linkedModuleId) resolveModuleLink(linkedModuleId).catch((error) => logApiError(error));
    return;
  }
  const course = slug
    ? participantCourses.find((c) => c.slug === slug)
    : participantCourses.find((c) => c.id === linkedCourseId);
  if (!course) {
    // #1216: lenka i e-post om en diskusjon. Tjeneren vet om mottakeren får åpne tråden uten kurset.
    const threadId = params.get("threadId");
    if (linkedCourseId && !slug && threadId) openSharedDiscussion(linkedCourseId, threadId);
    else showCourseLinkNotice("courses.link.unavailable");
    return;
  }
  if (slug) {
    // Adressen skrives om til den vanlige, så tilbake/fram og en oppfriskning oppfører seg som for
    // ethvert åpent kurs (popstate leser ?courseId=).
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("kurs");
      url.searchParams.set("courseId", course.id);
      window.history.replaceState({ participantCourseId: course.id }, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {/* historikk er en bekvemmelighet */}
  }
  // Lenka i e-post om en diskusjon: tråden åpnes når kurset er tegnet (`renderCourseDetailModules`).
  const linkedThreadId = params.get("threadId");
  if (linkedThreadId) pendingDiscussionThread = { courseId: course.id, threadId: linkedThreadId };
  // #1158: en seksjon eller modul i adressen åpnes når kurset er tegnet. Kommer deltakeren rett inn i den (e-post, bokmerke),
  // står kurset først i adressen, og åpningen legger elementet over det: tilbake lukker elementet og står i kurset, som når det
  // ble åpnet fra kurset. Ved en oppfriskning ligger kurset alt under (merket i history.state), og adressen står som den er.
  const linkedItem = readParticipantLocation(window.location.search).item;
  if (linkedItem) {
    pendingItemOpen = { courseId: course.id, ...linkedItem };
    if (window.history.state?.participantItemOverCourse !== true) {
      try {
        window.history.replaceState({ participantCourseId: course.id }, "", buildParticipantUrl(window.location.href, { courseId: course.id }));
      } catch {/* historikk er en bekvemmelighet */}
    }
  }
  // Dyplenka ER allerede «kurset alene»-tilstanden, så den skal ikke legge en ekstra
  // historikkoppføring: nettleserens tilbakeknapp skal føre ut av siden, ikke til en liste
  // deltakeren aldri sto i.
  focusCourse(course.id, { pushHistory: false });
}

let pendingDiscussionThread = null;

/** Tråden fra lenka, én gang. Fjernes fra adressen, så en oppfriskning eller et annet kurs ikke åpner den igjen. */
function takePendingDiscussionThread(courseId) {
  if (pendingDiscussionThread?.courseId !== courseId) return null;
  const { threadId } = pendingDiscussionThread;
  pendingDiscussionThread = null;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("threadId");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {/* historikk er en bekvemmelighet */}
  return threadId;
}

// Lenka i e-post om resultat og anke: ?moduleId=<id>. En modul kan bare åpnes inne i et kurs, og e-posten vet ikke hvilket, så vi
// finner kurset blant dem deltakeren har. Ligger modulen i flere, velges et som krever nytt forsøk, så deltakeren ser kravet.
// Ingen treff gir samme type melding som kurslenka, som ikke røper om modulen finnes.
async function resolveModuleLink(moduleId) {
  const candidates = [];
  for (const course of participantCourses) {
    let detail = courseDetailCache[course.id];
    if (!detail) {
      try {
        detail = (await apiFetch(`/api/courses/${encodeURIComponent(course.id)}`, headers)).course;
        courseDetailCache[course.id] = detail;
      } catch {
        continue;
      }
    }
    const entry = detail?.items?.find((item) => item?.type === "MODULE" && item.moduleId === moduleId);
    if (entry) candidates.push({ courseId: course.id, retakeRequired: entry.retakeRequired === true });
  }
  const target = candidates.find((candidate) => candidate.retakeRequired) ?? candidates[0];
  if (!target) {
    showItemLinkNotice("MODULE");
    return;
  }
  // Adressen skrives om til kursets, som for ?kurs=. #1158: åpningen under legger modulen over kurset i historikken
  // (`?courseId=…&moduleId=…`), så en oppfriskning holder modulen åpen, og tilbake står i kurset.
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("moduleId");
    url.searchParams.set("courseId", target.courseId);
    window.history.replaceState({ participantCourseId: target.courseId }, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {/* historikk er en bekvemmelighet */}
  focusCourse(target.courseId, { pushHistory: false });
  const entry = courseSequences[target.courseId]?.find((item) => item?.type === "MODULE" && item.moduleId === moduleId);
  if (entry && isEntryAvailable(entry)) openCourseItemEntry(target.courseId, entry);
  // QA-porten 2.164.0: modulen står i kurset, men kan ikke åpnes (avpublisert, arkivert). Samme melding som når
  // `?courseId=…&moduleId=…` peker på den — før sto deltakeren i kurset uten å få vite hvorfor modulen ikke åpnet seg.
  else showItemLinkNotice("MODULE");
}

async function copyCourseLink() {
  const course = participantCourses.find((c) => c.id === focusedCourseId);
  if (!course?.slug) return;
  const link = `${window.location.origin}/kurs/${course.slug}`;
  try {
    await navigator.clipboard.writeText(link);
    showToast(t("courses.link.copied"), "success");
  } catch {
    // Uten tilgang til utklippstavla (eldre nettleser, Teams-nettleseren): vis lenka, så den kan kopieres.
    showToast(link, "info");
  }
}

document.getElementById("courseCopyLinkBtn")?.addEventListener("click", () => { copyCourseLink(); });

// #714: vis fremdrift per type («Moduler x/y · Seksjoner x/y») i stedet for den misvisende
// «x/total moduler» (total teller med seksjoner). Faller tilbake til x/total hvis backend mangler
// per-type-feltene (eldre respons).
function formatCourseProgressLabel(progress) {
  const p = progress ?? {};
  const parts = [];
  if ((p.moduleTotal ?? 0) > 0) parts.push(`${t("courses.progress.modules")} ${p.moduleCompleted ?? 0}/${p.moduleTotal}`);
  if ((p.sectionTotal ?? 0) > 0) parts.push(`${t("courses.progress.sections")} ${p.sectionCompleted ?? 0}/${p.sectionTotal}`);
  if (parts.length === 0) return `${p.completed ?? 0}/${p.total ?? 0}`;
  return parts.join(" · ");
}

// #492: finn neste uferdige element i sekvensen (uleste seksjoner / ikke-beståtte tilgjengelige moduler).
//
// ⚠️ #996: her gjelder TILGJENGELIG, ikke PÅKREVD — og det er nettopp fordi de to spørsmålene skiller
// lag. Denne peker ut steget deltakeren skal gjøre NÅ, og en avpublisert modul kan ikke åpnes selv om
// beviset fortsatt krever den. Å utheve den ville sendt deltakeren mot en rad som ikke lar seg
// klikke.
//
// `outstandingBeforeFinish` spør det motsatte spørsmålet og bruker derfor `isEntryOutstanding`: den
// avpubliserte modulen SKAL blokkere «Avslutt kurset», for serveren teller den fortsatt.
function findNextIncompleteEntry(sequence) {
  if (!Array.isArray(sequence)) return null;
  return sequence.find((e) => isEntryAvailable(e) && !isEntryDone(e)) ?? null;
}

function openCourseItemEntry(courseId, entry) {
  if (!entry) return;
  // #865: both sections and modules now open inline, in-place under their row (no modal, no
  // far-below workspace). openInlineItemByEntry handles fetch/mount + one-open-at-a-time.
  openInlineItemByEntry(courseId, entry);
}

// ⚠️ ÉN definisjon av «fullført», med vilje. #938 er nettopp det som skjer når to steder svarer
// forskjellig på det samme spørsmålet: porten som utsteder kursbevis og kurskortet teller ulike
// seksjoner, og resultatet er et bevis ved siden av «Seksjonar 0/1». Sorteringen (#936), feiringen
// (#550) og raden (#939) MÅ derfor lese fra samme funksjon — ikke fra hver sin kopi av regelen.
// Kursbeviset teller også: er det utstedt, ER kurset fullført, uansett hva progresjonen sier.
function isCourseCompleted(course) {
  return Boolean(participantCompletions[course.id]) || course.progress?.courseStatus === "COMPLETED";
}

function buildCourseAccordionItem(course, options = {}) {
  const courseStatus = course.progress?.courseStatus ?? "NOT_STARTED";
  // ⚠️ MÅ være `isCourseCompleted`, ikke `courseStatus === "COMPLETED"`. De to er IKKE like: et
  // kursbevis er permanent (`courseCompletionService`: `if (existing) return`), mens `/api/courses`
  // teller nytt innhold inn i `total`. Legger en forfatter til én seksjon i et publisert kurs, går
  // statusen tilbake til IN_PROGRESS mens beviset består. Bruker raden bare statusen, blir kurset
  // sortert under «Fullført» av partisjoneringen og så rendret som pågående — med framdriftslinje
  // og UTEN sertifikatlenke. Det er #938-klassen: to steder som svarer ulikt på samme spørsmål.
  const completed = isCourseCompleted(course);
  const inProgress = !completed && courseStatus === "IN_PROGRESS";
  // #979: framdriftslinja er ANDEL STEG — moduler og seksjoner teller likt, slik serveren teller dem
  // i `courseStatus` (COMPLETED når alle steg er gjort). Etiketten over deler opp per type; linja
  // svarer på et annet spørsmål: hvor langt på vei. «Moduler 0/2 · Seksjoner 2/2» og 50 % er derfor
  // begge riktige for samme kurs. `total` var «misvisende» som «x/total MODULER» (#714) — ikke som
  // antall steg. Linja sier nå selv hva den måler, for skjermleser og for musepekeren.
  const passedCount = course.progress?.completed ?? 0;
  const totalCount = course.progress?.total ?? course.moduleCount ?? 0;
  const pct = totalCount > 0 ? Math.round((passedCount / totalCount) * 100) : 0;
  const stepsLabel = fillPlaceholders(t("courses.progress.steps"), { done: passedCount, total: totalCount });
  const completion = participantCompletions[course.id];
  // #1137: seilbåten. Fullført = hel grønn linje uten båt (produkteier 2026-11-02 — opphever #939s
  // «ingen linje»); ikke påbegynt = tom linje; bare kurs i gang har båt.
  // 2.130.1 (QA): et fullført kurs kan ha «5 av 6 steg» — en mindre versjon la til et steg, og beviset
  // gjelder fortsatt. Linja er da hel og grønn, så verdien, etiketten og verktøytipset må si det samme.
  const progressPct = completed ? 100 : pct;
  const barLabel = completed ? t("courses.status.completed") : stepsLabel;
  const progressHtml = renderCourseProgress({
    completed,
    stepsDone: passedCount,
    pct,
    barAttrs: `role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progressPct}" aria-label="${escapeHtmlP(barLabel)}" title="${escapeHtmlP(barLabel)}"`,
  });

  const item = document.createElement("div");
  item.className = "course-accordion-item";
  item.dataset.courseId = course.id;
  // 2.102.0: kurset står under flere tema. Kopien har ikke kursinnholdet — id-en `courseDetail_<id>`
  // må være unik — og et klikk på den gir den første forekomsten flaten alene.
  if (options.copy) item.dataset.courseCopy = "1";

  const statusText = completed
    ? t("courses.status.completed")
    : inProgress
    ? t("courses.status.inProgress")
    : t("courses.status.notStarted");
  const badgeClass = completed ? "completed" : inProgress ? "retake" : "";

  const detailSlot = options.copy
    ? ""
    : `<div id="courseDetail_${course.id}" class="course-detail-slot"><p class="small" style="color:var(--color-meta)">${escapeHtmlP(t("courses.loadingModules"))}</p></div>`;

  if (completed) {
    // 2.130.1 (QA): et fullført kurs kan stå på 5 av 6 steg — en mindre versjon la til et steg, og beviset
    // gjelder. Raden sier «fullført» (hake, grønn linje, skjermlesertekst), så en ufullstendig telling ved
    // siden av ville motsagt den, for øyet og for skjermleseren. Tellingen vises bare når den er full.
    const doneRowCountHtml = passedCount >= totalCount
      ? `<span class="course-accordion-progress">${escapeHtmlP(formatCourseProgressLabel(course.progress))}</span>`
      : "";
    // #939: ett fullført kurs = én grønn rad. Statuspillen er droppet — hakemerket og gruppegrensen
    // sier det allerede, og pillen ville vært det tredje stedet på samme rad.
    // #1162: kursbeviset åpnes i samme fane (ingen target="_blank"), så nettleserens tilbake fører hit igjen; kurset og et
    // åpent element står i adressen (#1158). Gjelder også lenken til et eldre bevis under.
    item.classList.add("course-accordion-item--done");
    item.innerHTML = `
      <div class="course-done-row">
        <button type="button" class="course-accordion-header">
          <span class="course-done-tick" aria-hidden="true">&#10003;</span>
          <span>
            <span class="course-accordion-title">${escapeHtmlP(localizePreviewText(course.title))}</span>
            ${doneRowCountHtml}
            <!-- ⚠️ Statuspillen bar ordet «Fullført» og lå inne i knappen; #939 fjernet den til fordel
                 for hakemerket og gruppegrensen. Men hakemerket er aria-hidden og grensen er en
                 naken div utenfor tabb-rekkefølgen — så en skjermleserbruker som tabber gjennom lista
                 hørte «Kurs X, Seksjonar 4 av 4, knapp», identisk med et uferdig kurs. Farge og form
                 løser fargeblindhet, ikke dette. -->
            <span class="sr-only">${escapeHtmlP(t("courses.status.completed"))}</span>
          </span>
        </button>
        ${completion ? `<a class="course-certificate-link" href="/certificate?id=${encodeURIComponent(completion.certificateId)}">${escapeHtmlP(t("courses.certificate.view"))}</a>` : ""}
        <span class="course-accordion-chevron" aria-hidden="true">&#8250;</span>
      </div>
      ${progressHtml}
      <div class="course-accordion-body">${detailSlot}</div>
    `;
  } else {
    // #934: kurset har fått en ny hovedversjon siden deltakeren fullførte. Det gamle beviset står og
    // vises; kurset er ikke fullført i den nye (produkteier 2026-11-01).
    const earlier = participantEarlierCompletions[course.id];
    const earlierHtml = earlier
      ? `<p class="course-new-version-note small">${escapeHtmlP(t("courses.newVersion.hint"))}
          <a class="course-certificate-link course-certificate-link--earlier" href="/certificate?id=${encodeURIComponent(earlier.certificateId)}">${escapeHtmlP(fillPlaceholders(t("courses.certificate.earlier"), { n: earlier.versionMajor }))}</a></p>`
      : "";
    const badgeHtml = earlier
      ? `<span class="module-status-badge course-new-version-badge" style="font-size:11px;padding:2px 8px;flex-shrink:0">${escapeHtmlP(t("courses.newVersion"))}</span>`
      : `<span class="module-status-badge ${badgeClass}" style="font-size:11px;padding:2px 8px;flex-shrink:0">${escapeHtmlP(statusText)}</span>`;
    item.innerHTML = `
      <button type="button" class="course-accordion-header">
        <span>
          <span class="course-accordion-title">${escapeHtmlP(localizePreviewText(course.title))}</span>
          <span class="course-accordion-progress">${escapeHtmlP(formatCourseProgressLabel(course.progress))}</span>
        </span>
        ${badgeHtml}
        <span class="course-accordion-chevron" aria-hidden="true">&#8250;</span>
      </button>
      <div class="course-accordion-body">
        ${earlierHtml}
        ${progressHtml}
        ${detailSlot}
      </div>
    `;
  }

  // #921/#922: headeren er ikke lenger en trekkspill-bryter. Lista står allerede ekspandert, så
  // det eneste klikket kan gjøre er å gi kurset flaten alene.
  item.querySelector(".course-accordion-header").addEventListener("click", () => {
    focusCourse(course.id);
  });

  // #939: på en fullført rad ligger sjevronen UTENFOR knappen (den måtte det, for at
  // sertifikatlenka skulle kunne være en ekte <a>). Uten dette ville pila vært det eneste stedet på
  // raden som så klikkbart ut og ikke var det. Lenka må slippe unna — ellers ville et klikk på
  // «Vis bevis» både åpnet beviset og navigert lista bak det.
  const doneRow = item.querySelector(".course-done-row");
  doneRow?.addEventListener("click", (event) => {
    if (event.target.closest("a, .course-accordion-header")) return;
    focusCourse(course.id);
  });

  return item;
}

async function loadCourseDetail(courseId) {
  const container = document.getElementById(`courseDetail_${courseId}`);
  try {
    const body = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}`, headers);
    courseDetailCache[courseId] = body.course;
    syncCourseRetakeHint(courseId, body.course);
    renderCourseDetailModules(courseId, body.course);
  } catch (error) {
    if (container) {
      // #1046: serverens `message` er `"<status>: <hele JSON-kroppen>"` (api-client.js:167) — altså
      // JSON rett i grensesnittet, på serverens språk. Den delte oversetteren gir kodens setning på
      // brukerens språk. Dette var ett av to steder i fila som IKKE går gjennom `log()`.
      container.innerHTML = `<p class="small" style="color:var(--color-error)">${escapeHtmlP(describeApiError(error, t).headline)}</p>`;
    }
  }
}

/**
 * En modul rett etter en seksjon med SAMME tittel gjentar seg selv i kurssporet — «Lesestoff
 * Klassisk LLM» rett over «Test Klassisk LLM». Paret er allerede tydelig av typeetiketten, så
 * tittelen bærer ingen ny informasjon på modulraden, og gjentakelsen er det som får lista til å
 * se rotete ut.
 *
 * Bare det umiddelbart foregående elementet teller: to like titler lenger fra hverandre i
 * sekvensen er ikke et par, og da må begge stå.
 */
function moduleTitleRepeatsPrecedingSection(sequence, index) {
  const entry = sequence[index];
  const previous = index > 0 ? sequence[index - 1] : null;
  if (!entry || !previous) return false;
  if (entry.type === "SECTION" || previous.type !== "SECTION") return false;
  const own = (localizePreviewText(entry.title) || "").trim().toLowerCase();
  const before = (localizePreviewText(previous.title) || "").trim().toLowerCase();
  return own.length > 0 && own === before;
}

function renderCourseDetailModules(courseId, course) {
  const container = document.getElementById(`courseDetail_${courseId}`);
  if (!container) return;
  // Prefer the mixed module/section sequence (#491); fall back to modules-only.
  const sequence = Array.isArray(course?.items) && course.items.length > 0
    ? course.items
    : (Array.isArray(course?.modules) ? course.modules.map((m) => ({ type: "MODULE", ...m })) : null);
  if (!sequence) return;
  courseSequences[courseId] = sequence;
  // #865: the wipe below rebuilds all rows via innerHTML="". If the singleton module workspace is
  // currently mounted inline in THIS course's detail, move it back home first so it survives.
  restoreModuleWorkspaceHomeIfInside(container);
  container.innerHTML = "";
  if (sequence.length === 0) {
    // Tomt kurs (ingen moduler/seksjoner) — vis melding, men fall gjennom så kurs-nivå
    // diskusjonsboardet fortsatt monteres (#495/T-QA-3).
    container.innerHTML = `<p class="small" style="color:var(--color-meta)">${escapeHtmlP(t("courses.noModules"))}</p>`;
  }
  // Kurset er serielt, så sekvensen tegnes som én ryggrad med ett tyngdepunkt: neste uferdige steg
  // står som kort med handling, fullførte krymper til én linje, kommende til dempet tittel.
  // #492s «Fortsett der du slapp»-knapp er borte — den var en duplikat inngang til nøyaktig det
  // steget kortet nå ER, og duplikate innganger var halve klagen.
  const nextEntry = findNextIncompleteEntry(sequence);

  const sequenceWrap = document.createElement("div");
  sequenceWrap.className = "course-sequence";

  if (sequence.length > 0) {
    // Rombe/sirkel betyr ingenting uten forklaring — den er en del av designet, ikke pynt.
    const legend = document.createElement("div");
    legend.className = "course-sequence-legend";
    legend.innerHTML = `
      <span><i class="is-reading"></i>${escapeHtmlP(t("courses.step.legendReading"))}</span>
      <span><i class="is-test"></i>${escapeHtmlP(t("courses.step.legendTest"))}</span>
    `;
    sequenceWrap.appendChild(legend);
  }

  sequence.forEach((entry, index) => {
    // #865: wrap each row in a .course-item so its inline disclosure panel can live directly under it.
    const key = courseItemKey(entry);
    const isSection = entry.type === "SECTION";
    const done = isEntryDone(entry);
    const isNow = entry === nextEntry;
    // #502-followup: avpubliserte/utilgjengelige moduler vises som ikke-klikkbare (ingen blindvei).
    // #992: gjelder nå seksjoner også — `isSection ||` sto her og gjorde enhver seksjon klikkbar.
    const available = isEntryAvailable(entry);
    const title = localizePreviewText(entry.title);
    const kindText = isSection ? t("courses.kind.reading") : t("courses.kind.test");
    // Tittelen skjules visuelt, men blir stående i DOM som sr-only: raden er en knapp og må ha et
    // navn for skjermleser. Gjelder bare de sammenklappede radene — det aktuelle steget er et kort
    // med tittelen som overskrift, og et kort uten overskrift leser som ødelagt.
    const titleRepeats = !isNow && moduleTitleRepeatsPrecedingSection(sequence, index);
    const titleClass = titleRepeats ? "course-step-title sr-only" : "course-step-title";

    const itemWrap = document.createElement("div");
    itemWrap.className = `course-item${done ? " is-done" : ""}${isNow ? " is-now" : ""}`;
    itemWrap.dataset.key = key;
    itemWrap.dataset.type = entry.type;

    const mark = document.createElement("span");
    mark.className = "course-step-mark";
    mark.setAttribute("aria-hidden", "true");
    itemWrap.appendChild(mark);

    const row = document.createElement("button");
    row.type = "button";
    // .course-module-row beholdes som stabil selektor for e2e + inline-maskineriet (#865).
    row.className = "course-module-row";

    if (isNow) {
      row.classList.add("course-step--now");
      const badgeText = !available
        ? t("courses.module.unavailableShort")
        : isSection ? t("courses.section.todoBadge")
        // #997: modulen ble revidert etter at deltakeren besto den — egen tekst, ikke «ikke
        // påbegynt». En bestått modul som plutselig ser urørt ut, uten forklaring, er verre enn
        // ingenting.
        : entry.moduleStatus === "REVISED_RETAKE_REQUIRED" ? t("courses.module.revisedRetake")
        : entry.moduleStatus === "IN_PROGRESS" ? t("courses.module.inProgress")
        : t("courses.module.notStarted");
      const badgeClass = !available
        ? "unavailable"
        : entry.moduleStatus === "IN_PROGRESS" || entry.moduleStatus === "REVISED_RETAKE_REQUIRED" ? "retake" : "";
      const position = t("courses.step.position")
        .replace("{n}", String(index + 1))
        .replace("{total}", String(sequence.length));
      row.innerHTML = `
        <span class="course-step-meta">
          <span class="course-step-position">${escapeHtmlP(`${position} · ${kindText}`)}</span>
          <span class="module-status-badge ${badgeClass}">${escapeHtmlP(badgeText)}</span>
        </span>
        <span class="course-step-title">${escapeHtmlP(title)}</span>
        <span class="course-step-cta">${escapeHtmlP(isSection ? t("courses.section.read") : t("courses.module.go"))}</span>
      `;
    } else if (done) {
      row.classList.add("course-step--done");
      if (titleRepeats) row.classList.add("course-step--title-repeat");
      const badgeText = isSection ? t("courses.section.doneBadge") : t("courses.module.passed");
      row.innerHTML = `
        <span class="course-step-kind">${escapeHtmlP(kindText)}</span>
        <span class="${titleClass}">${escapeHtmlP(title)}</span>
        <span class="module-status-badge completed">${escapeHtmlP(badgeText)}</span>
        <span class="course-step-review">${escapeHtmlP(t("courses.step.review"))}</span>
      `;
    } else {
      row.classList.add("course-step--ahead");
      if (titleRepeats) row.classList.add("course-step--title-repeat");
      const badgeText = !available
        ? t("courses.module.unavailableShort")
        : isSection ? t("courses.section.todoBadge")
        // #997: modulen ble revidert etter at deltakeren besto den — egen tekst, ikke «ikke
        // påbegynt». En bestått modul som plutselig ser urørt ut, uten forklaring, er verre enn
        // ingenting.
        : entry.moduleStatus === "REVISED_RETAKE_REQUIRED" ? t("courses.module.revisedRetake")
        : entry.moduleStatus === "IN_PROGRESS" ? t("courses.module.inProgress")
        : t("courses.module.notStarted");
      const badgeClass = !available
        ? "unavailable"
        : entry.moduleStatus === "IN_PROGRESS" || entry.moduleStatus === "REVISED_RETAKE_REQUIRED" ? "retake" : "";
      row.innerHTML = `
        <span class="course-step-kind">${escapeHtmlP(kindText)}</span>
        <span class="${titleClass}">${escapeHtmlP(title)}</span>
        <span class="module-status-badge ${badgeClass}">${escapeHtmlP(badgeText)}</span>
      `;
    }

    if (!available) {
      row.disabled = true;
    } else {
      row.addEventListener("click", () => openCourseItemEntry(courseId, entry));
    }

    const panel = document.createElement("div");
    panel.className = "course-inline-panel";
    panel.id = `inlinePanel_${courseId}_${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    // #975: `.course-inline-panel[hidden]{display:none}` sto i <style>-blokka som en lapp mot
    // .hidden-fella. `.course-inline-panel` setter ingen display, så lappen var aldri nødvendig —
    // men den gjorde at ingen kunne se det. setHidden eier skjulingen; lappen er fjernet.
    setHidden(panel, true);
    row.setAttribute("aria-expanded", "false");
    row.setAttribute("aria-controls", panel.id);

    itemWrap.appendChild(row);
    itemWrap.appendChild(panel);
    sequenceWrap.appendChild(itemWrap);
  });

  container.appendChild(sequenceWrap);

  // #495/T-QA-3: kurs-nivå diskusjonsboard under sekvensen (kun når påskrudd for kurset).
  //
  // Kollapset som standard. Da sekvensen ble rolig, ble diskusjonsboardet det tyngste elementet
  // på siden — kort, ramme, overskrift, moderering og svarfelt konkurrerte ut selve kursinnholdet
  // (deltakertest 2026-08-11). Diskusjon er en sidesamtale, ikke det man kom for. Panelet monteres
  // først ved åpning, så en kurs-render heller ikke henter tråder ingen har bedt om å se.
  if (course?.discussionsEnabled) {
    const disc = document.createElement("div");
    disc.className = "course-discussion";
    disc.setAttribute("data-course-discussion", courseId);

    const body = document.createElement("div");
    body.className = "course-discussion-body";
    setHidden(body, true);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "course-discussion-toggle";
    toggle.setAttribute("aria-expanded", "false");
    toggle.innerHTML = `
      <span class="course-discussion-chevron" aria-hidden="true">&#9656;</span>
      <span class="course-discussion-label">${escapeHtmlP(t("discussion.title"))}</span>
      <span class="course-discussion-hint">${escapeHtmlP(t("discussion.courseHint"))}</span>
    `;

    const linkedThreadId = takePendingDiscussionThread(courseId);
    let mounted = false;
    toggle.addEventListener("click", () => {
      // setHidden holder attributtet i takt med inline display, så `body.hidden` er fremdeles en
      // sann avlesning av om panelet er kollapset (#975).
      const open = body.hidden;
      setHidden(body, !open);
      disc.classList.toggle("open", open);
      toggle.setAttribute("aria-expanded", String(open));
      if (open && !mounted) {
        mounted = true;
        mountDiscussionPanel({
          container: body,
          courseId,
          courseItemId: null,
          apiFetch,
          headers,
          t,
          escapeHtml: escapeHtmlP,
          showToast,
          initialThreadId: linkedThreadId,
        });
      }
    });

    disc.appendChild(toggle);
    disc.appendChild(body);
    container.appendChild(disc);
    if (linkedThreadId) {
      toggle.click();
      disc.scrollIntoView({ block: "start" });
    }
  }

  // #865: re-open the inline item that was expanded before this re-render (esp. the live module
  // workspace, which was moved home during the wipe above).
  reopenInlineAfterRender(courseId, container);
  // #1158: en seksjon eller modul fra adressen (lenke, oppfriskning, fram/tilbake) åpnes når radene står.
  openPendingItem(courseId);
}

// ───────────────────────────────────────────────────────────────────────────────
// #865: consistent in-place open for BOTH sections and modules.
// A section renders its reader inline under its row; a module relocates the singleton workspace
// (#moduleWorkspace) inline under its row. One item is open at a time; the panel takes the
// content's own (natural) height with a sticky title/close header and a "next element" nav.
// ───────────────────────────────────────────────────────────────────────────────

// Which item is currently expanded inline (or null). Tracked so we enforce one-open-at-a-time and
// can re-open it after a course-detail re-render (the accordion rebuilds via innerHTML="").
let inlineOpen = null; // { courseId, key, type, moduleId?, sectionId?, courseItemId?, read?, title? }
const courseSequences = {}; // courseId -> ordered items, for "next element" navigation

// Lesemodus (#1079): spaltebredden leseren valgte sist. «wide» til noe annet er valgt: løpende tekst
// holdes på rundt 72 tegn uansett, mens kort, tabeller og figurer får hele arket.
const READER_WIDTH_KEY = "participant.readerWidth";
function readReaderWidth() {
  try {
    return safeLocalStorage()?.getItem(READER_WIDTH_KEY) === "narrow" ? "narrow" : "wide";
  } catch {
    return "wide";
  }
}

function courseItemKey(entry) {
  return entry.courseItemId || (entry.type === "SECTION" ? `s:${entry.sectionId}` : `m:${entry.moduleId}`);
}

// #992: «neste» er neste TILGJENGELIGE element, ikke neste rad. Returnerte denne en utilgjengelig
// seksjon, fikk deltakeren en knapp som bare kunne føre til 404 — og lå det et lesbart element bak
// den, ble hen aldri tilbudt det.
function nextEntryAfter(courseId, key) {
  const seq = courseSequences[courseId] || [];
  const i = seq.findIndex((e) => courseItemKey(e) === key);
  if (i < 0) return null;
  return seq.slice(i + 1).find(isEntryAvailable) ?? null;
}

function restoreModuleWorkspaceHome() {
  const ws = document.getElementById("moduleWorkspace");
  const home = document.getElementById("moduleWorkspaceHome");
  if (ws && home && ws.parentElement !== home) home.appendChild(ws);
}

function restoreModuleWorkspaceHomeIfInside(containerEl) {
  const ws = document.getElementById("moduleWorkspace");
  if (ws && containerEl && containerEl.contains(ws)) restoreModuleWorkspaceHome();
}

function mountModuleWorkspaceInto(panelBodyEl) {
  const ws = document.getElementById("moduleWorkspace");
  if (ws && panelBodyEl && ws.parentElement !== panelBodyEl) panelBodyEl.appendChild(ws);
}

function focusInlinePanel(panel) {
  // Lesemodus på smal skjerm (2.85.1): tittelen i hodet er skjult, og tittelen på arket er den som
  // vises. Fokus går til den som vises — ellers havnet det på <body> (QA-porten målte 600 px og ned).
  const candidates = [panel?.querySelector(".course-inline-panel-title"), panel?.querySelector(".course-reading-title")].filter(Boolean);
  const heading = candidates.find((el) => getComputedStyle(el).display !== "none") || candidates[0];
  if (!heading) return;
  heading.setAttribute("tabindex", "-1");
  try { heading.focus({ preventScroll: true }); } catch { heading.focus(); }
}

function scrollItemIntoView(itemWrap) {
  // Produkteier 2026-08-28: «Når jeg trykker på Les, så åpner ikke seksjonen med starten i toppen
  // av skjermen.»
  //
  // ⚠️ Sto som `block: "nearest"`, som ruller MINST MULIG. Var raden allerede så vidt synlig,
  // flyttet den seg ikke i det hele tatt — og når panelet så utvidet seg til full seksjonstekst,
  // sto deltakeren midt i eller nederst i teksten og måtte rulle oppover for å finne begynnelsen.
  //
  // `start` legger radens topp øverst. `.course-item` har `scroll-margin-top` så den ikke klistrer
  // seg helt inntil kanten.
  try { itemWrap.scrollIntoView({ behavior: "smooth", block: "start" }); } catch { /* ignore */ }
}

function collapseInlineOpen() {
  if (!inlineOpen) return;
  const prev = inlineOpen;
  inlineOpen = null; // clear first so any refresh triggered below doesn't re-open
  // Move the workspace out of the panel BEFORE we clear the panel markup, so it isn't destroyed.
  if (prev.type === "MODULE") restoreModuleWorkspaceHome();
  const container = document.getElementById(`courseDetail_${prev.courseId}`);
  const itemWrap = container?.querySelector(`.course-item[data-key="${prev.key}"]`);
  if (itemWrap) {
    const panel = itemWrap.querySelector(".course-inline-panel");
    const row = itemWrap.querySelector(".course-module-row");
    if (panel) { panel.innerHTML = ""; setHidden(panel, true); }
    itemWrap.classList.remove("open");
    itemWrap.closest(".course-accordion-item")?.classList.remove("course-reading");
    if (row) { row.setAttribute("aria-expanded", "false"); row.disabled = false; }
  }
}

async function openInlineItemByEntry(courseId, entry) {
  if (!entry) return;
  const container = document.getElementById(`courseDetail_${courseId}`);
  if (!container) return;
  const key = courseItemKey(entry);
  const itemWrap = container.querySelector(`.course-item[data-key="${key}"]`);
  if (!itemWrap) return;

  // Clicking the already-open item collapses it (toggle).
  if (inlineOpen && inlineOpen.courseId === courseId && inlineOpen.key === key) {
    closeInlineItem();
    return;
  }
  collapseInlineOpen();
  // #1158: deltakeren har gått videre fra en lenke som ikke førte fram.
  setHidden(document.getElementById("courseLinkNotice"), true);

  const panel = itemWrap.querySelector(".course-inline-panel");
  const row = itemWrap.querySelector(".course-module-row");

  if (entry.type === "SECTION") {
    inlineOpen = {
      courseId, key, type: "SECTION",
      // #923: discussionsEnabled bæres ikke lenger videre — seksjonsleseren har ikke noe
      // diskusjonsboard å skru av eller på. entry.read følger med så en re-render (reopenInline-
      // AfterRender) ikke sender et nytt «marker lest» for en seksjon som allerede er registrert.
      sectionId: entry.sectionId, courseItemId: entry.courseItemId,
      read: entry.read, title: entry.title,
    };
    itemWrap.classList.add("open");
    // Lesemodus (#1079): kurset rundt viker mens seksjonen leses. Klassen settes på kurskortet;
    // CSS-en i participant.html skjuler alt i det som ikke er den åpne seksjonen.
    itemWrap.closest(".course-accordion-item")?.classList.add("course-reading");
    setHidden(panel, false);
    row?.setAttribute("aria-expanded", "true");
    // #1158: seksjonen står i adressen fra den åpnes, så tilbake og en oppfriskning virker også mens teksten hentes.
    recordOpenedItem();
    // ⚠️ Rull ETTER at innholdet er rendret. Sto før `await`-en, altså mot et tomt panel — og da
    // regnet nettleseren ut hvor den skulle rulle basert på en høyde som ikke fantes ennå.
    await renderSectionReaderInto(panel, courseId, entry);
    scrollItemIntoView(itemWrap);
    focusInlinePanel(panel);
    return;
  }

  // MODULE: relocate the singleton workspace inline under this row.
  if (row) row.disabled = true;
  inlineOpen = { courseId, key, type: "MODULE", moduleId: entry.moduleId, title: entry.title };
  // #1158: modulen står i adressen fra klikket. Et nyere klikk erstatter den; feiler åpningen, går adressen tilbake til kurset.
  recordOpenedItem();
  try {
    // openCourseModule activates the module AND re-renders the course detail; the re-render's
    // reopenInlineAfterRender mounts the workspace into this row's panel.
    const opened = await openCourseModule(courseId, entry.moduleId, entry.retakeRequired === true);
    if (!opened) {
      // #1140: et nyere klikk tok over mens modullista ble hentet. Det eier `inlineOpen` og visningen nå.
      if (row) row.disabled = false;
      return;
    }
  } catch (error) {
    // QA-porten 2.184.0: tegnes kurset på nytt mens modulen hentes (kurslista svarer etter «Marker lest og gå til testen»),
    // er panelet alt montert i lesemodus. Bare `inlineOpen = null` lot det stå: resten av kurset skjult, og «← Tilbake til
    // kurset» og Escape virket ikke (de lukker bare når `inlineOpen` er satt). Lukk det ordentlig, hvis det fortsatt er vårt.
    if (inlineOpen?.courseId === courseId && inlineOpen.key === key) collapseInlineOpen();
    if (row) row.disabled = false;
    if (sameParticipantItem(readParticipantLocation(window.location.search).item, { type: "MODULE", id: entry.moduleId })) recordClosedItem();
    participantErrorToast(error, "courses.loadError");
    return;
  }
  const fresh = document.getElementById(`courseDetail_${courseId}`)?.querySelector(`.course-item[data-key="${key}"]`);
  if (fresh) {
    scrollItemIntoView(fresh);
    focusInlinePanel(fresh.querySelector(".course-inline-panel"));
  }
}

// Re-apply the open state after renderCourseDetailModules rebuilt the rows.
function reopenInlineAfterRender(courseId, container) {
  if (!inlineOpen || inlineOpen.courseId !== courseId) return;
  const itemWrap = container.querySelector(`.course-item[data-key="${inlineOpen.key}"]`);
  if (!itemWrap) {
    // The item disappeared (e.g. module became unavailable) — release the workspace safely.
    if (inlineOpen.type === "MODULE") restoreModuleWorkspaceHome();
    inlineOpen = null;
    // #1158: adressen skal ikke peke på et element som ikke står der.
    dropItemFromUrl();
    // Lesemodus (#1079): uten et åpent steg ville klassen skjult hele kurset.
    container.closest(".course-accordion-item")?.classList.remove("course-reading");
    return;
  }
  const panel = itemWrap.querySelector(".course-inline-panel");
  const row = itemWrap.querySelector(".course-module-row");
  itemWrap.classList.add("open");
  // Lesemodus (#1079): kurskortet er tegnet på nytt uten klassen (språkbytte, kurslista hentet på
  // nytt etter «gå videre»). QA-porten så seksjonen stå åpen med alle stegene synlige rundt seg.
  // #1162 skive 5: også en modul åpnes i lesemodus, som seksjonen.
  itemWrap.closest(".course-accordion-item")?.classList.add("course-reading");
  setHidden(panel, false);
  row?.setAttribute("aria-expanded", "true");
  if (row) row.disabled = false;
  if (inlineOpen.type === "MODULE") {
    buildModuleInlinePanel(panel, courseId, inlineOpen);
    // QA-porten 2.184.0: som seksjonen under. Etter at kurset er tegnet på nytt (bestått, språkbytte) sto fokus på <body>.
    // Bare når det alt er tapt; står det på noe annet (språkvelgeren), røres det ikke.
    if (!document.activeElement || document.activeElement === document.body) focusInlinePanel(panel);
  } else {
    // Panelet er bygget på nytt, og elementet som hadde fokus (tittelen, satt ved åpning) er borte;
    // da står fokus på <body>. Det skjer hver gang kurslista svarer etter kurset ved «gå videre»
    // (QA-porten, 2.85.1). Fokus går tilbake til leseren — men bare når det alt er tapt: står det
    // på noe annet (språkvelgeren etter et språkbytte), rører vi det ikke. Og først når teksten er
    // satt inn: med fokus på tittelen mens panelet bare viste «Laster …», holdt nettleseren fast på
    // den korte siden, og rulleposisjonen ble kuttet til toppen ved tilbake-navigering (QA-porten,
    // 2.85.2).
    renderSectionReaderInto(panel, courseId, inlineOpen).then(() => {
      if (inlineOpen?.key !== itemWrap.dataset.key) return;
      if (!document.activeElement || document.activeElement === document.body) focusInlinePanel(panel);
    });
  }
}

/** «Steg 2 av 4»: hvor i kurset det åpne elementet står. Tom når elementet ikke står i rekka. Felles for seksjon og modul. */
function stepPositionLabel(courseId, entry) {
  const sequence = courseSequences[courseId] || [];
  const position = sequence.findIndex((item) => courseItemKey(item) === courseItemKey(entry));
  return position >= 0
    ? t("courses.step.position").replace("{n}", String(position + 1)).replace("{total}", String(sequence.length))
    : "";
}

/**
 * #1162 skive 5 (produkteier 21.11.2026, avgjørelse 3): knappen videre fra en modul, som seksjonens hovedknapp. Den står bare
 * når modulen er BESTÅTT; før det er veien ut «← Tilbake til kurset» i hodet. Før sto «Gå til neste element: …» alltid, også
 * før modulen var bestått.
 *
 *   - Et neste element: «Gå videre».
 *   - Siste steg, ingenting annet gjenstår: «Avslutt kurset». Kurset er alt fullført av beståtten (tjeneren utsteder kursbeviset
 *     da), så knappen sender ingenting: den lukker modulen og henter kurslista, som viser kurset som fullført og feirer.
 *   - Siste steg, noe gjenstår: hva, og en knapp dit, som i seksjonen.
 *
 * Panelet bygges på nytt når kurset tegnes på nytt (`reopenInlineAfterRender`). Et avgjort bestått henter kurslista og dermed
 * kurset (renderResult), så knappen kommer når modulen blir bestått mens den står åpen.
 */
function buildModuleAdvance(courseId, entry) {
  if (!entry || !isEntryDone(entry)) return null;
  const nav = document.createElement("div");
  nav.className = "course-inline-actions";
  const next = nextEntryAfter(courseId, courseItemKey(entry));
  if (next) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-primary";
    btn.dataset.role = "next";
    btn.textContent = t("courses.section.next");
    btn.addEventListener("click", () => openCourseItemEntry(courseId, next));
    nav.appendChild(btn);
    return nav;
  }
  const outstanding = outstandingBeforeFinish(courseId, entry);
  if (outstanding.length === 0) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-primary";
    btn.dataset.role = "finishCourse";
    btn.textContent = t("courses.section.finishCourse");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      closeInlineItem();
      try {
        await loadParticipantCourses();
      } catch (error) {
        participantErrorToast(error, "courses.loadError");
      }
    });
    nav.appendChild(btn);
    return nav;
  }
  const names = outstanding.map((e) => localizePreviewText(e.title) || "").filter(Boolean);
  const blocked = document.createElement("p");
  blocked.className = "small";
  blocked.style.cssText = "color:var(--color-meta);margin:0";
  blocked.textContent = names.length === outstanding.length
    ? t("courses.section.finishBlockedNamed").replace("{items}", names.join(", "))
    : t("courses.section.finishBlocked").replace("{remaining}", String(outstanding.length));
  nav.appendChild(blocked);
  const goTarget = outstanding.find(isEntryAvailable);
  if (goTarget) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-secondary";
    btn.dataset.role = "goOutstanding";
    btn.textContent = t("courses.section.goToOutstanding").replace("{title}", localizePreviewText(goTarget.title) || "");
    btn.addEventListener("click", () => openCourseItemEntry(courseId, goTarget));
    nav.appendChild(btn);
  }
  return nav;
}

// #1162 skive 5: modulen åpnes som seksjonen — lesemodus (`course-reading` på kurskortet, satt av kallerne), samme hode («Test»,
// «Steg n av N», «← Tilbake til kurset») og én knapp videre nederst. Tittelen står også på arket: på telefon skjuler lesemodus
// tittelen i hodet. Modulens innhold (arbeidsflaten, § 6b i FEATURE_SURFACE_MAP.md) er urørt.
function buildModuleInlinePanel(panel, courseId, ctx) {
  // Elementet slik kurset står NÅ (status og rekkefølge); `ctx` er det som ble åpnet.
  const entry = (courseSequences[courseId] || []).find((item) => courseItemKey(item) === ctx.key) ?? null;
  const title = escapeHtmlP(localizePreviewText(entry?.title ?? ctx.title) || "");
  const positionLabel = entry ? stepPositionLabel(courseId, entry) : "";
  panel.innerHTML = `
    <div class="course-inline-panel-sticky">
      <span class="course-inline-panel-tag">${escapeHtmlP(t("courses.kind.test"))}</span>
      <span class="course-inline-panel-title">${title}</span>
      ${positionLabel ? `<span class="course-reading-position">${escapeHtmlP(positionLabel)}</span>` : ""}
      <button type="button" class="btn-secondary course-inline-panel-close" data-role="close">${escapeHtmlP(t("courses.item.backToCourse"))}</button>
    </div>
    <div class="course-inline-panel-body">
      <h2 class="course-reading-title">${title}</h2>
    </div>`;
  panel.querySelector('[data-role="close"]').addEventListener("click", () => closeInlineItem());
  const body = panel.querySelector(".course-inline-panel-body");
  mountModuleWorkspaceInto(body);
  const advance = buildModuleAdvance(courseId, entry);
  if (advance) body.appendChild(advance);
}

// #491/P1 — render a learning section's server-rendered, sanitised HTML inline in the participant's
// locale (previously a fixed-position modal; #865 made it an in-place disclosure).
async function renderSectionReaderInto(panel, courseId, entry) {
  // #924: én knapp, ikke to. «Marker som lest» og «gå videre» fulgte alltid hverandre, så det andre
  // klikket var ikke et valg — det var arbeid forkledd som et. Knappen leser kursets ELEMENTREKKE
  // (courseSequences, satt av renderCourseDetailModules), ikke en seksjonsliste: er neste element en
  // modul, skal deltakeren dit, ikke forbi vurderingen som var lagt der med vilje. Teksten sier
  // hvilken av delene det er, for en knapp skal si det den gjør.
  const nextEntry = nextEntryAfter(courseId, courseItemKey(entry));
  // #1162 skive 4: en seksjon som alt er lest, sier «Gå videre» / «Gå til testen» og sender ikke lesingen på nytt. `read` fra
  // serveren er lesingen som teller for kursets nåværende hovedversjon (sectionReadCredit), så en seksjon som må leses på nytt
  // etter en ny versjon, er ulest her og får lesingen. «Avslutt kurset» på siste steg sender den fortsatt: det er porten for
  // kursbeviset, og serveren tåler den (idempotent).
  const alreadyRead = entry.read === true;
  const advanceLabel = !nextEntry
    ? ""
    : nextEntry.type === "MODULE"
      ? t(alreadyRead ? "courses.section.goToTest" : "courses.section.markReadAndTest")
      : t(alreadyRead ? "courses.section.next" : "courses.section.markReadAndNext");
  // #929: siste element får «Avslutt kurset» — men BARE når alt annet er ferdig.
  //
  // Det sto ingen knapp her før, og lesningen ble registrert stille av systemet. Produkteier
  // testet flyten 2026-08-20 og meldte den inn som en feil: hen gjorde alt som skulle til, og
  // ingenting sa at kurset var fullført. Kursbeviset ble utstedt — på et kort hen ikke så på.
  //
  // Fullføring skal være noe deltakeren GJØR. Da må den også kunne nektes: står det noe igjen,
  // sier vi hva, i stedet for å vise ingenting og la deltakeren gjette.
  const outstanding = nextEntry ? [] : outstandingBeforeFinish(courseId, entry);
  const canFinish = !nextEntry && outstanding.length === 0;
  let actionsMarkup = "";
  if (nextEntry && alreadyRead) {
    // Ingen lesing å vente på, så knappen er på fra start.
    actionsMarkup = `<button type="button" id="sectionReaderNext" class="btn-primary" data-role="next">${escapeHtmlP(advanceLabel)}</button>`;
  } else if (nextEntry) {
    actionsMarkup = `<button type="button" id="sectionReaderMarkRead" class="btn-primary" data-role="markReadNext" disabled>${escapeHtmlP(advanceLabel)}</button>`;
  } else if (canFinish) {
    actionsMarkup = `<button type="button" id="sectionReaderFinish" class="btn-primary" data-role="finishCourse" disabled>${escapeHtmlP(t("courses.section.finishCourse"))}</button>`;
  } else {
    // Ingen avslutt-knapp, men en forklaring. En blindvei uten begrunnelse er verre enn en knapp som
    // mangler — deltakeren vet ikke om det er dem eller systemet det er noe galt med.
    // Produkteier 2026-10-22: «1 igjen» sa ikke HVA, ga ingen vei dit og ikke at man skal tilbake hit.
    // Nå: navnene, en knapp til det første som gjenstår, og at avslutningen skjer her.
    const names = outstanding.map((e) => localizePreviewText(e.title) || "").filter(Boolean);
    const blockedText = names.length === outstanding.length
      ? t("courses.section.finishBlockedNamed").replace("{items}", names.join(", "))
      : t("courses.section.finishBlocked").replace("{remaining}", String(outstanding.length));
    // Knappen bare til noe som kan åpnes: en avpublisert modul teller (#996), men å klikke seg dit gir
    // bare «ikke tilgjengelig».
    const goTarget = outstanding.find(isEntryAvailable);
    actionsMarkup = `<p class="small" style="color:var(--color-meta);margin:0">${escapeHtmlP(blockedText)}</p>`
      + (goTarget ? `<button type="button" id="sectionReaderGoOutstanding" class="btn-secondary" data-role="goOutstanding">${escapeHtmlP(
        t("courses.section.goToOutstanding").replace("{title}", localizePreviewText(goTarget.title) || ""),
      )}</button>` : "");
  }
  // Lesemodus (#1079): hodet sier hvor i kurset leseren er, og lar den velge spaltebredde. Valget
  // huskes i nettleseren. På telefon er det bare én spalte, og velgeren er skjult (CSS).
  const positionLabel = stepPositionLabel(courseId, entry);
  const readerWidth = readReaderWidth();
  panel.dataset.readerWidth = readerWidth;
  // #1162 skive 5: merket bruker ordet fra lista («Lesestoff»), som modulens «Test».
  panel.innerHTML = `
    <div class="course-inline-panel-sticky">
      <span class="course-inline-panel-tag">${escapeHtmlP(t("courses.kind.reading"))}</span>
      <span class="course-inline-panel-title" id="sectionReaderTitle">${escapeHtmlP(localizePreviewText(entry.title) || "")}</span>
      ${positionLabel ? `<span class="course-reading-position">${escapeHtmlP(positionLabel)}</span>` : ""}
      <span class="course-reading-width" role="group" aria-label="${escapeHtmlP(t("courses.section.widthLabel"))}">
        <button type="button" data-reader-width="narrow" aria-pressed="${readerWidth === "narrow"}">${escapeHtmlP(t("courses.section.widthNarrow"))}</button>
        <button type="button" data-reader-width="wide" aria-pressed="${readerWidth === "wide"}">${escapeHtmlP(t("courses.section.widthWide"))}</button>
      </span>
      <button type="button" class="btn-secondary course-inline-panel-close" data-role="close">${escapeHtmlP(t("courses.item.backToCourse"))}</button>
    </div>
    <div class="course-inline-panel-body">
      <h2 class="course-reading-title">${escapeHtmlP(localizePreviewText(entry.title) || "")}</h2>
      <div id="sectionReaderBody" class="section-reader-body">${escapeHtmlP(t("courses.section.loading"))}</div>
      <div class="course-inline-actions">${actionsMarkup}</div>
    </div>`;

  panel.querySelector('[data-role="close"]').addEventListener("click", () => closeInlineItem());
  for (const button of panel.querySelectorAll("[data-reader-width]")) {
    button.addEventListener("click", () => {
      const width = button.dataset.readerWidth === "narrow" ? "narrow" : "wide";
      panel.dataset.readerWidth = width;
      for (const other of panel.querySelectorAll("[data-reader-width]")) other.setAttribute("aria-pressed", String(other === button));
      try { safeLocalStorage()?.setItem(READER_WIDTH_KEY, width); } catch { /* lagring avslått: valget gjelder til siden lukkes */ }
    });
  }

  // #934 skive 5a-1: lesingen sender versjonen teksten kom fra. Knappene er derfor av til teksten er lastet; en lesing
  // av noe deltakeren ikke har sett, skal ikke kunne registreres.
  let seenSectionVersionId = null;
  const postSectionRead = () => apiFetch(`/api/courses/${encodeURIComponent(courseId)}/sections/${encodeURIComponent(entry.sectionId)}/read`, headers, {
    method: "POST",
    body: JSON.stringify({ sectionVersionId: seenSectionVersionId }),
  });

  // #924: marker lest OG gå videre, i ett. Rekkefølgen er nøye: kursdetaljen hentes på nytt før vi
  // åpner neste element, så radene i DOM er de ferske openCourseItemEntry slår opp i — og
  // nextEntryAfter regnes ut på nytt fra den ferske sekvensen, ikke fra et gammelt øyeblikksbilde.
  const markReadBtn = panel.querySelector("#sectionReaderMarkRead");
  markReadBtn?.addEventListener("click", async () => {
    markReadBtn.disabled = true;
    try {
      await postSectionRead();
      collapseInlineOpen();
      loadParticipantCourses().catch(() => {});
      await loadCourseDetail(courseId);
      const target = nextEntryAfter(courseId, courseItemKey(entry));
      // #1158: neste element tar over seksjonens plass i adressen. Er det ikke noe neste likevel, står deltakeren i kurset.
      if (target) openCourseItemEntry(courseId, target);
      else recordClosedItem();
    } catch (error) {
      markReadBtn.disabled = false;
      participantErrorToast(error, "courses.loadError");
    }
  });

  // #1162 skive 4: lest fra før — bare videre. Neste element erstatter seksjonen i adressen, som «Gå til …» under.
  panel.querySelector("#sectionReaderNext")?.addEventListener("click", () => {
    const target = nextEntryAfter(courseId, courseItemKey(entry));
    if (target) openCourseItemEntry(courseId, target);
  });

  panel.querySelector("#sectionReaderGoOutstanding")?.addEventListener("click", () => {
    const target = outstanding.find(isEntryAvailable);
    if (target) openCourseItemEntry(courseId, target);
  });

  // #929: «Avslutt kurset». Samme serverkall som «marker lest og gå videre» — det er lesningen som
  // er den siste porten — men her er den en bevisst handling, og etterpå står deltakeren igjen med
  // kurslista der kurset har flyttet seg til «Fullført» (#936).
  const finishBtn = panel.querySelector("#sectionReaderFinish");
  finishBtn?.addEventListener("click", async () => {
    finishBtn.disabled = true;
    try {
      await postSectionRead();
      closeInlineItem();
      // Vent på lista: det er DEN som viser at kurset er fullført, og som utløser
      // kursbevis-feiringen. Å ikke vente ga nettopp den stille fullføringen #929 finnes for.
      await loadParticipantCourses();
    } catch (error) {
      finishBtn.disabled = false;
      participantErrorToast(error, "courses.loadError");
    }
  });

  try {
    const body = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/sections/${encodeURIComponent(entry.sectionId)}`, headers);
    const titleEl = panel.querySelector("#sectionReaderTitle");
    const bodyEl = panel.querySelector("#sectionReaderBody");
    if (titleEl && body.title) titleEl.textContent = body.title;
    // Tittelen på arket (telefon og nettbrett) følger det samme svaret som tittelen i hodet.
    const sheetTitleEl = panel.querySelector(".course-reading-title");
    if (sheetTitleEl && body.title) sheetTitleEl.textContent = body.title;
    // body.html is already sanitised server-side with the F3/X1 policy; #814 re-applies the same
    // policy client-side (defense-in-depth) before this innerHTML sink.
    if (bodyEl) {
      bodyEl.innerHTML = sanitizeSectionHtml(body.html);
      // Teksten står. Knappene venter ikke på bildene: et bilde som henger, skal ikke stenge deltakeren inne.
      seenSectionVersionId = body.sectionVersionId ?? null;
      if (markReadBtn) markReadBtn.disabled = false;
      if (finishBtn) finishBtn.disabled = false;
      // Private asset images can't carry auth headers as a plain <img>; hydrate them.
      await hydrateContentAssetImages(bodyEl, headers);
    }
  } catch (error) {
    const bodyEl = panel.querySelector("#sectionReaderBody");
    if (bodyEl) bodyEl.textContent = describeApiError(error, t).headline;
  }

  // #923: seksjonsleseren har IKKE lenger et eget diskusjonsboard. Tre nivåer med diskusjon delte
  // en samtale som uansett er liten, i tre halvdøde tråder. Diskusjon finnes nå bare på kursnivå
  // (renderCourseDetailModules). Ingenting er slettet: API-et tar fortsatt imot courseItemId, og
  // eksisterende tråder på modul-/seksjonsnivå ligger urørt i databasen — bare inngangen er borte.
}

// #924-følge: siste element i kurset har ingen knapp, men lesningen må likevel registreres —
// kursbeviset krever at ALLE seksjoner er lest (#476/#580), så uten dette ville et kurs som slutter
// med lesestoff aldri kunne fullføres. Endepunktet er idempotent. Ingen re-render her: å bygge om
// raden mens deltakeren leser ville kastet dem ut av teksten. Fersk progresjon vises når de går
// tilbake til kurslista (unfocusCourse henter lista på nytt).
// #929: hva gjenstår i kurset UTENOM elementet deltakeren står i?
//
// Regnes mot hele elementrekka, ikke mot posisjon: moduler kan bestås i vilkårlig rekkefølge, og en
// deltaker kan ha hoppet fram til lesestoffet. «Alt annet er ferdig» må derfor bety alt annet — ikke
// «alt før dette».
//
// ⚠️ Erstattet `markFinalSectionReadSilently`, som registrerte lesningen i det stille når siste
// element ble ÅPNET. Den var en nødløsning for at kursbeviset ellers ble uoppnåelig uten knapp, og
// den hadde to problemer: den registrerte lesning på et rent klikk, og den gjorde fullføring til
// noe som skjedde med deltakeren i stedet for noe hen gjorde.
//
// ⚠️ #992: «alt annet» betyr alt annet TILGJENGELIG. Telte vi arkiverte moduler og tilbakeholdte
// seksjoner med, ville vi nekte å avslutte et kurs serveren står klar til å utstede bevis for — og
// deltakeren fikk «1 gjenstår» uten noe hen kunne gjøre med det.
function outstandingBeforeFinish(courseId, current) {
  const seq = courseSequences[courseId] || [];
  const currentKey = courseItemKey(current);
  return seq.filter((e) => courseItemKey(e) !== currentKey && isEntryOutstanding(e));
}

// Escape collapses whatever inline item is open (parity with the old modal's Escape-to-close).
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && inlineOpen) closeInlineItem();
});
