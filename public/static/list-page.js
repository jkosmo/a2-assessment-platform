// #1046 (produkteier 12.09, «la oss se nærmere på underliggende skjema»): ÉN listeside for
// forfatterflaten. Moduler, Kurs, Seksjoner og Klasser var fire håndskrevne utgaver av samme side —
// sidehode, søk, filterknapper, kursfilter, tabell, rader, radhandlinger, klikk, tom-tilstand — og
// hver runde av #1046 rettet samme ting fire steder. Dybden varierte også: Moduler filtrerte i
// minnet, Kurs og Seksjoner hentet hele lista på nytt ved hvert filterklikk.
//
// Denne modulen eier alt som er likt. Hver side leverer en OPPSKRIFT (config): hvilke kolonner,
// hvordan lese status, hvilke handlinger, tekstene, og hvilket API-kall som henter lista.
//
// Regler som bor her (og bare her):
// - Hodet: tittel, én forklaringslinje, sekundære knapper til venstre, fylt hovedknapp ytterst
//   til høyre (A1–A3).
// - Søk over filterknappene, venstrejustert; treffer navn og ID (B1).
// - Filterknapper i rekkefølgen sida oppgir; kursfilter på samme linje, til høyre (B2, B4).
// - Alt filtreres i minnet. Lista hentes én gang, og på nytt bare når sida ber om det (B5).
// - Sortering på klikk i kolonneoverskriften, for kolonner som oppgir `sortValue` (C3).
// - Tabellen i det hvite kortet med felles overskrifter (`.list-table`, C1/C2).
// - Radhandlinger gjennom rowActionsHtml: maks fire i raden, resten under «Mer» (D5).
// - Søk og filtre tegner bare tabellen på nytt, så søkefeltet beholder fokus.
// - Sida husker søk, filtre, sortering og rulleposisjon når man går tilbake til den (2.101.0,
//   view-state.js). Det som er lagret, men ikke lenger finnes (et filtervalg, en kolonne), faller
//   tilbake til standard.
//
// Det som er sidens eget — dialoger, popovere, hva en handling gjør — blir værende på sida og
// nås gjennom `onAction`, `onClick` og `afterRender`.

import { escapeHtml } from "./html-escape.js";
import { intlLocale } from "./format-display.js";
import { rowActionsHtml, slotActionsHtml, installRowMoreMenus } from "./row-actions.js";
import { matchesLifecycleFilter } from "./content-status-badge.js";
import { readViewState, writeViewState } from "./view-state.js";

/**
 * @typedef {object} ListPageColumn
 * @property {string} key
 * @property {string} label            synlig overskrift ("" gir skjult overskrift + skjermlesertekst)
 * @property {string} [srLabel]        skjermlesertekst når label er tom
 * @property {string} [className]      klasse på th og td (col-name, col-status, …)
 * @property {string} [title]          title-attributt på th
 * @property {(item: any, ctx: { view: "group"|"alphabetical", filter: string }) => string} render  ferdig HTML for cellen
 *   (`filter`: filterknappen som er valgt, #1152 4b-2)
 * @property {(item: any) => string|number|null} [sortValue]  gjør kolonnen sorterbar
 */

