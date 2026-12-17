import { apiFetch, buildConsoleHeaders, getConsoleConfig } from "/static/api-client.js";
import { initConsentGuard } from "/static/consent-guard.js";
import { resolveWorkspaceNavigationItems } from "/static/participant-console-state.js";
import { renderWorkspaceNavigationWithProfile } from "./workspace-nav.js";
import { showToast } from "/static/toast.js";
import { describeApiError } from "/static/api-error.js";
import { supportedLocales, localeLabels, translations as adminContentTranslations } from "/static/i18n/admin-content-translations.js";
import { resolveInitialLocale, createTranslator } from "/static/i18n-locale.js";
import { renderOwnerPanel } from "/static/owner-panel.js";
import { createListPage } from "/static/list-page.js";
import { createFormPage, formPageTexts, hrefWithoutTab } from "/static/form-page.js";
import { OVER_LIST_KEY, isOverList } from "/static/return-to.js";
import { lifecycleOf } from "/static/content-status-badge.js";
import { confirmLifecycleStep } from "/static/module-lifecycle-dialogs.js";

// #645/CL-3: admin UI for classes (cohorts) — list, create, manage members, assign courses.

const pageContent = document.getElementById("pageContent");
const workspaceNav = document.getElementById("workspaceNav");
const localePicker = document.querySelector(".locale-picker");
const localeSelect = document.getElementById("localeSelect");
const appVersionLabel = document.getElementById("appVersion");

// #705-UX(D): klasser-siden manglet i18n-oppslag, så topp-navet viste råe nøkler (nav.participant …).
let currentLocale = resolveInitialLocale(supportedLocales);
const { t: tNav, tf } = createTranslator(adminContentTranslations, () => currentLocale);

// #972/#965: ni toaster og to tomtilstander viste `err.message` — som apiFetch bygger som
// `"<status>: <hele JSON-kroppen>"`. En norsk forfatter som ikke eier klassen fikk altså
// `403: {"error":"content_ownership","message":"You can only modify content you own."}` og lærte
// verken at årsaken var eierskap eller at løsningen er å be om å bli lagt til som eier.
// De norske `?? "Kunne ikke arkivere."`-fallbackene var død kode — apiFetch setter alltid `message`.
function apiErrorToast(error) {
  const { headline, detail } = describeApiError(error, tNav);
  showToast(headline, "error", detail);
}

function apiErrorText(error) {
  return describeApiError(error, tNav).headline;
}

let _headerValues = {};
let participantRuntimeConfig = {};
let isAdministrator = false;
let activeUserRoles = [];
function getHeaders() { return _headerValues; }

