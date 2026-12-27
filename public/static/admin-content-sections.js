import {
  supportedLocales,
  localeLabels,
  translations as adminContentTranslations,
} from "/static/i18n/admin-content-translations.js";
import { pickLocalizedText, resolveInitialLocale, createTranslator } from "/static/i18n-locale.js";
import { copyHeaderNoteHtml, copyListNoteHtml } from "/static/copy-origin.js";
/** #1153: adressen til en seksjon, for «Kopi av». */
const sectionHref = (id) => `/admin-content/sections?id=${encodeURIComponent(id)}`;
import { apiFetch, buildConsoleHeaders, getConsoleConfig, hydrateContentAssetImages } from "/static/api-client.js";
import { initConsentGuard } from "/static/consent-guard.js";
// #1046 C5: samme datohjelper som Moduler og Kurs («28. aug. 2026»), ikke «28.8.2026».
import { createDateFormatter, createDateTimeFormatter } from "/static/format-display.js";
const formatDate = createDateFormatter(() => currentLocale);
// #1163: stripens tidspunkt, som kursets («Utkast lagret 15.11.2026, 14:05»).
const formatDateTime = createDateTimeFormatter(() => currentLocale, "");
import { resolveWorkspaceNavigationItems } from "/static/participant-console-state.js";
import { renderWorkspaceNavigationWithProfile } from "./workspace-nav.js";
import { describeImportError } from "/static/import-error.js";
import { apiErrorCode, describeApiError } from "/static/api-error.js";
import { showToast } from "/static/toast.js";
import { runWithBusyButton } from "/static/busy-button.js";
import { describeAltWarnings } from "/static/mcq-cue-warnings.js";
import { runWithWorkDialog } from "/static/work-dialog.js";
import { lifecycleStatusBadge, lifecycleBadge, lifecycleOf, retentionLineHtml, versionChipHtml } from "/static/content-status-badge.js";
import { renderOwnerPanel } from "/static/owner-panel.js";
import { sanitizeSectionHtml } from "/static/sanitize.js";
import { createListPage } from "/static/list-page.js";
import { setHidden } from "/static/dom-visibility.js";
import { confirmSectionArchive, confirmSectionDelete } from "/static/module-lifecycle-dialogs.js";
import { duplicateSectionCopy } from "/static/content-duplicate.js";
import { missingAssetsNotice } from "/static/export-missing-assets.js";
import {
  lagretTittelkart,
  manglendeSpraak,
  medHullAv,
  oppdaterHullknapp,
  oversettManglende,
  oversettToast,
  spraakMerkeHtml,
  startOmdoping,
} from "/static/list-rename.js";
import { createFormPage, formPageTexts } from "/static/form-page.js";
import { OVER_LIST_KEY, goBackToCourse, isOverList, markIfOverCourse } from "/static/return-to.js";
import { changedFieldTranslations, parseLocalizedMap } from "/static/admin-content-localized-copy.js";
import {
  SECTION_EDITOR_LOCALES,
  nonEmptyLocales,
  hasSavableContent,
  detectSectionRoute,
  sectionRevisionFields,
  showsSectionDraftLine,
  sectionGapFill,
} from "/static/admin-content-sections-state.js";

// ---------------------------------------------------------------------------
// Section editor (U1 / #488). Library of reusable course learning sections.
// ---------------------------------------------------------------------------

const EDITOR_LOCALES = SECTION_EDITOR_LOCALES;


let currentLocale = resolveInitialLocale(supportedLocales);

// Seksjonssidas egne ord ligger under sections.* i den delte oversettelsesfila (#1046 punkt 3).
const L = (key) => t(`sections.${key}`);

// #916: render the publish gate's blockers from `field` + `missingLocales`, never from `message`.
// The server's message is English; this page runs in three languages, and the author needs to read
// which field is missing which language — not a leaked internal string. Same contract as the module
// gate (see doc/FEATURE_SURFACE_MAP.md § 18).
function translationGateMessage(prefixKey, issues) {
  const parts = (issues ?? [])
    .filter((issue) => issue && issue.field && Array.isArray(issue.missingLocales) && issue.missingLocales.length > 0)
    .map((issue) => {
      const field = L(`field${issue.field.charAt(0).toUpperCase()}${issue.field.slice(1)}`);
      const locales = issue.missingLocales.map((code) => localeLabels[code] ?? code).join(", ");
      return `${field} (${locales})`;
    });
  if (parts.length === 0) return null;
  return `${L(prefixKey)} ${parts.join("; ")}. ${L("gateHint")}`;
}

// The gate's issues ride along on the thrown error's parsed body (api-client attaches `.body`).
function gateIssuesFrom(error) {
  const issues = error?.body?.issues;
  return Array.isArray(issues) ? issues : [];
}
const { t, tf } = createTranslator(adminContentTranslations, () => currentLocale);
const tNav = t;

// #972/#965: syv toaster og to tomtilstander sto på `err?.message ?? "Error"`. Publiseringsgaten
// var alt kodet riktig her (`translationGateMessage` over) — alt ANNET, blant annet eierskapsvaktas
// 403, gikk rått ut. Samme flate, to regler. Nå går restene gjennom den delte kodetabellen.
//
// LABELS eier denne sidens egen ordlyd; feilKODENE bor i den delte bunten, så `tNav` er oppslaget.
function apiErrorToast(error) {
  const { headline, detail } = describeApiError(error, tNav);
  showToast(headline, "error", detail);
}

function apiErrorText(error) {
  return describeApiError(error, tNav).headline;
}

let participantRuntimeConfig = {};
let _headerValues = {};
let activeUserRoles = [];

// Workspace nav items are filtered by the signed-in user's roles. Prefer live /api/me roles; fall
// back to mock identityDefaults; finally SUBJECT_MATTER_OWNER so the top nav is never empty (in prod
// identityDefaults is undefined, so passing "" hid every role-gated nav item).
function resolveActiveWorkspaceRoles() {
  if (Array.isArray(activeUserRoles) && activeUserRoles.length > 0) return activeUserRoles;
  const defaults = participantRuntimeConfig?.identityDefaults?.contentAdmin ?? participantRuntimeConfig?.identityDefaults ?? {};
  return Array.isArray(defaults.roles) && defaults.roles.length > 0 ? defaults.roles : ["SUBJECT_MATTER_OWNER"];
}
function getHeaders() { return _headerValues; }

const pageContent = document.getElementById("pageContent");
const workspaceNav = document.getElementById("workspaceNav");
const localePicker = document.querySelector(".locale-picker");
const localeSelect = document.getElementById("localeSelect");
const navKalibrering = document.getElementById("navKalibrering");
const appVersionLabel = document.getElementById("appVersion");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Localized stored values arrive as JSON strings ({locale:value}) or plain text.
function parseLocalized(raw) {
  const out = { nb: "", nn: "", "en-GB": "" };
  if (typeof raw !== "string" || raw.length === 0) return out;
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      for (const loc of EDITOR_LOCALES) if (typeof parsed[loc] === "string") out[loc] = parsed[loc];
      return out;
    } catch { /* fall through */ }
  }
  out[currentLocale] = raw;
  return out;
}

function displayTitle(rawTitle) {
  const t = parseLocalized(rawTitle);
  return pickLocalizedText(t, currentLocale) || "(uten tittel)";
}

// ---------------------------------------------------------------------------
// Routing: list vs editor (?id=… or ?new)
// ---------------------------------------------------------------------------

function detectRoute() {
  return detectSectionRoute(window.location.search);
}

function goTo(view, sectionId, { returnTo } = {}) {
  // ⚠️ #1052: `returnTo` må BÆRES VIDERE. Lagring og intern navigasjon kaller goTo, og uten dette
  // ville opphavet forsvunnet ved første lagring — forfatteren kom inn fra et kurs, lagret, og
  // hadde plutselig bare lista igjen.
  // #1170: «Dupliser» sender `returnTo: null` — kopien står ikke i kurset.
  const route = detectRoute();
  const opphav = returnTo === undefined ? route.returnTo : returnTo;
  const hale = opphav ? `returnTo=${encodeURIComponent(opphav)}` : "";
  const base = view === "list"
    ? "/admin-content/sections"
    : sectionId
      ? `/admin-content/sections?id=${encodeURIComponent(sectionId)}`
      : "/admin-content/sections?new";
  const url = hale ? `${base}${base.includes("?") ? "&" : "?"}${hale}` : base;
  // #1170: et element åpnet fra lista ligger rett over den. Da gjør appens tilbake `history.back()` (goBackFromEditor). En ny
  // oppføring får ellers ingen merker: kurset (return-to.js) ligger ikke rett under den.
  const fromList = route.view === "list" && view === "editor";
  history.pushState(fromList ? { [OVER_LIST_KEY]: true } : {}, "", url);
  renderRoute();
}

// ---------------------------------------------------------------------------
// List view
// ---------------------------------------------------------------------------

function statusBadge(status) {
  // #705: shared 3-state badge + i18n (same vocabulary as course/module lists).
  // NB: this file's admin-translations accessor is `tNav`, not `t`.
  return lifecycleStatusBadge(status, tNav);
}

// #1046: lista er den felles listesida (list-page.js). Her ligger bare oppskriften for seksjoner.
let allSections = []; // siste hentede liste — slås opp av «Brukt i kurs»-popoveren.
let listPage = null;

// #705-UX(G): popover som viser hvilke kurs en seksjon brukes i (likt modul-biblioteket).
function showSectionCoursesPopover(anchor, sectionId) {
  const section = allSections.find((s) => s.id === sectionId);
  if (!section) return;
  document.getElementById("sectionCoursesPopover")?.remove();
  const pop = document.createElement("div");
  pop.id = "sectionCoursesPopover";
  pop.className = "courses-popover";
  pop.setAttribute("role", "dialog");
  const items = (section.courses ?? []).map((c) => `<li>${escapeHtml(c.title ?? c.id)}</li>`).join("")
    || `<li><em>${escapeHtml(L("noCourses"))}</em></li>`;
  pop.innerHTML = `<p class="courses-popover-title">${escapeHtml(L("coursesPopoverTitle"))}</p><ul class="courses-popover-list">${items}</ul>`;
  document.body.appendChild(pop);
  const rect = anchor.getBoundingClientRect();
  pop.style.top = `${rect.bottom + window.scrollY + 6}px`;
  pop.style.left = `${rect.left + window.scrollX}px`;
  const close = (e) => {
    if (!pop.contains(e.target) && e.target !== anchor) {
      pop.remove();
      document.removeEventListener("click", close, true);
    }
  };
  setTimeout(() => document.addEventListener("click", close, true), 0);
}

