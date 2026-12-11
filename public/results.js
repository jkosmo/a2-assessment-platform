import { renderWorkspaceNavigationWithProfile } from "/static/workspace-nav.js";
import { formatPercent } from "/static/format-display.js";
import { installRowMoreMenus } from "/static/row-actions.js";
import { applyIdentityDefaults as delApplyIdentityDefaults } from "/static/identity-defaults.js";
import { showToast } from "/static/toast.js";
import { lagLokalisertRessurs } from "/static/localized-resource.js";
import { describeApiError } from "/static/api-error.js";
import { createDateTimeFormatter, intlLocale } from "/static/format-display.js";
const formatDateTime = createDateTimeFormatter(() => currentLocale, "—");
import { resolveInitialLocale } from "/static/i18n-locale.js";
import { escapeHtml as escapeHtmlR } from "/static/html-escape.js";
import { coursesToOffer } from "/static/course-option-filter.js";
import { localeLabels, supportedLocales, translations } from "/static/i18n/results-translations.js";
import { apiFetch, buildConsoleHeaders, getConsoleConfig, getAccessToken, fetchQueueCounts, applyNavReviewBadge } from "/static/api-client.js";
import { initConsentGuard } from "/static/consent-guard.js";
import { hideLoading, showLoading } from "/static/loading.js";
import { setHidden } from "/static/dom-visibility.js";
import { setTableEmpty } from "/static/table-empty.js";
import { saveCsvFile } from "/static/csv-file.js";
import {
  findMatchingPreset,
  resolveRoleSwitchState,
  resolveWorkspaceNavigationItems,
} from "/static/participant-console-state.js";

const output = document.getElementById("output");
const outputStatus = document.getElementById("outputStatus");
const debugOutputSection = document.getElementById("debugOutputSection");
const appVersionLabel = document.getElementById("appVersion");
const localeSelect = document.getElementById("localeSelect");
const rolesInput = document.getElementById("roles");
const workspaceNav = document.getElementById("workspaceNav");
const mockRolePresetContainer = document.getElementById("mockRolePresetContainer");
const mockRolePresetSelect = document.getElementById("mockRolePreset");
const mockRolePresetHint = document.getElementById("mockRolePresetHint");
const loadMeButton = document.getElementById("loadMe");
const filterCourseId = document.getElementById("filterCourseId");
const resultsSearch = document.getElementById("resultsSearch");
const resultsKpi = document.getElementById("resultsKpi");
const filterDateFrom = document.getElementById("filterDateFrom");
const filterDateTo = document.getElementById("filterDateTo");
const resultsMeta = document.getElementById("resultsMeta");
const completionBody = document.getElementById("completionBody");
const exportCompletionButton = document.getElementById("exportCompletion");
const exportPassRatesButton = document.getElementById("exportPassRates");
const participantBody = document.getElementById("participantBody");
const moduleDetailMeta = document.getElementById("moduleDetailMeta");

let currentLocale = resolveInitialLocale(supportedLocales);
let participantRuntimeConfig = {
  authMode: "mock",
  mockRolePresets: [],
  navigation: { items: [] },
  identityDefaults: {
    reportReader: {
      userId: "content-owner-1",
      email: "smo@company.com",
      name: "Platform Subject Matter Owner",
      department: "Learning",
      roles: ["REPORT_READER"],
    },
  },
};
let roleSwitchState = resolveRoleSwitchState(participantRuntimeConfig);
let selectedModuleRow = null;
let selectedCourseRow = null;


function t(key) {
  return translations[currentLocale]?.[key] ?? translations["en-GB"]?.[key] ?? key;
}

function tf(key, values = {}) {
  return t(key).replace(/\{(\w+)\}/g, (_, token) => String(values[token] ?? ""));
}