// Workspace nav items are filtered by the signed-in user's roles. Prefer the live /api/me roles;
// fall back to mock identityDefaults; finally to SUBJECT_MATTER_OWNER so the nav is never empty.
function resolveActiveWorkspaceRoles() {
  if (Array.isArray(activeUserRoles) && activeUserRoles.length > 0) return activeUserRoles;
  const defaults = participantRuntimeConfig?.identityDefaults?.contentAdmin ?? participantRuntimeConfig?.identityDefaults ?? {};
  return Array.isArray(defaults.roles) && defaults.roles.length > 0 ? defaults.roles : ["SUBJECT_MATTER_OWNER"];
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// #1038: kurstittelen kommer ferdig valgt for leserens språk fra serveren (`title` på
// klassens tildelinger, `displayTitle` på kurslista). Klienten skal ikke ha egen reservekjede for
// språk — den ville vært en annen enn serverens, og de to ville vært uenige om hva en delvis oversatt
// tittel skal vise. Klienten viser strengen den får; språket sendes som `x-locale`.
function courseTitle(value) {
  return typeof value === "string" && value.trim() ? value : tNav("ui.untitledItem");
}

// #497: a class-assigned due date (dueAt) is stored as UTC midnight of the picked date; format from the
// date part so the displayed day never shifts by timezone. Returns "DD.MM.YYYY" or null.
function formatDueDate(iso) {
  if (!iso) return null;
  const datePart = String(iso).slice(0, 10); // YYYY-MM-DD
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : null;
}

// #705-family: classes now render Aktive/Arkiverte consistently with the other lifecycle lists.
// Classes are 2-state (aktiv/arkivert) — no draft/publish — so the filter has Aktive/Arkiverte/Alle
// (no "Publiserte"), and status is shown as an "Arkivert"-badge rather than the full 3-state badge.
// #1046: lista er den felles listesida (list-page.js). Her ligger bare oppskriften for klasser.
let listPage = null;

function classTypeLabel(c) {
  if (c.isSystem) return tNav("classes.type.system");
  if (c.kind === "ENTRA") return "Entra";
  return tNav("classes.type.manual");
}

function getListPage() {
  if (listPage) return listPage;
  listPage = createListPage({
    host: pageContent,
    // #1155: en treg liste tegnes ikke over en klasse som er åpnet i mellomtiden.
    stillShown: () => !classRouteOpen(),
    ids: { tbody: "classesTableBody", search: "classesSearch" },
    texts: {
      title: tNav("classes.title"), lead: tNav("classes.lead"),
      searchPlaceholder: tNav("classes.searchPlaceholder"), searchLabel: tNav("classes.searchLabel"), filterGroupLabel: tNav("classes.filterGroupLabel"),
      empty: tNav("classes.empty"), emptyFiltered: tNav("classes.emptyFiltered"), loadError: tNav("classes.loadError"), more: tNav("form.more"),
    },
    headerActions: [
      { id: "importUsersBtn", label: tNav("classes.importUsers"), title: tNav("classes.importUsersHint"), hidden: !isAdministrator },
      { id: "syncEntraBtn", label: tNav("classes.syncEntra"), title: tNav("classes.syncEntraHint"), hidden: !isAdministrator },
      { id: "newClassBtn", label: tNav("classes.newClass"), kind: "primary" },
    ],
    headerExtraHtml: isAdministrator ? `<input type="file" id="importUsersFile" accept="application/json,.json" style="display:none">` : "",
    // #1046 B2: samme rekkefølge som Moduler/Kurs/Seksjoner — «Alle» først, «Aktive» forhåndsvalgt.
    filters: { options: [["all", tNav("ui.filter.all")], ["active", tNav("ui.filter.active")], ["archived", tNav("ui.filter.archived")]], initial: "active" },
    search: { matches: (c, q) => String(c.name ?? "").toLowerCase().includes(q) || String(c.id).toLowerCase().includes(q) },
    sort: { key: "name", dir: "asc", locale: () => currentLocale },
    columns: [
      { key: "name", label: tNav("ui.name"), className: "col-name", sortValue: (c) => c.name ?? "", render: (c) =>
        `${escapeHtml(c.name)}${c.isSystem ? `<span class="system-badge">${escapeHtml(tNav("classes.type.system"))}</span>` : ""}${lifecycleOf(c) === "archived" ? ` <span class="status-badge status-badge--archived">${escapeHtml(tNav("ui.status.archived"))}</span>` : ""}` },
      { key: "type", label: tNav("ui.type"), render: (c) => escapeHtml(classTypeLabel(c)) },
      // 2.186.1: systemklassen har ingen medlemsrader (alle med deltakerrollen er med), så «0» her var feil. «Alle», og størst ved sortering.
      { key: "members", label: tNav("classes.col.members"), sortValue: (c) => c.isSystem ? Number.MAX_SAFE_INTEGER : c._count?.members ?? 0, render: (c) => c.isSystem ? escapeHtml(tNav("classes.systemMembersCount")) : String(c._count?.members ?? 0) },
      { key: "courses", label: tNav("classes.col.assignedCourses"), sortValue: (c) => c._count?.courseAssignments ?? 0, render: (c) => String(c._count?.courseAssignments ?? 0) },
    ],
    rowId: (c) => c.id,
    actions: (c) => {
      // #787 slice 5: eier/admin styrer om handlingene vises (speiler eierskaps-vakta). Systemklasser
      // er ueide → bare admin forvalter dem, som før.
      const canManage = c.canManage !== false;
      const id = escapeHtml(c.id);
      // #1198: alle produsenter kan lese alle klasser, så «Åpne» står også for en klasse leseren ikke eier (den åpnes
      // skrivebeskyttet). Før sto bare «Kun for eier», uten vei inn.
      const openBtn = `<button class="row-action-btn" data-action="open" data-id="${id}">${escapeHtml(tNav("ui.action.open"))}</button>`;
      // #1169 skive 3 (doc/DECISIONS.md 28.11.2026): Åpne · Gjenopprett (arkivert) · «Mer» med Arkiver / Slett. En klasse leseren
      // ikke eier, har ingenting under «Mer» (ingen kopi eller eksport av klasser), så der står ingen «Mer» (punkt 5).
      if (!canManage) {
        return {
          primary: [openBtn],
          after: [`<span class="row-readonly-note" title="${escapeHtml(tNav("classes.ownerOnlyHint"))}">${escapeHtml(tNav("ui.ownerOnly"))}</span>`],
        };
      }
      const archived = lifecycleOf(c) === "archived";
      const name = escapeHtml(c.name);
      return {
        primary: [openBtn, !c.isSystem && archived ? `<button class="row-action-btn" data-action="restore" data-id="${id}" data-name="${name}">${escapeHtml(tNav("ui.action.restore"))}</button>` : ""],
        more: [
          !c.isSystem && !archived ? `<button class="row-action-btn" data-action="archive" data-id="${id}" data-name="${name}">${escapeHtml(tNav("ui.action.archive"))}</button>` : "",
          !c.isSystem && archived ? `<button class="row-action-btn destructive" data-action="delete" data-id="${id}" data-name="${name}">${escapeHtml(tNav("ui.action.delete"))}</button>` : "",
        ],
      };
    },
    load: async () => (await apiFetch("/api/admin/content/classes", getHeaders)).classes ?? [],
    describeError: (err) => apiErrorText(err),
    onAction: (action, id, btn) => {
      if (action === "open") goToClass(id);
      if (action === "archive") archiveClass(id, btn.dataset.name, { button: btn });
      if (action === "restore") restoreClassInAdmin(id, btn.dataset.name, { button: btn });
      if (action === "delete") deleteClassInAdmin(id, btn.dataset.name, { button: btn });
    },
    afterRender: () => {
      document.getElementById("newClassBtn")?.addEventListener("click", createClassFlow);
      document.getElementById("syncEntraBtn")?.addEventListener("click", syncEntraUsers);
      const importBtn = document.getElementById("importUsersBtn");
      const importFile = document.getElementById("importUsersFile");
      importBtn?.addEventListener("click", () => importFile?.click());
      importFile?.addEventListener("change", () => importUsersFromFile(importFile));
    },
  });
  return listPage;
}

async function renderListView() {
  // #1155: kalles også av jobber startet i lista, etter at de har ventet. Har forfatteren åpnet en klasse i
  // mellomtiden, ville lista blitt tegnet over skjemaet.
  if (classRouteOpen()) return;
  pageContent.innerHTML = `<div class="page-loading">${escapeHtml(tNav("ui.loading"))}</div>`;
  await getListPage().reload().catch(() => undefined);
}

// #1114: det synkroniseringen ikke gjorde, og hvorfor. En bruker med samme e-post som en annen
// kobles aldri (produkteier 2026-10-25); administrator får vite hvem, så hen kan rydde i Entra.
// Pseudonymiserte telles bare. Var to håndskrevne setninger på bokmål, uten det som ble hoppet over.
function syncResultToast(run, headlineKey) {
  const parts = [tf(headlineKey, { created: run.createdCount ?? 0, updated: run.updatedCount ?? 0 })];
  if (run.skippedConflictCount) parts.push(tf("classes.syncSkippedConflict", { count: run.skippedConflictCount }));
  if (run.skippedAnonymizedCount) parts.push(tf("classes.syncSkippedAnonymized", { count: run.skippedAnonymizedCount }));
  if (run.failedCount) parts.push(tf("classes.syncFailed", { count: run.failedCount }));
  const conflicts = Array.isArray(run.conflicts) ? run.conflicts.map((c) => c.email).filter(Boolean) : [];
  const detail = conflicts.length > 0
    ? tf("classes.syncConflictList", { emails: conflicts.slice(0, 10).join(", ") + (conflicts.length > 10 ? " …" : "") })
    : undefined;
  showToast(parts.join(" "), run.failedCount ? "error" : run.skippedConflictCount ? "warning" : "success", detail);
}

// #690: import users from the configured Entra group ("Alle i A-2 Norge") so they are searchable
// for class membership before their first login. ADMINISTRATOR only.
async function syncEntraUsers() {
  const btn = document.getElementById("syncEntraBtn");
  if (btn) { btn.disabled = true; btn.textContent = tNav("classes.syncing"); }
  try {
    const res = await apiFetch("/api/admin/sync/org/entra", getHeaders, { method: "POST" });
    syncResultToast(res?.run ?? {}, "classes.syncDone");
  } catch (err) {
    apiErrorToast(err);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = tNav("classes.syncEntra"); }
  }
}