function getListPage() {
  if (listPage) return listPage;
  listPage = createListPage({
    host: pageContent,
    // #1155: en treg liste tegnes ikke over en seksjon som er åpnet i mellomtiden (tilbake og fram mens lista laster).
    stillShown: () => detectRoute().view !== "editor",
    ids: { tbody: "sectionsTableBody", search: "sectionsSearch", courseFilter: "sectionCourseFilter" },
    // Tekstene som funksjon: sida har språkvelger, og neste tegning skal bruke det nye språket.
    texts: () => ({
      title: L("heading"), lead: L("lead"),
      searchPlaceholder: L("searchPlaceholder"), searchLabel: L("searchLabel"),
      filterGroupLabel: L("heading"),
      courseFilterLabel: L("courseFilterLabel"), courseFilterAll: L("courseFilterAll"), courseFilterNone: L("courseFilterNone"),
      empty: L("empty"), emptyFiltered: L("empty"), more: t("form.more"), loadError: L("loadError"),
    }),
    headerActions: () => [
      // #894: samme knapp som på Moduler — oversettingen kommer ETTER omdøpingene, samlet, og
      // tallet sier hvor mange av de synlige seksjonene den vil ta.
      { id: "translateGapsBtn", label: tf("ui.lang.translateGaps", { count: 0 }) },
      { id: "importSectionBtn", label: L("importSection") },
      { id: "newSectionBtn", label: L("newSection"), kind: "primary" },
    ],
    headerExtraHtml: `<input type="file" id="importSectionFile" accept="${SECTION_FILE_ACCEPT}" hidden>`,
    filters: {
      options: () => [["all", L("filterAll")], ["active", L("filterActive")], ["published", L("filterPublished")], ["archived", L("filterArchived")]],
      initial: "active",
    },
    // #745: kursfilteret bygges av seksjonenes `courses`.
    courseFilter: { coursesOf: (s) => s.courses ?? [] },
    // #894: «bare de som mangler språk» — samme bryter som på Moduler.
    toggle: { id: "sectionsGapsOnly", label: () => t("ui.lang.onlyGaps"), matches: (s) => manglendeSpraak(s).length > 0 },
    // #1046 B1: søk på navn (alle språk) og ID, som på Moduler.
    search: { matches: (s, q) => Object.values(parseLocalized(s.title)).some((v) => String(v ?? "").toLowerCase().includes(q)) || String(s.id).toLowerCase().includes(q) },
    sort: { key: "title", dir: "asc", locale: () => currentLocale },
    columns: () => [
      // #1153: «Kopi av «…»» og antallet kopier under navnet.
      { key: "title", label: L("colTitle"), className: "col-title", sortValue: (s) => displayTitle(s.title), render: (s) => escapeHtml(displayTitle(s.title)) + copyListNoteHtml(s, { hrefFor: sectionHref, t, tf }) },
      // #894: hvilke språk tittelen MANGLER. Ved siden av navnet, fordi det er navnet det gjelder.
      { key: "lang", label: t("ui.lang.col"), className: "col-lang", sortValue: (s) => manglendeSpraak(s).length, render: (s) => spraakMerkeHtml(s, tf) },
      // #1046 steg B/C8: «Nyere utkast»-brikken følger med når tjeneren sier published_with_draft.
      // #1171: versjonen som brikke ved merket, som for kurs og modul (før egen kolonne, og «v1» også for et utkast som aldri er
      // publisert). `versionNo` er den publiserte versjonen fra tjeneren; uten den er det ingen brikke.
      { key: "status", label: L("colStatus"), className: "col-status", render: (s, ctx) => lifecycleBadge(s, tNav, { versionChip: sectionVersionChipHtml(s.versionNo) }) + (ctx.filter === "archived" ? retentionLineHtml(s, "section", tNav, currentLocale) : "") },
      { key: "courses", label: L("colCourses"), className: "col-courses", sortValue: (s) => Number(s.courseCount ?? 0), render: (s) => {
        const courseCount = Number(s.courseCount ?? 0);
        return courseCount > 0
          ? `<button class="course-count-btn" data-id="${escapeHtml(s.id)}" aria-label="${courseCount}">${courseCount}</button>`
          : `<span class="course-count-zero">0</span>`;
      } },
      { key: "updatedAt", label: L("colUpdated"), className: "col-updated", sortValue: (s) => s.updatedAt ?? "", render: (s) => escapeHtml(formatDate(s.updatedAt)) },
    ],
    rowId: (s) => s.id,
    actions: (s) => {
      const lifecycle = lifecycleOf(s);
      const id = escapeHtml(s.id);
      // #787 slice 5: skjul livssyklus og «Døp om» for innhold brukeren ikke eier (og ikke er admin for) — samme
      // regel som eierskaps-vakta, så vi ikke viser knapper som gir 403. «Åpne» står for alle (#1180).
      const canManage = s.canManage !== false;
      const isLive = lifecycle === "published" || lifecycle === "published_with_draft";
      // #1095: en publisert seksjon med en nyere, upublisert versjon (lagt klar av en kursoppdatering,
      // eller en lagring publiseringsporten holdt tilbake) fikk bare «Avpubliser». Nå kan den nye
      // versjonen publiseres herfra; serveren aktiverer den nyeste versjonen.
      const publishNew = lifecycle === "published_with_draft"
        ? `<button class="row-action-btn" data-action="publish-new" data-id="${id}">${escapeHtml(L("publishNewVersion"))}</button>`
        : "";
      const publishToggle = lifecycle === "archived" ? ""
        : isLive
          ? `<button class="row-action-btn" data-action="unpublish" data-id="${id}">${escapeHtml(L("unpublish"))}</button>`
          : `<button class="row-action-btn" data-action="publish" data-id="${id}">${escapeHtml(L("publish"))}</button>`;
      const archiveToggle = lifecycle === "archived"
        ? `<button class="row-action-btn" data-action="restore" data-id="${id}">${escapeHtml(L("restore"))}</button>`
        : `<button class="row-action-btn" data-action="archive" data-id="${id}">${escapeHtml(L("archive"))}</button>`;
      // #1046 (produkteier 12.09): samme logikk som Moduler — Dupliser og Eksporter er lese-/kopihandlinger
      // og finnes også for den som ikke eier seksjonen. «Slett» er ute av lista (D3) og ligger inne på den
      // arkiverte seksjonen.
      // #1151 skive 3c: en arkivert seksjon kan ikke endres (`section_archived`), og «Dupliser» er ikke lov på et arkivert
      // element (produkteier 13.11). «Åpne» (`sections.edit`) står: redigereren viser den skrivebeskyttet.
      const archived = lifecycle === "archived";
      // #1169 skive 3 (doc/DECISIONS.md 28.11.2026): Åpne · hovedhandlingen (Publiser, Publiser utkastet, Gjenopprett) · «Mer» i fast
      // rekkefølge (Døp om · Dupliser · Eksporter · Avpubliser · Arkiver / Slett). «Slett» står nå også i lista for en arkivert
      // seksjon, som for kurs, moduler og klasser (før bare i den åpnede seksjonen, #1046 D3).
      const primaryAction = !canManage ? "" : archived ? archiveToggle : isLive ? publishNew : publishToggle;
      return {
        primary: [
          // #1180: «Åpne» også for den som ikke eier seksjonen, som for kurs og moduler (#1165). Redigereren viser den
          // skrivebeskyttet; skriverutene er vaktet på tjeneren.
          `<button class="row-action-btn" data-action="edit" data-id="${id}">${escapeHtml(L("edit"))}</button>`,
          primaryAction,
        ],
        more: [
          // #894: å døpe om er ikke å redigere innholdet, og skal ikke koste en tur gjennom editoren.
          canManage && !archived ? `<button class="row-action-btn" data-action="rename" data-id="${id}">${escapeHtml(t("ui.action.rename"))}</button>` : "",
          archived ? "" : `<button class="row-action-btn" data-action="duplicate" data-id="${id}">${escapeHtml(L("duplicate"))}</button>`,
          `<button class="row-action-btn" data-action="export" data-id="${id}">${escapeHtml(L("exportSection"))}</button>`,
          // #1179: bare når tjeneren sier at noe kan forkastes (publisert, med et upublisert utkast over).
          canManage && !archived && s.discardable ? `<button class="row-action-btn" data-action="discard-draft" data-id="${id}">${escapeHtml(t("ui.action.discardDraft"))}</button>` : "",
          canManage && isLive ? publishToggle : "",
          canManage && !archived ? archiveToggle : "",
          canManage && archived ? `<button class="row-action-btn destructive" data-action="delete" data-id="${id}">${escapeHtml(L("del"))}</button>` : "",
        ],
        after: [canManage ? "" : `<span class="row-readonly-note" title="${escapeHtml(L("readonlyHint"))}">${escapeHtml(L("readonly"))}</span>`],
      };
    },
    load: async () => {
      const data = await apiFetch("/api/admin/content/sections", getHeaders);
      allSections = data.sections ?? [];
      return allSections;
    },
    // #1152 skive 4b-2: slettedatoen regnes bare når «Arkiverte» er valgt (produkteier 14.11.2026, etter stage 2.162.0).
    lazyFields: { filter: "archived", fields: ["retention"], load: async () => (await apiFetch("/api/admin/content/sections?includeRetention=1", getHeaders)).sections ?? [] },
    onClick: (event) => {
      const courseBtn = event.target.closest(".course-count-btn");
      if (!courseBtn) return false;
      showSectionCoursesPopover(courseBtn, courseBtn.dataset.id);
      return true;
    },
    describeError: (err) => apiErrorText(err),
    onAction: (action, id, btn, item) => {
      if (action === "edit") goTo("editor", id);
      else if (action === "rename") omdopSeksjonIRad(id, btn, item);
      else if (action === "export") exportSectionPackage(id, btn);
      else if (action === "duplicate") duplicateSection(id, btn);
      else if (action === "publish") publishFromList(item, "published");
      else if (action === "publish-new") publishFromList(item, "newVersionPublished");
      else if (action === "unpublish") sectionLifecycle(id, "unpublish", "unpublished");
      else if (action === "archive") archiveSectionFromList(id, btn, item);
      else if (action === "restore") sectionLifecycle(id, "restore", "restoredAsDraft", displayTitle(item?.title));
      else if (action === "delete") deleteSection(id, btn, displayTitle(item?.title));
      else if (action === "discard-draft") discardSectionDraftFromList(item, btn);
    },
    afterRender: () => {
      document.getElementById("newSectionBtn")?.addEventListener("click", () => goTo("editor", null));
      // #916: en synlig knapp som driver et skjult filfelt, som modulbibliotekets importer.
      const importBtn = document.getElementById("importSectionBtn");
      const importFile = document.getElementById("importSectionFile");
      importBtn?.addEventListener("click", () => importFile?.click());
      importFile?.addEventListener("change", (event) => importSectionPackage(event.target));
      // #894: lytteren bindes én gang per full tegning; HVILKE seksjoner den gjelder leses ved klikk.
      document.getElementById("translateGapsBtn")?.addEventListener("click", () => oversettManglendeSeksjonstitler(seksjonerMedHull()));
    },
    // #894: tallet skal si hva knappen kommer til å gjøre. Et filterklikk tegner bare tabellen, så
    // etiketten hører her — `afterRender` kjører ikke da.
    afterTableRender: () => oppdaterOversettKnapp(),
  });
  return listPage;
}

/**
 * #894: seksjonene i det SYNLIGE utvalget som mangler tittel på minst ett språk.
 * Synlige, ikke alle innlastede — lista står som regel på «Aktive».
 */
function seksjonerMedHull() {
  return medHullAv(listPage?.visibleItems());
}

function oppdaterOversettKnapp() {
  oppdaterHullknapp("translateGapsBtn", seksjonerMedHull(), tf);
}

/**
 * #894: døp om seksjonen i raden, på språket lista viser.
 *
 * ⚠️ HELE språkkartet sendes. Seksjonenes tittel-PATCH ERSTATTER verdien (adminSections.ts
 * serialiserer det den får), i motsetning til modulenes, som slår sammen. En delvis patch her ville
 * slettet de andre språkene — og det ville sett ut som en vellykket omdøping.
 */
async function omdopSeksjonIRad(sectionId, btn, item) {
  const rad = btn?.closest("tr");
  if (!rad || !item) return;
  const kart = lagretTittelkart(item.title);
  startOmdoping({
    rad,
    gjeldendeTittel: kart[currentLocale] ?? "",
    visningsspraak: currentLocale,
    spraakNavn: localeLabels[currentLocale] ?? currentLocale,
    tf,
    onCancel: () => getListPage().renderTable(),
    onSave: async (nyTittel, spraak) => {
      try {
        // #1163: et nytt navn er et utkast, og lista sender det den så (versjon og tittel). 409 hvis noen har lagret siden.
        await apiFetch(`/api/admin/content/sections/${encodeURIComponent(sectionId)}/title`, getHeaders, {
          method: "PATCH",
          body: JSON.stringify({ title: { ...kart, [spraak]: nyTittel }, ...listRevision(item) }),
        });
        showToast(L("renameSavedDraft"), "success");
        renderListView();
      } catch (err) {
        apiErrorToast(err);
        if (apiErrorCode(err) === "section_changed") renderListView();
        else getListPage().renderTable();
      }
    },
  });
}

/**
 * #1163: det en rad i lista så — nyeste versjon og arbeidstittelen — som `expectedVersionNo`/`expectedTitle`. Påkrevd fra 2.168.0.
 * En seksjon uten versjon (finnes ikke: `createSection` lager versjon 1) sender 0, som tjeneren leser som «ingen versjon».
 */
function listRevision(row) {
  return { expectedVersionNo: row?.latestVersionNo ?? 0, ...(typeof row?.title === "string" ? { expectedTitle: row.title } : {}) };
}