// #1046: `setMessage` er borte. Den var en LOKAL kopi — `cohort-status.js` hadde en nesten
// identisk — og den skrev til et felt som ble stående til noe annet overskrev det.
//
// ⚠️ Produkteierens innvending, og den er riktig: inline meldinger TAR PLASS, og plassen
// akkumulerer. En handling i grensesnittet har allerede en permanent virkning — feltet oppdateres,
// tabellen fylles. Å skrive «Resultater lastet» ved siden av en tabell som nettopp ble fylt, er å
// si det samme to ganger, og det ene av dem blir stående.
//
// Toast markerer at noe SKJEDDE, og forsvinner. Feil og advarsler auto-lukkes ikke i det hele tatt
// (`toast.js`, #601), så en feil brukeren må handle på blir stående til den bekreftes.

function log(data) {
  output.textContent = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  output.dataset.hasContent = "1";
}

function headers() {
  return buildConsoleHeaders({
    userId: document.getElementById("userId")?.value,
    email: document.getElementById("email")?.value,
    name: document.getElementById("name")?.value,
    department: document.getElementById("department")?.value,
    roles: rolesInput?.value,
    locale: currentLocale,
  });
}

function buildFilterParams() {
  const params = new URLSearchParams();
  const courseId = filterCourseId.value.trim();
  const moduleId = "";
  const dateFrom = filterDateFrom.value;
  const dateTo = filterDateTo.value;
  if (moduleId) params.set("moduleId", moduleId);
  if (courseId) params.set("courseId", courseId);
  if (dateFrom) params.set("dateFrom", dateFrom);
  if (dateTo) params.set("dateTo", dateTo);
  return params;
}

function pct(value) {
  return formatPercent(value);
}


