import { renderWorkspaceNavigationWithProfile } from "/static/workspace-nav.js";
import { applyIdentityDefaults as delApplyIdentityDefaults } from "/static/identity-defaults.js";
import { lagLokalisertRessurs } from "/static/localized-resource.js";
import { resolveInitialLocale } from "/static/i18n-locale.js";
import { createNumberFormatter, createDateTimeFormatter } from "/static/format-display.js";
const formatDateTime = createDateTimeFormatter(() => currentLocale);
const formatNumber = createNumberFormatter(() => currentLocale);
import { localeLabels, supportedLocales, translations } from "/static/i18n/review-translations.js";
import { apiFetch, buildConsoleHeaders, getConsoleConfig, applyNavReviewBadge } from "/static/api-client.js";
import { initConsentGuard } from "/static/consent-guard.js";
import { hideLoading, showEmpty, showLoading } from "/static/loading.js";
import { setHidden } from "/static/dom-visibility.js";
import { localizeDecisionReason } from "/static/decision-reason.js";
import { showToast } from "/static/toast.js";
import { apiErrorCode, describeApiError } from "/static/api-error.js";
import { OUTCOME_FAILED, OUTCOME_PASSED, rawPassFailState } from "/static/outcome.js";
import { decisionForCase, decisionHistoryActorKey, decisionHistoryOutcome } from "/static/decision-history.js";
import {
  findMatchingPreset,
  resolveRoleSwitchState,
  resolveWorkspaceNavigationItems,
  sanitizeAppealStatuses,
} from "/static/participant-console-state.js";

// ── DOM refs (shared) ──────────────────────────────────────────────────────────

const output = document.getElementById("output");
const outputStatus = document.getElementById("outputStatus");
const debugOutputSection = document.getElementById("debugOutputSection");
const appVersionLabel = document.getElementById("appVersion");
const localeSelect = document.getElementById("localeSelect");
const rolesInput = document.getElementById("roles");
const workspaceNav = document.getElementById("workspaceNav");
const reviewWorkspaceTabs = document.getElementById("reviewWorkspaceTabs");
const reviewTabManualButton = document.getElementById("reviewTabManual");
const reviewTabAppealButton = document.getElementById("reviewTabAppeal");
const reviewTabManualCount = document.getElementById("reviewTabManualCount");
const reviewTabAppealCount = document.getElementById("reviewTabAppealCount");
const manualReviewTabPanel = document.getElementById("manualReviewTabPanel");
const appealTabPanel = document.getElementById("appealTabPanel");
const mockRolePresetContainer = document.getElementById("mockRolePresetContainer");
const mockRolePresetSelect = document.getElementById("mockRolePreset");
const mockRolePresetHint = document.getElementById("mockRolePresetHint");
const loadMeButton = document.getElementById("loadMe");

// ── DOM refs (manual review) ───────────────────────────────────────────────────

const manualReviewSection = document.getElementById("manualReviewSection");
const manualReviewDetailsSection = document.getElementById("manualReviewDetailsSection");
const mrStatusFilter = document.getElementById("manualReviewStatusFilter");
const mrQueueSearchInput = document.getElementById("mrQueueSearch");
const mrQueueLimitInput = document.getElementById("mrQueueLimit");
const mrQueueCountLabel = document.getElementById("mrQueueCount");
const manualReviewQueueBody = document.getElementById("manualReviewQueueBody");
const selectedReviewIdInput = document.getElementById("selectedReviewId");
const manualReviewDetails = document.getElementById("manualReviewDetails");
const claimReviewButton = document.getElementById("claimReview");
const overrideReviewButton = document.getElementById("overrideReview");
const reviewDecisionReasonInput = document.getElementById("reviewDecisionReason");
const reviewPassFailTotalInput = document.getElementById("reviewPassFailTotal");
const reviewActionSequenceHint = document.getElementById("reviewActionSequenceHint");
const overrideValidationMessage = document.getElementById("overrideValidationMessage");
// v1.2.19 (#349): strukturerte content-slots i case-detail-panelet.
const reviewCaseHeaderChips = document.getElementById("reviewCaseHeaderChips");
const reviewSubmissionView = document.getElementById("reviewSubmissionView");
const reviewDecisionHistory = document.getElementById("reviewDecisionHistory");

// ── DOM refs (appeal) ──────────────────────────────────────────────────────────

const appealSection = document.getElementById("appealSection");
const appealDetailsSection = document.getElementById("appealDetailsSection");
const appealStatusFilter = document.getElementById("appealHandlerStatusFilter");
const appealQueueSearchInput = document.getElementById("appealQueueSearch");
const appealQueueLimitInput = document.getElementById("appealQueueLimit");
const appealQueueCountLabel = document.getElementById("appealQueueCount");
const appealQueueBody = document.getElementById("appealQueueBody");
const handlerSelectedAppealIdInput = document.getElementById("handlerSelectedAppealId");
const appealHandlerDetails = document.getElementById("appealHandlerDetails");
const claimAppealButton = document.getElementById("claimAppeal");
const resolveAppealButton = document.getElementById("resolveAppeal");
const handlerDecisionReasonInput = document.getElementById("handlerDecisionReason");
const handlerPassFailTotalInput = document.getElementById("handlerPassFailTotal");
const resolveValidationMessage = document.getElementById("resolveValidationMessage");
// v1.2.19 (#349): strukturerte content-slots i appeal-detail-panelet.
const appealCaseHeaderChips = document.getElementById("appealCaseHeaderChips");
const appealSubmissionView = document.getElementById("appealSubmissionView");
const appealDecisionHistory = document.getElementById("appealDecisionHistory");

// ── State ──────────────────────────────────────────────────────────────────────

const rawDebugEnabled = new URLSearchParams(window.location.search).get("debug") === "1";
const defaultOverridePassFailValue = "true";
const defaultResolutionPassFailValue = "true";
const reviewStatusOptions = ["OPEN", "IN_REVIEW", "RESOLVED"];
const actionableQueueStatuses = new Set(["OPEN", "IN_REVIEW"]);

let currentLocale = resolveInitialLocale(supportedLocales);
let activeReviewTab = "manualReview";

// MR state
let latestReviewQueue = [];
// #1220: detaljene gjelder ALLTID den valgte saken, eller de er `null` (ikke hentet ennå). `setSelectedReview` tømmer dem når valget
// byttes, og nummeret gjør at et sent svar for en tidligere sak forkastes. Uten det sto den forrige deltakerens besvarelse på
// skjermen mens avgjørelsen gikk til den nye. Det samme gjelder ankene under.
let selectedReviewId = "";
let selectedReviewDetails = null;
let reviewDetailsRequest = 0;

// Appeal state
let latestAppealQueue = [];
let selectedAppealId = "";
let selectedAppealDetails = null;
let appealDetailsRequest = 0;

let participantRuntimeConfig = {
  authMode: "mock",
  debugMode: rawDebugEnabled,
  mockRoleSwitchEnabled: true,
  mockRolePresets: [],
  navigation: { items: [] },
  manualReviewWorkspace: {
    availableStatuses: ["OPEN", "IN_REVIEW", "RESOLVED"],
    defaultStatuses: ["OPEN", "IN_REVIEW"],
    queuePageSize: 50,
  },
  appealWorkspace: {
    availableStatuses: ["OPEN", "IN_REVIEW", "RESOLVED"],
    defaultStatuses: ["OPEN", "IN_REVIEW"],
    queuePageSize: 50,
  },
  identityDefaults: {
    reviewWorkspace: {
      userId: "reviewer-user-1",
      email: "reviewer1@company.com",
      name: "Platform Reviewer",
      department: "Quality",
      roles: ["REVIEWER", "APPEAL_HANDLER"],
    },
  },
};
let roleSwitchState = resolveRoleSwitchState(participantRuntimeConfig);

// ── Locale ─────────────────────────────────────────────────────────────────────


function t(key) {
  return translations[currentLocale]?.[key] ?? translations["en-GB"]?.[key] ?? key;
}

function setLocale(locale) {
  currentLocale = supportedLocales.includes(locale) ? locale : "en-GB";
  localStorage.setItem("participant.locale", currentLocale);
  document.documentElement.lang = currentLocale;
  applyTranslations();

  // ⚠️ #1027: serveren baker nå inn språket når køen HENTES, ikke når den rendres. Uten en ny
  // henting ville titlene blitt stående på språket de ble hentet i — engelsk side, norske titler.
  //
  // Det var en regresjon endringen selv innførte: klientparseren kjørte per rendering, så byttet
  // slo inn umiddelbart. Å flytte ansvaret til serveren er riktig, men flyttingen tar med seg en
  // forutsetning ingen hadde skrevet ned.
  //
  // ⚠️ Første forsøk sjekket om kø-elementene FANTES i DOM-en. Begge finnes alltid, uansett rolle,
  // så en bruker med bare REVIEWER-rollen hentet klagekøen ved hvert språkbytte og fikk 403 og en
  // rød feiltoast. `refreshVisibleReviewQueues` spør om ROLLER, som er det spørsmålet som gjelder.
  //
  // ⚠️ Hentingen ligger IKKE her lenger. `setLocale` kalles også ved oppstart, før config, roller
  // og MSAL er lastet. Da gikk kallene ut med HTML-ens reserveroller og uten token — 403 i mock,
  // 401 med ekte pålogging, og en rød feilmelding ved HVER lasting av siden, for alle.
  //
  // `setLocale` setter språk. Den som BYTTER språk, henter. To ansvar, to steder.
}

function applyTranslations() {
  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    // #1096: bare nøkler denne bunten kjenner. `area.*` (menyen under Deltakere) eies av
    // content-area-nav-i18n.js; en manglende nøkkel ga før selve nøkkelen som tekst.
    const text = key ? t(key) : key;
    if (key && text !== key) el.textContent = text;
  }
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) {
    const key = el.getAttribute("data-i18n-placeholder");
    const text = key ? t(key) : key;
    if (key && text !== key) el.placeholder = text;
  }

  applyOutputVisibility();

  if (!output.dataset.hasContent) output.textContent = t("defaults.ready");
  if (!outputStatus.dataset.hasContent) outputStatus.textContent = t("defaults.ready");

  populateMrStatusFilters();
  populateAppealStatusFilters();
  renderRolePresetControl();
  renderWorkspaceNavigation();
  renderReviewWorkspaceTabs();
  updateReviewTabCounts();
  renderReviewQueue();
  renderManualReviewDetails(selectedReviewDetails);
  renderReviewActionState();
  renderAppealQueue();
  renderAppealHandlerDetails(selectedAppealDetails);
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