/**
 * @typedef {object} ListPageConfig
 * @property {HTMLElement} host
 * @property {{ tbody: string, search?: string, courseFilter?: string, listBody?: string }} ids
 * @property {{ title: string, lead: string, searchPlaceholder?: string, searchLabel?: string,
 *   filterGroupLabel: string, courseFilterLabel?: string, courseFilterAll?: string, courseFilterNone?: string,
 *   empty: string, emptyFiltered?: string, more?: string, sortHint?: string, loadError: string }} texts
 * @property {Array<{ id: string, label: string, kind?: "primary"|"secondary", href?: string, title?: string, hidden?: boolean }>} headerActions
 * @property {string} [headerExtraHtml]   f.eks. skjulte filfelt
 * @property {{ options: Array<[string, string]>, initial: string, matches?: (item: any, key: string) => boolean }} filters
 * @property {{ coursesOf: (item: any) => Array<{ id: string, title: string }> }} [courseFilter]
 * @property {{ matches: (item: any, q: string) => boolean }} [search]
 * @property {{ key: string, dir: "asc"|"desc", locale?: () => string }} [sort]
 * @property {ListPageColumn[]} columns
 * @property {(item: any) => string} rowId
 * @property {(item: any) => string} [rowAttrs]
 * @property {(item: any) => Array<string|null|undefined|false>} actions
 * @property {() => Promise<any[]>} load
 * @property {(err: unknown) => string} [describeError]  sidens egen oversettelse av en lastefeil (api-error.js)
 * @property {(action: string, id: string, btn: HTMLElement, item: any, event: Event) => void} onAction
 * @property {(event: Event) => boolean} [onClick]   andre klikk i lista (returner true når håndtert)
 * @property {(items: any[]) => void} [afterRender]  kjøres etter at hodet er tegnet — bind hode-knapper her
 * @property {{ id: string, label: () => string, matches: (item: any) => boolean }} [toggle]
 *   én avkryssing som snevrer inn UTOVER tilstandsfilteret, f.eks. «bare de som mangler språk»
 *   (#894). Egen bryter og ikke en pille til, fordi pillene er ETT valg: «Aktive» og «mangler
 *   språk» er to spørsmål, og forfatteren stiller dem samtidig.
 * @property {(visible: any[]) => void} [afterTableRender]  kjøres hver gang TABELLEN er tegnet, også
 *   ved filter- og sorteringsklikk. Her hører en hodeknapp hvis tekst avhenger av hva som er synlig
 *   («Oversett det som mangler (N)»), for `afterRender` kjører ikke på et filterklikk (#894).
 * @property {(items: any[]) => string} [emptyHtml]  egen tom-tilstand når det ikke finnes noen elementer i det hele tatt
 * @property {ListPageGrouping} [grouping]  valget «etter gruppe» / «alfabetisk» over lista (2.126.0)
 * @property {{ filter: string, fields: string[], load: () => Promise<any[]> }} [lazyFields]
 *   #1152 skive 4b-2: felt som bare hentes når ett filter er valgt («Arkiverte»: `retention`, slettedatoen). `load` henter lista på
 *   nytt med feltene; de flettes inn i radene etter `rowId`, og tabellen tegnes på nytt. Én gang per lasting av lista. Feiler den,
 *   virker lista som før, uten feltene.
 */

/**
 * 2.126.0 (produkteier 2026-11-01): kurslista i innholdsforvaltningen vises etter tema eller
 * alfabetisk, som «Mine kurs». Samme regler som der (course-theme-groups.js): gruppene i den
 * rekkefølgen sida gir dem, et element med flere grupper står under hver av dem, elementer uten
 * gruppe samles sist, en gruppe uten elementer vises ikke. Innad i en gruppe gjelder sorteringen.
 * Valget vises bare når minst ett element har en gruppe.
 *
 * @typedef {object} ListPageGrouping
 * @property {() => Array<{ id: string, name: string }>} groups      i rekkefølgen de skal stå
 * @property {(item: any) => Array<{ id: string }>} groupsOf
 * @property {() => { label: string, byGroup: string, alphabetical: string, other: string,
 *   count: (n: number) => string }} texts
 */

// Tekster, hodeknapper, filtervalg og kolonner kan gis som funksjoner, så en side med språkvelger
// får nye tekster ved neste tegning uten å bygge sida på nytt.
const resolve = (x) => (typeof x === "function" ? x() : x);