function formatScore(value) {
  if (typeof value !== "number") return "—";
  return new Intl.NumberFormat(intlLocale(currentLocale), {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value);
}

// #1027: `localizeTitle` er borte. Den tolket lagringsformatet på klienten, med sin egen
// reservekjede — den samme klassen som ga #1022 to ulike svar på «hvilket språk viser vi».
//
// Alle tre feltene den ble brukt på kommer nå ferdig lokalisert fra serveren:
// `moduleTitle` fra completionReport.ts (fire steder) og `courseTitle` fra courseReport.ts.
// Å beholde parseren ville betydd at et lagringsformat som slipper gjennom, blir stille reparert
// på klienten med en annen regel enn serverens — og da ser ingen at serveren tok feil.

// #1046 J4: nøkkeltallene som én linje — antall moduler, avgjørelser, bestått-andel, fullføring.
// Flisene per modul er borte; bestått-andelen står som kolonne i tabellen under.
let latestPassRatesRows = [];
let latestCompletionRows = [];
function renderPassRates(rows) {
  latestPassRatesRows = rows ?? [];
  renderKpi();
}

function renderKpi() {
  if (!resultsKpi) return;
  const completion = latestCompletionRows;
  const pass = latestPassRatesRows;
  if (completion.length === 0 && pass.length === 0) { resultsKpi.innerHTML = ""; return; }
  const decisions = pass.reduce((n, r) => n + (r.decisionCount ?? 0), 0);
  const passed = pass.reduce((n, r) => n + (r.passCount ?? 0), 0);
  const total = completion.reduce((n, r) => n + (r.totalSubmissions ?? 0), 0);
  const completed = completion.reduce((n, r) => n + (r.completedSubmissions ?? 0), 0);
  const item = (value, label) => `<span><span class="kpi-value">${escapeHtmlR(String(value))}</span>${escapeHtmlR(label)}</span>`;
  resultsKpi.innerHTML = [
    item(completion.length, t("results.kpi.modules")),
    item(decisions, t("results.kpi.decisions")),
    item(decisions > 0 ? formatPercent(passed / decisions) : "—", t("results.kpi.passed")),
    item(total > 0 ? formatPercent(completed / total) : "—", t("results.kpi.completed")),
  ].join("");
}

function renderCompletion(passRatesRows, completionRows) {
  completionBody.innerHTML = "";
  latestCompletionRows = completionRows ?? [];
  renderKpi();

  const passRateByModule = new Map(passRatesRows.map((r) => [r.moduleId, r]));
  // #1046 B1: søket filtrerer radene på modulnavn (og id), i minnet, som på listesidene.
  const q = (resultsSearch?.value ?? "").trim().toLowerCase();
  const rows = (completionRows ?? []).filter((row) => !q || String(row.moduleTitle ?? "").toLowerCase().includes(q) || String(row.moduleId ?? "").toLowerCase().includes(q));
  if (selectedModuleRow && !rows.some((row) => row.moduleId === selectedModuleRow.moduleId)) {
    selectedModuleRow = null;
  } else if (selectedModuleRow) {
    // ⚠️ #1027: den valgte raden bar tittelen fra det øyeblikket den ble KLIKKET. Etter et
    // språkbytte ga det blandet språk i detaljlinja: «1 learners for Hendelseshåndtering».
    //
    // Fikset her, i den ene renderingen, i stedet for i de to stedene som SKRIVER linja. Å lappe
    // leserne ville betydd at neste leser av `selectedModuleRow.moduleTitle` arvet feilen på nytt.
    const fresh = rows.find((row) => row.moduleId === selectedModuleRow.moduleId);
    if (fresh) selectedModuleRow.moduleTitle = fresh.moduleTitle || selectedModuleRow.moduleId;
  }

  setTableEmpty(completionBody, rows.length === 0 ? t("results.completion.empty") : null);
  if (rows.length === 0) return;

  for (const row of rows) {
    const pr = passRateByModule.get(row.moduleId);
    const tr = document.createElement("tr");
    tr.className = selectedModuleRow?.moduleId === row.moduleId ? "is-selected" : "";
    tr.style.cursor = "pointer";
    tr.tabIndex = 0;

    const activateRow = async () => {
      selectedModuleRow = {
        moduleId: row.moduleId,
        moduleTitle: row.moduleTitle || row.moduleId,
      };
      renderCompletion(passRatesRows, completionRows);
      await loadModuleLearners();
    };

    tr.addEventListener("click", () => {
      void activateRow();
    });
    tr.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void activateRow();
      }
    });

    const titleCell = document.createElement("td");
    titleCell.className = "col-name";
    const titleButton = document.createElement("button");
    titleButton.type = "button";
    titleButton.className = "report-row-button";
    titleButton.textContent = row.moduleTitle || row.moduleId;
    titleButton.setAttribute("aria-pressed", selectedModuleRow?.moduleId === row.moduleId ? "true" : "false");
    titleButton.addEventListener("click", (event) => {
      event.stopPropagation();
      void activateRow();
    });
    titleCell.appendChild(titleButton);

    tr.appendChild(titleCell);
    for (const value of [
      row.totalSubmissions,
      row.completedSubmissions,
      row.underReviewSubmissions,
      pct(row.completionRate),
      pr ? pr.passCount : "—",
      pr ? pr.failCount : "—",
    ]) {
      const td = document.createElement("td");
      td.textContent = String(value);
      tr.appendChild(td);
    }
    // Bestått-andel med en liten stolpe, så kolonnen kan leses uten å lese tallene.
    const rateTd = document.createElement("td");
    if (pr && pr.passRate !== null && pr.passRate !== undefined) {
      const bar = document.createElement("span");
      bar.className = "rate-bar";
      bar.style.width = `${Math.round(Math.max(0, Math.min(1, pr.passRate)) * 60)}px`;
      rateTd.append(bar, document.createTextNode(pct(pr.passRate)));
    } else {
      rateTd.textContent = "—";
    }
    tr.appendChild(rateTd);
    // Alle forsøk, også dem som er tatt på nytt. De andre kolonnene teller personer (siste forsøk).
    const attemptsTd = document.createElement("td");
    attemptsTd.textContent = String(row.attempts ?? "—");
    tr.appendChild(attemptsTd);
    completionBody.appendChild(tr);
  }
}