// #690 fallback: when the managed identity lacks Graph permission (admin consent pending), an
// ADMINISTRATOR can still seed users with their own delegated access — export the group members
// (e.g. `az ad group member list`) to a JSON file shaped `{ source, users: [{externalId,email,name}] }`
// and import it here. Routes through the same admin-only delta endpoint as the automatic sync.
async function importUsersFromFile(input) {
  const file = input?.files?.[0];
  if (!file) return;
  const btn = document.getElementById("importUsersBtn");
  if (btn) { btn.disabled = true; btn.textContent = tNav("classes.importing"); }
  try {
    const text = await file.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(tNav("classes.importInvalidJson"));
    }
    const users = Array.isArray(payload) ? payload : payload?.users;
    if (!Array.isArray(users) || users.length === 0) {
      throw new Error('Fila må inneholde et "users"-array med minst én bruker.');
    }
    const body = { source: typeof payload?.source === "string" && payload.source.trim() ? payload.source.trim() : "manual_file_import", users };
    const res = await apiFetch("/api/admin/sync/org/delta", getHeaders, { method: "POST", body: JSON.stringify(body) });
    syncResultToast(res?.run ?? {}, "classes.importDone");
  } catch (err) {
    apiErrorToast(err);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = tNav("classes.importUsers"); }
    input.value = ""; // allow re-selecting the same file
  }
}

// #1046 nivå to (1b): «Ny klasse» åpner et tomt skjema; klassen lages ved første Lagre. Var en
// nettleser-prompt som ikke kunne oversettes eller stiles.
function createClassFlow() {
  return goToClass(null);
}

// #1168: sidas dialog, som modulene og seksjonene, i stedet for nettleserens spørreboks («Arkivere klassen …?»). Den sier hva
// arkiveringen gjør med medlemmenes kurs (classService.ts, `getClassAssignedCourseDueDates`): kurs de bare har fått gjennom
// klassen og ikke har begynt på, forsvinner fra Mine kurs; påbegynte og fullførte blir stående; påminnelsene stopper.
async function archiveClass(id, name, { stay = false, button = null } = {}) {
  const confirmed = await confirmLifecycleStep({
    kind: "archive",
    title: tf("classes.archiveDialog.title", { name }),
    text: tNav("classes.archiveDialog.text"),
    confirmLabel: tNav("classes.archiveDialog.confirm"),
    t: tNav,
    returnFocusTo: button,
  });
  if (!confirmed) return;
  const still = sameView();
  try {
    // #1046 D3: POST /archive, som kurs og seksjoner. DELETE sletter nå for godt.
    await apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}/archive`, getHeaders, { method: "POST" });
    showToast(tNav("classes.archived"), "success");
    // #1155: har forfatteren gått videre (tilbake-knappen mens arkiveringen gikk), tegnes ikke klassen over det som står der.
    if (stay) { if (still()) await openClass(id); return; }
    await renderListView();
  } catch (err) {
    apiErrorToast(err);
  }
}

// #1046 D3: sletting for godt, bare fra en arkivert rad. Produkteier ba om «er du helt sikker».
// #1168: sidas dialog med rød knapp; teksten er den samme som spørreboksen hadde.
async function deleteClassInAdmin(id, name, { button = null } = {}) {
  const confirmed = await confirmLifecycleStep({
    kind: "delete",
    title: tf("classes.deleteDialog.title", { name }),
    text: tNav("classes.deleteDialog.text"),
    confirmLabel: tNav("classes.deleteDialog.confirm"),
    danger: true,
    t: tNav,
    returnFocusTo: button,
  });
  if (!confirmed) return;
  const still = sameView();
  try {
    await apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}`, getHeaders, { method: "DELETE" });
    showToast(tNav("classes.deleted"), "success");
    // #1155: har forfatteren åpnet en annen klasse mens slettingen gikk, står den; lista hentes neste gang den vises.
    if (!still()) return;
    history.replaceState({}, "", window.location.pathname);
    shownUrl = window.location.href;
    viewToken += 1;
    openClassState = null;
    await renderListView();
  } catch (err) {
    apiErrorToast(err);
  }
}