/** #894: oversett seksjonstitlene som mangler språk — de synlige, i én runde. */
async function oversettManglendeSeksjonstitler(seksjoner) {
  if (seksjoner.length === 0) return;
  const knapp = document.getElementById("translateGapsBtn");
  if (knapp) knapp.disabled = true;
  try {
    const resultat = await oversettManglende(seksjoner, {
      visningsspraak: currentLocale,
      // Seksjonsraden bærer den LAGREDE teksten, ikke en oppslått — kildespråket plukkes ut her.
      kildetekstFor: (seksjon, kilde) => lagretTittelkart(seksjon.title)[kilde],
      oversett: (kropp) => apiFetch("/api/admin/content/titles/localize", getHeaders, {
        method: "POST",
        body: JSON.stringify(kropp),
      }),
      // ⚠️ HELE språkkartet sendes. Seksjonenes tittel-PATCH ERSTATTER verdien (adminSections.ts),
      // i motsetning til modulenes, som slår sammen. En delvis patch ville slettet de andre
      // språkene — og det ville sett ut som en vellykket oversetting.
      // #1163: hver tittel blir et utkast, med versjonen lista så. En seksjon noen har lagret siden, avvises (409) og telles
      // som ikke oversatt.
      lagre: (seksjon, nye) => apiFetch(`/api/admin/content/sections/${encodeURIComponent(seksjon.id)}/title`, getHeaders, {
        method: "PATCH",
        body: JSON.stringify({ title: { ...lagretTittelkart(seksjon.title), ...nye }, ...listRevision(seksjon) }),
      }),
    });
    await renderListView();
    showToast(...oversettToast(resultat, tf));
  } finally {
    // Ikke «false»: etter runden kan hullene være borte, og da skal knappen bli stående av.
    oppdaterOversettKnapp();
  }
}

async function renderListView() {
  // #1154: kalles også av jobber startet i lista («Avpubliser», «Oversett det som mangler»), etter at de har ventet.
  // Har forfatteren åpnet en seksjon i mellomtiden, ville lista blitt tegnet over skjemaet, og ulagret tekst var borte.
  if (detectRoute().view === "editor") return;
  await getListPage().reload().catch(() => undefined);
}

/**
 * #1163: dialogen før en seksjon publiseres, i samme mønster som kursets (#1164, `openCoursePublishDialog`): hvilke kurs som
 * får den nye teksten. Svarer `false` ved Avbryt, Lukk og Esc. Ingenting sendes herfra.
 *
 * #1140 etappe 5b: en seksjon som har vært publisert (`chooseKind`), publiseres som mindre eller hovedversjon, som en modul.
 * Dialogen sier følgen av valget: en mindre versjon går til kursene som står på seksjonens nyeste hovedversjon; en hovedversjon
 * endrer ingen kurs. Svaret er da `{ versionKind }`. Uten valg (første publisering) er svaret `{}`.
 */
function openSectionPublishDialog(courses, { chooseKind = false } = {}) {
  const dialog = document.getElementById("sectionPublishDialog");
  const textEl = document.getElementById("sectionPublishText");
  const listEl = document.getElementById("sectionPublishCourses");
  const confirmBtn = document.getElementById("sectionPublishConfirmBtn");
  const cancelBtn = document.getElementById("sectionPublishCancelBtn");
  if (!dialog || typeof dialog.showModal !== "function" || !confirmBtn || !cancelBtn) {
    // Uten dialogen publiseres ingenting i det stille.
    showToast(L("publishDialogMissing"), "error");
    return Promise.resolve(false);
  }
  const all = Array.isArray(courses) ? courses : [];
  const titleEl = document.getElementById("sectionPublishTitle");
  if (titleEl) titleEl.textContent = L("publishDialogTitle");
  const kindEl = document.getElementById("sectionPublishKind");
  const withChoice = Boolean(chooseKind && kindEl);
  if (kindEl) {
    kindEl.innerHTML = withChoice
      ? `<fieldset class="course-version-choices"><legend class="sr-only">${escapeHtml(L("publishKindLegend"))}</legend>
      <label class="course-version-choice"><input type="radio" name="sectionVersionKind" value="minor" checked><span><strong>${escapeHtml(L("publishKindMinor"))}</strong><br>${escapeHtml(L("publishKindMinorHint"))}</span></label>
      <label class="course-version-choice"><input type="radio" name="sectionVersionKind" value="major"><span><strong>${escapeHtml(L("publishKindMajor"))}</strong><br>${escapeHtml(L("publishKindMajorHint"))}</span></label>
    </fieldset>`
      : "";
    setHidden(kindEl, !withChoice);
  }
  const selectedKind = () => (dialog.querySelector('input[name="sectionVersionKind"]:checked')?.value === "major" ? "major" : "minor");
  // Følgen av valget. Mindre: kursene på seksjonens nyeste hovedversjon får teksten (kurs på en eldre står urørt). Hoved: ingen kurs.
  const renderConsequence = () => {
    const major = withChoice && selectedKind() === "major";
    const list = withChoice ? all.filter((c) => !c.olderMajor) : all;
    if (textEl) {
      textEl.textContent = major
        ? (all.length > 0 ? L("publishKindMajorCourses") : L("publishDialogNoCourses"))
        : list.length > 0
          ? tf("sections.publishDialogCourses", { count: list.length })
          : (all.length > 0 ? L("publishKindMinorNoCourses") : L("publishDialogNoCourses"));
    }
    if (listEl) {
      const shown = major ? [] : list;
      listEl.innerHTML = shown.length > 0 ? `<ul class="section-publish-courses">${shown.map((c) => `<li>${escapeHtml(c.title ?? c.id)}</li>`).join("")}</ul>` : "";
      setHidden(listEl, shown.length === 0);
    }
  };
  renderConsequence();
  const onKindChange = (event) => { if (event.target?.name === "sectionVersionKind") renderConsequence(); };
  confirmBtn.textContent = L("publishDialogConfirm");
  cancelBtn.textContent = t("ui.action.cancel");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      confirmBtn.removeEventListener("click", onConfirm);
      cancelBtn.removeEventListener("click", onCancel);
      dialog.removeEventListener("close", onClose);
      dialog.removeEventListener("change", onKindChange);
      if (dialog.open) dialog.close();
      resolve(value);
    };
    // Valget leses FØR dialogen lukkes.
    const onConfirm = () => finish(withChoice ? { versionKind: selectedKind() } : {});
    dialog.addEventListener("change", onKindChange);
    const onCancel = () => finish(false);
    const onClose = () => finish(false);
    confirmBtn.addEventListener("click", onConfirm);
    cancelBtn.addEventListener("click", onCancel);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    // Fokus på Avbryt: publiseringen når deltakerne, og Enter skal ikke publisere ved et uhell.
    cancelBtn.focus();
  });
}


/**
 * #1140 etappe 5b: adressen og innholdet for en publisering. Med et valg (`versionKind`) går den til `publish-versioned`; uten
 * (første publisering, ingen spørsmål) til den gamle ruta, som publiserer en mindre versjon.
 */
function sectionPublishUrl(sectionId, versionKind) {
  return `/api/admin/content/sections/${encodeURIComponent(sectionId)}/${versionKind ? "publish-versioned" : "publish"}`;
}
function sectionPublishBody(versionNo, versionKind) {
  return { ...(versionNo != null ? { expectedVersionNo: versionNo } : {}), ...(versionKind ? { versionKind } : {}) };
}

/**
 * #1163: publiseringens feil — porten (422) med felt og språk, ellers den felles kodetabellen (også 409 `section_changed`).
 * Skive 2: når porten holdt igjen publiseringen, har meldingen knappen «Fyll inn det som mangler» (`fill`).
 */
function publishErrorToast(err, fill) {
  const issues = gateIssuesFrom(err);
  const gate = translationGateMessage("gateBlocked", issues);
  if (!gate) { apiErrorToast(err); return; }
  if (typeof fill === "function") showToast(gate, "error", "", { actionLabel: L("fillGaps"), onAction: () => fill(issues) });
  else showToast(gate, "error");
}

/**
 * #1163 skive 2 (prinsipp 4, «Andre gjennomlesing» punkt 5): «Fyll inn det som mangler» som en ekte flyt — fyll inn hullene →
 * lagre utkastet → publiser på nytt. Gjelder versjonen forfatteren prøvde å publisere (`expectedVersionNo`, `expectedTitle`):
 * er seksjonen lagret et annet sted siden, avviser tjeneren lagringen (409) og ingenting endres.
 *
 * Utkastet hentes fra tjeneren: det er det porten målte, i lista og i redigereren (som er lagret når «Publiser» trykkes).
 * Bare hullene fylles; et språk som har tekst, beholder den. Lagringen sender kildespråket, så figurene utkastet har lagt til og
 * som mangler språk, oversettes også. Kunne ikke alt fylles, lagres det som lyktes, og publiseringen prøves ikke.
 *
 * Svarer `{ outcome: "published" | "partial" | "noSource" | "nothing", section? }`; feil fra tjeneren kastes videre.
 */
async function fillMissingThenPublish({ sectionId, issues, expectedVersionNo, expectedTitle, preferredLocale, versionKind }) {
  return runWithWorkDialog(L("fillingGaps"), async () => {
    const data = await apiFetch(`/api/admin/content/sections/${encodeURIComponent(sectionId)}`, getHeaders);
    // Tjenerens lesing: en ren streng (fra før språkkartene) er bokmål, som porten regner den.
    const asMap = (raw) => {
      const map = parseLocalizedMap(raw);
      const out = { nb: "", nn: "", "en-GB": "" };
      if (map) { for (const loc of EDITOR_LOCALES) if (typeof map[loc] === "string") out[loc] = map[loc]; }
      else if (typeof raw === "string") out.nb = raw;
      return out;
    };
    const values = { title: asMap(data.section.title), bodyMarkdown: asMap(data.section.bodyMarkdown) };
    const plan = sectionGapFill(issues, values, [preferredLocale, "nb", "en-GB", "nn"]);
    if (!plan) return { outcome: "noSource" };
    let filled = 0;
    for (const target of plan.targetLocales) {
      const holes = plan.fields.filter((field) => !values[field][target].trim());
      if (holes.length === 0) continue;
      try {
        const res = await apiFetch("/api/admin/content/sections/localize", getHeaders, {
          method: "POST",
          body: JSON.stringify({ ...Object.fromEntries(holes.map((field) => [field, values[field][plan.sourceLocale]])), sourceLocale: plan.sourceLocale, targetLocale: target }),
        });
        for (const field of holes) {
          const translated = typeof res?.[field] === "string" ? res[field].trim() : "";
          if (translated) { values[field][target] = translated; filled += 1; }
        }
      } catch {
        // Avgjøres under, av hullene som står igjen.
      }
    }
    const stillMissing = plan.fields.some((field) => plan.targetLocales.some((locale) => !values[field][locale].trim()));
    if (filled === 0) return { outcome: "nothing" };
    const saved = await apiFetch(`/api/admin/content/sections/${encodeURIComponent(sectionId)}`, getHeaders, {
      method: "PUT",
      body: JSON.stringify({
        title: nonEmptyLocales(values.title),
        bodyMarkdown: nonEmptyLocales(values.bodyMarkdown),
        expectedVersionNo,
        expectedTitle,
        sourceLocale: plan.sourceLocale,
      }),
    });
    // QA 2.167.0: porten ser ikke på figurene, så en figur som ikke ble oversatt, ville gått ut på kildespråket.
    if (stillMissing || saved.figureTranslation?.failed > 0) return { outcome: "partial", section: saved.section };
    const published = await apiFetch(sectionPublishUrl(sectionId, versionKind), getHeaders, {
      method: "POST",
      body: JSON.stringify(sectionPublishBody(saved.section.versionNo, versionKind)),
    });
    return { outcome: "published", section: published.section };
  });
}

/** Meldingen etter «Fyll inn det som mangler». Svarer `true` når seksjonen ble publisert. */
function reportFillOutcome(result) {
  if (result.outcome === "published") { showToast(L("fillPublished")); return true; }
  if (result.outcome === "partial") showToast(L("fillPartial"), "warning");
  else if (result.outcome === "noSource") showToast(L("fillNoSource"), "error");
  else showToast(L("fillFailed"), "error");
  return false;
}