function renderParticipants(rows) {
  participantBody.innerHTML = "";
  // Uten valgt modul står forklaringen alt i detaljlinja over; da bare skjules tabellen.
  const empty = !rows || rows.length === 0;
  setTableEmpty(participantBody, empty ? (selectedModuleRow ? t("results.participants.empty") : "") : null);
  if (empty) return;
  for (const row of rows) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtmlR(row.participantName ?? "—")}</td>
      <td>${escapeHtmlR(row.participantEmail)}</td>
      <td>${escapeHtmlR(row.participantDepartment ?? "—")}</td>
      <td>${escapeHtmlR(formatStatus(row.status))}</td>
      <td>${escapeHtmlR(formatScore(row.score))}</td>
      <td>${escapeHtmlR(formatDateTime(row.submittedAt))}</td>
    `;
    participantBody.appendChild(tr);
  }
}

// #1042: rapportene hentes gjennom den delte ressursen, som eier kappløpsvakta, enkeltflyten og
// regelen om at ingenting hentes før noe faktisk ER hentet.
//
// ⚠️ Den håndlagde utgaven her var en av tre ulike dybder på samme mønster (#1027): køene hadde
// alt, denne hadde alt, profilsiden manglet enkeltflyt. Det er den ujevnheten modulen fjerner.
const rapporter = lagLokalisertRessurs({
  hentSpråk: () => currentLocale,
  hent: () => {
    const params = buildFilterParams();
    return Promise.all([
      apiFetch(`/api/reports/pass-rates?${params}`, headers),
      apiFetch(`/api/reports/completion?${params}`, headers),
      apiFetch(`/api/reports/courses?${params}`, headers),
    ]);
  },
  tegn: async ([passRatesData, completionData, courseData]) => {
    renderPassRates(passRatesData.rows);
    renderCompletion(passRatesData.rows, completionData.rows);
    renderCourseReport(courseData.rows ?? []);
    await Promise.all([
      loadModuleLearners(),
      loadCourseLearners(),
    ]);
    log({ passRates: passRatesData, completion: completionData, courses: courseData });
  },
  påFeil: (error) => {
    // #983: reserven var hardkodet engelsk, og hovedveien viste serverens engelske setning.
    showToast(describeApiError(error, t).headline, "error");
    log(error);
  },
});

// #1058: fagansvarlig ser Resultater for egne kurs (tjeneren avgrenser).
const REPORT_READER_ROLES = ["ADMINISTRATOR", "REPORT_READER", "SUBJECT_MATTER_OWNER"];
function canReadReports() {
  const roles = String(rolesInput?.value ?? "").split(",").map((r) => r.trim().toUpperCase());
  return roles.some((r) => REPORT_READER_ROLES.includes(r));
}

async function loadResults() {
  // Samme rollesett som /api/reports er montert med (src/config/capabilities.ts). Uten tilgang vises
  // forklaringen der tabellen skulle stått — ikke en 403-toast nederst på sida.
  const noAccess = document.getElementById("resultsNoAccess");
  const allowed = canReadReports();
  setHidden(noAccess, allowed);
  for (const el of document.querySelectorAll("main > section.card:not(.mock-identity-card):not(#debugOutputSection), #resultsKpi, .list-filters-row, #resultsSearch")) setHidden(el, !allowed);
  if (!allowed) return;
  await rapporter.last();
}

async function exportCsv(type) {
  const params = buildFilterParams();
  params.set("type", type);
  params.set("format", "csv");
  const url = `/api/reports/export?${params}`;
  const today = new Date().toISOString().slice(0, 10);
  try {
    const token = await getAccessToken();
    const reqHeaders = headers();
    if (token) reqHeaders["Authorization"] = `Bearer ${token}`;
    const response = await fetch(url, { headers: reqHeaders });
    if (!response.ok) throw new Error(`Export failed: ${response.status}`);
    const blob = await response.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `results-${type}-${today}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (error) {
    showToast(describeApiError(error, t).headline, "error");
  }
}