// #705-family: reverse of archiveClass — restore an archived class so it is active again.
// #1168: gjenoppretting spør ikke (kursets mønster: den kan gjøres om med «Arkiver»), men meldingen sier hvilken klasse som kom
// tilbake.
// Uten spørsmål kunne et dobbeltklikk sende to gjenopprettinger (QA 2.181.0): knappen er opptatt mens den første går.
async function restoreClassInAdmin(id, name, { stay = false, button = null } = {}) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  const still = sameView();
  try {
    await apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}/restore`, getHeaders, { method: "POST" });
    showToast(tf("classes.restoredNamed", { name }), "success");
    if (stay) { if (still()) await openClass(id); return; }
    await renderListView();
  } catch (err) {
    apiErrorToast(err);
    if (button) button.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Det åpnede elementet: den felles skjemasida (form-page.js). #1046 nivå to.
//
// Produkteier 12.09: lag nytt = åpne et tomt element (ingen prompt); Lagre-knapp med
// «Alt lagret / Ulagrede endringer» og spørsmål før man forlater. Klassen har fått URL
// (?id=… / ?new) som seksjoner, så tilbake-knappen i nettleseren og dyplenker virker.
// ---------------------------------------------------------------------------

let formPage = null;
let openClassState = null; // { id, klass, members, courses, allCourses } — null når lista vises

function classUrl(id) {
  // Sida bor både på /admin-content/classes og /deltakere/klasser (#765); behold den man står på.
  const base = window.location.pathname;
  return id ? `${base}?id=${encodeURIComponent(id)}` : `${base}?new`;
}

function goToClass(id, { replace = false } = {}) {
  const url = classUrl(id);
  if (replace) {
    // #1170: første lagring bytter `?new` med id-en og beholder fanen og `history.state` (lista rett under).
    history.replaceState(history.state, "", getFormPage().withTab(url));
  } else {
    // #1170: åpnet fra lista ligger klassen rett over den; da gjør appens tilbake `history.back()` (goToList).
    history.pushState(classRouteOpen() ? {} : { [OVER_LIST_KEY]: true }, "", url);
    getFormPage().resetTab();
  }
  shownUrl = window.location.href;
  return openClass(id);
}

// #1170: appens tilbake har alt spurt om det ulagrede (form-page.js) når den går ett steg tilbake til lista; `popstate` som
// følger, skal ikke spørre en gang til.
let backAlreadyAnswered = false;

function goToList() {
  // #1170: appens tilbake og nettleserens tilbake fører til samme sted. Ligger lista rett under, ett steg tilbake (nettleserens
  // fram-knapp åpner klassen igjen); ellers lista med en ny oppføring, som før.
  if (isOverList()) {
    backAlreadyAnswered = true;
    history.back();
    return Promise.resolve();
  }
  history.pushState({}, "", window.location.pathname);
  shownUrl = window.location.href;
  openClassState = null;
  return renderListView();
}

// #1155: adressen til det som vises nå (nettleserens tilbake-knapp har alt byttet adresse når vi får vite om den),
// og et nummer per visning, så en klasse som laster ferdig etter at forfatteren har gått videre, ikke tegnes over
// det som står der (samme mønster som seksjonssiden, #1154).
let shownUrl = window.location.href;
let viewToken = 0;
/**
 * #1155: tas før en jobb venter, og spørres etterpå: står den samme adressen (samme klasse, eller lista) fortsatt på skjermen?
 * Adressen, ikke visningstelleren (QA-porten 2.194.0): en jobb som henter klassen på nytt, teller opp, og da trodde en annen jobb
 * i samme klasse («Fjern» på to deltakere rett etter hverandre), eller en lagring som gikk samtidig, at forfatteren hadde gått
 * videre. Et språkbytte endrer heller ikke adressen.
 */
function sameView() {
  // #1170: fanen står i adressen, men et fanebytte er ikke å gå videre.
  const url = hrefWithoutTab(shownUrl);
  return () => url === hrefWithoutTab(shownUrl);
}

/** Står adressen på en klasse (åpen eller ny)? Da er det ikke lista som skal vises. */
function classRouteOpen() {
  const q = new URLSearchParams(window.location.search);
  return q.has("new") || Boolean(q.get("id"));
}

// #1155: deltakere og kurs lagres hver for seg, og klassen hentes på nytt etterpå. Navn og beskrivelse som ikke er
// lagret, forsvant da uten spørsmål. Nå overlever de hentingen, og klassen står fortsatt som «Ulagrede endringer».
async function reloadOpenClass(id) {
  // Bare når skjemaet faktisk står der. «Ulagret» fra en klasse man forlot med OK, lever til neste klasse er ferdig
  // lastet; et språkbytte i det vinduet leste et navnefelt som ikke fantes, og satte tomt navn inn i den nye klassen
  // (QA-porten 2.158.1).
  const nameField = document.getElementById("className");
  const unsaved = nameField && getFormPage().state.dirty
    ? { name: nameField.value, description: document.getElementById("classDescription")?.value ?? "" }
    : null;
  await openClass(id);
  if (!unsaved || (openClassState?.id ?? null) !== (id ?? null)) return;
  const name = document.getElementById("className");
  const description = document.getElementById("classDescription");
  if (!name || !description) return;
  name.value = unsaved.name;
  description.value = unsaved.description;
  const page = getFormPage();
  page.refreshTitle();
  page.markDirty();
}

const formTexts = () => formPageTexts(tNav, { back: tNav("classes.back"), typeLabel: tNav("classes.typeLabel"), untitled: tNav("classes.untitled") });

function getFormPage() {
  if (formPage) return formPage;
  formPage = createFormPage({
    host: pageContent,
    texts: formTexts,
    onBack: () => goToList(),
    title: () => (document.getElementById("className")?.value ?? openClassState?.klass?.name ?? "").trim(),
    item: () => openClassState?.klass ?? null,
    isNew: () => !openClassState?.id,
    t: tNav,
    actions: () => {
      const k = openClassState?.klass;
      if (!k?.id || k.isSystem || k.canManage === false) return [];
      const archived = Boolean(k.archivedAt);
      // #1169 skive 2 (doc/DECISIONS.md 28.11.2026): Gjenopprett er hovedhandlingen for en arkivert klasse; Arkiver og Slett står
      // under «Mer», som i de andre hodene.
      return archived
        ? { primary: [`<button class="row-action-btn is-primary" data-action="restore">${escapeHtml(tNav("ui.action.restore"))}</button>`],
          more: [`<button class="row-action-btn destructive" data-action="delete">${escapeHtml(tNav("ui.action.delete"))}</button>`] }
        : { more: [`<button class="row-action-btn" data-action="archive">${escapeHtml(tNav("ui.action.archive"))}</button>`] };
    },
    // #1170: fanen står i adressen (form-page.js), og `shownUrl` følger med, så «Hopp til hovedinnhold» etter et fanebytte ikke
    // regnes som navigering.
    tabs: { items: () => [{ id: "rediger", label: tNav("ui.tab.edit") }, { id: "innstillinger", label: tNav("ui.tab.settings") }], onChange: () => { shownUrl = window.location.href; } },
    body: () => classFormBodyHtml(),
    // #1198: Lagre er skjult for en klasse leseren ikke kan endre (som `courseIsLocked` for kurs).
    save: { onSave: () => saveClassForm(), get hidden() { return classIsLocked(); } },
    afterRender: () => bindClassFormHandlers(),
  });
  formPage.installGuards();
  return formPage;
}

async function openClass(id) {
  viewToken += 1;
  const token = viewToken;
  pageContent.innerHTML = `<div class="page-loading">${escapeHtml(tNav("ui.loading"))}</div>`;
  let klass = null, members = [], courses = [], allCourses = [];
  try {
    if (id) {
      [klass, members, courses, allCourses] = await Promise.all([
        apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}`, getHeaders).then((r) => r.class ?? null),
        apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}/members`, getHeaders).then((r) => r.members ?? []),
        apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}/courses`, getHeaders).then((r) => r.courses ?? []),
        apiFetch("/api/admin/content/courses", getHeaders).then((r) => r.courses ?? []),
      ]);
      // #1198: lesingen er åpen for alle produsenter, og tjeneren sier `canManage` for den som leser. En eldre tjener sender
      // ikke feltet; der gikk enkeltoppslaget gjennom eierskapsvakta, så den som kom hit, kunne forvalte.
      if (klass) klass.canManage = klass.canManage !== false;
    }
  } catch (err) {
    if (token !== viewToken) return;
    pageContent.innerHTML = `<div class="empty-state"><p class="empty-state-title">${escapeHtml(tNav("classes.loadOneError"))}</p><p class="empty-state-text">${escapeHtml(apiErrorText(err))}</p></div>`;
    return;
  }
  // Forfatteren har gått videre mens klassen lastet: ikke tegn den over det som vises nå.
  if (token !== viewToken) return;
  openClassState = { id: id ?? null, klass, members, courses, allCourses };
  const page = getFormPage();
  page.render();
  page.markClean();
  if (!id) document.getElementById("className")?.focus();
}

