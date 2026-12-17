import { createDateFormatter } from "./format-display.js";
import { copyHeaderNoteHtml, copyListNoteHtml } from "/static/copy-origin.js";
/** #1153: adressen til en modul, for «Kopi av». */
const moduleHref = (id) => `/admin-content/module/${encodeURIComponent(id)}/conversation`;
const formatDate = createDateFormatter(() => currentLocale);
import { escapeHtml } from "./html-escape.js";
import { moduleRevisionFromRow } from "./module-revision.js";
import { createListPage } from "./list-page.js";
import { lifecycleBadge, lifecycleOf, retentionLineHtml, versionChipHtml } from "./content-status-badge.js";
import { moduleVersionLabel, moduleVersionNumber } from "./version-label.js";
import {
  supportedLocales,
  localeLabels,
  translations as adminContentTranslations,
} from "/static/i18n/admin-content-translations.js";
import { resolveInitialLocale, createTranslator } from "/static/i18n-locale.js";
import {
  apiFetch,
  buildConsoleHeaders,
  getConsoleConfig,
  fetchQueueCounts,
  applyNavReviewBadge,
} from "/static/api-client.js";
import { initConsentGuard } from "/static/consent-guard.js";
import {
  resolveRoleSwitchState,
  resolveWorkspaceNavigationItems,
} from "/static/participant-console-state.js";
import { describeImportError } from "/static/import-error.js";
import { describeCueWarnings, describeRubricWarnings } from "/static/mcq-cue-warnings.js";
import { apiErrorCode, describeApiError } from "/static/api-error.js";
import { queueToast, showToast } from "/static/toast.js";
import { runWithBusyButton } from "/static/busy-button.js";
import { runWithWorkDialog } from "/static/work-dialog.js";
import { renderWorkspaceNavigationWithProfile } from "./workspace-nav.js";
import { confirmModuleArchive, confirmModuleDelete } from "./module-lifecycle-dialogs.js";
import { duplicateModuleCopy } from "./content-duplicate.js";
import {
  manglendeSpraak,
  medHullAv,
  oppdaterHullknapp,
  oversettManglende,
  oversettToast,
  spraakMerkeHtml,
  startOmdoping,
} from "/static/list-rename.js";

// ---------------------------------------------------------------------------
// i18n
// ---------------------------------------------------------------------------

let currentLocale = resolveInitialLocale(supportedLocales);

const translations = { ...adminContentTranslations[currentLocale], ...adminContentTranslations["en-GB"] };

const { t, tf } = createTranslator(adminContentTranslations, () => currentLocale);

// #972: fem toaster og fire tekstfelt her viste `err.message` — altså `"<status>: <hele
// JSON-kroppen>"` fra apiFetch. De norske `?? "Kunne ikke arkivere modul."`-fallbackene var død
// kode: apiFetch setter ALLTID `message`, så de kunne aldri kjøre. Nå slås KODEN opp.
// Forfatterflate, så diagnostikken beholdes i toastens detaljfelt.
function apiErrorToast(error) {
  const { headline, detail } = describeApiError(error, t);
  showToast(headline, "error", detail);
}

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

// ---------------------------------------------------------------------------
// DOM refs
// ---------------------------------------------------------------------------

const workspaceNav = document.getElementById("workspaceNav");
const localePicker = document.querySelector(".locale-picker");
const appVersionLabel = document.getElementById("appVersion");
const localeSelect = document.getElementById("localeSelect");
const libraryContent = document.getElementById("libraryContent");
const coursesPopover = document.getElementById("coursesPopover");
const coursesPopoverList = document.getElementById("coursesPopoverList");
const navKalibrering = document.getElementById("navKalibrering");
// Rydd upubliserte (kun ADMINISTRATOR).
const purgeUnpublishedBtn = document.getElementById("purgeUnpublishedBtn");
const purgeUnpublishedDialog = document.getElementById("purgeUnpublishedDialog");
const purgePreviewLoading = document.getElementById("purgePreviewLoading");
const purgePreviewBody = document.getElementById("purgePreviewBody");
const purgeDeleteCount = document.getElementById("purgeDeleteCount");
const purgeDeleteList = document.getElementById("purgeDeleteList");
const purgeSkipCount = document.getElementById("purgeSkipCount");
const purgeSkipList = document.getElementById("purgeSkipList");
const purgeSkipDetails = document.getElementById("purgeSkipDetails");
const purgeConfirmInput = document.getElementById("purgeConfirmInput");
const purgeConfirmBtn = document.getElementById("purgeConfirmBtn");
const purgeCancelBtn = document.getElementById("purgeCancelBtn");
const purgeError = document.getElementById("purgeError");

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let allModules = []; // siste hentede liste — slås opp av «Brukt i kurs»-popoveren.
// #1046: lista er den felles listesida (list-page.js). Her ligger bare oppskriften for moduler.
let listPage = null;

// ---------------------------------------------------------------------------
// Status badge helpers
// ---------------------------------------------------------------------------