function setLocale(locale) {
  currentLocale = supportedLocales.includes(locale) ? locale : "en-GB";
  localStorage.setItem("participant.locale", currentLocale);
  document.documentElement.lang = currentLocale;
  applyTranslations();

  // ⚠️ #1027: serveren baker inn språket når rapporten HENTES. Uten en ny henting oversetter
  // `applyTranslations` etikettene, mens modul- og kurstitlene i tabellen blir stående på det
  // forrige språket — engelsk side, norske titler.
  //
  // Nøyaktig samme feil som i vurderingskøene. Den fulgte med flyttingen av ansvaret til serveren:
  // klientparseren kjørte per rendering, så byttet slo inn av seg selv. Det gjør det ikke lenger.
  //
  // ⚠️ Hentingen ligger IKKE her. `setLocale` kalles også ved oppstart, og en bivirkning der
  // sendte kall av gårde før roller og token fantes — se review.js. `setLocale` setter språk.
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
  for (const el of document.querySelectorAll("[data-i18n-aria-label]")) {
    const key = el.getAttribute("data-i18n-aria-label");
    if (key) el.setAttribute("aria-label", t(key));
  }
  if (!selectedModuleRow && moduleDetailMeta) {
    moduleDetailMeta.textContent = t("results.participants.placeholder");
  }
  if (!selectedCourseRow && courseDetailMeta) {
    courseDetailMeta.textContent = t("results.courses.placeholder");
  }
  renderWorkspaceNavigation();
}

function populateLocaleSelect() {
  localeSelect.innerHTML = "";
  for (const locale of supportedLocales) {
    const option = document.createElement("option");
    option.value = locale;
    option.textContent = localeLabels[locale] ?? locale;
    if (locale === currentLocale) option.selected = true;
    localeSelect.appendChild(option);
  }
}

function renderRolePresetControl() {
  if (!roleSwitchState.enabled) {
    mockRolePresetContainer.hidden = true;
    return;
  }
  mockRolePresetContainer.hidden = false;
  mockRolePresetSelect.innerHTML = "";
  const manual = document.createElement("option");
  manual.value = "";
  manual.textContent = t("identity.rolePresetManual");
  mockRolePresetSelect.appendChild(manual);
  for (const preset of roleSwitchState.presets) {
    const option = document.createElement("option");
    option.value = preset;
    option.textContent = preset;
    mockRolePresetSelect.appendChild(option);
  }
  mockRolePresetSelect.value = findMatchingPreset(rolesInput.value, roleSwitchState.presets);
  mockRolePresetHint.textContent = t("identity.rolePresetHint");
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

function applyIdentityDefaults() {
  // #1046: se `/static/identity-defaults.js`. HVILKEN rolle som leses er flatens eget valg.
  delApplyIdentityDefaults(participantRuntimeConfig?.identityDefaults?.reportReader , rolesInput);
}

async function loadVersion() {
  try {
    const data = await apiFetch("/version", headers);
    if (appVersionLabel && data.version) appVersionLabel.textContent = `v${data.version}`;
  } catch {
    // ignore
  }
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
    };
    roleSwitchState = resolveRoleSwitchState(participantRuntimeConfig);
  } catch {
    roleSwitchState = resolveRoleSwitchState(participantRuntimeConfig);
  }

  document.body.classList.toggle("auth-entra", roleSwitchState.authMode === "entra");
  applyIdentityDefaults();
  renderRolePresetControl();

  if (roleSwitchState.authMode === "entra") {
    try {
      const me = await apiFetch("/api/me", headers);
      if (Array.isArray(me?.user?.roles) && me.user.roles.length > 0) {
        rolesInput.value = me.user.roles.join(",");
      }
    } catch {
      // nav renders with identity defaults
    }
  }

  renderWorkspaceNavigation();
  await initConsentGuard(headers, currentLocale);
  fetchQueueCounts(headers).then((counts) => applyNavReviewBadge(workspaceNav, counts));

  // #1046 (B5): rapportene henter seg selv, som alle andre lister. «Last resultater»-knappen var den
  // eneste lista som krevde et klikk. Første henting skjer HER, etter at identitetsskjemaet er fylt
  // (#541) — en tidligere henting ville sendt tom x-user-id og fått 403.
  await Promise.all([loadCourseOptions(), loadResults()]);
}

// Event listeners
localeSelect.addEventListener("change", () => {
  setLocale(localeSelect.value);
  // Bare når noe faktisk ER hentet — før første henting finnes det ingenting å oppdatere.
  rapporter.oppdaterVedSpråkbytte();
});