// ── Output / debug ──────────────────────────────────────────────────────────────

function applyOutputVisibility() {
  if (debugOutputSection) debugOutputSection.hidden = !rawDebugEnabled;
  if (output) output.hidden = !rawDebugEnabled;
}

function logDebug(data) {
  output.dataset.hasContent = "true";
  outputStatus.dataset.hasContent = "true";
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  // #985: sto `data?.message ?? "Request completed."` — serverens engelske svartekst rett i
  // statuslinja, på en side som kjøres på tre språk. Statuslinja er nå alltid vår egen tekst;
  // hele svaret ligger fortsatt i debug-feltet under når rå-debug er på.
  outputStatus.textContent = typeof data === "string" ? data : t("review.status.requestCompleted");
  if (rawDebugEnabled) output.textContent = text;
}

// ── Shared utilities ────────────────────────────────────────────────────────────

function headers() {
  const roles = rolesInput.value.split(",").map((v) => v.trim()).filter(Boolean).join(",");
  return buildConsoleHeaders({
    userId: document.getElementById("userId").value,
    email: document.getElementById("email").value,
    name: document.getElementById("name").value,
    department: document.getElementById("department").value,
    roles,
    locale: currentLocale,
  });
}

async function runWithBusyButton(button, action) {
  if (!button || button.dataset.busy === "true") return;
  const wasDisabled = button.disabled;
  button.dataset.busy = "true";
  button.disabled = true;
  button.classList.add("button-busy");
  button.setAttribute("aria-busy", "true");
  try {
    await action();
  } finally {
    button.dataset.busy = "";
    button.classList.remove("button-busy");
    button.removeAttribute("aria-busy");
    button.disabled = wasDisabled;
  }
}



/**
 * #1018: avgjørelsens begrunnelse, på sensorens språk.
 *
 * ⚠️ Sto tidligere rått på engelsk fire steder i denne fila, i et ellers norsk grensesnitt. #950 ga
 * serveren en KODE å sende; her brukes den med SENSORENS formuleringer — teksten handler om en
 * annen person, så deltakerens «du fikk 100 %» ville vært direkte feil.
 *
 * ⚠️ Fritekst skrevet av et menneske har ingen kode, og vises da ordrett. Det er hele poenget: en
 * sensors eller klagebehandlers egne ord skal ikke byttes ut med en standardsetning.
 */
function assessorDecisionReason(decision) {
  if (!decision) return "-";
  return localizeDecisionReason(
    {
      decisionReason: decision.decisionReason,
      decisionReasonCode: decision.decisionReasonCode,
      decisionReasonParams: decision.decisionReasonParams,
    },
    { translate: t, formatNumber, keyPrefix: "assessor.decisionReasonCode." },
  );
}

/**
 * Utløseren for manuell vurdering er en TEKSTKOPI av avgjørelsens begrunnelse, tatt før kodene
 * fantes (`decisionService.ts:405`). Finnes avgjørelsen, formuleres den derfor derfra; ellers
 * vises kopien som den er.
 *
 * ⚠️ Kopien er selve problemet, og den bør fjernes — ført i #1018. Å lese fra kilden her er en
 * visningsfiks, ikke en opprydding i datamodellen.
 */
function assessorTriggerReason(review, decision) {
  const fromDecision = decision?.decisionReasonCode ? assessorDecisionReason(decision) : null;
  return fromDecision ?? normalizeMultilineText(review?.triggerReason);
}

function normalizeMultilineText(value) {
  if (typeof value !== "string") return "-";
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "-";
}

function parseLlmStructuredResponse(rawJson) {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) return null;
  try { return JSON.parse(rawJson); } catch { return null; }
}

// #985: begge disse returnerte serverens egen tekst — `payload.message` (som er engelsk) og en
// sammenslåing av Zods `issue.message`-strenger. En vurderer med nynorsk grensesnitt som overstyrte
// en score utenfor 0-100 fikk altså en engelsk Zod-setning i toasten.
//
// De går nå gjennom den delte kodetabellen (api-error.js), som review-bunten arver via
// manual-review → participant. Funksjonene beholdes som navn fordi tolv kallsteder bruker dem, men
// de er nå tynne innpakninger — ikke en fjerde oversetter.
function toActionableErrorMessage(error) {
  return describeApiError(error, t).headline;
}

// Returnerer null når feilen ikke er en valideringsfeil, slik at kallstedet kan velge en annen
// melding. Detaljene (Zod-utdataet) er diagnostikk for en vurderer og hører hjemme i feltet under,
// ikke i overskriften.
function toValidationErrorMessage(error) {
  const described = describeApiError(error, t);
  if (described.code !== "validation_error") return null;
  return described.detail ? `${described.headline}\n${described.detail}` : described.headline;
}

function getCheckedPillValues(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked')).map((input) => input.value);
}

function enablePillArrowNavigation(container) {
  if (!container) return;
  container.addEventListener("keydown", (event) => {
    const isPrevious = event.key === "ArrowLeft" || event.key === "ArrowUp";
    const isNext = event.key === "ArrowRight" || event.key === "ArrowDown";
    if (!isPrevious && !isNext) return;
    const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]'));
    if (checkboxes.length === 0) return;
    const currentIndex = checkboxes.indexOf(document.activeElement);
    if (currentIndex === -1) return;
    event.preventDefault();
    const direction = isPrevious ? -1 : 1;
    const nextIndex = (currentIndex + direction + checkboxes.length) % checkboxes.length;
    checkboxes[nextIndex].focus();
  });
}

// ── Role-based section visibility ──────────────────────────────────────────────

function getUserRoles() {
  return rolesInput.value.split(",").map((v) => v.trim()).filter(Boolean);
}

function canReview(roles = getUserRoles()) {
  return roles.some((r) => r === "REVIEWER" || r === "ADMINISTRATOR");
}

function canHandleAppeals(roles = getUserRoles()) {
  return roles.some((r) => r === "APPEAL_HANDLER" || r === "ADMINISTRATOR");
}

function applyRoleBasedVisibility() {
  const roles = getUserRoles();
  const showMr = canReview(roles);
  const showAppeal = canHandleAppeals(roles);
  manualReviewSection.hidden = !showMr;
  manualReviewDetailsSection.hidden = !showMr;
  appealSection.hidden = !showAppeal;
  appealDetailsSection.hidden = !showAppeal;
  renderReviewWorkspaceTabs();
}

async function refreshVisibleReviewQueues() {
  const roles = getUserRoles();
  const promises = [];

  if (canReview(roles)) {
    promises.push(loadReviewQueue());
  } else {
    latestReviewQueue = [];
    setSelectedReview("", true);
    selectedReviewDetails = null;
    renderManualReviewDetails(null);
    renderReviewQueue();
  }

  if (canHandleAppeals(roles)) {
    promises.push(loadAppealQueue());
  } else {
    latestAppealQueue = [];
    setSelectedAppeal("", true);
    selectedAppealDetails = null;
    renderAppealHandlerDetails(null);
    renderAppealQueue();
  }

  if (promises.length > 0) {
    await Promise.all(promises);
  }
}

// ── Navigation ─────────────────────────────────────────────────────────────────