// Bruk i18n-nøklene fra adminContent.promptDialog.certificationLevel{Basic,
// Intermediate,Advanced} i stedet for hardkodet engelsk. "Foundation" var dead-code —
// skjemaet aksepterer kun basic/intermediate/advanced.
const CERT_I18N_KEYS = {
  basic: "adminContent.promptDialog.certificationLevelBasic",
  intermediate: "adminContent.promptDialog.certificationLevelIntermediate",
  advanced: "adminContent.promptDialog.certificationLevelAdvanced",
};

function certBadge(level) {
  if (!level) return `<span class="cert-badge">—</span>`;
  // level kan være en literal string ("intermediate"), en JSON-encoded locale-object
  // (importerte moduler), eller en allerede-lokalisert streng fra serverens
  // localizeContentText. Vi normaliserer til enum-key og slår opp i18n; om vi ikke
  // klarer å normalisere, vis verdien som den er (fallback for legacy-data).
  let normalized = null;
  if (typeof level === "string") {
    const lower = level.toLowerCase().trim();
    if (lower in CERT_I18N_KEYS) {
      normalized = lower;
    } else if (lower.startsWith("{")) {
      // Locale-object lagret som JSON-string — prøv å parse og finne en kjent enum-verdi.
      try {
        const obj = JSON.parse(level);
        const candidates = Object.values(obj).filter(v => typeof v === "string");
        const match = candidates.find(v => v.toLowerCase().trim() in CERT_I18N_KEYS);
        if (match) normalized = match.toLowerCase().trim();
      } catch { /* fall through to raw display */ }
    }
  }
  const label = normalized ? t(CERT_I18N_KEYS[normalized]) : String(level);
  return `<span class="cert-badge">${escapeHtml(label)}</span>`;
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

// ---------------------------------------------------------------------------
// Lista (den felles listesida)
// ---------------------------------------------------------------------------

// #934 skive 5b: versjonen som er ute, i samme merke som i kurslista. En modul uten aktiv versjon har ikke noe å vise.
function moduleVersionChipHtml(m) {
  const label = moduleVersionLabel({ versionMajor: m.activeVersionMajor, versionMinor: m.activeVersionMinor, versionNo: m.activeVersionNo });
  return versionChipHtml(label, { className: "module-version-chip", title: t("library.versionChipTitle") });
}

function getListPage() {
  if (listPage) return listPage;
  listPage = createListPage({
    host: libraryContent,
    ids: { tbody: "libraryTableBody", search: "librarySearch", courseFilter: "libraryCourseFilter" },
    texts: {
      title: t("library.title"), lead: t("library.lead"),
      searchPlaceholder: t("library.searchPlaceholder"), searchLabel: t("library.searchLabel"), filterGroupLabel: t("library.filterGroupLabel"),
      courseFilterLabel: t("library.courseFilterLabel"), courseFilterAll: t("library.courseFilterAll"), courseFilterNone: t("library.courseFilterNone"),
      empty: t("library.empty"), emptyFiltered: t("library.emptyFiltered"), loadError: t("library.loadError"), more: t("form.more"),
    },
    headerActions: [
      // #894: oversettingen kommer ETTER omdøpingene, samlet. Tallet er antall elementer med hull,
      // så forfatteren ser hva knappen kommer til å gjøre før hen trykker.
      { id: "translateGapsBtn", label: tf("ui.lang.translateGaps", { count: 0 }) },
      { id: "importModulePackageBtn", label: t("library.importModule") },
      { id: "createModuleBtn", label: t("library.newModule"), kind: "primary" },
    ],
    headerExtraHtml: `<input id="importModulePackageFile" type="file" accept="application/json,.json" hidden />`,
    // #1046 B2: samme rekkefølge som Kurs og Seksjoner; modulens egen «Har upublisert utkast» sist.
    // Default «Aktive», så forfatterne lander på det som er aktuelt nå.
    // #460: «Har upublisert utkast» dekker både aldri publisert OG live med et nyere utkast —
    // regelen bor i matchesLifecycleFilter (content-status-badge.js), felles for alle listene.
    filters: {
      options: [["all", t("ui.filter.all")], ["active", t("ui.filter.active")], ["published", t("ui.filter.published")], ["archived", t("ui.filter.archived")], ["unpublished_draft", t("ui.filter.unpublishedDraft")]],
      initial: "active",
    },
    // #745: kursfilteret bygges av modulenes egne `courses`.
    courseFilter: { coursesOf: (m) => m.courses ?? [] },
    // #894: «bare de som mangler språk». Saken ber om et filter for det, fordi hullene skal kunne
    // finnes FØR publisering i stedet for oppdages etterpå.
    toggle: { id: "libraryGapsOnly", label: () => t("ui.lang.onlyGaps"), matches: (m) => manglendeSpraak(m).length > 0 },
    search: { matches: (m, q) => (m.title ?? "").toLowerCase().includes(q) || m.id.toLowerCase().includes(q) },
    sort: { key: "title", dir: "asc", locale: () => currentLocale },
    columns: [
      // #1153: «Kopi av «…»» og antallet kopier under navnet.
      { key: "title", label: t("ui.name"), className: "col-name", sortValue: (m) => m.title ?? "", render: (m) => escapeHtml(m.title ?? m.id) + copyListNoteHtml(m, { hrefFor: moduleHref, t, tf }) },
      // #894: hvilke språk tittelen MANGLER. Står ved siden av navnet fordi det er navnet det
      // gjelder — ikke modulens tilstand.
      { key: "lang", label: t("ui.lang.col"), className: "col-lang", sortValue: (m) => manglendeSpraak(m).length, render: (m) => spraakMerkeHtml(m, tf) },
      { key: "status", label: t("ui.status"), className: "col-status", render: (m, ctx) => lifecycleBadge(m, t, { versionChip: moduleVersionChipHtml(m) }) + (ctx.filter === "archived" ? retentionLineHtml(m, "module", t, currentLocale) : "") },
      { key: "level", label: t("ui.certLevel"), className: "col-level", render: (m) => certBadge(m.certificationLevel) },
      { key: "courses", label: t("library.col.usedInCourses"), className: "col-courses", sortValue: (m) => m.courseCount ?? 0, render: (m) => (m.courseCount > 0
        ? `<button class="course-count-btn" data-module-id="${escapeHtml(m.id)}" aria-label="${escapeHtml(tf("library.courseCountAria", { count: m.courseCount }))}">${m.courseCount}</button>`
        : `<span class="course-count-zero">0</span>`) },
      { key: "updatedAt", label: t("ui.lastChanged"), className: "col-updated", sortValue: (m) => m.updatedAt ?? "", render: (m) => formatDate(m.updatedAt) },
    ],
    rowId: (m) => m.id,
    actions: (m) => {
      const openConvUrl = `/admin-content/module/${encodeURIComponent(m.id)}/conversation`;
      const lifecycle = lifecycleOf(m);
      const isArchived = lifecycle === "archived";
      // #787 slice 5: eier/admin styrer om redigerings-/livssyklus-handlingene vises (speiler eierskaps-
      // vakta). Dupliser/Eksporter beholdes — de er lese-/kopi-handlinger som ikke vaktes av eierskap.
      // #1165: før svarte eksporten 403 for en annens modul, og «Dupliser» ga en rød melding. Nå er lesingen åpen (doc/DECISIONS.md),
      // og kopien eies av den som kopierer.
      const canManage = m.canManage !== false;
      const id = escapeHtml(m.id);
      const title = escapeHtml(m.title ?? m.id);
      // #459: Avpubliser bare for moduler som er aktivt publisert.
      const isPublished = lifecycle === "published" || lifecycle === "published_with_draft";
      // #1169 skive 3 (doc/DECISIONS.md 28.11.2026): Åpne · hovedhandlingen (Gjenopprett for en arkivert modul) · «Mer» i fast
      // rekkefølge (Døp om · Dupliser · Eksporter · Avpubliser · Arkiver / Slett). «Publiser» er en lenke til modulens hode, som
      // spør (skive 4a).
      const restoreBtn = canManage && isArchived ? `<button class="row-action-btn" data-action="restore" data-module-id="${id}" data-module-title="${title}">${escapeHtml(t("ui.action.restore"))}</button>` : "";
      // #1169 skive 4: Publiser (et lagret utkast som aldri er publisert) og Publiser utkastet (publisert, med en nyere lagring). Lenka
      // åpner modulen med `?publish=1`, og hodets publisering kjøres der, med sine spørsmål. Et tomt modulgrunnlag har ingenting å
      // publisere (ingen lagret versjon, `latestVersionNo` tomt). Tilstanden leses fra `lifecycle` (#1046 steg B).
      const publishLabel = !canManage ? "" : lifecycle === "published_with_draft" ? t("courses.draft.publishAction")
        : (lifecycle === "draft" && m.latestVersionNo != null ? t("ui.action.publish") : "");
      const publishLink = publishLabel ? `<a href="${openConvUrl}?publish=1" class="row-action-btn" data-action-link="publish">${escapeHtml(publishLabel)}</a>` : "";
      return {
        // #896 S3c: knappen sier hva den gjør — åpner modulen.
        // #1165 (produkteier 14.11.2026): også for den som ikke eier modulen. Modulsida viser den skrivebeskyttet.
        primary: [`<a href="${openConvUrl}" class="row-action-btn">${escapeHtml(t("ui.action.open"))}</a>`, restoreBtn || publishLink],
        more: [
        // #894: omdøping er en langt vanligere handling enn innholdsredigering, og krever ingen av
        // trinnene rundt. Egen knapp, ikke klikk på navnet — et klikk i raden åpner elementet.
        // #1151 skive 3c: ikke på en arkivert modul. Tjeneren avviser omdøpingen (`module_archived`), og «Dupliser» er
        // ikke lov på et arkivert element (produkteier 13.11) — tjeneren kan ikke skille en kopi fra en import, så sperren
        // er her. «Åpne» står: modulsida viser den arkiverte modulen skrivebeskyttet.
        canManage && !isArchived ? `<button class="row-action-btn" data-action="rename" data-module-id="${id}">${escapeHtml(t("ui.action.rename"))}</button>` : "",
        isArchived ? "" : `<button class="row-action-btn" data-action="duplicate" data-module-id="${id}">${escapeHtml(t("ui.action.duplicate"))}</button>`,
        `<button class="row-action-btn" data-action="export" data-module-id="${id}" data-module-title="${title}">${escapeHtml(t("ui.action.export"))}</button>`,
        // #1179: bare når tjeneren sier at noe kan forkastes (publisert, med et upublisert utkast over); ikke for en annens modul.
        canManage && !isArchived && m.discardable ? `<button class="row-action-btn" data-action="discard-draft" data-module-id="${id}" data-module-title="${title}">${escapeHtml(t("ui.action.discardDraft"))}</button>` : "",
        canManage && isPublished ? `<button class="row-action-btn" data-action="unpublish" data-module-id="${id}" data-module-title="${title}">${escapeHtml(t("ui.action.unpublish"))}</button>` : "",
        canManage && !isArchived ? `<button class="row-action-btn" data-action="archive" data-module-id="${id}" data-module-title="${title}">${escapeHtml(t("ui.action.archive"))}</button>` : "",
        // #705-UX: Slett vises kun for arkiverte moduler (terminal steg etter arkivering).
        canManage && isArchived ? `<button class="row-action-btn destructive" data-action="delete" data-module-id="${id}" data-module-title="${title}">${escapeHtml(t("ui.action.delete"))}</button>` : "",
        ],
        after: [canManage ? "" : `<span class="row-readonly-note" title="${escapeHtml(t("library.ownerOnlyHint"))}">${escapeHtml(t("ui.ownerOnly"))}</span>`],
      };
    },
    emptyHtml: () => `
      <div class="empty-state">
        <p class="empty-state-title">${escapeHtml(t("library.emptyTitle"))}</p>
        <p class="empty-state-text">${escapeHtml(t("library.emptyHint"))}</p>
        <button class="btn btn-primary" id="emptyCreateBtn">${escapeHtml(t("library.newModule"))}</button>
      </div>`,
    load: async () => {
      const data = await apiFetch(`/api/admin/content/modules/library?locale=${encodeURIComponent(currentLocale)}`, getHeaders);
      allModules = data.modules ?? [];
      return allModules;
    },
    // #1152 skive 4b-2: slettedatoen regnes bare når «Arkiverte» er valgt (produkteier 14.11.2026, etter stage 2.162.0).
    lazyFields: {
      filter: "archived",
      fields: ["retention"],
      load: async () => (await apiFetch(`/api/admin/content/modules/library?locale=${encodeURIComponent(currentLocale)}&includeRetention=1`, getHeaders)).modules ?? [],
    },
    onClick: (event) => {
      const btn = event.target.closest(".course-count-btn[data-module-id]");
      if (!btn) return false;
      showCoursesPopover(btn, btn.dataset.moduleId);
      return true;
    },
    describeError: (err) => apiErrorText(err),
    onAction: (action, id, btn, item) => {
      if (action === "rename") { omdopModulIRad(id, btn, item); return; }
      if (action === "discard-draft") { discardModuleDraftFromRow(item, btn); return; }
      handleTableClick(btn);
    },
    afterRender: () => {
      document.getElementById("createModuleBtn")?.addEventListener("click", openCreateDialog);
      document.getElementById("emptyCreateBtn")?.addEventListener("click", openCreateDialog);
      // #894: lytteren bindes én gang per full tegning, men HVILKE moduler den gjelder leses ved
      // klikk. Et filterbytte i mellomtiden skal ikke kunne sende oss over et annet sett.
      document.getElementById("translateGapsBtn")?.addEventListener("click", () => oversettManglendeTitler(modulerMedHull()));
    },
    // #894: tallet på knappen skal si hva den kommer til å gjøre. Et filterklikk tegner bare
    // tabellen, så etiketten hører her — ikke i afterRender, som da ikke kjører.
    afterTableRender: () => oppdaterOversettKnapp(),
  });
  return listPage;
}

// ---------------------------------------------------------------------------
// Table click handler
// ---------------------------------------------------------------------------

/**
 * #894: modulene i det SYNLIGE utvalget som mangler tittel på minst ett språk.
 *
 * ⚠️ Synlige, ikke alle innlastede. Lista står som regel på «Aktive»; en samlet oversetting som
 * også tok arkiverte moduler ville gjort mer enn knappen sier.
 */
function modulerMedHull() {
  return medHullAv(listPage?.visibleItems());
}

function oppdaterOversettKnapp() {
  oppdaterHullknapp("translateGapsBtn", modulerMedHull(), tf);
}

/**
 * #894: døp om modulen i raden. Lagrer på språket lista viser, og rører ikke de andre.
 *
 * ⚠️ De andre språkene blir STÅENDE med den gamle teksten — ikke tomme. Det er derfor lista både
 * viser hull og tilbyr samlet oversetting: en omdøping i ett språk gjør de andre utdaterte, og før
 * denne saken var det en tilstand ingenting sa fra om.
 */
async function omdopModulIRad(moduleId, btn, item) {
  const rad = btn?.closest("tr");
  if (!rad || !item) return;
  startOmdoping({
    rad,
    gjeldendeTittel: item.title ?? "",
    visningsspraak: currentLocale,
    spraakNavn: localeLabels[currentLocale] ?? currentLocale,
    tf,
    onCancel: () => getListPage().renderTable(),
    onSave: async (nyTittel, spraak) => {
      try {
        // #1177 skive 3: navnet skrives i utkastet; lista sender det den så (409 `module_changed` når noen har lagret siden).
        const svar = await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/title`, getHeaders, {
          method: "PATCH",
          body: JSON.stringify({ title: { [spraak]: nyTittel }, ...moduleRevisionFromRow(item) }),
        });
        showToast(t(svar?.draft ? "modules.renameSavedDraft" : "ui.rename.saved"), "success");
        await loadModules();
      } catch (err) {
        apiErrorToast(err);
        if (apiErrorCode(err) === "module_changed") await loadModules();
        else getListPage().renderTable();
      }
    },
  });
}

/** #894: oversett titlene som mangler språk — de synlige modulene, i én runde. */
async function oversettManglendeTitler(moduler) {
  if (moduler.length === 0) return;
  const knapp = document.getElementById("translateGapsBtn");
  if (knapp) knapp.disabled = true;
  try {
    const resultat = await oversettManglende(moduler, {
      visningsspraak: currentLocale,
      // Biblioteksraden bærer en OPPSLÅTT tittel — tjeneren har alt valgt språk for lista.
      kildetekstFor: (modul) => modul.title,
      oversett: (kropp) => apiFetch("/api/admin/content/titles/localize", getHeaders, {
        method: "POST",
        body: JSON.stringify(kropp),
      }),
      // ⚠️ Kildespråkets tekst sendes MED. Modulenes patch slår sammen på tjeneren, men grunnlaget
      // er TOMT når tittelen er lagret som ren streng — uten denne linja forsvinner originalen og
      // bare de nye språkene blir stående. Festet i `test/m2-list-rename-894.test.ts`.
      lagre: (modul, nye, kilde, kildetekst) => apiFetch(`/api/admin/content/modules/${encodeURIComponent(modul.id)}/title`, getHeaders, {
        method: "PATCH",
        body: JSON.stringify({ title: { [kilde]: kildetekst, ...nye }, ...moduleRevisionFromRow(modul) }),
      }),
    });
    await loadModules();
    showToast(...oversettToast(resultat, tf));
  } finally {
    // Ikke «false»: etter runden kan hullene være borte, og da skal knappen bli stående av.
    oppdaterOversettKnapp();
  }
}

function handleTableClick(btn) {
  if (!btn) return;
  const moduleId = btn.dataset.moduleId;
  const action = btn.dataset.action;
  if (action === "archive") archiveModule(moduleId, btn.dataset.moduleTitle ?? moduleId, btn);
  else if (action === "restore") restoreModule(moduleId, btn.dataset.moduleTitle ?? moduleId, btn);
  else if (action === "delete") deleteModuleFromRow(moduleId, btn.dataset.moduleTitle ?? moduleId, btn);
  else if (action === "duplicate") duplicateModule(moduleId, btn);
  else if (action === "export") exportModulePackage(moduleId, btn.dataset.moduleTitle ?? moduleId, btn);
  else if (action === "unpublish") unpublishModuleFromRow(moduleId, btn.dataset.moduleTitle ?? moduleId, btn);
}

// #705-UX: slett en arkivert modul (terminal). Vaktet i backend — blokkeres med forklarende
// melding hvis modulen brukes i et kurs eller et lagret kursutkast, eller har innleveringer eller
// sertifiseringer (#1152: hver grunn har sin kode, og teksten slås opp i `errors.api.*`).
async function deleteModuleFromRow(moduleId, moduleTitle, btn) {
  // #1168: sidas egen dialog, som kursets, i stedet for nettleserens spørreboks.
  if (!(await confirmModuleDelete({ title: moduleTitle, t, tf, returnFocusTo: btn }))) return;
  btn.disabled = true;
  try {
    await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}`, getHeaders, { method: "DELETE" });
    showToast(t("library.deleted"), "success");
    await loadModules();
  } catch (err) {
    apiErrorToast(err);
    btn.disabled = false;
  }
}

// #433 — per-row module export. Calls the versioned /export-package endpoint
// and downloads the envelope as JSON. Mirrors the course-list "Eksporter"
// behavior so authors have a consistent surface for both module + course
// portability without having to enter the advanced editor.
function exportModulePackage(moduleId, moduleTitle, btn) {
  return runWithBusyButton(btn, () => downloadModulePackage(moduleId, moduleTitle));
}

async function downloadModulePackage(moduleId, moduleTitle) {
  try {
    const body = await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/export-package`, getHeaders);
    const envelope = body?.envelope ?? null;
    if (!envelope) throw new Error(t("library.exportEmpty"));
    const safeTitle = String(moduleTitle ?? "module").replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "module";
    const filename = `module-${safeTitle}-${new Date().toISOString().slice(0, 10)}.json`;
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(tf("library.exported", { title: moduleTitle }));
  } catch (err) {
    const msg = apiErrorText(err);
    showToast(tf("adminContent.library.exportFailed", { reason: msg }), "error");
  }
}

// ---------------------------------------------------------------------------
// Archive / Restore
// ---------------------------------------------------------------------------

async function archiveModule(moduleId, moduleTitle, btn) {
  // #1168: sjekk først (kursene som holder modulen igjen), vis hva som skjer, og arkiver bare etter ja. Knappen er opptatt
  // mens forhåndsvisningen hentes (se confirmModuleArchive) og mens arkiveringen sendes.
  const answer = await confirmModuleArchive({ moduleId, title: moduleTitle, t, tf, apiFetch, getHeaders, returnFocusTo: btn });
  if (answer.error) {
    apiErrorToast(answer.error);
    return;
  }
  if (!answer.confirmed) return;
  btn.disabled = true;
  try {
    await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/archive`, getHeaders, { method: "POST" });
    showToast(t("library.archived"), "success");
    await loadModules();
  } catch (err) {
    // Noen kan ha lagt modulen inn i et kurs etter forhåndsvisningen: tjenerens grunn, oversatt, som før.
    apiErrorToast(err);
    btn.disabled = false;
  }
}

/** Gjenoppretting spør ikke, men sier hva som kom tilbake: modulen er et utkast og må publiseres igjen (#1168, som kurset). */
async function restoreModule(moduleId, moduleTitle, btn) {
  btn.disabled = true;
  try {
    await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/restore`, getHeaders, { method: "POST" });
    showToast(tf("library.restoredAsDraft", { title: moduleTitle }), "success");
    await loadModules();
  } catch (err) {
    apiErrorToast(err);
    btn.disabled = false;
  }
}

// #459: Avpubliser fra bibliotek-rad. Krever bekreftelse via window.confirm. POSTer til
// /unpublish-endepunktet.
async function unpublishModuleFromRow(moduleId, moduleTitle, btn) {
  if (!window.confirm(tf("library.unpublishConfirm", { title: moduleTitle }))) return;
  btn.disabled = true;
  try {
    await apiFetch(`/api/admin/content/modules/${encodeURIComponent(moduleId)}/unpublish`, getHeaders, { method: "POST" });
    showToast(tf("library.unpublishedToast", { title: moduleTitle }), "success");
    await loadModules();
  } catch (err) {
    apiErrorToast(err);
    btn.disabled = false;
  }
}

/**
 * #1179: «Forkast utkast» fra raden. Sender det raden så (`latestVersionNo`, `storedTitle`); har noen lagret siden, eller er det
 * ingenting å forkaste lenger, svarer tjeneren 409 `module_changed`, og lista hentes på nytt. Bekreftelsen nevner versjonen
 * deltakerne fortsatt ser, med samme nummer som merket i raden («v2.1»; eldre svar uten nummer: «v5»).
 */
async function discardModuleDraftFromRow(item, btn) {
  const discardable = item?.discardable ?? null;
  if (!item || !discardable) return;
  const version = moduleVersionNumber({ versionMajor: item.activeVersionMajor, versionMinor: item.activeVersionMinor }) ?? String(discardable.keepsVersionNo);
  if (!window.confirm(tf("modules.discardDraft.confirm", { version }))) return;
  if (btn) btn.disabled = true;
  try {
    await apiFetch(`/api/admin/content/modules/${encodeURIComponent(item.id)}/discard-draft`, getHeaders, {
      method: "POST",
      body: JSON.stringify(moduleRevisionFromRow(item)),
    });
    showToast(t("modules.discardDraft.done"), "success");
    await loadModules();
  } catch (err) {
    apiErrorToast(err);
    if (apiErrorCode(err) === "module_changed") await loadModules();
    else if (btn) btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Duplicate
// ---------------------------------------------------------------------------

// #348: «Dupliser» er en full strukturell kopi via export → import-pipelinen.
// Tidligere versjon kopierte kun rubric + promptTemplate, og lot taskText/MCQ/scenario
// være tomt — det matchet ikke det brukerne forventer av "Dupliser". Pipelinen gjør samme
// jobb som "Eksporter (.json) → Importer modul-pakke (.json)"-paret, bare bundlet i ett
// klikk uten å gå via filsystemet.
async function duplicateModule(moduleId, btn) {
  btn.disabled = true;
  const original = allModules.find(m => m.id === moduleId);
  const sourceTitle = original?.title ?? t("ui.kind.module");
  try {
    // #1169 skive 4: samme kopi som fra modulens hode (content-duplicate.js).
    await duplicateModuleCopy({ moduleId, apiFetch, getHeaders, t });
    showToast(tf("library.duplicatedToast", { title: sourceTitle }), "success");
    await loadModules();
  } catch (err) {
    apiErrorToast(err);
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Courses popover
// ---------------------------------------------------------------------------

function showCoursesPopover(anchor, moduleId) {
  const module = allModules.find(m => m.id === moduleId);
  if (!module) return;

  // #1173: tittelen og navnet sto på bokmål i HTML-en; de settes på sidens språk når lista åpnes.
  coursesPopover.setAttribute("aria-label", t("library.coursesPopoverAria"));
  const popoverTitle = coursesPopover.querySelector(".courses-popover-title");
  if (popoverTitle) popoverTitle.textContent = t("library.col.usedInCourses");
  coursesPopoverList.innerHTML = (module.courses ?? [])
    .map(c => `<li>${escapeHtml(c.title ?? c.id)}</li>`)
    .join("") || `<li><em>${escapeHtml(t("library.noCourses"))}</em></li>`;

  const rect = anchor.getBoundingClientRect();
  coursesPopover.style.top = `${rect.bottom + window.scrollY + 6}px`;
  coursesPopover.style.left = `${rect.left + window.scrollX}px`;
  coursesPopover.hidden = false;

  const close = (e) => {
    if (!coursesPopover.contains(e.target) && e.target !== anchor) {
      coursesPopover.hidden = true;
      document.removeEventListener("click", close, true);
    }
  };
  setTimeout(() => document.addEventListener("click", close, true), 0);
}

// ---------------------------------------------------------------------------
// Ny modul — #1046 A1 (produkteier 12.09, avgjørelse 1b): å lage nytt = åpne et tomt element, som
// kurs, seksjon og klasse. Dialogen med navn og nivå er borte; modulen lages på tjeneren ved første
// Lagre i arbeidsflaten (admin-content-shell.js, «new»).
// ---------------------------------------------------------------------------

function openCreateDialog() {
  window.location.href = "/admin-content/module/new/conversation";
}

// #1152 (QA-porten 4a): modulene forhåndsvisningen viste som «slettes». Sendes med ved bekreftelsen, og tjeneren sletter bare dem
// (og bare hvis de fortsatt er kandidater). En modul som ble laget mens dialogen sto åpen, er ikke vist, og slettes ikke.
let purgeShownModuleIds = null;

// Åpne purge-dialogen, hent kandidat-forhåndsvisning fra backend og tegn listene.
async function openPurgeDialog() {
  if (!purgeUnpublishedDialog) return;
  // #1173: dialogens faste tekst står i HTML-en; den oversettes her, på språket som gjelder når den åpnes.
  for (const node of purgeUnpublishedDialog.querySelectorAll("[data-i18n]")) {
    const key = node.getAttribute("data-i18n");
    if (key) node.textContent = t(key);
  }
  purgeShownModuleIds = null;
  purgePreviewLoading.hidden = false;
  purgePreviewBody.hidden = true;
  purgeError.hidden = true;
  purgeConfirmInput.value = "";
  purgeConfirmBtn.disabled = true;
  purgeUnpublishedDialog.showModal();
  try {
    const result = await apiFetch("/api/admin/content/modules/purge-unpublished/preview", getHeaders);
    const candidates = Array.isArray(result?.candidates) ? result.candidates : [];
    const toDelete = candidates.filter((c) => !c.reasonSkipped);
    const toSkip = candidates.filter((c) => c.reasonSkipped);
    purgeShownModuleIds = toDelete.map((c) => c.id);

    purgeDeleteCount.textContent = String(toDelete.length);
    purgeDeleteList.innerHTML = toDelete.length === 0
      ? `<li style="color:#666">${escapeHtml(t("library.purge.noCandidates"))}</li>`
      : toDelete.map((c) => `<li>${escapeHtml(c.title || c.id)}</li>`).join("");

    purgeSkipCount.textContent = String(toSkip.length);
    purgeSkipList.innerHTML = toSkip.map((c) =>
      `<li>${escapeHtml(c.title || c.id)} — ${escapeHtml(c.reasonSkipped)}</li>`
    ).join("");
    purgeSkipDetails.hidden = toSkip.length === 0;

    purgePreviewLoading.hidden = true;
    purgePreviewBody.hidden = false;
    // Hvis ingenting å slette, ikke aktiver bekreftelses-input.
    if (toDelete.length === 0) {
      purgeConfirmInput.disabled = true;
      purgeConfirmInput.placeholder = t("library.purge.nothing");
    } else {
      purgeConfirmInput.disabled = false;
      purgeConfirmInput.placeholder = "";
      purgeConfirmInput.focus();
    }
  } catch (error) {
    purgePreviewLoading.hidden = true;
    purgeError.hidden = false;
    purgeError.textContent = tf("library.purge.previewFailed", { reason: apiErrorText(error) });
  }
}

async function runPurge() {
  purgeError.hidden = true;
  purgeConfirmBtn.disabled = true;
  const originalLabel = purgeConfirmBtn.textContent;
  purgeConfirmBtn.textContent = t("library.purge.deleting");
  try {
    const result = await apiFetch("/api/admin/content/modules/purge-unpublished", getHeaders, {
      method: "POST",
      body: JSON.stringify({ confirmation: "SLETT", expectedModuleIds: purgeShownModuleIds ?? [] }),
    });
    const deleted = Array.isArray(result?.deleted) ? result.deleted.length : 0;
    const failed = Array.isArray(result?.failed) ? result.failed.length : 0;
    purgeUnpublishedDialog.close();
    if (failed > 0) {
      showToast(tf("library.purge.doneWithFailures", { deleted, failed }), "error");
    } else {
      showToast(tf("library.purge.done", { deleted }));
    }
    await loadModules();
  } catch (error) {
    purgeError.hidden = false;
    purgeError.textContent = tf("library.purge.failed", { reason: apiErrorText(error) });
    purgeConfirmBtn.disabled = false;
  } finally {
    purgeConfirmBtn.textContent = originalLabel;
  }
}

// ---------------------------------------------------------------------------
// Load modules
// ---------------------------------------------------------------------------

async function loadModules() {
  await getListPage().reload().catch(() => undefined);
}

// #1170 (QA-porten 2.201.0): modulens «← Tilbake til moduler» går ett steg tilbake (`history.back()`), og nettleseren kan da vise
// lista fra hurtigbufferen, uten modulen som nettopp ble laget, omdøpt, publisert eller arkivert. Hent lista på nytt.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) loadModules();
});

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
// Locale
// ---------------------------------------------------------------------------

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
    translatePurgeButton();
    loadModules();
  });
}

// #1173 (QA 2.176.0): knappen som åpner «Rydd upubliserte», sto på bokmål på alle språk. Dialogen selv oversettes når den åpnes.
function translatePurgeButton() {
  if (purgeUnpublishedBtn) purgeUnpublishedBtn.textContent = t("library.purge.open");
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
    const me = await initConsentGuard(getHeaders, currentLocale);
    activeUserRoles = Array.isArray(me?.user?.roles) ? me.user.roles : [];
  } catch {
    activeUserRoles = [];
  }

  buildLocaleSelector();
  renderWorkspaceNavigation();
  renderContentAreaNav();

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

  // Rydd upubliserte — kun ADMINISTRATOR ser knappen.
  if (purgeUnpublishedBtn) {
    const isAdmin = resolveActiveWorkspaceRoles().includes("ADMINISTRATOR");
    purgeUnpublishedBtn.hidden = !isAdmin;
    translatePurgeButton();
    purgeUnpublishedBtn.addEventListener("click", openPurgeDialog);
  }
  purgeCancelBtn?.addEventListener("click", () => purgeUnpublishedDialog?.close());
  purgeConfirmInput?.addEventListener("input", () => {
    purgeConfirmBtn.disabled = purgeConfirmInput.value.trim() !== "SLETT";
  });
  purgeConfirmBtn?.addEventListener("click", runPurge);

  // Import module package (#433). The visible button triggers a hidden file
  // input; on file pick: parse JSON, POST envelope to /modules/import,
  // navigate to the freshly-created module's advanced view. Using <button>
  // (not <label>) so .btn styling applies cleanly.
  // #1046: hodet tegnes av listesida, så lytterne delegeres fra verten (overlever ny tegning).
  libraryContent.addEventListener("click", (event) => {
    if (event.target.closest("#importModulePackageBtn")) document.getElementById("importModulePackageFile")?.click();
  });
  libraryContent.addEventListener("change", async (event) => {
    if (event.target?.id !== "importModulePackageFile") return;
    const importModulePackageBtn = document.getElementById("importModulePackageBtn");
    const target = event.target;
    const file = target?.files?.[0] ?? null;
    if (!file) return;
    try {
      const text = await file.text();
      let payload;
      try {
        payload = JSON.parse(text);
      } catch (parseError) {
        throw new Error(`Filen er ikke gyldig JSON: ${parseError instanceof Error ? parseError.message : "ukjent feil"}`);
      }
      // Friendly guard: a course package can't be imported here — point the author to the Kurs page
      // instead of surfacing the raw scope_mismatch 400 (#563-relatert UX-funn).
      if (payload?.scope === "course") {
        throw new Error(t("library.importIsCourse"));
      }
      // #896: importerte moduler skal alltid lande som UTKAST — publisering er en eksplisitt
      // handling forfatteren gjør etter gjennomgang, på samme måte som ved kursimport. Uten
      // autoPublish:false gikk en pakke rett live så snart kilden hadde vært publisert, før noen
      // hadde sett på den i denne installasjonen.
      const result = await runWithWorkDialog(t("adminContent.work.importModule"), () => apiFetch("/api/admin/content/modules/import", getHeaders, {
        method: "POST",
        body: JSON.stringify({ payload, mode: "createNew", autoPublish: false }),
      }), { detail: t("adminContent.work.detail") });
      if (!result?.moduleId) throw new Error(t("library.importNoId"));
      // #1119: i kø, ikke vist — siden byttes i neste linje, og en vist melding forsvant med den.
      // Spørsmål der svaret kan røpe seg, og kriterier uten beskrevet skala (#1122), følger med.
      const cue = describeCueWarnings(result.cueWarnings, t, tf);
      const rubric = describeRubricWarnings(result.rubricWarnings, t, tf);
      const detail = [
        cue.length > 0 ? `${t("mcqCue.heading")} ${cue.join(" ")}` : "",
        rubric.length > 0 ? `${t("rubricCheck.heading")} ${rubric.join(" ")}` : "",
      ].filter(Boolean).join(" ");
      queueToast(t("library.imported"), detail ? "warning" : "info", detail);
      // Land i arbeidsrommet: der er publiseringsgaten med «Oversett det som mangler» (#896).
      window.location.href = `/admin-content/module/${encodeURIComponent(result.moduleId)}/conversation`;
    } catch (error) {
      // #937: samme lesbare feil som seksjonsimporten, via den delte oversetteren.
      const d = describeImportError(error, {
        notAnEnvelope: t("adminContent.library.importNotAnEnvelope"),
      }, t);
      showToast(tf("adminContent.library.importFailed", { reason: d.headline }), "error", d.detail);
      // #458: toast har role="alert" så SR annonserer feilen. I tillegg flytter
      // vi fokus tilbake til importbtn så tastatur-bruker kan re-trigge uten å Tab-e fra
      // den (nå tomme) file-input-en.
      importModulePackageBtn?.focus();
    } finally {
      target.value = "";
    }
  });

  // Close popover on Escape
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !coursesPopover.hidden) coursesPopover.hidden = true;
  });

  await loadModules();
}

init();