mockRolePresetSelect.addEventListener("change", () => {
  if (!mockRolePresetSelect.value || !roleSwitchState.enabled) return;
  rolesInput.value = mockRolePresetSelect.value;
  renderWorkspaceNavigation();
});

rolesInput.addEventListener("input", () => {
  const matching = findMatchingPreset(rolesInput.value, roleSwitchState.presets);
  mockRolePresetSelect.value = matching ?? "";
  renderWorkspaceNavigation();
});

// Filtrene virker med en gang (#1046 B5). Kurs og periode henter på nytt; søket filtrerer i minnet.
for (const felt of [filterCourseId, filterDateFrom, filterDateTo]) {
  felt?.addEventListener("change", () => loadResults());
}
resultsSearch?.addEventListener("input", () => renderCompletion(latestPassRatesRows, latestCompletionRows));

// #1046 J3: kursvelgeren — navn, ikke ID. #1058: fra rapport-API-et, som kjenner kallerens
// avgrensning — fagansvarlig får bare kursene hen eier.
// 2.202.0: som standard bare aktive kurs (publisert, ikke arkivert); avkrysningen viser alle (course-option-filter.js).
const filterCourseShowAll = document.getElementById("filterCourseShowAll");
let courseOptionRows = [];

function renderCourseOptions() {
  if (!filterCourseId) return;
  const current = filterCourseId.value;
  const offered = coursesToOffer(courseOptionRows, { showAll: filterCourseShowAll?.checked === true, selectedId: current });
  const options = offered.map((c) => {
    const mark = c.archived ? t("results.filters.archived") : c.published === false ? t("results.filters.unpublished") : "";
    return `<option value="${escapeHtmlR(c.id)}">${escapeHtmlR(c.title ?? c.id)}${mark ? ` (${escapeHtmlR(mark)})` : ""}</option>`;
  }).join("");
  filterCourseId.innerHTML = `<option value="">${escapeHtmlR(t("results.filters.allCourses"))}</option>${options}`;
  if (current) filterCourseId.value = current;
}

async function loadCourseOptions() {
  if (!filterCourseId) return;
  try {
    const data = await apiFetch("/api/reports/courses/options", headers);
    courseOptionRows = data.courses ?? [];
    renderCourseOptions();
  } catch {
    // Uten kursliste står «Alle kurs» igjen — rapporten virker fortsatt.
  }
}
// Avkrysningen tegner lista på nytt. Det valgte kurset står (se over), så rapporten hentes ikke på nytt.
filterCourseShowAll?.addEventListener("change", () => renderCourseOptions());
installRowMoreMenus();
exportCompletionButton.addEventListener("click", () => exportCsv("completion"));
exportPassRatesButton.addEventListener("click", () => exportCsv("pass-rates"));
// v1.2.24 (#358): scoped learner-level eksporter — bruker samme exportCsv-helper.
document.getElementById("exportModuleSummary")?.addEventListener("click", () => exportCsv("module-summary"));
document.getElementById("exportModuleLearners")?.addEventListener("click", () => exportCsv("module-learners"));
document.getElementById("exportCourseSummary")?.addEventListener("click", () => exportCsv("course-summary"));

loadMeButton?.addEventListener("click", async () => {
  try {
    const body = await apiFetch("/api/me", headers);
    log(body);
  } catch (error) {
    log(error);
  }
});

// --- Course report ---

const courseReportBody = document.getElementById("courseReportBody");
const courseLearnerBody = document.getElementById("courseLearnerBody");
const courseDetailMeta = document.getElementById("courseDetailMeta");
const exportCourseViewButton = document.getElementById("exportCourseView");
// Det tabellen viser akkurat nå. Tittelen følger radene, så fila ikke får navnet til et kurs som er valgt, men ikke hentet.
let courseLearnerView = { courseTitle: "", rows: [] };
exportCourseViewButton.addEventListener("click", exportCourseLearners);