/** #1198: den åpne klassen er lagret, og leseren kan ikke endre den (ikke eier; systemklassen for en produsent). */
function classIsLocked() {
  const st = openClassState;
  return Boolean(st?.id) && st?.klass?.canManage === false;
}

function classFormBodyHtml() {
  const st = openClassState ?? { klass: null, members: [], courses: [], allCourses: [] };
  const k = st.klass;
  const isNew = !st.id;
  // Produkteier 2026-11-08: ingen nye deltakere eller kurs i en arkivert klasse. Serveren nekter (`class_archived`); her vises ikke
  // feltene i det hele tatt, bare hvorfor. Å fjerne en deltaker eller et kurs går fortsatt. Etter «Gjenopprett» er feltene tilbake.
  const archived = Boolean(k?.archivedAt);
  // #1198: en klasse leseren ikke kan endre (ikke eier, eller systemklassen for en produsent), vises skrivebeskyttet: ingen «Fjern»,
  // ingen fristfelt, ingen søk etter deltakere eller tildeling av kurs, og Lagre er skjult (`classIsLocked`). Tjeneren nekter
  // skrivingene uansett (eierskapsvakta); dette er for at skjermen ikke skal tilby noe som gir 403.
  const locked = classIsLocked();
  // #1046 G1: den delte «rad i skjema» (shared.css .form-row) — samme rad som kursets innhold.
  const memberRows = st.members.map((m) => `<li class="form-row">
      <span class="form-row-title">${escapeHtml(m.name)}</span>
      ${m.email ? `<span class="form-row-meta">${escapeHtml(m.email)}</span>` : ""}
      ${locked ? "" : `<span class="form-row-actions"><button type="button" class="row-action-btn destructive" data-remove-member="${escapeHtml(m.userId)}" aria-label="${escapeHtml(tNav("ui.action.remove"))} ${escapeHtml(m.name)}">${escapeHtml(tNav("ui.action.remove"))}</button></span>`}
    </li>`).join("");
  const courseRows = st.courses.map((c) => {
    const due = formatDueDate(c.dueAt);
    // #967: si hvorfor ingen i klassen beveger seg. Et arkivert eller upublisert kurs er usynlig
    // for deltakeren, og påminnelser sendes ikke lenger for det — men tildelingen står igjen.
    const unreachable = c.courseArchived
      ? tNav("classes.course.archivedNote")
      : c.coursePublished === false
        ? tNav("classes.course.unpublishedNote")
        : "";
    // #1192: fristen endres på raden. Før var eneste vei å fjerne kurset og legge det til igjen, som også sendte «nytt kurs» på
    // nytt. Lagres med knappen, ikke ved `change`: et datofelt sender `change` for hver gyldig dato mens året skrives, og hver
    // lagring flytter `dueSetAt` (som avgjør om en ny hovedversjon kreves). Arkivert klasse eller kurs: serveren nekter, så bare tekst.
    const editable = !archived && !c.courseArchived && !locked;
    const savedDue = c.dueAt ? String(c.dueAt).slice(0, 10) : "";
    const dueHtml = editable
      ? `<label class="form-row-due"><span class="form-row-meta">${escapeHtml(tNav("classes.course.deadline"))}</span>
          <input type="date" data-course-due="${escapeHtml(c.courseId)}" data-saved="${escapeHtml(savedDue)}" value="${escapeHtml(savedDue)}"
            aria-label="${escapeHtml(tf("classes.course.deadlineFor", { title: courseTitle(c.title) }))}" /></label>
         <button type="button" class="row-action-btn" data-save-due="${escapeHtml(c.courseId)}" disabled>${escapeHtml(tNav("classes.course.saveDeadline"))}</button>`
      : `<span class="form-row-meta">${due ? `${escapeHtml(tNav("classes.course.deadline"))}: ${escapeHtml(due)}` : escapeHtml(tNav("classes.course.noDeadline"))}</span>`;
    return `<li class="form-row form-row--course">
      <span class="form-row-title">${escapeHtml(courseTitle(c.title))}</span>
      ${unreachable ? `<span class="form-row-meta form-row-meta--warn">${escapeHtml(unreachable)}</span>` : ""}
      ${dueHtml}
      ${locked ? "" : `<span class="form-row-actions"><button type="button" class="row-action-btn destructive" data-remove-course="${escapeHtml(c.courseId)}" aria-label="${escapeHtml(tNav("classes.course.remove"))}">${escapeHtml(tNav("ui.action.remove"))}</button></span>`}
      ${editable && Number(c.courseVersionMajor) > 1 ? `<p class="form-row-note" data-due-note hidden>${escapeHtml(tf("classes.course.newVersionDeadlineNote", { major: c.courseVersionMajor }))}</p>` : ""}
    </li>`;
  }).join("");
  const assignedIds = new Set(st.courses.map((c) => c.courseId));
  // #688: don't offer archived courses for assignment — they are retired and shouldn't be assigned.
  const courseOptions = st.allCourses.filter((c) => !assignedIds.has(c.id) && !c.archivedAt).map((c) => `<option value="${escapeHtml(c.id)}" data-major="${escapeHtml(String(c.versionMajor ?? 1))}">${escapeHtml(courseTitle(c.displayTitle))}</option>`).join("");
  const readOnly = Boolean(k?.isSystem) || locked;
  const archivedNote = `<p class="small" data-class-archived-note style="margin:6px 0 0">${escapeHtml(tNav("classes.archivedReadonly"))}</p>`;
  // #1198: i stedet for søk og tildeling, for den som bare kan lese. Systemklassen har sin egen linje (under).
  const lockedNote = locked && !k?.isSystem ? `<p class="small" data-class-readonly-note>${escapeHtml(tNav("adminContent.readOnlyNotice"))}</p>` : "";
  return `
    <div data-form-tab="rediger">
    <div class="detail-section">
      <h2>${escapeHtml(tNav("ui.kind.class"))}</h2>
      ${lockedNote}
      <div class="form-field">
        <label for="className">${escapeHtml(tNav("ui.name"))} <span class="required-note">${escapeHtml(tNav("ui.required"))}</span></label>
        <input type="text" id="className" data-form-title value="${escapeHtml(k?.name ?? "")}" ${readOnly ? "disabled" : ""} autocomplete="off" />
      </div>
      <div class="form-field">
        <label for="classDescription">${escapeHtml(tNav("ui.description"))}</label>
        <textarea id="classDescription" rows="3" ${readOnly ? "disabled" : ""}>${escapeHtml(k?.description ?? "")}</textarea>
      </div>
      ${k?.isSystem ? `<p class="small">${escapeHtml(tNav("classes.systemReadonly"))}</p>` : ""}
      ${k?.isSystem ? `<p class="small" data-system-required-note>${escapeHtml(tNav("classes.systemRequiredNote"))}</p>` : ""}
    </div>
    ${isNew ? `<div class="detail-section" data-form-untracked><p class="small" style="margin:0">${escapeHtml(tNav("classes.saveFirstMembers"))}</p></div>` : `
    <div class="detail-section" data-form-untracked>
      ${k?.isSystem
        // Produkteier 27.11.2026: systemklassen har ingen medlemsrader — alle med deltakerrollen er med (getUserClassIds). «Deltakere (0)»
        // og «Ingen deltakere ennå» leste som at klassen var tom, så her står hvem som er med i stedet.
        ? `<h2>${escapeHtml(tNav("classes.systemMembersHeading"))}</h2>
      <p class="small" id="memberChips" data-system-members-note>${escapeHtml(tNav("classes.systemMembersNote"))}</p>`
        : `<h2>${escapeHtml(tf("classes.membersHeading", { count: st.members.length }))}</h2>
      <ul class="form-rows" id="memberChips">${memberRows || `<li class="form-rows-empty">${escapeHtml(tNav("classes.noMembers"))}</li>`}</ul>`}
      ${locked || k?.isSystem ? "" : archived ? archivedNote : `<div class="form-add-row">
        <label for="studentSearch" class="sr-only">${escapeHtml(tNav("classes.memberSearchLabel"))}</label>
        <input type="text" id="studentSearch" placeholder="${escapeHtml(tNav("classes.memberSearchPlaceholder"))}" autocomplete="off" />
      </div>
      <ul class="search-results" id="searchResults"></ul>`}
    </div>
    <div class="detail-section" data-form-untracked>
      <h2>${escapeHtml(tf("classes.coursesHeading", { count: st.courses.length }))}</h2>
      <ul class="form-rows" id="courseChips">${courseRows || `<li class="form-rows-empty">${escapeHtml(tNav("classes.noCourses"))}</li>`}</ul>
      ${locked ? "" : archived ? archivedNote : `<div class="form-add-row">
        <label for="courseSelect" class="sr-only">${escapeHtml(tNav("classes.courseSelectLabel"))}</label>
        <select id="courseSelect"><option value="">${escapeHtml(tNav("classes.pickCourse"))}</option>${courseOptions}</select>
        <label for="dueAtInput" style="font-size:13px;color:var(--color-meta);display:inline-flex;align-items:center;gap:6px">
          ${escapeHtml(tNav("classes.deadlineOptional"))}
          <input type="date" id="dueAtInput" title="${escapeHtml(tNav("classes.deadlineLabel"))}" />
        </label>
        <button id="assignCourseBtn" class="btn btn-secondary" style="width:auto">${escapeHtml(tNav("classes.assignCourse"))}</button>
      </div>
      <p class="form-row-note" id="assignVersionNote" hidden></p>
      <p style="font-size:12px;color:var(--color-meta);margin:6px 0 0">${escapeHtml(tNav("classes.deadlineHint"))}</p>`}
    </div>`}
    </div>
    <div data-form-tab="innstillinger" hidden>
      ${isNew
        ? `<div class="detail-section"><p class="small" style="margin:0">${escapeHtml(tNav("classes.saveFirstOwners"))}</p></div>`
        : `<div class="detail-section" id="classOwnerPanelHost" data-form-untracked></div>`}
    </div>`;
}