/** @param {ListPageConfig} config */
export function createListPage(config) {
  const { host, ids } = config;
  let texts = resolve(config.texts);
  let columns = resolve(config.columns);
  const state = {
    filter: config.filters.initial,
    search: "",
    course: "__all__",
    toggle: false,
    sortKey: config.sort?.key ?? null,
    sortDir: config.sort?.dir ?? "asc",
    items: /** @type {any[]} */ ([]),
    loaded: false,
  };
  const listBodyId = ids.listBody ?? `${ids.tbody}Host`;
  // #1152 skive 4b-2: felt som hentes først når filteret deres velges (se `lazyFields` over). idle → loading → loaded | failed.
  const lazy = config.lazyFields ?? null;
  let lazyState = "idle";
  const locale = () => config.sort?.locale?.() ?? undefined;

  // 2.101.0: det sida sto i sist, i denne fanen. Typen sjekkes her; om verdien fortsatt finnes
  // (filtervalg, sorterbar kolonne, kurs), sjekkes når sida tegnes — da er valgene kjent.
  const viewStateKey = `list.${ids.tbody}`;
  const saved = readViewState(viewStateKey);
  if (saved) {
    if (typeof saved.filter === "string") state.filter = saved.filter;
    if (typeof saved.search === "string") state.search = saved.search;
    if (typeof saved.course === "string") state.course = saved.course;
    if (config.toggle && typeof saved.toggle === "boolean") state.toggle = saved.toggle;
    if (typeof saved.sortKey === "string") state.sortKey = saved.sortKey;
    if (saved.sortDir === "asc" || saved.sortDir === "desc") state.sortDir = saved.sortDir;
  }
  let pendingScrollY = saved && Number.isFinite(saved.scrollY) ? saved.scrollY : null;
  // Visningen huskes i nettleseren, ikke bare i fanen, som valget i «Mine kurs». Lagringen kan mangle
  // (privat vindu); da står lista etter gruppe.
  const viewKey = `list.${ids.tbody}.view`;
  state.view = "group";
  try { if (window.localStorage.getItem(viewKey) === "alphabetical") state.view = "alphabetical"; } catch { /* bekvemmelighet */ }
  const rememberView = () => writeViewState(viewStateKey, {
    filter: state.filter, search: state.search, course: state.course, toggle: state.toggle,
    sortKey: state.sortKey, sortDir: state.sortDir, scrollY: window.scrollY,
  });
  // Rulleposisjonen lagres når sida forlates, ikke ved hver rulling.
  window.addEventListener("pagehide", rememberView);

  function dropStaleViewState() {
    const filterKeys = resolve(config.filters.options).map(([key]) => key);
    if (!filterKeys.includes(state.filter)) state.filter = config.filters.initial;
    if (state.sortKey && !columns.some((c) => c.key === state.sortKey && c.sortValue)) {
      state.sortKey = config.sort?.key ?? null;
      state.sortDir = config.sort?.dir ?? "asc";
    }
  }

  installRowMoreMenus();

  function visibleItems() {
    let result = state.items;
    const q = state.search.trim().toLowerCase();
    if (q && config.search) result = result.filter((item) => config.search.matches(item, q));
    if (config.courseFilter) {
      if (state.course === "__none__") result = result.filter((item) => config.courseFilter.coursesOf(item).length === 0);
      else if (state.course !== "__all__") result = result.filter((item) => config.courseFilter.coursesOf(item).some((c) => c && c.id === state.course));
    }
    // #1046 steg B: filterknappene leser tjenerens `lifecycle` — én regel for alle listene. En side
    // oppgir bare `matches` når den har et filter som ikke er en tilstand.
    const matches = config.filters.matches ?? matchesLifecycleFilter;
    result = result.filter((item) => matches(item, state.filter));
    if (config.toggle && state.toggle) result = result.filter((item) => config.toggle.matches(item));
    const col = state.sortKey ? columns.find((c) => c.key === state.sortKey && c.sortValue) : null;
    if (col) {
      const dir = state.sortDir === "desc" ? -1 : 1;
      result = [...result].sort((a, b) => {
        const va = col.sortValue(a);
        const vb = col.sortValue(b);
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), intlLocale(locale()));
        return cmp * dir;
      });
    }
    return result;
  }

  function courseFilterOptions() {
    const seen = new Map();
    for (const item of state.items) {
      for (const c of config.courseFilter.coursesOf(item)) {
        if (c && c.id && !seen.has(c.id)) seen.set(c.id, c.title ?? c.id);
      }
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1], intlLocale(locale())));
  }

  function headerHtml() {
    const headerActions = resolve(config.headerActions);
    const secondary = headerActions.filter((a) => (a.kind ?? "secondary") !== "primary" && !a.hidden);
    const primary = headerActions.filter((a) => a.kind === "primary" && !a.hidden);
    const btn = (a) => {
      const cls = `btn ${a.kind === "primary" ? "btn-primary" : "btn-secondary"}`;
      const title = a.title ? ` title="${escapeHtml(a.title)}"` : "";
      return a.href
        ? `<a id="${escapeHtml(a.id)}" href="${escapeHtml(a.href)}" class="${cls}"${title}>${escapeHtml(a.label)}</a>`
        : `<button type="button" id="${escapeHtml(a.id)}" class="${cls}" style="width:auto"${title}>${escapeHtml(a.label)}</button>`;
    };
    return `<div class="page-header">
      <div>
        <h1>${escapeHtml(texts.title)}</h1>
        <p class="page-lead">${escapeHtml(texts.lead)}</p>
      </div>
      <div class="page-header-actions" style="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap">${[...secondary, ...primary].map(btn).join("")}${config.headerExtraHtml ?? ""}</div>
    </div>`;
  }

  function toolbarHtml() {
    const search = config.search
      ? `<input id="${escapeHtml(ids.search ?? `${ids.tbody}Search`)}" type="search" class="list-search" value="${escapeHtml(state.search)}" placeholder="${escapeHtml(texts.searchPlaceholder ?? "")}" aria-label="${escapeHtml(texts.searchLabel ?? texts.searchPlaceholder ?? "")}" />`
      : "";
    // 2.102.0: én pille er ikke et valg. En side uten tilstander (Tema) oppgir ett filter og får ingen piller.
    const filterOptions = resolve(config.filters.options);
    const pills = filterOptions.length > 1
      ? `<div class="list-filters" role="group" aria-label="${escapeHtml(texts.filterGroupLabel)}">${filterOptions
        .map(([key, label]) => `<button type="button" class="list-filter-btn${state.filter === key ? " active" : ""}" data-filter="${escapeHtml(key)}">${escapeHtml(label)}</button>`)
        .join("")}</div>`
      : "";
    let course = "";
    if (config.courseFilter) {
      const opts = courseFilterOptions();
      const valid = new Set(["__all__", "__none__", ...opts.map(([id]) => id)]);
      if (!valid.has(state.course)) state.course = "__all__";
      const cfId = ids.courseFilter ?? `${ids.tbody}CourseFilter`;
      course = `<div class="list-course-filter"><label for="${escapeHtml(cfId)}">${escapeHtml(texts.courseFilterLabel ?? "Kurs:")}</label><select id="${escapeHtml(cfId)}" class="list-course-select">
        <option value="__all__"${state.course === "__all__" ? " selected" : ""}>${escapeHtml(texts.courseFilterAll ?? "Alle kurs")}</option>
        ${opts.map(([id, title]) => `<option value="${escapeHtml(id)}"${id === state.course ? " selected" : ""}>${escapeHtml(title)}</option>`).join("")}
        <option value="__none__"${state.course === "__none__" ? " selected" : ""}>${escapeHtml(texts.courseFilterNone ?? "Ikke i noe kurs")}</option>
      </select></div>`;
    }
    const toggle = config.toggle
      ? `<label class="list-toggle" for="${escapeHtml(config.toggle.id)}"><input type="checkbox" id="${escapeHtml(config.toggle.id)}"${state.toggle ? " checked" : ""} />${escapeHtml(config.toggle.label())}</label>`
      : "";
    return `${search}<div class="list-filters-row">${pills}${course}${toggle}${viewToggleHtml()}</div>`;
  }

  /** Om valget gir mening: minst ett element har en gruppe. Ellers ville lista bare vært «uten gruppe». */
  function groupingOffered() {
    return Boolean(config.grouping) && state.items.some((item) => config.grouping.groupsOf(item).length > 0);
  }

  function grouped() {
    return groupingOffered() && state.view === "group";
  }

  function viewToggleHtml() {
    if (!groupingOffered()) return "";
    const gt = config.grouping.texts();
    const btn = (view, label) => `<button type="button" class="course-view-btn" data-list-view="${view}" aria-pressed="${state.view === view}">${escapeHtml(label)}</button>`;
    return `<div class="course-view-toggle list-view-toggle" role="group" aria-label="${escapeHtml(gt.label)}">${btn("group", gt.byGroup)}${btn("alphabetical", gt.alphabetical)}</div>`;
  }

  /** @returns {Array<{ name: string, items: any[] }>} */
  function groupsFor(visible) {
    const groups = new Map();
    for (const group of config.grouping.groups()) groups.set(group.id, { name: group.name, items: [] });
    const other = { name: config.grouping.texts().other, items: [] };
    for (const item of visible) {
      const own = config.grouping.groupsOf(item).map((g) => groups.get(g.id)).filter(Boolean);
      for (const group of own.length > 0 ? own : [other]) group.items.push(item);
    }
    return [...groups.values(), other].filter((group) => group.items.length > 0);
  }

  function tableHtml(visible) {
    if (visible.length === 0) {
      const text = state.items.length === 0 ? texts.empty : (texts.emptyFiltered ?? texts.empty);
      return `<div class="empty-state"><p class="empty-state-text">${escapeHtml(text)}</p></div>`;
    }
    const ths = columns.map((col) => {
      const sortable = Boolean(col.sortValue);
      const active = sortable && state.sortKey === col.key;
      const cls = [col.className ?? "", sortable ? "sortable" : "", active ? `sort-${state.sortDir}` : ""].filter(Boolean).join(" ");
      const label = col.label
        ? escapeHtml(col.label)
        : `<span class="sr-only">${escapeHtml(col.srLabel ?? "")}</span>`;
      // Hardt mellomrom: pila følger siste ord når overskriften brekker over to linjer (#1084).
      const indicator = sortable ? `&nbsp;<span class="sort-indicator" aria-hidden="true">${active ? (state.sortDir === "asc" ? "↑" : "↓") : "↕"}</span>` : "";
      const aria = sortable ? ` aria-sort="${active ? (state.sortDir === "asc" ? "ascending" : "descending") : "none"}"` : "";
      const title = col.title ? ` title="${escapeHtml(col.title)}"` : sortable && texts.sortHint ? ` title="${escapeHtml(texts.sortHint)}"` : "";
      const data = sortable ? ` data-sort-key="${escapeHtml(col.key)}"` : "";
      return `<th scope="col"${cls ? ` class="${cls}"` : ""}${aria}${title}${data}>${label}${indicator}</th>`;
    }).join("");
    const view = grouped() ? "group" : "alphabetical";
    const rowHtml = (item) => {
      // #1080: kortvisningen på telefon skjuler tabellhodet og leser kolonnenavnet fra cellen.
      const tds = columns.map((col) => `<td${col.className ? ` class="${col.className}"` : ""} data-label="${escapeHtml(col.label || col.srLabel || "")}">${col.render(item, { view, filter: state.filter })}</td>`).join("");
      // #1169 skive 3: en side som sender plassene ({ primary, more, after }), får radens faste regel; en liste den gamle.
      const acts = config.actions(item);
      const actions = Array.isArray(acts)
        ? rowActionsHtml(acts, { moreLabel: texts.more ?? "Mer" })
        : slotActionsHtml(acts, { moreLabel: texts.more ?? "Mer" });
      return `<tr data-row-id="${escapeHtml(config.rowId(item))}"${config.rowAttrs ? ` ${config.rowAttrs(item)}` : ""}>${tds}<td class="col-actions"><div class="row-actions">${actions}</div></td></tr>`;
    };
    // Gruppenavnet er en overskrift i tabellen (h2 under sidas h1), så en skjermleser kan hoppe mellom
    // gruppene som i «Mine kurs». Én tabell, så kolonnene står likt i alle gruppene.
    const rows = view === "group"
      ? groupsFor(visible).map((group) => `<tr class="list-group-row"><th colspan="${columns.length + 1}"><h2 class="list-group-heading">${escapeHtml(group.name)}</h2> <span class="list-group-count">${escapeHtml(config.grouping.texts().count(group.items.length))}</span></th></tr>${group.items.map(rowHtml).join("")}`).join("")
      : visible.map(rowHtml).join("");
    return `<div class="list-table-wrap"><table class="list-table" aria-label="${escapeHtml(texts.title)}">
      <thead><tr>${ths}<th scope="col" class="col-actions"><span class="sr-only">Handlinger</span></th></tr></thead>
      <tbody id="${escapeHtml(ids.tbody)}">${rows}</tbody></table></div>`;
  }

  function renderTable() {
    const body = document.getElementById(listBodyId);
    if (body) body.innerHTML = tableHtml(visibleItems());
    config.afterTableRender?.(visibleItems());
    rememberView();
    loadLazyFields();
  }

  /** Henter `lazyFields` når filteret deres er valgt og lista er lastet, én gang per lasting. */
  function loadLazyFields() {
    if (!lazy || !state.loaded || state.filter !== lazy.filter || lazyState !== "idle") return;
    lazyState = "loading";
    const items = state.items;
    Promise.resolve()
      .then(() => lazy.load())
      .then((rows) => {
        // Lista er hentet på nytt imens: den nye lastingen henter selv.
        if (items !== state.items) return;
        const byId = new Map((rows ?? []).map((row) => [config.rowId(row), row]));
        for (const item of state.items) {
          const row = byId.get(config.rowId(item));
          if (!row) continue;
          for (const field of lazy.fields) if (field in row) item[field] = row[field];
        }
        lazyState = "loaded";
        renderTable();
      })
      .catch(() => {
        // Lista virker uten feltene; ingen nye forsøk før lista lastes på nytt.
        if (items === state.items) lazyState = "failed";
      });
  }

  function renderAll() {
    texts = resolve(config.texts);
    columns = resolve(config.columns);
    dropStaleViewState();
    if (state.items.length === 0 && config.emptyHtml) {
      host.innerHTML = headerHtml() + config.emptyHtml(state.items);
      config.afterRender?.(state.items);
      config.afterTableRender?.([]);
      return;
    }
    host.innerHTML = `${headerHtml()}${toolbarHtml()}<div id="${escapeHtml(listBodyId)}">${tableHtml(visibleItems())}</div>`;
    config.afterRender?.(state.items);
    config.afterTableRender?.(visibleItems());
    rememberView();
    // Sida kan åpne med filteret alt valgt (husket fra forrige gang).
    loadLazyFields();
    // Første gang lista er tegnet med innhold: tilbake dit man var. Nettleseren klarer det ikke selv,
    // for lista hentes etter at sida er lastet.
    if (pendingScrollY !== null) {
      const y = pendingScrollY;
      pendingScrollY = null;
      window.scrollTo(0, y);
    }
  }

  // Én lytter på verten. Den overlever at tabellen (og hele sida) tegnes på nytt.
  host.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const pill = target.closest(".list-filters [data-filter]");
    if (pill && host.contains(pill)) {
      state.filter = pill.dataset.filter;
      for (const b of host.querySelectorAll(".list-filters [data-filter]")) b.classList.toggle("active", b === pill);
      renderTable();
      return;
    }
    const viewBtn = target.closest("[data-list-view]");
    if (viewBtn && host.contains(viewBtn)) {
      const view = viewBtn.dataset.listView;
      if (view === state.view) return;
      state.view = view;
      try { window.localStorage.setItem(viewKey, view); } catch { /* bekvemmelighet */ }
      for (const b of host.querySelectorAll("[data-list-view]")) b.setAttribute("aria-pressed", String(b === viewBtn));
      renderTable();
      return;
    }
    const th = target.closest("th[data-sort-key]");
    if (th && host.contains(th)) {
      const key = th.dataset.sortKey;
      if (state.sortKey === key) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      else { state.sortKey = key; state.sortDir = "asc"; }
      renderTable();
      return;
    }
    if (config.onClick?.(event)) return;
    const btn = target.closest("[data-action]");
    if (btn && host.contains(btn) && btn.closest("tbody")?.id === ids.tbody) {
      const row = btn.closest("tr[data-row-id]");
      const id = row?.dataset.rowId ?? "";
      const item = state.items.find((it) => config.rowId(it) === id) ?? null;
      config.onAction(btn.dataset.action, id, btn, item, event);
    }
  });
  host.addEventListener("input", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.id === (ids.search ?? `${ids.tbody}Search`)) {
      state.search = /** @type {HTMLInputElement} */ (target).value;
      renderTable();
    }
  });
  host.addEventListener("change", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.id === (ids.courseFilter ?? `${ids.tbody}CourseFilter`)) {
      state.course = /** @type {HTMLSelectElement} */ (target).value;
      renderTable();
      return;
    }
    if (config.toggle && target.id === config.toggle.id) {
      state.toggle = /** @type {HTMLInputElement} */ (target).checked;
      renderTable();
    }
  });

  return {
    state,
    get items() { return state.items; },
    /**
     * Hent lista på nytt og tegn hele sida. #1155: med `stillShown` i oppsettet tegnes ingenting når svaret kommer etter at
     * forfatteren har gått til et skjema (lista og skjemaet tegner i samme element).
     */
    async reload() {
      try {
        state.items = await config.load();
        state.loaded = true;
        lazyState = "idle";
      } catch (err) {
        if (config.stillShown && !config.stillShown()) throw err;
        // Serverens tekst vises aldri rått: sida oversetter den (describeApiError) gjennom `describeError`.
        const detalj = config.describeError ? config.describeError(err) : "";
        host.innerHTML = `<div class="empty-state"><p class="empty-state-title">${escapeHtml(texts.loadError)}</p>${detalj ? `<p class="empty-state-text">${escapeHtml(detalj)}</p>` : ""}</div>`;
        throw err;
      }
      if (config.stillShown && !config.stillShown()) return state.items;
      renderAll();
      return state.items;
    },
    /** Tegn hele sida på nytt med det som alt er hentet (f.eks. etter språkbytte). */
    rerender() { renderAll(); },
    /** Tegn bare tabellen på nytt. */
    renderTable,
    /** Erstatt lista uten å hente (etter en handling som alt vet svaret). */
    setItems(items) { state.items = items; lazyState = "idle"; renderTable(); },
    visibleItems,
  };
}