function renderCourseReport(rows) {
  courseReportBody.innerHTML = "";
  if (selectedCourseRow && Array.isArray(rows) && !rows.some((row) => row.courseId === selectedCourseRow.courseId)) {
    selectedCourseRow = null;
  } else if (selectedCourseRow && Array.isArray(rows)) {
    // #1027: se `renderCompletion` — samme cache, samme blandede språk i detaljlinja.
    const fresh = rows.find((row) => row.courseId === selectedCourseRow.courseId);
    if (fresh) selectedCourseRow.courseTitle = fresh.courseTitle || selectedCourseRow.courseId;
  }
  const empty = !Array.isArray(rows) || rows.length === 0;
  setTableEmpty(courseReportBody, empty ? t("results.courses.empty") : null);
  if (empty) return;
  for (const row of rows) {
    const rate = typeof row.completionRate === "number" ? formatPercent(row.completionRate) : "-";
    const moduleList = Array.isArray(row.moduleBreakdown) && row.moduleBreakdown.length > 0
      ? row.moduleBreakdown.map((m) => {
          const mr = typeof m.passRate === "number" ? ` (${Math.round(m.passRate * 100)}%)` : "";
          return escapeHtmlR(m.moduleTitle) + mr;
        }).join("<br>")
      : `<span class="small" style="color:var(--color-text-soft)">${escapeHtmlR(t("results.courses.noModules"))}</span>`;
    const tr = document.createElement("tr");
    tr.className = selectedCourseRow?.courseId === row.courseId ? "is-selected" : "";
    tr.style.cursor = "pointer";
    tr.tabIndex = 0;

    const activateRow = async () => {
      selectedCourseRow = {
        courseId: row.courseId,
        courseTitle: row.courseTitle,
      };
      renderCourseReport(rows);
      await loadCourseLearners();
    };

    tr.addEventListener("click", () => {
      void activateRow();
    });
    tr.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void activateRow();
      }
    });

    const titleCell = document.createElement("td");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "report-row-button";
    button.textContent = row.courseTitle;
    button.setAttribute("aria-pressed", selectedCourseRow?.courseId === row.courseId ? "true" : "false");
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      void activateRow();
    });
    titleCell.appendChild(button);
    tr.appendChild(titleCell);

    for (const value of [
      row.enrolledParticipants,
      row.completedParticipants,
      rate,
    ]) {
      const td = document.createElement("td");
      td.textContent = String(value);
      tr.appendChild(td);
    }
    const moduleCell = document.createElement("td");
    moduleCell.style.fontSize = "11px";
    moduleCell.innerHTML = moduleList;
    tr.appendChild(moduleCell);
    courseReportBody.appendChild(tr);
  }
}

/** Tid på formen Excel leser som dato, i leserens egen tidssone. Tom når det ikke finnes noen. */
function spreadsheetDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Fila er tabellen på skjermen, ett kurs om gangen. «3/4» ville blitt en dato i Excel, derfor «3 av 4».
function exportCourseLearners() {
  const { courseTitle, rows } = courseLearnerView;
  const today = spreadsheetDateTime(new Date()).slice(0, 10);
  saveCsvFile(
    `${courseTitle.replace(/[\\/:*?"<>|]/g, "-")} ${today}.csv`,
    [
      t("results.courses.course"),
      t("results.participants.name"),
      t("results.participants.email"),
      t("results.participants.department"),
      t("results.courses.detail.status"),
      t("results.courses.detail.completedModules"),
      t("results.courses.detail.readSections"),
      t("results.participants.score"),
      t("results.courses.detail.latestActivityAt"),
    ],
    rows.map((row) => [
      courseTitle,
      row.participantName,
      row.participantEmail,
      row.participantDepartment,
      learnerStatusText(row),
      tf("results.courses.detail.ofTotal", { done: row.completedModules, total: row.totalModules }),
      tf("results.courses.detail.ofTotal", { done: row.readSections ?? 0, total: row.totalSections ?? 0 }),
      typeof row.score === "number" ? formatScore(row.score) : "",
      spreadsheetDateTime(row.latestActivityAt),
    ]),
  );
}