async function saveClassForm() {
  const st = openClassState;
  if (!st) return false;
  // #1155: lagringen gjelder klassen den ble startet i. Har forfatteren gått videre når svaret kommer, sies det fra, men skjermen
  // (og «Alt lagret» på det som står der nå) røres ikke: `false` lar sida stå som den er.
  const still = sameView();
  const name = (document.getElementById("className")?.value ?? "").trim();
  const description = (document.getElementById("classDescription")?.value ?? "").trim();
  if (!name) {
    showToast(tNav("classes.nameRequired"), "error");
    document.getElementById("className")?.focus();
    return false;
  }
  try {
    if (!st.id) {
      const created = await apiFetch("/api/admin/content/classes", getHeaders, { method: "POST", body: JSON.stringify({ name, description: description || undefined }) });
      showToast(tNav("classes.created"), "success");
      if (!still()) return false;
      // Første lagring lager klassen; sida bytter til den lagrede (med deltakere og kurs).
      await goToClass(created.class.id, { replace: true });
      return true;
    }
    const saved = await apiFetch(`/api/admin/content/classes/${encodeURIComponent(st.id)}`, getHeaders, { method: "PATCH", body: JSON.stringify({ name, description: description || null }) });
    st.klass = { ...st.klass, ...(saved.class ?? {}), canManage: true };
    showToast(tNav("classes.saved"), "success");
    if (!still()) return false;
    getFormPage().refreshTitle();
    return true;
  } catch (err) {
    apiErrorToast(err);
    return false;
  }
}