/** #1163: «Publiser» og «Publiser ny versjon» i lista: dialogen, så publiseringen av versjonen raden viste. */
async function publishFromList(item, toastKey) {
  if (!item) return;
  const answer = await openSectionPublishDialog(item.courses, { chooseKind: Boolean(item.activeVersionId) });
  if (!answer) return;
  const versionKind = answer.versionKind;
  try {
    await apiFetch(sectionPublishUrl(item.id, versionKind), getHeaders, {
      method: "POST",
      body: JSON.stringify(sectionPublishBody(item.latestVersionNo, versionKind)),
    });
    showToast(L(toastKey));
    renderListView();
  } catch (err) {
    publishErrorToast(err, item.latestVersionNo == null ? null : async (issues) => {
      try {
        reportFillOutcome(await fillMissingThenPublish({
          sectionId: item.id,
          issues,
          expectedVersionNo: item.latestVersionNo,
          expectedTitle: typeof item.title === "string" ? item.title : "",
          preferredLocale: currentLocale,
          versionKind,
        }));
      } catch (fillErr) {
        apiErrorToast(fillErr);
      }
      renderListView();
    });
    // 409: noen har lagret en nyere versjon. Lista hentes på nytt, så neste klikk gjelder den.
    if (apiErrorCode(err) === "section_changed") renderListView();
  }
}

/**
 * #1179: «Forkast utkast» fra raden, med det raden så (`listRevision`). Har noen lagret siden, eller er det ingenting å forkaste
 * lenger, svarer tjeneren 409 `section_changed`, og lista hentes på nytt.
 */
async function discardSectionDraftFromList(item, btn) {
  const discardable = item?.discardable ?? null;
  if (!item || !discardable) return;
  if (!window.confirm(tf("sections.discardDraft.confirm", { version: discardable.keepsVersionNo }))) return;
  if (btn) btn.disabled = true;
  try {
    await apiFetch(`/api/admin/content/sections/${encodeURIComponent(item.id)}/discard-draft`, getHeaders, {
      method: "POST",
      body: JSON.stringify(listRevision(item)),
    });
    showToast(L("discardDraft.done"), "success");
    renderListView();
  } catch (err) {
    apiErrorToast(err);
    if (apiErrorCode(err) === "section_changed") renderListView();
    else if (btn) btn.disabled = false;
  }
}

// #1168: «Arkiver» spør tjeneren først (module-lifecycle-dialogs.js), som modulen og kurset. Før: spørreboks, og så et avslag
// etterpå hvis et kurs holdt seksjonen igjen.
async function archiveSectionFromList(sectionId, btn, item) {
  const result = await confirmSectionArchive({ sectionId, title: displayTitle(item?.title), t, tf, apiFetch, getHeaders, returnFocusTo: btn });
  if (result.error) { apiErrorToast(result.error); return; }
  if (result.confirmed) await sectionLifecycle(sectionId, "archive", "archived");
}

// #705: én felles handler for de fire livssyklus-overgangene (POST .../{action}). `title` fyller `{title}` i meldingen
// (#1168: «… er gjenopprettet som utkast»).
async function sectionLifecycle(sectionId, action, toastKey, title = "") {
  try {
    await apiFetch(`/api/admin/content/sections/${encodeURIComponent(sectionId)}/${action}`, getHeaders, { method: "POST" });
    showToast(tf(`sections.${toastKey}`, { title }));
    renderListView();
  } catch (err) {
    // #916: a publish blocked by the translation gate gets the field × language message, not the
    // raw "422: {...}" the generic branch would print.
    const gate = translationGateMessage("gateBlocked", gateIssuesFrom(err));
    if (gate) showToast(gate, "error"); else apiErrorToast(err);
  }
}

// #916: per-row export — download the a2-content-export/v1 envelope as JSON. Same shape and file
// convention as the module/course exporters so all three behave alike for the author.
function exportSectionPackage(sectionId, btn) {
  return runWithBusyButton(btn, () => downloadSectionPackage(sectionId));
}