// #1145: et kursbevis registrert av administrator for et kurs tatt utenfor plattformen merkes ved statusen (ingen dato,
// ingen aktivitet). #1192 punkt 2: «Fullført» på et kursbevis for en eldre hovedversjon (den nye er frivillig uten ny frist) får
// versjonen, så raden ikke ser ut til å motsi fremdriften i den nye versjonen.
function learnerStatusText(row) {
  const status = formatStatus(row.status);
  if (row.completionSource === "external") return `${status} (${t("results.courses.detail.takenOutside")})`;
  if (row.status === "COMPLETED" && row.earlierCertificateVersion) {
    return `${status} (${tf("results.courses.detail.earlierVersion", { version: row.earlierCertificateVersion })})`;
  }
  return status;
}

function renderCourseLearners(rows, courseTitle = "") {
  courseLearnerBody.innerHTML = "";
  const empty = !Array.isArray(rows) || rows.length === 0;
  courseLearnerView = { courseTitle, rows: empty ? [] : rows };
  setHidden(exportCourseViewButton, empty);
  setTableEmpty(courseLearnerBody, empty ? (selectedCourseRow ? t("results.courses.detail.empty") : "") : null);
  if (empty) return;

  for (const row of rows) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtmlR(row.participantName ?? "—")}</td>
      <td>${escapeHtmlR(row.participantEmail)}</td>
      <td>${escapeHtmlR(row.participantDepartment ?? "—")}</td>
      <td>${escapeHtmlR(learnerStatusText(row))}</td>
      <td>${escapeHtmlR(`${row.completedModules}/${row.totalModules}`)}</td>
      <td>${escapeHtmlR(`${row.readSections ?? 0}/${row.totalSections ?? 0}`)}</td>
      <td>${escapeHtmlR(formatScore(row.score))}</td>
      <td>${escapeHtmlR(formatDateTime(row.latestActivityAt))}</td>
    `;
    courseLearnerBody.appendChild(tr);
  }
}

// Bare den siste hentingen teller: et nytt valg eller et nytt filter under hentingen skal ikke få et sent svar lagt over seg, og ikke bli fila.
let moduleLearnerRequest = 0;
let courseLearnerRequest = 0;

async function loadModuleLearners() {
  const request = ++moduleLearnerRequest;
  if (!selectedModuleRow) {
    moduleDetailMeta.textContent = t("results.participants.placeholder");
    renderParticipants([]);
    return;
  }

  const row = selectedModuleRow;
  const params = buildFilterParams();
  params.set("selectedModuleId", row.moduleId);
  try {
    const data = await apiFetch(`/api/reports/completion/details?${params}`, headers);
    if (request !== moduleLearnerRequest) return;
    moduleDetailMeta.textContent = tf("results.participants.selected", {
      title: row.moduleTitle,
      count: data.rows?.length ?? 0,
    });
    renderParticipants(data.rows ?? []);
  } catch (error) {
    if (request !== moduleLearnerRequest) return;
    moduleDetailMeta.textContent = describeApiError(error, t).headline;
    renderParticipants([]);
  }
}

async function loadCourseLearners() {
  const request = ++courseLearnerRequest;
  if (!selectedCourseRow) {
    courseDetailMeta.textContent = t("results.courses.placeholder");
    renderCourseLearners([]);
    return;
  }

  const course = selectedCourseRow;
  const params = buildFilterParams();
  params.set("selectedCourseId", course.courseId);
  try {
    const data = await apiFetch(`/api/reports/courses/details?${params}`, headers);
    if (request !== courseLearnerRequest) return;
    courseDetailMeta.textContent = tf("results.courses.selected", {
      title: course.courseTitle,
      count: data.rows?.length ?? 0,
    });
    renderCourseLearners(data.rows ?? [], course.courseTitle);
  } catch (error) {
    if (request !== courseLearnerRequest) return;
    courseDetailMeta.textContent = describeApiError(error, t).headline;
    renderCourseLearners([]);
  }
}

function formatStatus(status) {
  return t(`results.status.${status}`);
}

renderParticipants([]);
renderCourseReport([]);
renderCourseLearners([]);

// Init
if (debugOutputSection) debugOutputSection.hidden = new URLSearchParams(location.search).get("debug") !== "1";
populateLocaleSelect();
setLocale(currentLocale);
loadVersion();
loadParticipantConsoleConfig();