// Handlingsraden i hodet. ⚠️ Delegert fra `pageContent`, bundet ÉN gang, og klassen leses når det klikkes: hodet tegnes på nytt
// (`refreshHeader`, f.eks. når bredden krysser grensen for smal skjerm, #1169), og en lytter på `.form-page-actions` fulgte med det
// gamle elementet ut — «Arkiver» lukket menyen og gjorde ingenting (QA-porten 2.188.0; samme feil som kurset i 2.89.1 og
// seksjonen i 2.88.3). Lista har ingen `.form-page-actions`, så radhandlingene røres ikke.
let classHeaderActionsBound = false;
function bindClassHeaderActions() {
  if (classHeaderActionsBound) return;
  classHeaderActionsBound = true;
  pageContent.addEventListener("click", async (e) => {
    const btn = e.target instanceof Element ? e.target.closest(".form-page-actions [data-action]") : null;
    const k = openClassState?.klass;
    if (!btn || !k) return;
    if (!getFormPage().confirmLeave()) return;
    if (btn.dataset.action === "archive") { await archiveClass(k.id, k.name, { stay: true, button: btn }); return; }
    if (btn.dataset.action === "restore") { await restoreClassInAdmin(k.id, k.name, { stay: true, button: btn }); return; }
    if (btn.dataset.action === "delete") { await deleteClassInAdmin(k.id, k.name, { button: btn }); }
  });
}

function bindClassFormHandlers() {
  const st = openClassState;
  if (!st) return;
  const id = st.id;

  bindClassHeaderActions();

  if (!id) return;

  // #787: content-owner management for the class.
  const ownerHost = document.getElementById("classOwnerPanelHost");
  if (ownerHost) renderOwnerPanel({ container: ownerHost, contentType: "CLASS", contentId: id, getHeaders, t: tNav }).catch(() => {});

  // Member add via search.
  const searchInput = document.getElementById("studentSearch");
  const resultsEl = document.getElementById("searchResults");
  let searchTimer = null;
  searchInput?.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (q.length < 2) { resultsEl.innerHTML = ""; return; }
    searchTimer = setTimeout(async () => {
      try {
        const users = (await apiFetch(`/api/admin/content/users/search?q=${encodeURIComponent(q)}`, getHeaders)).users ?? [];
        resultsEl.innerHTML = users.map((u) => `<li data-add-user="${escapeHtml(u.id)}">${escapeHtml(u.name)} <span style="color:var(--color-meta)">${escapeHtml(u.email)}</span></li>`).join("");
      } catch { /* ignore */ }
    }, 250);
  });
  resultsEl?.addEventListener("click", async (e) => {
    const li = e.target.closest("[data-add-user]");
    if (!li) return;
    const still = sameView();
    try {
      await apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}/members`, getHeaders, { method: "POST", body: JSON.stringify({ userId: li.dataset.addUser }) });
      showToast(tNav("classes.memberAdded"), "success");
      if (still()) reloadOpenClass(id);
    } catch (err) { apiErrorToast(err); }
  });
  document.getElementById("memberChips")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-remove-member]");
    if (!btn) return;
    const still = sameView();
    try {
      await apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}/members/${encodeURIComponent(btn.dataset.removeMember)}`, getHeaders, { method: "DELETE" });
      if (still()) reloadOpenClass(id);
    } catch (err) { apiErrorToast(err); }
  });

  // Course assignment.
  document.getElementById("assignCourseBtn")?.addEventListener("click", async () => {
    const courseId = document.getElementById("courseSelect").value;
    if (!courseId) return;
    const due = document.getElementById("dueAtInput").value;
    const body = { courseId };
    if (due) body.dueAt = new Date(due + "T00:00:00.000Z").toISOString();
    const still = sameView();
    try {
      await apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}/courses`, getHeaders, { method: "POST", body: JSON.stringify(body) });
      showToast(tNav("classes.courseAssigned"), "success");
      if (still()) reloadOpenClass(id);
    } catch (err) { apiErrorToast(err); }
  });
  // #1192: «Lagre frist» er aktiv bare når datoen er en annen enn den lagrede. En tom dato fjerner fristen.
  document.getElementById("courseChips")?.addEventListener("input", (e) => {
    const input = e.target.closest("[data-course-due]");
    if (!input) return;
    const save = input.closest("li")?.querySelector("[data-save-due]");
    if (save) save.disabled = input.value === input.dataset.saved;
    // Kurs i versjon 2 eller høyere: en ny dato krever den nye versjonen av den som har et eldre kursbevis. Si det før lagring.
    // En tom dato fjerner fristen og gjør den nye versjonen frivillig igjen, så da vises ingen merknad.
    const note = input.closest("li")?.querySelector("[data-due-note]");
    if (note) note.hidden = !input.value || input.value === input.dataset.saved;
  });
  // Samme varsel når et kurs i versjon 2 eller høyere tildeles med frist.
  const updateAssignNote = () => {
    const note = document.getElementById("assignVersionNote");
    const select = document.getElementById("courseSelect");
    if (!note || !select) return;
    const major = Number(select.selectedOptions[0]?.dataset.major ?? 1);
    const show = Boolean(select.value) && Boolean(document.getElementById("dueAtInput")?.value) && major > 1;
    note.textContent = show ? tf("classes.course.newVersionDeadlineNote", { major }) : "";
    note.hidden = !show;
  };
  document.getElementById("courseSelect")?.addEventListener("change", updateAssignNote);
  document.getElementById("dueAtInput")?.addEventListener("input", updateAssignNote);
  document.getElementById("courseChips")?.addEventListener("click", async (e) => {
    const saveBtn = e.target.closest("[data-save-due]");
    if (saveBtn) {
      const input = saveBtn.closest("li")?.querySelector("[data-course-due]");
      if (!input) return;
      const body = { courseId: saveBtn.dataset.saveDue, dueAt: input.value ? new Date(input.value + "T00:00:00.000Z").toISOString() : null };
      saveBtn.disabled = true;
      const still = sameView();
      try {
        await apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}/courses`, getHeaders, { method: "POST", body: JSON.stringify(body) });
        showToast(tNav("classes.course.deadlineSaved"), "success");
        if (still()) reloadOpenClass(id);
      } catch (err) {
        saveBtn.disabled = false;
        apiErrorToast(err);
      }
      return;
    }
    const btn = e.target.closest("[data-remove-course]");
    if (!btn) return;
    const still = sameView();
    try {
      await apiFetch(`/api/admin/content/classes/${encodeURIComponent(id)}/courses/${encodeURIComponent(btn.dataset.removeCourse)}`, getHeaders, { method: "DELETE" });
      if (still()) reloadOpenClass(id);
    } catch (err) { apiErrorToast(err); }
  });
}