function renderRolePresetControl() {
  mockRolePresetSelect.innerHTML = "";
  const manual = document.createElement("option");
  manual.value = "";
  manual.textContent = t("identity.rolePresetManual");
  mockRolePresetSelect.appendChild(manual);

  for (const role of roleSwitchState.presets) {
    const option = document.createElement("option");
    option.value = role;
    option.textContent = role;
    mockRolePresetSelect.appendChild(option);
  }

  const matchingPreset = findMatchingPreset(rolesInput.value, roleSwitchState.presets);
  mockRolePresetSelect.value = matchingPreset;

  const disabled = !roleSwitchState.enabled;
  mockRolePresetSelect.disabled = disabled;
  if (mockRolePresetHint) {
    mockRolePresetHint.textContent = disabled
      ? t("identity.rolePresetDisabledEntra")
      : t("identity.rolePresetHint");
  }
  if (mockRolePresetContainer) {
    mockRolePresetContainer.hidden = roleSwitchState.presets.length === 0;
  }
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

function countActionableItems(items, statusKey) {
  if (!Array.isArray(items)) {
    return 0;
  }

  return items.filter((item) => actionableQueueStatuses.has(String(item?.[statusKey] ?? "").toUpperCase())).length;
}

function renderTabBadge(element, count) {
  if (!element) {
    return;
  }

  // #975: `.workspace-section-tab-badge` setter `display:inline-flex` i <style>-blokka i
  // review.html, altså SENERE i cascaden enn både `.hidden` og UA-arkets `[hidden]`. `element.hidden
  // = true` skjulte derfor ingenting, og fanene sto med en «0»-plakett hele tiden.
  setHidden(element, count <= 0);
  element.textContent = String(count);
}

function getVisibleReviewTabs(roles = getUserRoles()) {
  const visibleTabs = [];
  if (canReview(roles)) {
    visibleTabs.push("manualReview");
  }
  if (canHandleAppeals(roles)) {
    visibleTabs.push("appeal");
  }
  return visibleTabs;
}

function setActiveReviewTab(tabId) {
  const visibleTabs = getVisibleReviewTabs();
  if (visibleTabs.length === 0) {
    activeReviewTab = "manualReview";
    return;
  }

  activeReviewTab = visibleTabs.includes(tabId) ? tabId : visibleTabs[0];
  renderReviewWorkspaceTabs();
}

function renderReviewWorkspaceTabs() {
  if (!reviewWorkspaceTabs || !reviewTabManualButton || !reviewTabAppealButton || !manualReviewTabPanel || !appealTabPanel) {
    return;
  }

  // #975: hele fanestripa styres med setHidden. `.workspace-section-tabs{display:flex}` og
  // `.workspace-section-tab{display:inline-flex}` står i <style>-blokka i review.html og vant over
  // `hidden`-attributtet — en saksbehandler med bare ÉN rolle fikk likevel se hele fanerada, og
  // fanen for rollen hun ikke har sto klikkbar ved siden av.
  const visibleTabs = getVisibleReviewTabs();
  if (visibleTabs.length === 0) {
    setHidden(reviewWorkspaceTabs, true);
    setHidden(manualReviewTabPanel, true);
    setHidden(appealTabPanel, true);
    return;
  }

  if (!visibleTabs.includes(activeReviewTab)) {
    activeReviewTab = visibleTabs[0];
  }

  const showTabs = visibleTabs.length > 1;
  setHidden(reviewWorkspaceTabs, !showTabs);

  const manualActive = activeReviewTab === "manualReview" && visibleTabs.includes("manualReview");
  const appealActive = activeReviewTab === "appeal" && visibleTabs.includes("appeal");

  setHidden(reviewTabManualButton, !visibleTabs.includes("manualReview"));
  reviewTabManualButton.classList.toggle("active", manualActive);
  reviewTabManualButton.setAttribute("aria-selected", manualActive ? "true" : "false");
  reviewTabManualButton.tabIndex = manualActive ? 0 : -1;

  setHidden(reviewTabAppealButton, !visibleTabs.includes("appeal"));
  reviewTabAppealButton.classList.toggle("active", appealActive);
  reviewTabAppealButton.setAttribute("aria-selected", appealActive ? "true" : "false");
  reviewTabAppealButton.tabIndex = appealActive ? 0 : -1;

  setHidden(manualReviewTabPanel, !manualActive);
  setHidden(appealTabPanel, !appealActive);
}

function updateReviewTabCounts() {
  const reviewCount = countActionableItems(latestReviewQueue, "reviewStatus");
  const appealCount = countActionableItems(latestAppealQueue, "appealStatus");
  renderTabBadge(reviewTabManualCount, reviewCount);
  renderTabBadge(reviewTabAppealCount, appealCount);
  applyNavReviewBadge(workspaceNav, { reviews: reviewCount, appeals: appealCount });
}

// ── Manual Review: workspace settings ─────────────────────────────────────────

function getMrWorkspaceSettings() {
  const configured = participantRuntimeConfig?.manualReviewWorkspace ?? {};
  const availableStatuses = Array.isArray(configured.availableStatuses)
    ? configured.availableStatuses.filter((s) => reviewStatusOptions.includes(s))
    : ["OPEN", "IN_REVIEW", "RESOLVED"];
  const defaultStatuses = Array.isArray(configured.defaultStatuses)
    ? configured.defaultStatuses.filter((s) => availableStatuses.includes(s))
    : ["OPEN", "IN_REVIEW"];
  const queuePageSize = Math.max(1, Math.min(200, Number(configured.queuePageSize) || 50));
  return {
    availableStatuses: availableStatuses.length > 0 ? availableStatuses : ["OPEN", "IN_REVIEW", "RESOLVED"],
    defaultStatuses: defaultStatuses.length > 0 ? defaultStatuses : ["OPEN", "IN_REVIEW"],
    queuePageSize,
  };
}

// #1218: en sak lukket fordi anken ble avgjort, har samme status i databasen som en erstattet av et nytt forsøk. Merket i
// `overrideReason` (`CLOSED_BY_APPEAL_PREFIX` på tjeneren) skiller dem, så teksten ikke sier «ny innlevering» når det var anken.
function localizeReviewStatus(value, review = null) {
  const normalized = typeof value === "string" ? value.toUpperCase() : "";
  const closedByAppeal = normalized === "SUPERSEDED" && String(review?.overrideReason ?? "").startsWith("superseded_by_appeal:");
  return t(`manualReview.statusValue.${closedByAppeal ? "CLOSED_BY_APPEAL" : normalized || "UNKNOWN"}`);
}

/**
 * Saken er lukket av noen andre mens den sto åpen her: det finnes ikke noe å lagre på nytt. Køen hentes, så saken går ut av den, og
 * meldingen vises for seg selv (skjemaet kan alt gjelde neste sak). `false`: en annen feil, som vises i skjemaet.
 */
async function handleClosedReview(error) {
  if (!["review_closed_by_appeal", "review_already_resolved"].includes(apiErrorCode(error))) return false;
  await loadReviewQueue();
  showToast(toActionableErrorMessage(error), "error");
  return true;
}

// #475: localize the participant's AI-use declaration code to a human label (falls back to the code).
function localizeAiDeclaration(value) {
  if (typeof value !== "string" || !value) return "-";
  const label = t(`manualReview.details.aiDeclarationValue.${value}`);
  return label === `manualReview.details.aiDeclarationValue.${value}` ? value : label;
}

function populateMrStatusFilters() {
  if (!mrStatusFilter) return;
  const settings = getMrWorkspaceSettings();
  const selectedBefore = new Set(getCheckedPillValues(mrStatusFilter));
  mrStatusFilter.innerHTML = "";
  mrQueueLimitInput.value = String(settings.queuePageSize);

  for (const status of settings.availableStatuses) {
    const label = document.createElement("label");
    label.className = "pill-option";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = status;
    input.checked = selectedBefore.size > 0 ? selectedBefore.has(status) : settings.defaultStatuses.includes(status);
    input.setAttribute("aria-label", localizeReviewStatus(status));
    const span = document.createElement("span");
    span.textContent = localizeReviewStatus(status);
    label.appendChild(input);
    label.appendChild(span);
    mrStatusFilter.appendChild(label);
  }
}

function getSelectedReviewStatuses() {
  const selected = getCheckedPillValues(mrStatusFilter);
  return selected.length > 0 ? selected : getMrWorkspaceSettings().defaultStatuses;
}

function filterReviewsBySearch(reviews) {
  const needle = mrQueueSearchInput.value.trim().toLowerCase();
  if (!needle) return reviews;
  return reviews.filter((review) => {
    const haystack = [
      review.id, review.reviewStatus,
      review.reviewer?.name, review.reviewer?.email,
      review.submission?.user?.name, review.submission?.user?.email,
      review.submission?.module?.title, review.submission?.module?.id,
      // #1027: se klagekøen. #1022 lokaliserte tittelen her og gjorde søket smalere uten at det
      // ble lagt merke til.
      ...(review.submission?.module?.titleSearch ?? []),
    ].filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(needle);
  });
}

// ── Manual Review: queue rendering ────────────────────────────────────────────

function renderReviewQueue() {
  manualReviewQueueBody.innerHTML = "";
  updateReviewTabCounts();
  if (!Array.isArray(latestReviewQueue) || latestReviewQueue.length === 0) {
    mrQueueCountLabel.textContent = "0";
    manualReviewDetailsSection.hidden = true;
    setSelectedReview("", true);
    selectedReviewDetails = null;
    renderManualReviewDetails(null);
    showEmpty(manualReviewQueueBody, t("manualReview.noQueue"), { columns: 8 });
    return;
  }

  manualReviewDetailsSection.hidden = false;
  const filtered = filterReviewsBySearch(latestReviewQueue);
  mrQueueCountLabel.textContent = `${filtered.length} / ${latestReviewQueue.length}`;

  if (filtered.length === 0) {
    setSelectedReview("", true);
    selectedReviewDetails = null;
    renderManualReviewDetails(null);
    showEmpty(manualReviewQueueBody, t("manualReview.noRows"), { columns: 8 });
    return;
  }

  if (!selectedReviewId || !filtered.some((r) => r.id === selectedReviewId)) {
    setSelectedReview(filtered[0].id, true);
  }
  selectedReviewIdInput.value = selectedReviewId;

  for (const review of filtered) {
    const row = document.createElement("tr");
    row.className = review.id === selectedReviewId ? "selected" : "";
    row.style.cursor = "pointer";
    row.addEventListener("click", async () => {
      setSelectedReview(review.id, true);
      renderReviewQueue();
      await loadReviewDetails(review.id);
    });

    const labels = [
      t("manualReview.table.reviewId"), t("manualReview.table.status"),
      t("manualReview.table.participant"), t("manualReview.table.module"),
      t("manualReview.table.submittedAt"), t("manualReview.table.createdAt"),
      t("manualReview.table.reviewer"), t("manualReview.table.reviewedAt"),
    ];
    const values = [
      review.id,
      localizeReviewStatus(review.reviewStatus),
      `${review.submission?.user?.name ?? "-"}\n${review.submission?.user?.email ?? "-"}`,
      `${review.submission?.module?.title ?? "-"}\n${review.submission?.module?.id ?? "-"}`,
      formatDateTime(review.submission?.submittedAt),
      formatDateTime(review.createdAt),
      `${review.reviewer?.name ?? "-"}\n${review.reviewer?.email ?? "-"}`,
      formatDateTime(review.reviewedAt),
    ];
    for (let i = 0; i < values.length; i++) {
      const cell = document.createElement("td");
      cell.dataset.label = labels[i];
      cell.textContent = String(values[i]);
      row.appendChild(cell);
    }
    manualReviewQueueBody.appendChild(row);
  }
}

// ── Manual Review: detail panel ────────────────────────────────────────────────

// v1.2.19 (#349): populer de strukturerte content-slottene i case-detail-panelet.
// Tar header-chips-container, submission-dl-container, history-ol-container og en
// pre-resolved view-model. View-model-konstruksjon er forskjellig for review vs appeal,
// så den bygges utenfor (i renderManualReviewDetails / renderAppealHandlerDetails) og
// sendes inn. Holder DOM-mutasjonen sentralisert + lik for begge.
function paintCaseChips(target, chips) {
  if (!target) return;
  target.innerHTML = chips.map(({ label, modifier }) =>
    `<span class="case-chip${modifier ? ` case-chip--${modifier}` : ""}">${escapeText(label)}</span>`
  ).join("");
}
function paintCaseSubmission(target, fields) {
  if (!target) return;
  target.innerHTML = fields
    .filter((f) => f.value !== undefined && f.value !== null && f.value !== "")
    .map((f) => `<dt>${escapeText(f.label)}</dt><dd>${escapeText(f.value)}</dd>`)
    .join("");
}
function paintCaseHistory(target, items) {
  if (!target) return;
  target.innerHTML = items.map((item) => `
    <li class="case-history-item">
      <div class="case-history-actor">${escapeText(item.actor)}${item.when ? ` · ${escapeText(item.when)}` : ""}</div>
      <div class="case-history-decision">${escapeText(item.decision)}</div>
      ${item.reason ? `<div class="case-history-reason">${escapeText(item.reason)}</div>` : ""}
    </li>
  `).join("");
}
function escapeText(s) {
  return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}
// Map manual-review-status strings til chip modifier class.
function caseStatusModifier(rawStatus) {
  const s = String(rawStatus ?? "").toUpperCase();
  if (["RESOLVED","COMPLETED","FINALISED","FINALIZED"].includes(s)) return "status-resolved";
  if (["IN_REVIEW","CLAIMED","ASSIGNED"].includes(s)) return "status-claimed";
  if (["OPEN","PENDING","SUBMITTED"].includes(s)) return "status-open";
  return null;
}

function buildMrCriterionRationaleLines(criteria) {
  if (!criteria || typeof criteria !== "object") return [t("manualReview.details.noCriteria")];
  const entries = Object.entries(criteria);
  if (entries.length === 0) return [t("manualReview.details.noCriteria")];
  return entries.map(([, rationale], i) => `${i + 1}. ${String(rationale)}`);
}

// #978: begge formatterne i denne fila leser nå den samme delte tilstanden. De beholder hver sin
// i18n-nøkkel fordi køene har ulik ordlyd, men REGELEN er én.
//
// ⚠️ Bevisst `rawPassFailState` og ikke `deriveOutcome`: dette er en praktikerflate. Vurdereren
// skal se hva maskinen foreslo, også — særlig — mens saken er under vurdering. Statusen vises i
// egen kolonne.
function formatMrPassFail(value) {
  const state = rawPassFailState(value);
  if (state === OUTCOME_PASSED) return t("manualReview.pass");
  if (state === OUTCOME_FAILED) return t("manualReview.fail");
  return "-";
}

function renderManualReviewDetails(details) {
  if (!details) {
    manualReviewDetails.textContent = t("manualReview.noDetails");
    paintCaseChips(reviewCaseHeaderChips, []);
    paintCaseSubmission(reviewSubmissionView, []);
    paintCaseHistory(reviewDecisionHistory, []);
    renderReviewActionState();
    return;
  }

  const review = details.review ?? details;
  const submission = review.submission ?? {};
  const latestDecision = submission.decisions?.[0] ?? null;
  const latestLlmEvaluation = Array.isArray(submission.llmEvaluations) ? submission.llmEvaluations[0] ?? null : null;
  const latestAppeal = Array.isArray(submission.appeals) ? submission.appeals[0] ?? null : null;
  const completedMcqAttempts = Array.isArray(submission.mcqAttempts)
    ? submission.mcqAttempts.filter((a) => a?.completedAt) : [];
  const latestMcqAttempt = completedMcqAttempts[0] ?? null;
  const llmStructured = parseLlmStructuredResponse(latestLlmEvaluation?.responseJson);
  const improvementAdvice = Array.isArray(llmStructured?.improvement_advice) ? llmStructured.improvement_advice : [];
  const criterionRationales = buildMrCriterionRationaleLines(llmStructured?.criterion_rationales);

  const lines = [
    `=== ${t("manualReview.details.section.review")} ===`,
    `${t("manualReview.details.reviewId")}: ${review.id ?? "-"}`,
    `${t("manualReview.details.reviewStatus")}: ${localizeReviewStatus(review.reviewStatus, review)}`,
    `${t("manualReview.details.triggerReason")}: ${assessorTriggerReason(review, latestDecision)}`,
    `${t("manualReview.details.reviewer")}: ${review.reviewer?.name ?? "-"} (${review.reviewer?.email ?? "-"})`,
    `${t("manualReview.details.createdAt")}: ${formatDateTime(review.createdAt)}`,
    `${t("manualReview.details.reviewedAt")}: ${formatDateTime(review.reviewedAt)}`,
    "",
    `=== ${t("manualReview.details.section.submission")} ===`,
    `${t("manualReview.details.submissionParticipant")}: ${submission.user?.name ?? "-"} (${submission.user?.email ?? "-"})`,
    `${t("manualReview.details.module")}: ${submission.module?.title ?? "-"} (${submission.module?.id ?? "-"})`,
    `${t("manualReview.details.submissionId")}: ${submission.id ?? "-"}`,
    `${t("manualReview.details.submittedAt")}: ${formatDateTime(submission.submittedAt)}`,
    `${t("manualReview.details.deliveryType")}: ${submission.deliveryType ?? "-"}`,
    ...(submission.aiDeclaration
      ? [
          `${t("manualReview.details.aiDeclaration")}: ${localizeAiDeclaration(submission.aiDeclaration)}${
            submission.aiDeclarationText ? ` — ${normalizeMultilineText(submission.aiDeclarationText)}` : ""
          }`,
        ]
      : []),
    `${t("manualReview.details.rawText")}:`,
    normalizeMultilineText(submission.rawText),
    "",
    `${t("manualReview.details.reflection")}:`,
    normalizeMultilineText(submission.reflectionText),
    "",
    ...(submission.promptExcerpt
      ? [`${t("manualReview.details.promptExcerpt")}:`, normalizeMultilineText(submission.promptExcerpt), ""]
      : []),
    `=== ${t("manualReview.details.section.mcq")} ===`,
    `${t("manualReview.details.mcqAttemptId")}: ${latestMcqAttempt?.id ?? t("manualReview.details.none")}`,
    `${t("manualReview.details.mcqPercentScore")}: ${formatNumber(latestMcqAttempt?.percentScore)}`,
    `${t("manualReview.details.mcqScaledScore")}: ${formatNumber(latestMcqAttempt?.scaledScore)}`,
    `${t("manualReview.details.mcqPassFail")}: ${formatMrPassFail(latestMcqAttempt?.passFailMcq)}`,
    `${t("manualReview.details.mcqCompletedAt")}: ${formatDateTime(latestMcqAttempt?.completedAt)}`,
    "",
    `=== ${t("manualReview.details.section.evaluation")} ===`,
    `${t("manualReview.details.decisionId")}: ${latestDecision?.id ?? t("manualReview.details.none")}`,
    `${t("manualReview.details.decisionType")}: ${latestDecision?.decisionType ?? "-"}`,
    `${t("manualReview.details.totalScore")}: ${formatNumber(latestDecision?.totalScore)}`,
    `${t("manualReview.details.passFailTotal")}: ${formatMrPassFail(latestDecision?.passFailTotal)}`,
    `${t("manualReview.details.decisionReason")}: ${assessorDecisionReason(latestDecision)}`,
    `${t("manualReview.details.finalisedAt")}: ${formatDateTime(latestDecision?.finalisedAt)}`,
    `${t("manualReview.details.llmEvaluationId")}: ${latestLlmEvaluation?.id ?? t("manualReview.details.none")}`,
    `${t("manualReview.details.llmPracticalScore")}: ${formatNumber(latestLlmEvaluation?.practicalScoreScaled)}`,
    `${t("manualReview.details.llmPassFail")}: ${formatMrPassFail(latestLlmEvaluation?.passFailPractical)}`,
    `${t("manualReview.details.llmManualReviewRecommended")}: ${String(latestLlmEvaluation?.manualReviewRecommended ?? "-")}`,
    `${t("manualReview.details.llmConfidenceNote")}: ${normalizeMultilineText(latestLlmEvaluation?.confidenceNote)}`,
    `${t("manualReview.details.llmCreatedAt")}: ${formatDateTime(latestLlmEvaluation?.createdAt)}`,
    ...(rawDebugEnabled
      ? [
          `${t("manualReview.details.improvementAdvice")}:`,
          ...(improvementAdvice.length > 0 ? improvementAdvice.map((a) => `- ${String(a)}`) : [t("manualReview.details.none")]),
          `${t("manualReview.details.criterionRationales")}:`,
          ...criterionRationales,
          "",
        ]
      : [""]),
    `=== ${t("manualReview.details.section.appeals")} ===`,
    `${t("manualReview.details.latestAppealId")}: ${latestAppeal?.id ?? t("manualReview.details.none")}`,
    `${t("manualReview.details.latestAppealStatus")}: ${latestAppeal?.appealStatus ?? "-"}`,
    `${t("manualReview.details.latestAppealCreatedAt")}: ${formatDateTime(latestAppeal?.createdAt)}`,
  ];

  manualReviewDetails.textContent = lines.join("\n");

  // v1.2.19 (#349): populer de strukturerte slottene i tillegg til raw-dumpen over.
  // Status/SLA-chips + kandidatens innlevering + beslutningshistorikk.
  const headerChips = [
    { label: localizeReviewStatus(review.reviewStatus, review), modifier: caseStatusModifier(review.reviewStatus) },
  ];
  if (submission.module?.title) headerChips.push({ label: submission.module.title });
  if (submission.user?.name) headerChips.push({ label: submission.user.name });
  paintCaseChips(reviewCaseHeaderChips, headerChips);

  // #475: surface the participant's AI-use declaration + their free-text description as a distinct,
  // prominent field in the structured case view — where the reviewer reads the answer — so it never
  // hides at the tail of the (long) trigger reason.
  const aiDeclarationValue = submission.aiDeclaration
    ? `${localizeAiDeclaration(submission.aiDeclaration)}${
        submission.aiDeclarationText ? ` — ${normalizeMultilineText(submission.aiDeclarationText)}` : ""
      }`
    : null;

  paintCaseSubmission(reviewSubmissionView, [
    { label: t("case.field.task"), value: submission.module?.title },
    { label: t("case.field.answer"), value: normalizeMultilineText(submission.rawText) },
    { label: t("case.field.reflection"), value: normalizeMultilineText(submission.reflectionText) },
    { label: t("case.field.aiDeclaration"), value: aiDeclarationValue },
    { label: t("case.field.submittedAt"), value: formatDateTime(submission.submittedAt) },
  ]);

  const history = [];
  if (latestLlmEvaluation) {
    history.push({
      actor: t("case.history.ai"),
      when: formatDateTime(latestLlmEvaluation.createdAt),
      decision: `${formatMrPassFail(latestLlmEvaluation.passFailPractical)} · ${t("manualReview.details.llmPracticalScore")}: ${formatNumber(latestLlmEvaluation.practicalScoreScaled)}`,
      reason: latestLlmEvaluation.confidenceNote,
    });
  }
  if (latestDecision) {
    // #1034: etiketten følger vedtakstypen, og et AUTOMATISK vedtak i en sak som fortsatt er åpen
    // sier «til vurdering» — ikke «Ikke bestått» på 72 av 70, som lest sammen med den gamle faste
    // etiketten «Vurderer-overstyring» påsto at en kollega alt hadde strøket kandidaten.
    const outcome = decisionHistoryOutcome({
      decisionType: latestDecision.decisionType,
      passFailTotal: latestDecision.passFailTotal,
      submissionStatus: submission.status,
    });
    const outcomeText = outcome === "pending" ? t("case.history.pendingReview") : formatMrPassFail(latestDecision.passFailTotal);
    history.push({
      actor: t(decisionHistoryActorKey(latestDecision.decisionType)),
      when: formatDateTime(latestDecision.finalisedAt),
      decision: `${outcomeText} · ${t("manualReview.details.totalScore")}: ${formatNumber(latestDecision.totalScore)}`,
      reason: assessorDecisionReason(latestDecision),
    });
  }
  if (latestAppeal) {
    history.push({
      actor: t("case.history.appeal"),
      when: formatDateTime(latestAppeal.createdAt),
      decision: latestAppeal.appealStatus ?? "-",
      reason: "",
    });
  }
  paintCaseHistory(reviewDecisionHistory, history);

  renderReviewActionState();
}

// ── Manual Review: action state ────────────────────────────────────────────────

function getCurrentReviewerId() { return document.getElementById("userId").value.trim(); }
function getCurrentReviewerEmail() { return document.getElementById("email").value.trim().toLowerCase(); }

function getSelectedReviewSummary() {
  if (selectedReviewDetails?.review) return selectedReviewDetails.review;
  if (selectedReviewDetails) return selectedReviewDetails;
  return latestReviewQueue.find((r) => r.id === selectedReviewId) ?? null;
}

function isSelectedReviewClaimedByCurrentUser() {
  const review = getSelectedReviewSummary();
  const reviewerId = review?.reviewer?.id ?? review?.reviewerId ?? "";
  const reviewerEmail = review?.reviewer?.email?.trim().toLowerCase() ?? "";
  return Boolean(
    selectedReviewId &&
    review?.reviewStatus === "IN_REVIEW" &&
    ((reviewerId && reviewerId === getCurrentReviewerId()) ||
      (reviewerEmail && reviewerEmail === getCurrentReviewerEmail())),
  );
}

function renderReviewActionState() {
  const review = getSelectedReviewSummary();
  const hasSelection = Boolean(selectedReviewId);
  const claimedByCurrentUser = isSelectedReviewClaimedByCurrentUser();
  // #1218: `SUPERSEDED` er også lukket. Uten den sto «Ta saken» åpen på en sak ingen kan ta.
  const resolved = ["RESOLVED", "SUPERSEDED"].includes(review?.reviewStatus);
  const claimedByOther = Boolean(
    review && review.reviewStatus === "IN_REVIEW" &&
    (review?.reviewer?.id ?? review?.reviewerId) && !claimedByCurrentUser,
  );

  claimReviewButton.disabled =
    claimReviewButton.dataset.busy === "true" || !hasSelection || resolved || claimedByCurrentUser || claimedByOther;
  overrideReviewButton.disabled =
    overrideReviewButton.dataset.busy === "true" || !claimedByCurrentUser || resolved;

  // #1220: saken hentes fortsatt (eller hentingen feilet). Ingen skal ta eller avgjøre en sak som ikke vises.
  if (hasSelection && !selectedReviewDetails) {
    claimReviewButton.disabled = true;
    overrideReviewButton.disabled = true;
  }

  if (!hasSelection || !selectedReviewDetails) {
    reviewActionSequenceHint.textContent = t("manualReview.actionSequence");
    claimReviewButton.removeAttribute("title");
    overrideReviewButton.title = t("manualReview.overrideNeedsClaimFirst");
    return;
  }
  if (resolved) {
    reviewActionSequenceHint.textContent = t("manualReview.reviewResolved");
    claimReviewButton.title = t("manualReview.reviewResolved");
    overrideReviewButton.title = t("manualReview.reviewResolved");
    return;
  }
  if (claimedByCurrentUser) {
    reviewActionSequenceHint.textContent = t("manualReview.overrideReady");
    claimReviewButton.title = t("manualReview.overrideReady");
    overrideReviewButton.removeAttribute("title");
    return;
  }
  if (claimedByOther) {
    reviewActionSequenceHint.textContent = t("manualReview.claimedByAnotherReviewer");
    claimReviewButton.title = t("manualReview.claimedByAnotherReviewer");
    overrideReviewButton.title = t("manualReview.overrideNeedsClaimFirst");
    return;
  }
  reviewActionSequenceHint.textContent = t("manualReview.actionSequence");
  claimReviewButton.removeAttribute("title");
  overrideReviewButton.title = t("manualReview.overrideNeedsClaimFirst");
}

function setSelectedReview(reviewId, resetInputs = false) {
  const nextId = typeof reviewId === "string" ? reviewId : "";
  const changed = selectedReviewId !== nextId;
  selectedReviewId = nextId;
  selectedReviewIdInput.value = selectedReviewId || "-";
  if (changed && resetInputs) resetOverrideInputs();
  if (changed) {
    reviewDetailsRequest += 1;
    selectedReviewDetails = null;
    renderManualReviewDetails(null);
  }
  renderReviewActionState();
}

function resetOverrideInputs() {
  reviewDecisionReasonInput.value = "";
  reviewPassFailTotalInput.value = defaultOverridePassFailValue;
  resetOverrideValidationFeedback();
}

function resetOverrideValidationFeedback() {
  reviewDecisionReasonInput.classList.remove("is-invalid");
  reviewDecisionReasonInput.setAttribute("aria-invalid", "false");
  overrideValidationMessage.classList.remove("field-error");
  overrideValidationMessage.removeAttribute("role");
  overrideValidationMessage.textContent = "";
}

function setOverrideValidationError(message, field = null) {
  resetOverrideValidationFeedback();
  if (field) { field.classList.add("is-invalid"); field.setAttribute("aria-invalid", "true"); }
  overrideValidationMessage.classList.add("field-error");
  overrideValidationMessage.setAttribute("role", "alert");
  overrideValidationMessage.textContent = message;
}

function validateOverrideInput() {
  const decisionReason = reviewDecisionReasonInput.value.trim();
  if (decisionReason.length < 5) return { valid: false, message: t("manualReview.validation.decisionReasonMin"), field: reviewDecisionReasonInput };
  return { valid: true, decisionReason };
}

// ── Manual Review: API ─────────────────────────────────────────────────────────

async function loadReviewDetails(reviewId) {
  if (!reviewId) {
    selectedReviewDetails = null;
    renderManualReviewDetails(null);
    return;
  }
  const request = ++reviewDetailsRequest;
  try {
    const body = await apiFetch(`/api/reviews/${reviewId}`, headers);
    if (request !== reviewDetailsRequest) return;
    selectedReviewDetails = body;
    renderManualReviewDetails(body);
    logDebug(body);
  } catch (error) {
    if (request !== reviewDetailsRequest) return;
    showToast(toActionableErrorMessage(error), "error");
    selectedReviewDetails = null;
    renderManualReviewDetails(null);
    logDebug(toActionableErrorMessage(error));
  }
}

// #1042: køene hentes gjennom den delte ressursen. Den eier enkeltflyten nøklet på SPRÅK, som
// var den håndlagde vakta her — og som slukte et språkbytte i #1027 fordi den bare spurte «pågår
// en henting?».
const sensorkø = lagLokalisertRessurs({
  hentSpråk: () => currentLocale,
  hent: () => {
    const statuses = getSelectedReviewStatuses();
    const limit = getMrWorkspaceSettings().queuePageSize;
    return apiFetch(
      `/api/reviews?status=${encodeURIComponent(statuses.join(","))}&limit=${encodeURIComponent(limit)}`,
      headers,
    );
  },
  tegn: async (body) => {
    latestReviewQueue = Array.isArray(body.reviews) ? body.reviews : [];
    renderReviewQueue();
    if (selectedReviewId && latestReviewQueue.some((r) => r.id === selectedReviewId)) {
      await loadReviewDetails(selectedReviewId);
    } else {
      setSelectedReview("", false);
      selectedReviewDetails = null;
      renderManualReviewDetails(null);
    }
    logDebug(body);
  },
  påFeil: (error) => {
    latestReviewQueue = [];
    renderReviewQueue();
    showToast(toActionableErrorMessage(error), "error");
    logDebug(toActionableErrorMessage(error));
  },
});

async function loadReviewQueue() {
  await sensorkø.last();
}

// ── Appeal: workspace settings ─────────────────────────────────────────────────

function getAppealWorkspaceSettings() {
  const configured = participantRuntimeConfig?.appealWorkspace ?? {};
  const availableStatuses = sanitizeAppealStatuses(configured.availableStatuses, ["OPEN", "IN_REVIEW", "RESOLVED"]);
  const defaultStatuses = sanitizeAppealStatuses(configured.defaultStatuses, ["OPEN", "IN_REVIEW"])
    .filter((s) => availableStatuses.includes(s));
  const queuePageSize = Math.max(1, Math.min(200, Number(configured.queuePageSize) || 50));
  return {
    availableStatuses,
    defaultStatuses: defaultStatuses.length > 0 ? defaultStatuses : availableStatuses.slice(0, 1),
    queuePageSize,
  };
}

function localizeAppealStatus(value) {
  const normalized = typeof value === "string" ? value.toUpperCase() : "";
  return t(`appeal.statusValue.${normalized || "UNKNOWN"}`);
}

function populateAppealStatusFilters() {
  if (!appealStatusFilter) return;
  const settings = getAppealWorkspaceSettings();
  const selectedBefore = new Set(getCheckedPillValues(appealStatusFilter));
  appealStatusFilter.innerHTML = "";
  appealQueueLimitInput.value = String(settings.queuePageSize);

  for (const status of settings.availableStatuses) {
    const label = document.createElement("label");
    label.className = "pill-option";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = status;
    input.checked = selectedBefore.size > 0 ? selectedBefore.has(status) : settings.defaultStatuses.includes(status);
    input.setAttribute("aria-label", localizeAppealStatus(status));
    const span = document.createElement("span");
    span.textContent = localizeAppealStatus(status);
    label.appendChild(input);
    label.appendChild(span);
    appealStatusFilter.appendChild(label);
  }
}

function getSelectedAppealStatuses() {
  const selected = getCheckedPillValues(appealStatusFilter);
  return selected.length > 0 ? selected : getAppealWorkspaceSettings().defaultStatuses;
}

function filterAppealsBySearch(appeals) {
  const needle = appealQueueSearchInput.value.trim().toLowerCase();
  if (!needle) return appeals;
  return appeals.filter((appeal) => {
    const haystack = [
      appeal.id, appeal.appealStatus,
      appeal.appealedBy?.name, appeal.appealedBy?.email,
      appeal.submission?.user?.name, appeal.submission?.user?.email,
      appeal.submission?.module?.title, appeal.submission?.module?.id,
      // #1027: søket gikk før over den RÅ JSON-strengen, og traff derfor på tvers av alle språk.
      // Serveren lokaliserer nå tittelen, så uten språkvariantene ville søket blitt smalere enn
      // det var — en behandler ville sluttet å finne saker skrevet på et annet språk.
      ...(appeal.submission?.module?.titleSearch ?? []),
    ].filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(needle);
  });
}

// ── Appeal: queue rendering ────────────────────────────────────────────────────

// #1027: serveren lokaliserer tittelen nå, som den gjør for køen for manuell vurdering (#1022).
//
// ⚠️ Her sto en egen parser med reservekjeden `locale ?? en-GB ?? første verdi`. Serverens kjede er
// en annen, og to implementasjoner av «hvilket språk viser vi» driver alltid fra hverandre — det
// var nettopp det #1022 viste. Funksjonen beholdes som en tynn vakt for rader fra en eldre
// server-versjon, men den skal ikke vokse igjen.
function resolveModuleTitle(title) {
  if (!title) return "-";
  if (typeof title === "string") return title;
  return String(title);
}

function renderAppealQueue() {
  hideLoading(appealQueueBody);
  appealQueueBody.innerHTML = "";
  updateReviewTabCounts();

  if (!Array.isArray(latestAppealQueue) || latestAppealQueue.length === 0) {
    appealQueueCountLabel.textContent = "0";
    appealDetailsSection.hidden = true;
    setSelectedAppeal("", true);
    selectedAppealDetails = null;
    renderAppealHandlerDetails(null);
    showEmpty(appealQueueBody, t("appealHandler.noQueue"), { columns: 9 });
    return;
  }

  appealDetailsSection.hidden = false;
  const filtered = filterAppealsBySearch(latestAppealQueue);
  appealQueueCountLabel.textContent = `${filtered.length} / ${latestAppealQueue.length}`;

  if (filtered.length === 0) {
    setSelectedAppeal("", true);
    selectedAppealDetails = null;
    renderAppealHandlerDetails(null);
    showEmpty(appealQueueBody, t("appealHandler.noRows"), { columns: 9 });
    return;
  }

  if (!selectedAppealId || !filtered.some((a) => a.id === selectedAppealId)) {
    setSelectedAppeal(filtered[0].id, true);
  }
  handlerSelectedAppealIdInput.value = selectedAppealId;

  for (const appeal of filtered) {
    const row = document.createElement("tr");
    row.className = appeal.id === selectedAppealId ? "selected" : "";
    row.style.cursor = "pointer";
    row.addEventListener("click", async () => {
      setSelectedAppeal(appeal.id, true);
      renderAppealQueue();
      await loadAppealDetails(appeal.id);
    });

    const participantName = appeal.appealedBy?.name ?? appeal.submission?.user?.name ?? "-";
    const participantEmail = appeal.appealedBy?.email ?? appeal.submission?.user?.email ?? "-";
    const labels = [
      t("appealHandler.table.appealId"), t("appealHandler.table.status"),
      t("appealHandler.table.participant"), t("appealHandler.table.module"),
      t("appealHandler.table.submittedAt"), t("appealHandler.table.createdAt"),
      t("appealHandler.table.claimedAt"), t("appealHandler.table.resolvedAt"),
      t("appealHandler.table.sla"),
    ];
    const values = [
      appeal.id,
      localizeAppealStatus(appeal.appealStatus),
      `${participantName}\n${participantEmail}`,
      `${resolveModuleTitle(appeal.submission?.module?.title)}\n${appeal.submission?.module?.id ?? "-"}`,
      formatDateTime(appeal.submission?.submittedAt),
      formatDateTime(appeal.createdAt),
      formatDateTime(appeal.claimedAt),
      formatDateTime(appeal.resolvedAt),
      appeal.sla?.status ?? "-",
    ];
    for (let i = 0; i < values.length; i++) {
      const cell = document.createElement("td");
      cell.dataset.label = labels[i];
      cell.textContent = String(values[i]);
      row.appendChild(cell);
    }
    appealQueueBody.appendChild(row);
  }
}

// ── Appeal: detail panel ───────────────────────────────────────────────────────

function buildAppealCriterionRationaleLines(criteria) {
  if (!criteria || typeof criteria !== "object") return [t("appealHandler.details.noCriteria")];
  const entries = Object.entries(criteria);
  if (entries.length === 0) return [t("appealHandler.details.noCriteria")];
  return entries.map(([criterion, rationale]) => `- ${criterion}: ${String(rationale)}`);
}

// #978: samme regel som formatMrPassFail — se merknaden der.
function formatAppealPassFail(value) {
  const state = rawPassFailState(value);
  if (state === OUTCOME_PASSED) return t("appealHandler.pass");
  if (state === OUTCOME_FAILED) return t("appealHandler.fail");
  return "-";
}

function parseResponseJsonFields(submission) {
  if (!submission) return {};
  const raw = submission.responseJson;
  if (!raw) return {};
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch { return {}; }
}

function renderAppealHandlerDetails(details) {
  if (!details) {
    appealHandlerDetails.textContent = t("appealHandler.noDetails");
    paintCaseChips(appealCaseHeaderChips, []);
    paintCaseSubmission(appealSubmissionView, []);
    paintCaseHistory(appealDecisionHistory, []);
    renderAppealActionState();
    return;
  }

  const appeal = details.appeal ?? details;
  const sla = details.sla ?? appeal.sla ?? null;
  const submission = appeal.submission ?? {};
  const responseFields = parseResponseJsonFields(submission);
  const latestDecision = submission.decisions?.[0] ?? submission.latestDecision ?? null;
  const latestLlmEvaluation = Array.isArray(submission.llmEvaluations) ? submission.llmEvaluations[0] ?? null : null;
  const latestManualReview = Array.isArray(submission.manualReviews) ? submission.manualReviews[0] ?? null : null;
  // #1206: begrunnelsene leses fra vedtakene, ikke fra Appeal.resolutionNote og ManualReview.overrideReason. De kolonnene
  // skrives ikke lenger når en sak avgjøres, og i en sak som er erstattet av en ny innlevering, står det et merke der.
  const resolutionDecision = decisionForCase(submission.decisions, "APPEAL_RESOLUTION", appeal.resolvedAt);
  const overrideDecision = decisionForCase(submission.decisions, "MANUAL_OVERRIDE", latestManualReview?.reviewedAt);
  const completedMcqAttempts = Array.isArray(submission.mcqAttempts)
    ? submission.mcqAttempts.filter((a) => a?.completedAt) : [];
  const latestMcqAttempt = completedMcqAttempts[0] ?? null;
  const llmStructured = parseLlmStructuredResponse(latestLlmEvaluation?.responseJson);
  const improvementAdvice = Array.isArray(llmStructured?.improvement_advice) ? llmStructured.improvement_advice : [];
  const criterionRationales = buildAppealCriterionRationaleLines(llmStructured?.criterion_rationales);

  const lines = [
    `=== ${t("appealHandler.details.section.appeal")} ===`,
    `${t("appealHandler.details.appealId")}: ${appeal.id}`,
    `${t("appealHandler.details.appealStatus")}: ${localizeAppealStatus(appeal.appealStatus)}`,
    `${t("appealHandler.details.appealReason")}: ${normalizeMultilineText(appeal.appealReason)}`,
    `${t("appealHandler.details.participant")}: ${appeal.appealedBy?.name ?? "-"} (${appeal.appealedBy?.email ?? "-"})`,
    `${t("appealHandler.details.submissionParticipant")}: ${submission.user?.name ?? "-"} (${submission.user?.email ?? "-"})`,
    `${t("appealHandler.details.module")}: ${resolveModuleTitle(submission.module?.title)} (${submission.module?.id ?? "-"})`,
    `${t("appealHandler.details.submissionId")}: ${submission.id ?? "-"}`,
    `${t("appealHandler.details.submittedAt")}: ${formatDateTime(submission.submittedAt)}`,
    `${t("appealHandler.details.createdAt")}: ${formatDateTime(appeal.createdAt)}`,
    `${t("appealHandler.details.claimedAt")}: ${formatDateTime(appeal.claimedAt)}`,
    `${t("appealHandler.details.resolvedAt")}: ${formatDateTime(appeal.resolvedAt)}`,
    `${t("appealHandler.details.handlerId")}: ${appeal.resolvedById ?? appeal.resolvedBy?.id ?? "-"}`,
    `${t("appealHandler.details.decisionReason")}: ${assessorDecisionReason(resolutionDecision)}`,
    "",
    `=== ${t("appealHandler.details.section.submission")} ===`,
    `${t("appealHandler.details.deliveryType")}: ${submission.deliveryType ?? "-"}`,
    `${t("appealHandler.details.rawText")}:`,
    normalizeMultilineText(responseFields.response ?? submission.rawText),
    "",
    `${t("appealHandler.details.reflection")}:`,
    normalizeMultilineText(responseFields.reflection ?? submission.reflectionText),
    "",
    `${t("appealHandler.details.promptExcerpt")}:`,
    normalizeMultilineText(responseFields.promptExcerpt ?? submission.promptExcerpt),
    "",
    `=== ${t("appealHandler.details.section.mcq")} ===`,
    `${t("appealHandler.details.mcqAttemptId")}: ${latestMcqAttempt?.id ?? t("appealHandler.details.none")}`,
    `${t("appealHandler.details.mcqPercentScore")}: ${formatNumber(latestMcqAttempt?.percentScore)}`,
    `${t("appealHandler.details.mcqScaledScore")}: ${formatNumber(latestMcqAttempt?.scaledScore)}`,
    `${t("appealHandler.details.mcqPassFail")}: ${formatAppealPassFail(latestMcqAttempt?.passFailMcq)}`,
    `${t("appealHandler.details.mcqCompletedAt")}: ${formatDateTime(latestMcqAttempt?.completedAt)}`,
    "",
    `=== ${t("appealHandler.details.section.evaluation")} ===`,
    `${t("appealHandler.details.decisionId")}: ${latestDecision?.id ?? t("appealHandler.details.none")}`,
    `${t("appealHandler.details.decisionType")}: ${latestDecision?.decisionType ?? "-"}`,
    `${t("appealHandler.details.totalScore")}: ${formatNumber(latestDecision?.totalScore)}`,
    `${t("appealHandler.details.passFailTotal")}: ${formatAppealPassFail(latestDecision?.passFailTotal)}`,
    `${t("appealHandler.details.decisionReason")}: ${assessorDecisionReason(latestDecision)}`,
    `${t("appealHandler.details.finalisedAt")}: ${formatDateTime(latestDecision?.finalisedAt)}`,
    `${t("appealHandler.details.llmEvaluationId")}: ${latestLlmEvaluation?.id ?? t("appealHandler.details.none")}`,
    `${t("appealHandler.details.llmPracticalScore")}: ${formatNumber(latestLlmEvaluation?.practicalScoreScaled)}`,
    `${t("appealHandler.details.llmPassFail")}: ${formatAppealPassFail(latestLlmEvaluation?.passFailPractical)}`,
    `${t("appealHandler.details.llmManualReviewRecommended")}: ${String(latestLlmEvaluation?.manualReviewRecommended ?? "-")}`,
    `${t("appealHandler.details.llmConfidenceNote")}: ${normalizeMultilineText(latestLlmEvaluation?.confidenceNote)}`,
    `${t("appealHandler.details.llmCreatedAt")}: ${formatDateTime(latestLlmEvaluation?.createdAt)}`,
    `${t("appealHandler.details.improvementAdvice")}:`,
    ...(improvementAdvice.length > 0 ? improvementAdvice.map((a) => `- ${String(a)}`) : [t("appealHandler.details.none")]),
    `${t("appealHandler.details.criterionRationales")}:`,
    ...criterionRationales,
    "",
    `=== ${t("appealHandler.details.section.manualReview")} ===`,
  ];

  if (latestManualReview) {
    lines.push(`${t("appealHandler.details.manualReviewId")}: ${latestManualReview.id ?? t("appealHandler.details.none")}`);
    lines.push(`${t("appealHandler.details.manualReviewStatus")}: ${localizeReviewStatus(latestManualReview.reviewStatus, latestManualReview)}`);
    lines.push(`${t("appealHandler.details.manualReviewTriggerReason")}: ${assessorTriggerReason(latestManualReview, latestDecision)}`);
    lines.push(`${t("appealHandler.details.manualReviewReviewerId")}: ${latestManualReview.reviewerId ?? "-"}`);
    lines.push(`${t("appealHandler.details.manualReviewCreatedAt")}: ${formatDateTime(latestManualReview.createdAt)}`);
    lines.push(`${t("appealHandler.details.manualReviewReviewedAt")}: ${formatDateTime(latestManualReview.reviewedAt)}`);
    lines.push(`${t("appealHandler.details.manualReviewOverrideDecision")}: ${latestManualReview.overrideDecision ?? "-"}`);
    lines.push(`${t("appealHandler.details.manualReviewOverrideReason")}: ${assessorDecisionReason(overrideDecision)}`);
  } else {
    lines.push(t("appealHandler.details.noManualReviewHistory"));
  }

  if (sla) {
    lines.push("");
    lines.push(`=== ${t("appealHandler.details.section.sla")} ===`);
    lines.push(`${t("appealHandler.details.slaStatus")}: ${sla.status ?? "-"}`);
    lines.push(`${t("appealHandler.details.firstResponseHours")}: ${sla.firstResponseDurationHours ?? "-"}`);
    lines.push(`${t("appealHandler.details.resolutionHours")}: ${sla.resolutionDurationHours ?? "-"}`);
  }

  appealHandlerDetails.textContent = lines.join("\n");

  // v1.2.19 (#349): strukturerte slots for appeal-detail-panelet.
  const headerChips = [
    { label: localizeAppealStatus(appeal.appealStatus), modifier: caseStatusModifier(appeal.appealStatus) },
  ];
  if (sla?.status) {
    const slaMod = String(sla.status).toLowerCase().includes("breach") ? "sla-breached" : null;
    headerChips.push({ label: `SLA: ${sla.status}`, modifier: slaMod });
  }
  if (submission.module?.title) headerChips.push({ label: resolveModuleTitle(submission.module.title) });
  if (submission.user?.name) headerChips.push({ label: submission.user.name });
  paintCaseChips(appealCaseHeaderChips, headerChips);

  paintCaseSubmission(appealSubmissionView, [
    { label: t("case.field.task"), value: resolveModuleTitle(submission.module?.title) },
    { label: t("case.field.answer"), value: normalizeMultilineText(responseFields.response ?? submission.rawText) },
    { label: t("case.field.reflection"), value: normalizeMultilineText(responseFields.reflection ?? submission.reflectionText) },
    { label: t("case.field.submittedAt"), value: formatDateTime(submission.submittedAt) },
  ]);

  const history = [];
  if (latestLlmEvaluation) {
    history.push({
      actor: t("case.history.ai"),
      when: formatDateTime(latestLlmEvaluation.createdAt),
      decision: `${formatAppealPassFail(latestLlmEvaluation.passFailPractical)} · ${t("appealHandler.details.llmPracticalScore")}: ${formatNumber(latestLlmEvaluation.practicalScoreScaled)}`,
      reason: latestLlmEvaluation.confidenceNote,
    });
  }
  if (latestManualReview) {
    history.push({
      actor: t("case.history.review"),
      when: formatDateTime(latestManualReview.reviewedAt),
      // Uten vedtak (erstattet av en ny innlevering, lukket av anken, eller ikke avgjort ennå) vises statusen.
      decision: latestManualReview.overrideDecision ?? localizeReviewStatus(latestManualReview.reviewStatus, latestManualReview),
      reason: overrideDecision ? assessorDecisionReason(overrideDecision) : "",
    });
  }
  history.push({
    actor: t("case.history.appeal"),
    when: formatDateTime(appeal.createdAt),
    decision: localizeAppealStatus(appeal.appealStatus),
    reason: appeal.appealReason,
  });
  if (appeal.resolvedAt) {
    history.push({
      actor: t("case.history.appealResolution"),
      when: formatDateTime(appeal.resolvedAt),
      decision: resolutionDecision ? formatAppealPassFail(resolutionDecision.passFailTotal) : localizeAppealStatus(appeal.appealStatus),
      reason: resolutionDecision ? assessorDecisionReason(resolutionDecision) : "",
    });
  }
  paintCaseHistory(appealDecisionHistory, history);
  renderAppealActionState();
}

// ── Appeal: action state ───────────────────────────────────────────────────────

/** #1220: knappene er stengt mens den valgte anken hentes. Ingen skal ta eller avgjøre en sak som ikke vises. */
function renderAppealActionState() {
  const notShown = Boolean(selectedAppealId) && !selectedAppealDetails;
  for (const button of [claimAppealButton, resolveAppealButton]) button.disabled = notShown || button.dataset.busy === "true";
}

function setSelectedAppeal(appealId, resetInputs = false) {
  const nextId = typeof appealId === "string" ? appealId : "";
  const changed = selectedAppealId !== nextId;
  selectedAppealId = nextId;
  handlerSelectedAppealIdInput.value = selectedAppealId || "-";
  if (changed && resetInputs) resetResolutionInputs();
  if (changed) {
    appealDetailsRequest += 1;
    selectedAppealDetails = null;
    renderAppealHandlerDetails(null);
  }
}

function resetResolutionInputs() {
  handlerDecisionReasonInput.value = "";
  handlerPassFailTotalInput.value = defaultResolutionPassFailValue;
  resetResolveValidationFeedback();
}

function resetResolveValidationFeedback() {
  handlerDecisionReasonInput.classList.remove("is-invalid");
  handlerDecisionReasonInput.setAttribute("aria-invalid", "false");
  resolveValidationMessage.classList.remove("field-error");
  resolveValidationMessage.removeAttribute("role");
  resolveValidationMessage.textContent = "";
}

function setResolveValidationError(message, field = null) {
  resetResolveValidationFeedback();
  if (field) { field.classList.add("is-invalid"); field.setAttribute("aria-invalid", "true"); }
  resolveValidationMessage.classList.add("field-error");
  resolveValidationMessage.setAttribute("role", "alert");
  resolveValidationMessage.textContent = message;
}

function validateResolveAppealInput() {
  const decisionReason = handlerDecisionReasonInput.value.trim();
  if (decisionReason.length < 5) return { valid: false, message: t("appealHandler.validation.decisionReasonMin"), field: handlerDecisionReasonInput };
  return { valid: true, decisionReason };
}

// ── Appeal: API ────────────────────────────────────────────────────────────────

async function loadAppealDetails(appealId, options = {}) {
  if (!appealId) {
    selectedAppealDetails = null;
    renderAppealHandlerDetails(null);
    return;
  }
  const request = ++appealDetailsRequest;
  try {
    const body = await apiFetch(`/api/appeals/${appealId}`, headers);
    if (request !== appealDetailsRequest) return;
    selectedAppealDetails = body;
    renderAppealHandlerDetails(body);
    logDebug(body);
  } catch (error) {
    if (request !== appealDetailsRequest) return;
    showToast(toActionableErrorMessage(error), "error");
    logDebug(toActionableErrorMessage(error));
  }
}

// #1042: se `sensorkø` — samme mønster, samme modul.
const klagekø = lagLokalisertRessurs({
  hentSpråk: () => currentLocale,
  hent: () => {
    showLoading(appealQueueBody, { rows: 5, columns: 9 });
    const statuses = getSelectedAppealStatuses();
    const limit = getAppealWorkspaceSettings().queuePageSize;
    return apiFetch(
      `/api/appeals?status=${encodeURIComponent(statuses.join(","))}&limit=${encodeURIComponent(limit)}`,
      headers,
    );
  },
  tegn: async (body) => {
    latestAppealQueue = Array.isArray(body.appeals) ? body.appeals : [];
    renderAppealQueue();
    if (selectedAppealId && latestAppealQueue.some((a) => a.id === selectedAppealId)) {
      await loadAppealDetails(selectedAppealId, { notify: false });
    } else {
      setSelectedAppeal("", false);
      selectedAppealDetails = null;
      renderAppealHandlerDetails(null);
    }
    logDebug(body);
  },
  påFeil: (error) => {
    latestAppealQueue = [];
    appealQueueCountLabel.textContent = "0";
    selectedAppealDetails = null;
    renderAppealHandlerDetails(null);
    updateReviewTabCounts();
    showEmpty(appealQueueBody, toActionableErrorMessage(error), { columns: 9 });
    showToast(toActionableErrorMessage(error), "error");
    logDebug(toActionableErrorMessage(error));
  },
});

async function loadAppealQueue() {
  await klagekø.last();
}

// ── Boot / config ──────────────────────────────────────────────────────────────

async function loadVersion() {
  try {
    const body = await apiFetch("/version", { headers: {} });
    const version = body.version ?? "unknown";
    appVersionLabel.textContent = `v${version}`;
  } catch {
    appVersionLabel.textContent = "unknown";
  }
}

function applyIdentityDefaults() {
  // #1046: se `/static/identity-defaults.js`. HVILKEN rolle som leses er flatens eget valg —
  // sensorflaten har to arbeidsflater bak samme side, og faller tilbake fra den ene til den andre.
  delApplyIdentityDefaults(
    participantRuntimeConfig?.identityDefaults?.reviewWorkspace ??
      participantRuntimeConfig?.identityDefaults?.reviewer,
    rolesInput,
  );
}

async function loadParticipantConsoleConfig() {
  try {
    const body = await getConsoleConfig();
    participantRuntimeConfig = {
      ...participantRuntimeConfig,
      ...body,
      navigation: { ...participantRuntimeConfig.navigation, ...(body?.navigation ?? {}) },
      manualReviewWorkspace: { ...participantRuntimeConfig.manualReviewWorkspace, ...(body?.manualReviewWorkspace ?? {}) },
      appealWorkspace: { ...participantRuntimeConfig.appealWorkspace, ...(body?.appealWorkspace ?? {}) },
    };
    roleSwitchState = resolveRoleSwitchState(participantRuntimeConfig);
  } catch {
    roleSwitchState = resolveRoleSwitchState(participantRuntimeConfig);
  }

  document.body.classList.toggle("auth-entra", roleSwitchState.authMode === "entra");
  applyOutputVisibility();
  applyIdentityDefaults();
  renderRolePresetControl();

  if (roleSwitchState.authMode === "entra") {
    try {
      const me = await apiFetch("/api/me", headers);
      if (me?.user) {
        if (me.user.externalId) document.getElementById("userId").value = me.user.externalId;
        if (me.user.email) document.getElementById("email").value = me.user.email;
        if (me.user.name) document.getElementById("name").value = me.user.name;
        if (Array.isArray(me.user.roles) && me.user.roles.length > 0) {
          rolesInput.value = me.user.roles.join(",");
        }
      }
    } catch { /* nav renders with empty roles if /api/me fails */ }
  }

  applyRoleBasedVisibility();
  renderWorkspaceNavigation();
  await initConsentGuard(headers, currentLocale);
  populateMrStatusFilters();
  populateAppealStatusFilters();

  const roles = getUserRoles();
  const promises = [];
  if (canReview(roles)) promises.push(loadReviewQueue());
  if (canHandleAppeals(roles)) promises.push(loadAppealQueue());
  await Promise.all(promises);
}

// ── Event wiring ───────────────────────────────────────────────────────────────

localeSelect.addEventListener("change", () => {
  setLocale(localeSelect.value);
  // #1027: serveren baker inn språket ved henting, så køene må hentes på nytt. Her, og ikke inne i
  // `setLocale`, fordi oppstarten også kaller den — se kommentaren der.
  //
  // ⚠️ #1042, avvik fra de andre flatene, med vilje: her kalles IKKE `ressurs.oppdaterVedSpråkbytte()`
  // direkte. Denne flaten har to køer bak hver sin rolle, og en bruker med bare sensorrollen skal
  // aldri hente klagekøen — det ga 403 og en rød feilmelding i #1027 runde 2.
  //
  // `refreshVisibleReviewQueues` spør om ROLLER først og kaller bare de køene brukeren har lov til.
  // Ressursenes egen «bare når noe er hentet»-regel er derfor ikke i spill her; rolleporten er det
  // som avgjør. Regel 2 i `doc/CHANGE_DESIGN_RULES.md` krever at et slikt avvik begrunnes — dette
  // er begrunnelsen.
  void refreshVisibleReviewQueues();
});
reviewTabManualButton?.addEventListener("click", () => setActiveReviewTab("manualReview"));
reviewTabAppealButton?.addEventListener("click", () => setActiveReviewTab("appeal"));

rolesInput.addEventListener("input", () => {
  const matching = findMatchingPreset(rolesInput.value, roleSwitchState.presets);
  mockRolePresetSelect.value = matching;
  applyRoleBasedVisibility();
  renderWorkspaceNavigation();
  void refreshVisibleReviewQueues();
});

mockRolePresetSelect.addEventListener("change", () => {
  if (!mockRolePresetSelect.value || !roleSwitchState.enabled) return;
  rolesInput.value = mockRolePresetSelect.value;
  applyRoleBasedVisibility();
  renderWorkspaceNavigation();
  void refreshVisibleReviewQueues();
});

loadMeButton.addEventListener("click", async () => {
  await runWithBusyButton(loadMeButton, async () => {
    try {
      const body = await apiFetch("/api/me", headers);
      logDebug(body);
    } catch (error) {
      logDebug(toActionableErrorMessage(error));
    }
  });
});

// MR events
mrStatusFilter.addEventListener("change", async () => { await loadReviewQueue(); });
mrQueueSearchInput.addEventListener("input", () => {
  // #1220: skjuler søket den valgte saken, velger køen den første som er igjen. Den må hentes, ikke bare velges.
  const before = selectedReviewId;
  renderReviewQueue();
  if (selectedReviewId !== before) void loadReviewDetails(selectedReviewId);
});

claimReviewButton.addEventListener("click", async () => {
  if (!selectedReviewId) { setOverrideValidationError(t("manualReview.noSelection")); return; }
  await runWithBusyButton(claimReviewButton, async () => {
    try {
      resetOverrideValidationFeedback();
      const body = await apiFetch(`/api/reviews/${selectedReviewId}/claim`, headers, {
        method: "POST", body: JSON.stringify({}),
      });
      showToast(t("manualReview.claimed"), "success");
      setSelectedReview(selectedReviewId, true);
      logDebug(body);
      await loadReviewQueue();
      await loadReviewDetails(selectedReviewId);
    } catch (error) {
      if (!(await handleClosedReview(error))) setOverrideValidationError(toActionableErrorMessage(error));
      logDebug(toActionableErrorMessage(error));
    }
  });
  renderReviewActionState();
});

overrideReviewButton.addEventListener("click", async () => {
  if (!selectedReviewId) { setOverrideValidationError(t("manualReview.noSelection")); return; }
  await runWithBusyButton(overrideReviewButton, async () => {
    try {
      if (!isSelectedReviewClaimedByCurrentUser()) {
        setOverrideValidationError(t("manualReview.overrideNeedsClaimFirst"));
        return;
      }
      const validation = validateOverrideInput();
      if (!validation.valid) { setOverrideValidationError(validation.message, validation.field); return; }
      resetOverrideValidationFeedback();
      const body = await apiFetch(`/api/reviews/${selectedReviewId}/override`, headers, {
        method: "POST",
        body: JSON.stringify({
          passFailTotal: reviewPassFailTotalInput.value === "true",
          decisionReason: validation.decisionReason,
        }),
      });
      showToast(t("manualReview.resolved"), "success");
      const resolvedId = body?.review?.id ?? selectedReviewId;
      const resolvedStatus = body?.review?.reviewStatus ?? "RESOLVED";
      if (!getSelectedReviewStatuses().includes(resolvedStatus)) {
        latestReviewQueue = latestReviewQueue.filter((r) => r.id !== resolvedId);
        if (selectedReviewId === resolvedId) { setSelectedReview("", true); selectedReviewDetails = null; }
      } else {
        setSelectedReview(resolvedId, true);
      }
      renderReviewQueue();
      logDebug(body);
      await loadReviewQueue();
      if (selectedReviewId) await loadReviewDetails(selectedReviewId);
    } catch (error) {
      if (!(await handleClosedReview(error))) setOverrideValidationError(toValidationErrorMessage(error) ?? toActionableErrorMessage(error));
      logDebug(toActionableErrorMessage(error));
    }
  });
  renderReviewActionState();
});

reviewDecisionReasonInput.addEventListener("input", () => {
  if (overrideValidationMessage.textContent) resetOverrideValidationFeedback();
});

// Appeal events
appealStatusFilter.addEventListener("change", async () => { await loadAppealQueue(); });
appealQueueSearchInput.addEventListener("input", () => {
  const before = selectedAppealId;
  renderAppealQueue();
  if (selectedAppealId !== before) void loadAppealDetails(selectedAppealId);
});

claimAppealButton.addEventListener("click", async () => {
  if (!selectedAppealId) { showToast(t("appealHandler.noSelection"), "info"); return; }
  await runWithBusyButton(claimAppealButton, async () => {
    try {
      resetResolveValidationFeedback();
      const body = await apiFetch(`/api/appeals/${selectedAppealId}/claim`, headers, {
        method: "POST", body: JSON.stringify({}),
      });
      showToast(t("appealHandler.claimed"), "success");
      setSelectedAppeal(selectedAppealId, true);
      logDebug(body);
      await loadAppealQueue();
      await loadAppealDetails(selectedAppealId);
    } catch (error) {
      showToast(toActionableErrorMessage(error), "error");
      logDebug(toActionableErrorMessage(error));
    }
  });
  renderAppealActionState();
});

resolveAppealButton.addEventListener("click", async () => {
  if (!selectedAppealId) { showToast(t("appealHandler.noSelection"), "info"); return; }
  await runWithBusyButton(resolveAppealButton, async () => {
    try {
      const validation = validateResolveAppealInput();
      if (!validation.valid) { setResolveValidationError(validation.message, validation.field); return; }
      resetResolveValidationFeedback();
      const body = await apiFetch(`/api/appeals/${selectedAppealId}/resolve`, headers, {
        method: "POST",
        body: JSON.stringify({
          passFailTotal: handlerPassFailTotalInput.value === "true",
          decisionReason: validation.decisionReason,
        }),
      });
      showToast(t("appealHandler.resolved"), "success");
      const resolvedId = body?.appeal?.id ?? selectedAppealId;
      const resolvedStatus = body?.appeal?.appealStatus ?? "RESOLVED";
      if (!getSelectedAppealStatuses().includes(resolvedStatus)) {
        latestAppealQueue = latestAppealQueue.filter((a) => a.id !== resolvedId);
        if (selectedAppealId === resolvedId) { setSelectedAppeal("", true); selectedAppealDetails = null; }
      } else {
        setSelectedAppeal(resolvedId, true);
      }
      renderAppealQueue();
      logDebug(body);
      await loadAppealQueue();
      if (selectedAppealId) await loadAppealDetails(selectedAppealId);
    } catch (error) {
      const validationMsg = toValidationErrorMessage(error);
      if (validationMsg) setResolveValidationError(validationMsg);
      else showToast(toActionableErrorMessage(error), "error");
      logDebug(toActionableErrorMessage(error));
    }
  });
  renderAppealActionState();
});

handlerDecisionReasonInput.addEventListener("input", () => {
  if (resolveValidationMessage.textContent) resetResolveValidationFeedback();
});

// ── Boot ───────────────────────────────────────────────────────────────────────

populateLocaleSelect();
setLocale(currentLocale);
enablePillArrowNavigation(mrStatusFilter);
enablePillArrowNavigation(appealStatusFilter);
applyRoleBasedVisibility();
updateReviewTabCounts();
renderReviewQueue();
renderManualReviewDetails(null);
resetOverrideInputs();
renderAppealQueue();
renderAppealHandlerDetails(null);
resetResolutionInputs();
loadVersion();
loadParticipantConsoleConfig();