async function downloadSectionPackage(sectionId) {
  try {
    const body = await apiFetch(`/api/admin/content/sections/${encodeURIComponent(sectionId)}/export-package`, getHeaders);
    const envelope = body?.envelope ?? null;
    if (!envelope) throw new Error("Eksport returnerte tom envelope.");
    const rawTitle = displayTitle(envelope.section?.title ?? "section");
    const safeTitle = String(rawTitle).replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "section";
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `section-${safeTitle}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    // 2.225.0: bilder som ikke fantes i bildelageret, er utelatt fra fila. Forfatteren får vite hvilke.
    const missing = missingAssetsNotice(envelope, tf);
    if (missing) showToast(L("exported"), "warning", missing);
    else showToast(L("exported"));
  } catch (err) {
    apiErrorToast(err);
  }
}

// #916: import a section package. It always lands as a draft (server-side rule), so there is no
// autoPublish flag to get wrong here — unlike the module importer, where two pages had to remember
// to send `autoPublish: false`.
/**
 * #1012: erstatt innholdet i en EKSISTERENDE seksjon fra fil.
 *
 * Serveren gjorde dette allerede — `mode: "replaceExisting"` med `targetId`. Klienten sendte bare
 * `createNew` hardkodet, så man kunne lage en ny seksjon fra fil, men aldri oppdatere en som fantes.
 *
 * ⚠️ Ikke destruktivt: importen lager en NY versjon som utkast (`publishedAt: null`), og den aktive
 * versjonen står urørt til forfatteren publiserer og passerer oversettelsesgaten. Bekreftelsen
 * finnes likevel, fordi «erstatt» leses som noe som ikke kan angres — teksten sier hva som faktisk
 * skjer i stedet for å be om et ja.
 */
// #1057: seksjonens innhold ER Markdown, og forfattere har lesestoffet som .md-filer. Begge
// filveiene tar derfor imot .md ved siden av JSON-pakken. JSON er formatet for å flytte innhold
// mellom installasjoner; .md er formatet forfatteren faktisk har.
const SECTION_FILE_ACCEPT = "application/json,.json,text/markdown,.md,.markdown";

function isMarkdownFile(file) {
  const name = String(file?.name ?? "").toLowerCase();
  return name.endsWith(".md") || name.endsWith(".markdown") || file?.type === "text/markdown";
}

/** Første `# Overskrift` i fila — brukes som navn når seksjonen mangler ett. Kroppen står urørt. */
export function markdownHeading(text) {
  const m = /^\s*#\s+(.+?)\s*#*\s*$/m.exec(String(text ?? ""));
  return m ? m[1].trim() : "";
}

function fileStem(file) {
  return String(file?.name ?? "").replace(/\.(md|markdown)$/i, "").trim();
}

/**
 * #1057: en .md-fil inne i editoren legges i feltet for det VALGTE innholdsspråket — ikke sendt
 * til serveren. De andre språkene står urørt, og forfatteren lagrer selv (lagringen gir det nye
 * utkastet, som ved JSON-import). Ingen bekreftelse: ingenting er skrevet før Lagre.
 */
function placeMarkdownInEditor(text, file) {
  const body = String(text ?? "");
  if (!body.trim()) {
    showToast(`${L("replaceFromFile")}: ${L("markdownEmpty")}`, "error");
    return;
  }
  captureInputs();
  const loc = editing.editLocale;
  editing.body[loc] = body;
  if (!(editing.title[loc] ?? "").trim()) {
    const heading = markdownHeading(body) || fileStem(file);
    if (heading) editing.title[loc] = heading;
  }
  renderEditorFields();
  getFormPage().markDirty();
  showToast(tf("sections.markdownPlaced", { locale: localeLabels[loc] ?? loc }));
  document.getElementById("markdownInput")?.focus();
}

async function replaceSectionFromFile(input) {
  const file = input?.files?.[0] ?? null;
  if (!file) return;
  // Nullstill med én gang, så samme fil kan velges på nytt etter en avbrutt eller feilet runde.
  input.value = "";
  if (!editing?.id) return;

  if (isMarkdownFile(file)) {
    // Lesefeil på en lokal fil er det eneste som kan gå galt her; den viser vi som «fila er tom».
    const text = await file.text().catch(() => "");
    placeMarkdownInEditor(text, file);
    return;
  }

  if (!window.confirm(L("replaceConfirm"))) return;

  // #1154: erstatningen gjelder seksjonen forfatteren sto i da fila ble valgt.
  const targetId = editing.id;
  const stillHere = sameView();
  try {
    const text = await file.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch (parseError) {
      throw new Error(`Filen er ikke gyldig JSON: ${parseError instanceof Error ? parseError.message : "ukjent feil"}`);
    }
    // Samme vennlige vakt som importen i lista: pek en modul-/kurspakke til siden som kan ta den,
    // i stedet for å la serverens scope_mismatch komme rått ut.
    if (payload?.scope === "course" || payload?.scope === "module") {
      throw new Error(
        payload.scope === "course"
          ? "Dette er en kurs-pakke. Importer den fra Kurs-siden."
          : "Dette er en modul-pakke. Importer den fra Moduler-siden.",
      );
    }

    // 2.101.2: vis at det jobbes, og sperr siden imens (work-dialog.js).
    await runWithWorkDialog(t("adminContent.work.importSection"), () => apiFetch("/api/admin/content/sections/import", getHeaders, {
      method: "POST",
      body: JSON.stringify({ payload, mode: "replaceExisting", targetId }),
    }));
    // 2.225.0: fila kan mangle bilder som ikke fantes i bildelageret da den ble laget. Den som importerer, får vite hvilke.
    const missingInFile = missingAssetsNotice(payload, tf, "import");
    if (missingInFile) showToast(L("replaced"), "warning", missingInFile);
    else showToast(L("replaced"));
    // Hent redigeringen på nytt, ellers står forfatteren igjen med det gamle innholdet på skjermen
    // og tror ingenting skjedde.
    if (stillHere()) await renderEditorView(targetId);
  } catch (error) {
    // ⚠️ `L` som tredje argument: uten oversetteren faller `describeImportError` tilbake på sin
    // hardkodede engelske tekst, og en eierskapsfeil ville blitt engelsk på en trespråklig side.
    // Det var #996-funnet på importen i lista, og det gjelder like mye her.
    const d = describeImportError(error, { notAnEnvelope: L("notAnEnvelope") }, L);
    showToast(`${L("replaceFromFile")}: ${d.headline}`, "error", d.detail);
    document.getElementById("replaceFromFileBtn")?.focus();
  }
}

/**
 * #1057: en .md-fil i lista blir en NY seksjon — kroppen på valgt innholdsspråk, navnet fra første
 * overskrift (ellers filnavnet). Den går samme vei som en JSON-pakke (importen), så den lander som
 * utkast og holdes av oversettelsesgaten til de andre språkene finnes.
 */
function sectionEnvelopeFromMarkdown(text, file, locale) {
  const body = String(text ?? "");
  if (!body.trim()) throw new Error(L("markdownEmpty"));
  const title = markdownHeading(body) || fileStem(file) || "Untitled";
  return {
    exportFormat: "a2-content-export/v1",
    exportedAt: new Date().toISOString(),
    scope: "section",
    section: { title: { [locale]: title }, bodyMarkdown: { [locale]: body }, audit: {} },
  };
}

async function importSectionPackage(input) {
  const file = input?.files?.[0] ?? null;
  if (!file) return;
  try {
    const text = await file.text();
    let payload;
    if (isMarkdownFile(file)) {
      payload = sectionEnvelopeFromMarkdown(text, file, currentLocale);
    } else {
      try {
        payload = JSON.parse(text);
      } catch (parseError) {
        throw new Error(`Filen er ikke gyldig JSON: ${parseError instanceof Error ? parseError.message : "ukjent feil"}`);
      }
    }
    // Friendly guard: point a module/course package at the page that can actually import it,
    // instead of surfacing the raw scope_mismatch 400.
    // ⚠️ #937: sto tidligere som `payload?.scope && payload.scope !== "section"`. Den kortsluttet
    // når `scope` manglet HELT — som er nettopp det en fil løftet ut av en kurspakke gjør — så
    // vakten slapp fila videre og forfatteren fikk rå Zod-utdata fra serveren i stedet. Vakten var
    // skrevet for akkurat denne jobben og bommet på én betingelse.
    if (payload?.scope === "course" || payload?.scope === "module") {
      throw new Error(
        payload.scope === "course"
          ? "Dette er en kurs-pakke. Importer den fra Kurs-siden."
          : "Dette er en modul-pakke. Importer den fra Moduler-siden.",
      );
    }
    const result = await runWithWorkDialog(t("adminContent.work.importSection"), () => apiFetch("/api/admin/content/sections/import", getHeaders, {
      method: "POST",
      body: JSON.stringify({ payload, mode: "createNew" }),
    }), { detail: t("adminContent.work.detail") });
    if (!result?.sectionId) throw new Error("Import-respons mangler sectionId.");
    // 2.225.0: som «Erstatt fra fil» over.
    const missingInFile = missingAssetsNotice(payload, tf, "import");
    if (missingInFile) showToast(L("imported"), "warning", missingInFile);
    else showToast(L("imported"));
    goTo("editor", result.sectionId);
  } catch (error) {
    // #937: `error.message` fra apiFetch er `"<status>: <hele JSON-kroppen>"` — for en
    // valideringsfeil betyr det en Zod-dump i en toast.
    //
    // ⚠️ KODEN slås opp lokalt, serverens tekst brukes ikke. Konsollet er trespråklig og defaulter
    // til en-GB, så en norsk setning fra serveren ville blitt vist ordrett til en engelsk forfatter.
    // Samme regel som publiseringsgaten allerede følger (FEATURE_SURFACE_MAP §24).
    // ⚠️ #996: `L` som tredje argument sto ikke her, og fraværet var stille. Uten oversetteren
    // faller `describeApiError` tilbake på sin hardkodede engelske generiske tekst — så en
    // eierskapsfeil (`content_ownership`) ble engelsk på en side som ellers er trespråklig, mens
    // kurs- og modulimporten fikk den lokaliserte, handlingsrettede setningen.
    //
    // Feilklassen er verdt navnet: et VALGFRITT argument som stille degraderer kvaliteten. Ingenting
    // feiler, ingen test blir rød, teksten blir bare dårligere for én av tre flater.
    const d = describeImportError(error, { notAnEnvelope: L("notAnEnvelope") }, L);
    showToast(`${L("importSection")}: ${d.headline}`, "error", d.detail);
    document.getElementById("importSectionBtn")?.focus();
  } finally {
    if (input) input.value = "";
  }
}

// #1046 D3: Dupliser på seksjoner, på samme måte som på moduler (#348): eksportpakke → import som
// ny. Kopien får « (kopi)» på tittelen i alle språk og lander alltid som utkast — importen
// publiserer aldri ved ankomst (#916), så forfatteren må publisere selv etter gjennomgang.
// #1169 skive 4: fra lista tegnes lista på nytt; fra redigereren (`openCopy`) åpnes kopien. Samme kopi begge steder
// (content-duplicate.js).
async function duplicateSection(sectionId, btn, { openCopy = false } = {}) {
  if (btn) btn.disabled = true;
  try {
    // 2.225.0: kopien lages av eksportpakka, så bilder som ikke fantes i bildelageret, er ikke med i den heller.
    let missing = null;
    const copyId = await duplicateSectionCopy({ sectionId, apiFetch, getHeaders, t, onEnvelope: (envelope) => { missing = missingAssetsNotice(envelope, tf); } });
    if (missing) showToast(L("duplicated"), "warning", missing);
    else showToast(L("duplicated"));
    if (openCopy) goTo("editor", copyId, { returnTo: null });
    else await renderListView();
  } catch (err) {
    apiErrorToast(err);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// #1168: sidas egen dialog, ikke nettleserens spørreboks. Den gamle teksten sa at seksjonen «forsvinner fra alle kurs som
// bruker den»; tjeneren nekter å slette en seksjon som står i et kurs, så den gjør ikke det.
// #1169 skive 3: også fra lista; da kommer navnet fra raden (`title`), ellers fra redigereren.
async function deleteSection(sectionId, btn = null, title = null) {
  if (!await confirmSectionDelete({ title: title ?? editorTitle(), t, tf, returnFocusTo: btn })) return;
  try {
    await apiFetch(`/api/admin/content/sections/${encodeURIComponent(sectionId)}`, getHeaders, { method: "DELETE" });
    showToast(L("deleted"));
    // QA-porten 2.189.0: fra lista står vi alt på lista — tegn den på nytt uten å legge adressen i historikken en gang til
    // (ellers gjorde første «Tilbake» ingenting).
    if (detectRoute().view === "list") renderRoute();
    else goTo("list");
  } catch (err) {
    apiErrorToast(err);
  }
}

// ---------------------------------------------------------------------------
// Editor view
// ---------------------------------------------------------------------------

let editing = null; // { id, title:{}, body:{}, editLocale }
let previewTimer = null;

// ---------------------------------------------------------------------------
// Det åpnede elementet: den felles skjemasida (form-page.js). #1046 nivå to.
// ---------------------------------------------------------------------------

let formPage = null;

// #1154: lista og skjemaet tegner i samme element og bytter uten at sida lastes. En jobb som venter på tjeneren
// (oversetting, opplasting, lagring, henting av en seksjon, en handling i lista), kan derfor bli ferdig ETTER at
// forfatteren har gått til en annen visning. Den skrev da i det som sto på skjermen: «Oversett» fra seksjon A la
// nynorsk og engelsk inn i seksjon B, og lista ble tegnet over et åpent skjema.
//
// Hver visning (lista, eller ett åpnet element) får et nytt nummer. En jobb tar `sameView()` før den venter, og
// spør etterpå. Er svaret nei, lar den skjermen og `editing` være.
let viewToken = 0;
function sameView() {
  const token = viewToken;
  return () => token === viewToken;
}

function sectionFormTexts() {
  const opphav = detectRoute().returnTo;
  return {
    // ⚠️ #1052: TEKSTEN MÅ FØLGE MÅLET. «← Tilbake» som sender deg til lista når du kom fra et kurs
    // er samme slags løgn som #1029 ryddet bort.
    back: opphav ? L("backToCourse") : L("back"),
    typeLabel: L("typeLabel"), untitled: L("untitled"),
    ...formPageTexts(t, {}),
  };
}

// #1170: appens tilbake har alt spurt om det ulagrede (form-page.js) når den går ett steg tilbake til lista; `popstate` som
// følger, skal ikke spørre en gang til.
let backAlreadyAnswered = false;

function goBackFromEditor() {
  const opphav = detectRoute().returnTo;
  // #1170: appens tilbake og nettleserens tilbake fører til samme sted. Ligger kurset rett under (merket i return-to.js), går
  // knappen ett steg tilbake; ellers (ny fane, bokmerke, en ny oppføring inne i sida) til kurset med en ny oppføring.
  if (opphav) { goBackToCourse(opphav); return; }
  if (isOverList()) {
    backAlreadyAnswered = true;
    history.back();
    return;
  }
  goTo("list");
}

function getFormPage() {
  if (formPage) return formPage;
  formPage = createFormPage({
    host: pageContent,
    texts: sectionFormTexts,
    onBack: goBackFromEditor,
    // #1153: «Kopi av «…»» og «Kopiert til» under navnet.
    titleNote: () => copyHeaderNoteHtml(editing, { hrefFor: sectionHref, t }),
    title: () => (editing?.title?.[editing.editLocale] ?? "").trim() || pickLocalizedText(editing?.title ?? {}, currentLocale),
    item: () => sectionHeaderItem(),
    isNew: () => !editing?.id,
    // #1151 skive 3c: merket som før, og for en arkivert seksjon linja om hvorfor den ikke kan endres (som kurset og modulen).
    statusHtml: () => {
      const item = sectionHeaderItem();
      return item ? lifecycleBadge(item, tNav, { versionChip: sectionVersionChipHtml(editing?.activeVersionId ? editing.publishedVersionNo : null) }) + sectionArchivedNoticeHtml() + sectionDraftLineHtml() : "";
    },
    t: tNav,
    actions: () => sectionActions(),
    languages: {
      locales: EDITOR_LOCALES, labels: localeLabels, required: "nb",
      current: () => editing?.editLocale ?? currentLocale,
      onChange: (loc) => { captureInputs(); editing.editLocale = loc; renderEditorFields(); getFormPage().refreshTitle(); },
    },
    tabs: {
      items: () => [
        { id: "rediger", label: L("tabEdit") },
        { id: "forhandsvisning", label: L("preview") },
        { id: "innstillinger", label: L("tabSettings") },
      ],
      // Forhåndsvisningen tegnes når fanen åpnes — ikke ved hvert tastetrykk i en fane man ikke ser.
      // #1170: fanen står i adressen (form-page.js), og adressen som vises, følger med; ellers regnes «Hopp til hovedinnhold»
      // etter et fanebytte som navigering (onPopState).
      onChange: (id) => { shownUrl = window.location.href; if (id === "forhandsvisning") refreshPreview(); },
    },
    body: () => sectionEditorBodyHtml(),
    // Lagring krever eierskap: skjul knappen for den som ikke kan styre seksjonen (den ga 403).
    // #1151 skive 3c: og en arkivert seksjon lagres ikke (`section_archived`).
    save: { onSave: () => persistSection(), get hidden() { return !sectionCanEdit(); } },
    afterRender: () => bindEditorHandlers(),
  });
  formPage.installGuards();
  return formPage;
}

// Handlingsraden i hodet (F1/F2): det lista kan, kan det åpnede elementet også — pluss det som bare
// finnes her (Erstatt fra fil; Last opp bilde er inne i skjemaet). #1163 skive 2: «Oversett» er borte; lagringen oversetter.
/**
 * #1151 skive 3c: to spørsmål, ikke ett. «Kan styres» (eier eller administrator) gir livssyklusen — Gjenopprett, Slett,
 * Arkiver, Publiser. «Kan redigeres» krever i tillegg at seksjonen ikke er arkivert — Lagre, Erstatt fra fil,
 * Last opp bilde, og feltene. Før sto begge på `canManage`, og en arkivert seksjon eieren har, må vise Gjenopprett og Slett
 * uten å vise det som skriver.
 */
function sectionCanManage() {
  return editing?.canManage !== false;
}

function sectionCanEdit() {
  return sectionCanManage() && !editing?.archivedAt;
}

/** #1171: «v5» ved merket, bare for en publisert versjon. */
function sectionVersionChipHtml(versionNo) {
  return Number.isInteger(versionNo) ? versionChipHtml(`v${versionNo}`, { className: "section-version-chip" }) : "";
}

function sectionHeaderItem() {
  if (!editing?.id) return null;
  const status = editorSectionStatus();
  return { lifecycle: status === "published" && editing.hasUnpublishedChanges ? "published_with_draft" : status };
}

/**
 * #1180 (produkteier 21.11.2026, doc/DECISIONS.md): seksjoner følger kursets og modulens eierregel fra #1165. Den som ikke kan
 * styre seksjonen, ser den skrivebeskyttet: samme sperre som en arkivert seksjon (#1151), med kursets og modulens linje.
 */
function sectionIsLocked() {
  return Boolean(editing?.id) && (Boolean(editing.archivedAt) || !sectionCanManage());
}

function sectionArchivedNoticeHtml() {
  if (!editing?.id) return "";
  if (editing.archivedAt) {
    return `<p class="archived-notice" role="status" data-section-archived-notice>${escapeHtml(L("archivedNotice"))}</p>`;
  }
  if (!sectionCanManage()) {
    return `<p class="archived-notice" role="status" data-section-readonly-notice>${escapeHtml(t("adminContent.readOnlyNotice"))}</p>`;
  }
  return "";
}

/** #1163: legg det fanen nå har sett (versjon, tittel) og det deltakerne ser, inn i seksjonen. */
function applySectionRevision(session, detail) {
  Object.assign(session, sectionRevisionFields(detail, session));
  // #1179: hva tjeneren sier kan forkastes. Et svar uten feltet (eldre tjener) lar det stå.
  if (detail && Object.prototype.hasOwnProperty.call(detail, "discardable")) session.discardable = detail.discardable ?? null;
}

/**
 * Seksjonens innhold og tilstand fra en detalj (GET, og #1179 forkastingens svar): teksten, det som er lagret, publisert/utkast og
 * revisjonen. Kursene, eierskapet og kopiene står for seg (forkastingens svar har dem ikke).
 */
function applySectionContent(session, section) {
  session.title = parseLocalized(section.title);
  session.body = parseLocalized(section.bodyMarkdown);
  // #1163 skive 2: det som er lagret. Lagringen oversetter bare feltene som er endret siden (`changedFieldTranslations`).
  session.savedTitle = { ...session.title };
  session.savedBody = { ...session.body };
  session.activeVersionId = section.activeVersionId ?? null;
  session.hasUnpublishedChanges = Boolean(section.hasUnpublishedChanges);
  // #1163: det fanen så — sendes med ved lagring og publisering — og det deltakerne ser (stripen, dialogen).
  applySectionRevision(session, section);
  session.archivedAt = section.archivedAt ?? null;
}

/**
 * #1163: «Utkast lagret … Deltakerne ser versjon X til utkastet er publisert.» Kursets tekst uten navn (`lineNoName`): ingen
 * versjonstabell vet hvem som lagret.
 */
function sectionDraftLineHtml() {
  if (!editing?.id || editing.archivedAt) return "";
  if (!showsSectionDraftLine({ published: Boolean(editing.activeVersionId), hasUnpublishedChanges: editing.hasUnpublishedChanges, publishedVersionNo: editing.publishedVersionNo })) return "";
  const time = editing.draftSavedAt ? formatDateTime(editing.draftSavedAt) : "";
  const text = tf("courses.draft.lineNoName", { time, version: editing.publishedVersionNo });
  return `<p class="course-draft-line" data-section-draft-line>${escapeHtml(text)}</p>`;
}

function sectionActions() {
  if (!editing) return [];
  const manage = sectionCanManage();
  const edit = sectionCanEdit();
  const status = editorSectionStatus();
  const id = editing.id ? escapeHtml(editing.id) : "";
  if (!id) return [];
  // #1169 skive 2 (doc/DECISIONS.md 28.11.2026): hovedhandlingen for tilstanden som fylt knapp, resten under «Mer» i fast
  // rekkefølge (Eksporter · Erstatt fra fil · Avpubliser · Arkiver / Slett). Livssyklus og «Erstatt fra fil» bare for den som kan
  // styre seksjonen (eier eller administrator) — en ikke-eier fikk 403 (QA-porten 2.88.3). Eksporter er en lese-/kopihandling.
  // #1163 skive 2 (prinsipp 3): ingen «Oversett»-knapp. Tittelen, teksten og figurene oversettes når seksjonen lagres.
  const archived = status === "archived";
  const published = status === "published";
  const primary = !manage || !status ? [] : archived
    ? [`<button type="button" class="row-action-btn is-primary" data-editor-action="restore">${escapeHtml(L("restore"))}</button>`]
    : published
      // #1095: den nye versjonen redigereren viser, er ikke den deltakerne ser — publiser den.
      ? [editing.hasUnpublishedChanges ? `<button type="button" class="row-action-btn is-primary" id="sectionPublishNewBtn" data-editor-action="publish">${escapeHtml(L("publishNewVersion"))}</button>` : ""]
      : [`<button type="button" class="row-action-btn is-primary" id="sectionLifecycleBtn" data-editor-action="publish">${escapeHtml(L("publish"))}</button>`];
  const more = [
    // #1169 skive 4: Dupliser også i hodet, som i lista — ikke for en arkivert seksjon (produkteier 13.11). Også for en som ikke
    // eier seksjonen: kopien er hens egen.
    archived ? "" : `<button type="button" class="row-action-btn" data-editor-action="duplicate">${escapeHtml(L("duplicate"))}</button>`,
    `<button type="button" class="row-action-btn" data-editor-action="export">${escapeHtml(L("exportSection"))}</button>`,
    edit ? `<button type="button" class="row-action-btn" id="replaceFromFileBtn" data-editor-action="replace">${escapeHtml(L("replaceFromFile"))}</button>` : "",
    // #1179: bare når tjeneren sier at noe kan forkastes (publisert, med et upublisert utkast over).
    manage && published && editing.hasUnpublishedChanges && editing.discardable ? `<button type="button" class="row-action-btn" data-editor-action="discard-draft">${escapeHtml(t("ui.action.discardDraft"))}</button>` : "",
    manage && published ? `<button type="button" class="row-action-btn" id="sectionLifecycleBtn" data-editor-action="unpublish">${escapeHtml(L("unpublish"))}</button>` : "",
    manage && status && !archived ? `<button type="button" class="row-action-btn" data-editor-action="archive">${escapeHtml(L("archive"))}</button>` : "",
    // #1046 D3: sletting bor her, ikke i lista — og bare for en arkivert seksjon.
    manage && archived ? `<button type="button" class="row-action-btn destructive" id="sectionDeleteBtn" data-editor-action="delete">${escapeHtml(L("del"))}</button>` : "",
  ];
  return { primary, more };
}


// Tre faner (produkteier 13.09): Rediger i full bredde — spaltene side om side ble for smale —
// Forhåndsvisning for seg, og Innstillinger med eierne.
function sectionEditorBodyHtml() {
  const sectionId = editing?.id ?? null;
  // #1151 skive 3c: en arkivert seksjon står sperret i en `<fieldset disabled>`, som det arkiverte kurset. #1180: den som ikke
  // kan styre seksjonen, får den samme sperren (før bare `readonly` på to felt), som kurs og moduler (#1165). Eierpanelet under
  // Innstillinger står utenfor og lagrer for seg; Forhåndsvisning er ren lesing.
  const lock = sectionIsLocked();
  const lockOpen = lock ? `<fieldset class="archived-lock" disabled data-section-archived-lock>` : "";
  const lockClose = lock ? "</fieldset>" : "";
  return `
    <div data-form-tab="rediger">${lockOpen}
      <div class="section-editor card">
        <div class="form-field">
          <label for="titleInput">${escapeHtml(L("titleLabel"))}${editing.editLocale === "nb" ? ` <span class="required-note">${escapeHtml(t("form.required"))}</span>` : ""}</label>
          <input type="text" id="titleInput" data-form-title value="${escapeHtml(editing.title[editing.editLocale])}" autocomplete="off" />
        </div>
        <div class="editor-single">
          <div class="editor-pane-label" style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <span id="markdownInputLabel">${escapeHtml(L("markdown"))} <span class="required-note">${escapeHtml(t("form.required"))}</span></span>
            <span data-form-untracked>
              ${!sectionCanEdit() ? "" : `<button type="button" id="uploadImageBtn" class="btn btn-secondary" style="width:auto;font-size:12px;padding:2px 8px" ${editing.id ? "" : `disabled title="${escapeHtml(L("saveFirst"))}"`}>${escapeHtml(L("uploadImage"))}</button>`}
              <input type="file" id="imageFileInput" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,.svg" hidden />
            </span>
          </div>
          <textarea id="markdownInput" aria-labelledby="markdownInputLabel">${escapeHtml(editing.body[editing.editLocale])}</textarea>
        </div>
        <input type="file" id="replaceFromFileInput" accept="${SECTION_FILE_ACCEPT}" hidden data-form-untracked />
        <span class="editor-status" id="editorStatus"></span>
      </div>
    ${lockClose}</div>
    <div data-form-tab="forhandsvisning" hidden>
      <div class="card"><div class="preview-pane preview-pane--full" id="previewPane"></div></div>
    </div>
    <div data-form-tab="innstillinger" hidden>
      ${sectionId
        ? `<div id="ownerPanelHost" class="card" data-form-untracked></div>`
        : `<div class="card"><p class="small" style="margin:0">${escapeHtml(L("settingsAfterSave"))}</p></div>`}
    </div>`;
}

// Handlingsraden i hodet. ⚠️ Delegert fra `pageContent`, bundet ÉN gang: hodet tegnes på nytt etter
// lagring og publisering (`refreshSectionLifecycleUI` → `formPage.refreshHeader`), og en lytter på
// `.form-page-actions` fulgte med det gamle elementet ut — knappene sluttet å virke til sida ble
// lastet på nytt (QA-porten, 2.88.3: «Publiser ny versjon» etter en tilbakeholdt lagring, og
// «Avpubliser» etter publisering).
let headerActionsBound = false;
function bindHeaderActions() {
  if (headerActionsBound) return;
  headerActionsBound = true;
  pageContent.addEventListener("click", async (e) => {
    const btn = e.target.closest(".form-page-actions [data-editor-action]");
    if (!btn || !editing) return;
    const action = btn.dataset.editorAction;
    if (action === "replace") return document.getElementById("replaceFromFileInput")?.click();
    // #1179: spør selv, og sier i samme spørsmål at det ulagrede går med (ikke to spørsmål etter hverandre).
    if (action === "discard-draft") return discardSectionDraftInEditor(btn);
    if (!getFormPage().confirmLeave()) return;
    if (action === "export") return exportSectionPackage(editing.id, btn);
    // Kopien lages av det som er lagret; spørsmålet over har tatt seg av det ulagrede. Etterpå åpnes kopien.
    if (action === "duplicate") return duplicateSection(editing.id, btn, { openCopy: true });
    if (action === "publish" || action === "unpublish") return toggleSectionLifecycle(action, btn);
    if (action === "archive") return archiveSectionInEditor(btn);
    if (action === "restore") return lifecycleInEditor("restore", "restoredAsDraft");
    if (action === "delete") return deleteSection(editing.id, btn);
  });
}

// Tittelen slik den er lagret, på sidas språk (dialogene og meldingene sier hvilken seksjon det gjelder). `session`: seksjonen
// handlingen ble startet i — svaret kan komme etter at forfatteren har åpnet en annen (QA 2.179.0).
function editorTitle(session = editing) {
  return pickLocalizedText(session?.savedTitle ?? session?.title ?? {}, currentLocale) || pickLocalizedText(session?.title ?? {}, currentLocale) || "(uten tittel)";
}

/**
 * #1179: «Forkast utkast» i den åpnede seksjonen. Kroppen er det fanen lastet (`versionNo`, `loadedTitle`); har noen lagret siden,
 * svarer tjeneren 409 `section_changed`, og seksjonen hentes på nytt. Det ulagrede i fanen er en del av utkastet og går med.
 * Svaret er seksjonen slik den nå er lagret: den legges i fanen, som tegnes på nytt og står som «Alt lagret».
 */
async function discardSectionDraftInEditor(btn) {
  const session = editing;
  const discardable = session?.discardable ?? null;
  const page = getFormPage();
  if (!session?.id || !discardable || page.state.saving) return;
  captureInputs();
  const question = [tf("sections.discardDraft.confirm", { version: discardable.keepsVersionNo })];
  if (page.state.dirty) question.push(t("ui.discardDraft.unsavedToo"));
  if (!window.confirm(question.join(" "))) return;
  const stillHere = sameView();
  if (btn) btn.disabled = true;
  try {
    const data = await apiFetch(`/api/admin/content/sections/${encodeURIComponent(session.id)}/discard-draft`, getHeaders, {
      method: "POST",
      body: JSON.stringify({ expectedVersionNo: session.versionNo ?? 0, expectedTitle: session.loadedTitle ?? "" }),
    });
    showToast(L("discardDraft.done"), "success");
    if (!data?.section) {
      if (stillHere()) await renderEditorView(session.id);
      return;
    }
    applySectionContent(session, data.section);
    if (!stillHere()) return;
    page.render();
    page.markClean();
  } catch (err) {
    apiErrorToast(err);
    if (apiErrorCode(err) === "section_changed" && stillHere()) await renderEditorView(session.id);
    else if (btn) btn.disabled = false;
  }
}

async function archiveSectionInEditor(btn) {
  const session = editing;
  const result = await confirmSectionArchive({ sectionId: session.id, title: editorTitle(), t, tf, apiFetch, getHeaders, returnFocusTo: btn });
  if (result.error) { apiErrorToast(result.error); return; }
  // Forfatteren åpnet en annen seksjon mens dialogen sto: ikke arkiver den som vises nå.
  if (result.confirmed && editing === session) await lifecycleInEditor("archive", "archived");
}

function bindEditorHandlers() {
  bindHeaderActions();
  document.getElementById("replaceFromFileInput")?.addEventListener("change", (event) => replaceSectionFromFile(event.target));
  document.getElementById("titleInput")?.addEventListener("input", captureInputs);
  document.getElementById("markdownInput")?.addEventListener("input", () => { captureInputs(); schedulePreview(); });
  document.getElementById("uploadImageBtn")?.addEventListener("click", () => {
    document.getElementById("imageFileInput")?.click();
  });
  document.getElementById("imageFileInput")?.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) uploadImage(file);
  });
  refreshPreview();
  // #787: content-owner management for an existing section (new sections have no id yet).
  if (editing?.id) {
    const ownerHost = document.getElementById("ownerPanelHost");
    if (ownerHost) renderOwnerPanel({ container: ownerHost, contentType: "SECTION", contentId: editing.id, getHeaders, t: tNav }).catch(() => {});
  }
}

async function lifecycleInEditor(action, toastKey) {
  // #1154: svaret legges i seksjonen handlingen ble startet i. Hodet tegnes fra den som vises nå.
  const session = editing;
  const stillHere = sameView();
  try {
    const data = await apiFetch(`/api/admin/content/sections/${encodeURIComponent(session.id)}/${action}`, getHeaders, { method: "POST" });
    session.archivedAt = data.section?.archivedAt ?? (action === "archive" ? new Date().toISOString() : null);
    session.activeVersionId = data.section?.activeVersionId ?? session.activeVersionId;
    session.hasUnpublishedChanges = Boolean(data.section?.hasUnpublishedChanges);
    showToast(tf(`sections.${toastKey}`, { title: editorTitle(session) }));
    // #1151 skive 3c: arkivering og gjenoppretting endrer hele skjemaet (sperren, Lagre, Oversett, bildeknappen), ikke
    // bare hodet. Seksjonen hentes på nytt: forfatteren har alt svart på «forlate uten å lagre?» (bindHeaderActions), så
    // skjemaet viser det som er lagret, og «Alt lagret».
    if (stillHere()) await renderEditorView(session.id);
  } catch (err) {
    apiErrorToast(err);
  }
}

async function renderEditorView(sectionId) {
  // #1154: også kalt direkte («Erstatt fra fil» henter seksjonen på nytt), så visningen telles her og ikke bare i ruta.
  viewToken += 1;
  const stillHere = sameView();
  const empty = () => ({ nb: "", nn: "", "en-GB": "" });
  const session = { id: sectionId, title: empty(), body: empty(), savedTitle: empty(), savedBody: empty(), editLocale: currentLocale, activeVersionId: null, archivedAt: null, courses: [] };
  editing = session;

  if (sectionId) {
    try {
      const data = await apiFetch(`/api/admin/content/sections/${encodeURIComponent(sectionId)}`, getHeaders);
      // Åpnet forfatteren en annen seksjon mens denne lastet, ville svaret her havnet i den andres `editing`.
      if (!stillHere()) return;
      applySectionContent(session, data.section);
      session.courses = Array.isArray(data.section.courses) ? data.section.courses : [];
      // Uten merket (eldre svar) antas eierskap, som i lista: tjeneren vakter skrivingen uansett.
      session.canManage = data.section.canManage !== false;
      // #1153: opphavet og kopiene, for hodet.
      session.copiedFrom = data.section.copiedFrom ?? null;
      session.copies = Array.isArray(data.section.copies) ? data.section.copies : [];
    } catch (err) {
      if (!stillHere()) return;
      pageContent.innerHTML = `<div class="empty-state"><p class="empty-state-title">${escapeHtml(apiErrorText(err))}</p></div>`;
      return;
    }
  }
  const page = getFormPage();
  page.render();
  page.markClean();
  if (!sectionId) document.getElementById("titleInput")?.focus();
}

// #705: status i editoren (samme vokabular som modul) + Publiser/Avpubliser-knapp. Seksjoner
// auto-publiseres ved lagring, så knappen er først og fremst for å avpublisere en live seksjon,
// eller publisere en som er tatt ned igjen — uten å redigere innholdet.
function editorSectionStatus() {
  if (!editing?.id) return null;
  if (editing.archivedAt) return "archived";
  if (editing.activeVersionId) return "published";
  return "draft";
}

function refreshSectionLifecycleUI() {
  // Statusmerket og handlingsraden bor i skjemasidas hode; tegn det på nytt.
  if (formPage && editing) formPage.refreshHeader();
}

async function toggleSectionLifecycle(action, btn) {
  if (!editing?.id || !btn) return;
  // #1154: svaret legges i seksjonen handlingen ble startet i. Hodet tegnes fra den som vises nå.
  const session = editing;
  // #1163: publiseringen spør først, som kursets: hvilke kurs som får den nye teksten. Avbryt sender ingenting.
  const answer = action === "publish" ? await openSectionPublishDialog(session.courses, { chooseKind: Boolean(session.activeVersionId) }) : {};
  if (!answer) return;
  const versionKind = answer.versionKind;
  btn.disabled = true;
  try {
    // #1163: versjonen forfatteren så. Har noen lagret en nyere mens dialogen sto åpen, svarer tjeneren 409 og publiserer ingenting.
    // #1140 etappe 5b: med et valg (mindre eller hovedversjon) går publiseringen til `publish-versioned`.
    const body = action === "publish" ? JSON.stringify(sectionPublishBody(session.versionNo, versionKind)) : undefined;
    const url = action === "publish" ? sectionPublishUrl(session.id, versionKind) : `/api/admin/content/sections/${encodeURIComponent(session.id)}/${action}`;
    const data = await apiFetch(url, getHeaders, { method: "POST", ...(body ? { body } : {}) });
    const hadNewVersion = action === "publish" && session.hasUnpublishedChanges && Boolean(session.activeVersionId);
    session.activeVersionId = data.section?.activeVersionId ?? null;
    session.hasUnpublishedChanges = Boolean(data.section?.hasUnpublishedChanges);
    session.archivedAt = data.section?.archivedAt ?? null;
    session.publishedVersionNo = data.section?.publishedVersionNo ?? null;
    session.draftSavedAt = null;
    // #1179: etter publisering eller avpublisering er det ikke noe utkast å forkaste (tjeneren sier det i svaret).
    session.discardable = data.section?.discardable ?? null;
    showToast(L(action === "publish" ? (hadNewVersion ? "newVersionPublished" : "published") : "unpublished"));
    refreshSectionLifecycleUI();
  } catch (err) {
    // #916: same gate rendering as the list's Publiser — both are the same door.
    // #1163 skive 2: med «Fyll inn det som mangler» for versjonen forfatteren prøvde å publisere. Etterpå hentes seksjonen på nytt,
    // så skjemaet viser det utfylte utkastet og den nye revisjonen.
    const stillHere = sameView();
    publishErrorToast(err, action !== "publish" || session.versionNo == null ? null : async (issues) => {
      try {
        reportFillOutcome(await fillMissingThenPublish({
          sectionId: session.id,
          issues,
          expectedVersionNo: session.versionNo,
          expectedTitle: session.loadedTitle ?? "",
          preferredLocale: session.editLocale,
          versionKind,
        }));
      } catch (fillErr) {
        apiErrorToast(fillErr);
      }
      if (stillHere()) await renderEditorView(session.id);
    });
  } finally {
    btn.disabled = false;
  }
}

function captureInputs() {
  if (!editing) return;
  const title = document.getElementById("titleInput");
  const md = document.getElementById("markdownInput");
  if (title) editing.title[editing.editLocale] = title.value;
  if (md) editing.body[editing.editLocale] = md.value;
}

function renderEditorFields() {
  const title = document.getElementById("titleInput");
  const md = document.getElementById("markdownInput");
  if (title) title.value = editing.title[editing.editLocale];
  if (md) md.value = editing.body[editing.editLocale];
  refreshPreview();
}

function schedulePreview() {
  clearTimeout(previewTimer);
  if (formPage && formPage.tab !== "forhandsvisning") return;
  previewTimer = setTimeout(refreshPreview, 300);
}

async function refreshPreview() {
  const pane = document.getElementById("previewPane");
  if (!pane) return;
  try {
    const data = await apiFetch("/api/admin/content/sections/preview", getHeaders, {
      method: "POST",
      body: JSON.stringify({ markdown: editing.body[editing.editLocale] ?? "", locale: editing.editLocale }),
    });
    // #814: server-sanitised (F3/X1) preview HTML re-sanitised client-side (defense-in-depth) before sink.
    pane.innerHTML = sanitizeSectionHtml(data.html);
    await hydrateContentAssetImages(pane, getHeaders);
  } catch {
    /* leave previous preview on transient error */
  }
}

// Persist the section (create on first save, otherwise update title + content).
// Returns true on success. `silent` suppresses the success toast so callers like
// the image upload can auto-save transparently without a confusing extra toast.
async function persistSection({ silent } = {}) {
  captureInputs();
  // #1154: lagringen gjelder seksjonen den ble startet i. Svaret legges i den, og skjermen røres bare hvis den
  // fortsatt er den som vises.
  const session = editing;
  const stillHere = sameView();
  const status = document.getElementById("editorStatus");
  if (!hasSavableContent(session.title, session.body)) {
    // Tjeneren krever både navn og innhold for en seksjonsversjon (createSectionSchema). Si det, og
    // sett markøren i det som mangler.
    showToast(L("needContent"), "error");
    (Object.keys(nonEmptyLocales(session.title)).length === 0 ? document.getElementById("titleInput") : document.getElementById("markdownInput"))?.focus();
    return false;
  }
  // #1163 skive 2 (prinsipp 3): oversettingen skjer her, ved lagring — bare feltene som er endret siden sist lagret, fra språket
  // som ble endret. Den regnes ut i KOPIER: avvises lagringen (409, nettverket …), står fanen nøyaktig som forfatteren hadde den.
  const plan = changedFieldTranslations(
    { title: { current: session.title, saved: session.savedTitle }, bodyMarkdown: { current: session.body, saved: session.savedBody } },
    { editLocale: session.editLocale, locales: EDITOR_LOCALES },
  );
  // Figurene oversettes av tjeneren i samme lagring, fra språket teksten ble skrevet på.
  const sourceLocale = plan.bodyMarkdown?.sourceLocale ?? plan.title?.sourceLocale ?? session.editLocale;
  // Oversettingen og figurene tar tid hos språkmodellen: vis at det jobbes, og sperr sida imens (work-dialog.js), så ingen
  // skriver i et felt lagringen er i ferd med å fylle.
  const slow = Object.keys(plan).length > 0 || Object.values(session.body).some((text) => String(text ?? "").includes("asset:"));
  const work = async () => {
    const translation = Object.keys(plan).length > 0
      ? await translateForSave(plan, { title: session.title, bodyMarkdown: session.body })
      : { values: { title: { ...session.title }, bodyMarkdown: { ...session.body } }, failed: [], sourceNotDrawn: new Map(), structureChanged: new Set() };
    const title = nonEmptyLocales(translation.values.title);
    const bodyMarkdown = nonEmptyLocales(translation.values.bodyMarkdown);
    const data = !session.id
      // #1163: en ny seksjon lagres som utkast, som en ny modul og et nytt kurs. Den publiseres med «Publiser».
      ? await apiFetch("/api/admin/content/sections", getHeaders, {
        method: "POST",
        body: JSON.stringify({ title, bodyMarkdown, draft: true }),
      })
      // #1163: ÉN lagring — tittel og tekst i én transaksjon, med versjonen og tittelen fanen lastet. Har noen lagret siden,
      // svarer tjeneren 409 `section_changed` og skriver ingenting; teksten står i fanen.
      : await apiFetch(`/api/admin/content/sections/${encodeURIComponent(session.id)}`, getHeaders, {
        method: "PUT",
        body: JSON.stringify({ title, bodyMarkdown, expectedVersionNo: session.versionNo ?? 0, expectedTitle: session.loadedTitle ?? "", sourceLocale }),
      });
    return { data, translation };
  };
  try {
    const { data, translation } = slow ? await runWithWorkDialog(L("savingTranslating"), work) : await work();
    // Lagret: det oversatte er nå det som er lagret, og grunnlaget for neste lagrings «hva er endret».
    session.title = { ...translation.values.title };
    session.body = { ...translation.values.bodyMarkdown };
    session.savedTitle = { ...translation.values.title };
    session.savedBody = { ...translation.values.bodyMarkdown };
    // #1128: bilder med en tittel som alt-tekst — lagret likevel, men kvitteringen sier det.
    let altWarnings = [];
    const problems = translationProblems(translation, data.figureTranslation);
    if (!session.id) {
      session.id = data.section.id;
      session.activeVersionId = data.section.activeVersionId ?? null;
      session.hasUnpublishedChanges = Boolean(data.section.hasUnpublishedChanges);
      session.archivedAt = data.section.archivedAt ?? null;
      applySectionRevision(session, data.section);
      altWarnings = data.altWarnings ?? [];
      // Forfatteren har gått videre: seksjonen er laget, men adressen og skjermen tilhører en annen visning nå.
      // `false` og ikke `true`: skjemasida ville ellers merket visningen som står der NÅ, som «Alt lagret».
      if (!stillHere()) return false;
      // #1170: `returnTo`, fanen og `history.state` (merkene i return-to.js) står; bare `?new` blir til id-en.
      const opphav = detectRoute().returnTo;
      const lagret = `/admin-content/sections?id=${encodeURIComponent(session.id)}${opphav ? `&returnTo=${encodeURIComponent(opphav)}` : ""}`;
      history.replaceState(history.state, "", getFormPage().withTab(lagret));
      shownUrl = window.location.href;
      // Første lagring lager seksjonen: hodet får eierpanel, Eksporter osv. — tegn sida på nytt.
      getFormPage().render();
    } else {
      session.activeVersionId = data.section?.activeVersionId ?? null;
      session.hasUnpublishedChanges = Boolean(data.section?.hasUnpublishedChanges);
      // Revisjonen etter HVER lagring: neste lagring i samme fane sender den nye versjonen, ikke den fanen åpnet med.
      applySectionRevision(session, data.section);
      altWarnings = data.altWarnings ?? [];
      if (!stillHere()) return false;
      // Språkene lagringen fylte inn, står i feltene når forfatteren bytter språk.
      renderEditorFields();
    }
    // #705: hold status-merkelappen + Publiser/Avpubliser-knappen i editoren i synk etter lagring.
    refreshSectionLifecycleUI();
    if (!silent) {
      // #1163: lagret er ikke publisert. Meldingen sier at deltakerne ikke ser endringen før den er publisert.
      const saved = L("savedDraft");
      const alt = describeAltWarnings(altWarnings, t, tf);
      // Overskriften i selve meldingen: toast.js viser ikke samme tekst to ganger.
      // Skive 2: et språk eller en figur som ikke ble oversatt, sier lagringen fra om (publiseringen tilbyr å fylle det inn).
      if (alt.length > 0) showToast(`${saved} ${t("altCheck.heading")}`, "warning", [...problems, ...alt].join(" "));
      // Egen overskrift: toast.js viser ikke en melding som alt står (en lagring like før ville skjult denne).
      else if (problems.length > 0) showToast(`${saved} ${L("notAllTranslated")}`, "warning", problems.join(" "));
      else if (data.figureTranslation?.translated > 0) showToast(saved, "info", L("imagesTranslated"));
      else showToast(saved);
      if (status) status.textContent = saved;
    }
    return true;
  } catch (err) {
    apiErrorToast(err);
    return false;
  }
}

async function saveSection() {
  await persistSection();
}

/**
 * #1163 skive 2: oversettingen ved lagring (prinsipp 3). `plan` er `changedFieldTranslations` (admin-content-localized-copy.js):
 * for hvert endret felt, kilden og målene. Ett kall til /sections/localize per kilde- og målspråk, med feltene det paret har.
 *
 * Svarer med KOPIER av kartene med oversettelsene lagt inn. Et mål som ikke ble oversatt, står TOMT i kopien — ikke med den
 * gamle teksten: den er en oversettelse av noe som ikke står der lenger, og et tomt språk er det publiseringsporten fanger og
 * «Fyll inn det som mangler» fyller (prinsipp 4). Den gamle teksten finnes i den forrige versjonen.
 * #1109/#1112: et svar som endret rammene (`translation_structure_changed`) brukes ikke; er det KILDEN som har en ramme som ikke
 * tegnes, må forfatteren rette kilden. Begge samles for meldingen.
 */
async function translateForSave(plan, current) {
  const values = { title: { ...current.title }, bodyMarkdown: { ...current.bodyMarkdown } };
  const failed = [];
  const structureChanged = new Set();
  const sourceNotDrawn = new Map();
  const pairs = new Map();
  for (const [field, { sourceLocale, targetLocales }] of Object.entries(plan)) {
    for (const target of targetLocales) {
      const key = `${sourceLocale}>${target}`;
      if (!pairs.has(key)) pairs.set(key, { sourceLocale, target, fields: [] });
      pairs.get(key).fields.push(field);
    }
  }
  for (const { sourceLocale, target, fields } of pairs.values()) {
    let res = null;
    try {
      res = await apiFetch("/api/admin/content/sections/localize", getHeaders, {
        method: "POST",
        body: JSON.stringify({ ...Object.fromEntries(fields.map((field) => [field, values[field][sourceLocale]])), sourceLocale, targetLocale: target }),
      });
    } catch (err) {
      if (apiErrorCode(err) === "translation_structure_changed") {
        const undrawn = (err?.body?.details?.fields ?? [])
          .flatMap((field) => field?.problems ?? [])
          .filter((problem) => problem?.problem === "sourceNotDrawn")
          .map((problem) => `:::${problem.kind}`);
        if (undrawn.length > 0) sourceNotDrawn.set(target, undrawn);
        else structureChanged.add(target);
      }
    }
    for (const field of fields) {
      const translated = typeof res?.[field] === "string" ? res[field].trim() : "";
      values[field][target] = translated;
      if (!translated) failed.push({ field, locale: target });
    }
  }
  return { values, failed, structureChanged, sourceNotDrawn };
}

/** #1163 skive 2: det lagringen ikke fikk oversatt, som linjer i kvitteringen. Tom liste når alt gikk. */
function translationProblems(translation, figureTranslation) {
  const label = (codes) => [...new Set(codes)].map((code) => localeLabels[code] ?? code).join(", ");
  const lines = [];
  if (translation.sourceNotDrawn.size > 0) {
    const frames = [...new Set([...translation.sourceNotDrawn.values()].flat())].join(", ");
    lines.push(tf("sections.translateSourceFrameNotDrawn", { locales: label([...translation.sourceNotDrawn.keys()]), frames }));
  }
  if (translation.structureChanged.size > 0) lines.push(tf("sections.translateStructureChanged", { locales: label([...translation.structureChanged]) }));
  const other = translation.failed.map((f) => f.locale).filter((locale) => !translation.sourceNotDrawn.has(locale) && !translation.structureChanged.has(locale));
  if (other.length > 0) lines.push(tf("sections.translateFailedOnSave", { locales: label(other) }));
  if (figureTranslation?.failed > 0) lines.push(tf("sections.figuresNotTranslated", { count: figureTranslation.failed }));
  return lines;
}

// Image upload (#489/U2): upload to the section's blob storage, then insert a markdown
// image referencing the asset (![alt](asset:<id>)) at the cursor. Assets attach to a
// section id, so an unsaved section is auto-saved first (transparent to the author).
// Alt text is mandatory (a11y).
function insertAtCursor(text) {
  const ta = document.getElementById("markdownInput");
  if (!ta) return;
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? start;
  ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
  const pos = start + text.length;
  ta.setSelectionRange(pos, pos);
  ta.focus();
}

async function uploadImage(file) {
  // Bilder hører til en lagret seksjon. Knappen er slått av til seksjonen finnes (produkteier
  // 13.09: «Knapp bør ikke være synlig før den kan brukes, eller den bør ikke være aktiv»). Ingen
  // stille autolagring: den ga bare «må ha både navn og innhold» uten sammenheng.
  if (!editing.id) {
    showToast(L("saveFirst"), "info");
    return;
  }
  const alt = window.prompt(L("altPrompt"), "");
  if (alt === null) return; // cancelled
  const btn = document.getElementById("uploadImageBtn");
  if (btn) btn.disabled = true;
  const stillHere = sameView();
  try {
    const fd = new FormData();
    fd.append("file", file);
    const res = await apiFetch(`/api/admin/content/sections/${encodeURIComponent(editing.id)}/assets`, getHeaders, {
      method: "POST",
      body: fd,
    });
    // #1154: bildet hører til seksjonen det ble lastet opp i. Byttet forfatteren seksjon i mellomtiden, ble
    // lenka satt inn i teksten til den nye. Bildet ligger på den første seksjonen og kan settes inn derfra senere.
    if (!stillHere()) return;
    insertAtCursor(`![${alt}](${res.asset.ref})`);
    captureInputs();
    // #1213: teksten er endret fra kode, og da kommer det ingen `input`-hendelse. Uten dette sto seksjonen som «Alt lagret», med
    // «Lagre» slått av og uten spørsmål før man gikk videre, og bildet i teksten gikk tapt.
    getFormPage().markDirty();
    schedulePreview();
    showToast(L("imageInserted"));
  } catch (err) {
    apiErrorToast(err);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

// #1155: adressen til det som vises nå. Nettleserens tilbake-knapp har alt byttet adresse når vi får vite om den,
// så dette er det eneste stedet den forrige står.
let shownUrl = window.location.href;

function renderRoute() {
  viewToken += 1;
  shownUrl = window.location.href;
  const route = detectRoute();
  if (route.view === "editor") {
    // Navigering til et element: start på første fane (form-page.js `resetTab`).
    getFormPage().resetTab();
    renderEditorView(route.sectionId);
  } else renderListView();
}

// #1155: nettleserens tilbake- og fram-knapp gikk fra et skjema med ulagret tekst uten å spørre, og teksten var borte.
// «← Tilbake»-lenka og menyene spør; nå gjør denne veien det også. Svarer forfatteren nei, settes adressen tilbake.
function onPopState() {
  // #1155: «Hopp til hovedinnhold» endrer bare `#…`. Det er ikke en navigering: seksjonen skal ikke hentes på nytt, og sida
  // skal ikke spørre om ulagret tekst.
  if (sameAddressIgnoringHash(window.location.href, shownUrl)) return;
  if (backAlreadyAnswered) {
    backAlreadyAnswered = false;
    renderRoute();
    return;
  }
  if (formPage && !formPage.confirmLeave()) {
    history.pushState({}, "", shownUrl);
    return;
  }
  renderRoute();
}

/** Samme side, bare et annet `#…`? */
function sameAddressIgnoringHash(a, b) {
  return String(a).split("#")[0] === String(b).split("#")[0];
}

function buildLocaleSelector() {
  if (!localeSelect) return;
  localeSelect.innerHTML = supportedLocales.map((l) => `<option value="${l}"${l === currentLocale ? " selected" : ""}>${localeLabels[l] ?? l}</option>`).join("");
  localeSelect.addEventListener("change", () => {
    currentLocale = localeSelect.value;
    localStorage.setItem("participant.locale", currentLocale);
    if (_headerValues && typeof _headerValues === "object") _headerValues["x-locale"] = currentLocale;
    // #1155: i et åpent skjema hentet språkbyttet seksjonen på nytt, og ulagret tekst var borte uten spørsmål.
    // Innholdet avhenger ikke av menyspråket: tegn skjemaet på nytt fra `editing` (feltene fanges ved hvert tastetrykk).
    // «Ulagret» står som det sto.
    if (detectRoute().view === "editor" && editing && document.getElementById("titleInput")) {
      getFormPage().render();
      return;
    }
    renderRoute();
  });
}

function renderWorkspaceNavigation() {
  if (!workspaceNav) return;
  const items = resolveWorkspaceNavigationItems(
    participantRuntimeConfig?.navigation?.items,
    resolveActiveWorkspaceRoles().join(","),
    window.location.pathname,
  );
  renderWorkspaceNavigationWithProfile({ workspaceNav, localePicker, items, buildLabel: (item) => tNav(item.labelKey) || item.id });
}

// #705-UX(H): vis Kalibrering-fanen for brukere med kalibreringstilgang (likt kurs/modul-sidene).
function renderContentAreaNav() {
  const calibrationRoles = new Set(participantRuntimeConfig.calibrationWorkspace?.accessRoles ?? []);
  const userRoles = new Set(resolveActiveWorkspaceRoles());
  const hasCalibrationRole = [...calibrationRoles].some((r) => userRoles.has(r));
  if (navKalibrering) navKalibrering.hidden = !hasCalibrationRole;
}

async function init() {
  try {
    const cfg = await getConsoleConfig();
    participantRuntimeConfig = cfg;
    const defaults = cfg?.identityDefaults?.contentAdmin ?? cfg?.identityDefaults ?? {};
    _headerValues = buildConsoleHeaders({
      userId: defaults.userId,
      email: defaults.email,
      name: defaults.name,
      department: defaults.department,
      roles: Array.isArray(defaults.roles) ? defaults.roles.join(",") : defaults.roles,
      locale: currentLocale,
    });
    // Live roles drive the workspace nav filter (identityDefaults is undefined in prod).
    try {
      const me = await apiFetch("/api/me", getHeaders);
      activeUserRoles = Array.isArray(me?.user?.roles) ? me.user.roles : [];
    } catch {
      activeUserRoles = [];
    }
  } catch {
    _headerValues = {};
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

  window.addEventListener("popstate", onPopState);
  // #1170: åpnet rett fra kurset? Da merkes oppføringen, og «← Tilbake til kurset» går ett steg tilbake.
  if (detectRoute().view === "editor") markIfOverCourse(detectRoute().returnTo);
  renderRoute();
}

init();