function renderWorkspaceNavigation() {
  if (!workspaceNav) return;
  // resolveWorkspaceNavigationItems(navItems, rolesCsv, currentPath) — previously the whole config
  // object was passed as navItems, so it sanitized to [] and the top nav never rendered.
  const items = resolveWorkspaceNavigationItems(
    participantRuntimeConfig?.navigation?.items,
    resolveActiveWorkspaceRoles().join(","),
    window.location.pathname,
  );
  // #705-UX(D): resolver via tNav slik at etikettene oversettes i stedet for å vise råe nøkler.
  renderWorkspaceNavigationWithProfile({ workspaceNav, localePicker, items, buildLabel: (item) => tNav(item.labelKey) || item.id });
}

function buildLocaleSelector() {
  if (!localeSelect) return;
  localeSelect.innerHTML = supportedLocales.map((l) => `<option value="${l}"${l === currentLocale ? " selected" : ""}>${localeLabels[l] ?? l}</option>`).join("");
  localeSelect.addEventListener("change", () => {
    currentLocale = localeSelect.value;
    localStorage.setItem("participant.locale", currentLocale);
    // #1038: serveren velger språk når data HENTES. Neste kall skal be om det nye språket, og lista
    // under henter på nytt — en åpen klasse lukkes, så ingen tittel blir stående på det gamle.
    if (_headerValues && typeof _headerValues === "object") _headerValues["x-locale"] = currentLocale;
    renderWorkspaceNavigation();
    // #1155: en åpen klasse ble byttet ut med lista (adressen sto igjen på klassen), og ulagret navn og beskrivelse
    // var borte. Nå hentes klassen på nytt på det nye språket, og det ulagrede står.
    if (classRouteOpen()) reloadOpenClass(new URLSearchParams(window.location.search).get("id"));
    else renderListView();
  });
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
      roles: Array.isArray(defaults.roles) ? defaults.roles.join(",") : defaults.roles,
    });
    _headerValues["x-locale"] = currentLocale;
    // Admin gating must use the *live* signed-in user's roles. identityDefaults is only populated
    // in mock-role mode (undefined in prod/Entra — see participantConsole.ts), so reading roles
    // from it hides admin controls for real admins in prod. /api/me returns the token's roles.
    try {
      const me = await apiFetch("/api/me", getHeaders);
      activeUserRoles = Array.isArray(me?.user?.roles) ? me.user.roles : [];
      isAdministrator = activeUserRoles.includes("ADMINISTRATOR") ||
        (Array.isArray(defaults.roles) && defaults.roles.includes("ADMINISTRATOR"));
    } catch {
      isAdministrator = Array.isArray(defaults.roles) && defaults.roles.includes("ADMINISTRATOR");
    }
  } catch {
    _headerValues = {};
  }
  buildLocaleSelector();
  renderWorkspaceNavigation();
  // #765: the sub-navigation bar (Klasser | Manuell behandling | Resultater) is rendered/gated by
  // deltakere-subnav.js; the old admin-content content-area nav no longer lives on this page.
  await initConsentGuard(getHeaders, currentLocale);
  try {
    const body = await apiFetch("/version", { headers: {} });
    if (appVersionLabel) appVersionLabel.textContent = `v${body.version ?? "unknown"}`;
  } catch {
    if (appVersionLabel) appVersionLabel.textContent = "unknown";
  }
  await renderRoute();
  // #1155: nettleserens tilbake- og fram-knapp gikk fra et skjema med ulagret tekst uten å spørre.
  window.addEventListener("popstate", () => {
    // #1155: «Hopp til hovedinnhold» endrer bare `#…`. Ikke en navigering: ikke hent klassen på nytt, og ikke spør.
    if (window.location.href.split("#")[0] === String(shownUrl).split("#")[0]) return;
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
  });
}

// #1046: ?id=… åpner klassen, ?new et tomt skjema, ellers lista.
function renderRoute() {
  shownUrl = window.location.href;
  const q = new URLSearchParams(window.location.search);
  if (q.has("new") || q.get("id")) {
    getFormPage().resetTab();
    return openClass(q.has("new") ? null : q.get("id"));
  }
  viewToken += 1;
  openClassState = null;
  return renderListView();
}

init();
