// #1046 nivå to: ÉN skjemaside for det åpnede elementet (modul, kurs, seksjon, klasse).
//
// Skjermbildene viste fire ulike hoder (typen som tittel, navnet som tittel, ingen tittel), fem
// lagremodeller og tre språkvelgere. Produkteier avgjorde 12.09: lag nytt = åpne et tomt element;
// Lagre-knapp overalt med «Alt lagret / Ulagrede endringer» og spørsmål før man forlater.
//
// Denne modulen eier det som er likt (doc/UI_FORM_LEVEL.md):
// - B1  tilbake-lenke: grå «← Tilbake til [lista]»
// - B2  typemerke over NAVNET som tittel (ikke typen)
// - B3  tilstandslinje: statusmerke + «Alt lagret» / «Ulagrede endringer»
// - F1  handlingsrad i hodet, samme «maks fire + Mer»-regel som listene
// - C1  språkpiller med etiketten «Innholdsspråk:», bokmål først, «(påkrevd)» på det påkrevde språket
// - E1  Lagre og Avbryt FØRST i handlingsraden (produkteier 13.09), grønn/rød tone når noe er ulagret;
//       begge slått av når alt er lagret. Avbryt = forkast endringene og vis det som er lagret.
// - E3  spørsmål før man forlater med ulagrede endringer (lenker, tilbake, lukking av fanen)
//
// Sidens eget — feltene, dialogene, hva Lagre gjør — kommer inn som HTML og funksjoner.

import { escapeHtml } from "./html-escape.js";
import { rowActionsHtml, slotActionsHtml, installRowMoreMenus } from "./row-actions.js";
import { lifecycleBadge } from "./content-status-badge.js";
import { setHidden } from "./dom-visibility.js";

const resolve = (x) => (typeof x === "function" ? x() : x);

/**
 * Skjemasidenes felles ord fra ett sted (form.* i admin-content-translations.js), pluss sidas egne:
 * `back`, `typeLabel`, `untitled`. Kall den i `texts: () => formPageTexts(t, {...})`, så følger
 * ordene menyspråket.
 */
export function formPageTexts(t, page) {
  return {
    savedAll: t("form.savedAll"), unsaved: t("form.unsaved"), save: t("form.save"), cancel: t("form.cancel"),
    leaveConfirm: t("form.leaveConfirm"), discardConfirm: t("form.discardConfirm"),
    contentLocale: t("form.contentLocale"), required: t("form.required"), more: t("form.more"),
    ...page,
  };
}

/**
 * @typedef {object} FormPageConfig
 * @property {HTMLElement} host
 * @property {() => ({ back: string, typeLabel: string, untitled: string, savedAll: string, unsaved: string,
 *   save: string, cancel: string, leaveConfirm: string, contentLocale: string, required: string })} texts
 * @property {string} [backHref]         lenke tilbake til lista
 * @property {() => void} [onBack]       alternativ til backHref (sider uten egen URL)
 * @property {() => string} title        elementets navn (tom → texts.untitled)
 * @property {() => any} [item]          elementet, for statusmerket (lifecycleBadge leser `lifecycle`)
 * @property {(t: (k: string) => string) => string} [statusHtml]  egen status-HTML i stedet for lifecycleBadge
 * @property {() => Array<string|null|undefined|false>} [actions]  handlingsraden (ferdig HTML per knapp)
 * @property {{ locales: string[], labels: Record<string,string>, current: () => string, onChange: (l: string) => void, required?: string }} [languages]
 * @property {() => string} body         sidens eget skjema (HTML). Med `tabs` legges hver fanes innhold i
 *   en beholder med `data-form-tab="<id>"`; sida velger selv hva som ligger hvor.
 * @property {{ items: () => Array<{ id: string, label: string, panel?: string }>, initial?: string, label?: string, onChange?: (id: string) => void }} [tabs]
 *   fanelinje under hodet (Rediger · Forhåndsvisning · Innstillinger). Fanebytte er ikke navigering og spør ikke.
 *   Hver knapp får id `formTab-<id>`; `panel` blir `aria-controls` for paneler som ligger utenfor `host`.
 *   Piltaster, Home og End flytter mellom fanene (én tabstopp).
 * @property {{ onSave: () => Promise<boolean|void>, onDiscard?: () => void, hidden?: boolean }} [save]
 *   onDiscard: forkast ulagrede endringer (standard: last sida på nytt — det viser det som er lagret,
 *   og et nytt element blir tomt igjen)
 * @property {() => boolean} [isNew]  elementet er aldri lagret (ingen id ennå): da står ikke «Alt lagret» (#1171).
 * @property {() => boolean} [isDirty]  sider som avleder «ulagret» fra egen tilstand (modulen: skjema,
 *   innstillinger eller utkast) i stedet for å bruke markDirty/markClean. Leses ved hver refreshDirty().
 * @property {() => string} [titleNote]  #1153: ferdig HTML under navnet og tilstanden (f.eks. «Kopi av «…»»). Tom = ingenting.
 * @property {(root: HTMLElement) => void} [afterRender]
 * @property {(k: string) => string} [t]  oversetter for lifecycleBadge
 */

/** @param {FormPageConfig} config */
export function createFormPage(config) {
  const { host } = config;
  const state = { dirty: false, saving: false, busy: false, tab: config.tabs?.initial ?? null };
  let guardInstalled = false;
  // #1155: forfatteren har nettopp svart OK på «forlate sida uten å lagre?» for en lenke. Nettleserens eget spørsmål
  // kommer rett etterpå, når sida faktisk forlates, og er det samme spørsmålet en gang til. Svaret gjelder den ene
  // navigeringen: blir det ikke noe av den, spør sida igjen etter et øyeblikk.
  const LEAVE_ANSWER_MS = 2000;
  let leaveAnsweredAt = 0;

  installRowMoreMenus();

  // #1169 (produkteier 28.11.2026): på smal skjerm ligger modulens innholdsverktøy under «Mer». Hodet tegnes på nytt når bredden
  // krysser grensen (snu telefonen, endre vindu).
  const NARROW = "(max-width: 700px)";
  const narrowQuery = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(NARROW) : null;
  function isNarrow() { return Boolean(narrowQuery?.matches); }

  function texts() { return resolve(config.texts); }

  function headerHtml() {
    const T = texts();
    const title = (config.title() ?? "").trim();
    const status = config.statusHtml
      ? config.statusHtml(config.t ?? ((k) => k))
      : config.item ? lifecycleBadge(config.item(), config.t ?? ((k) => k)) : "";
    // #1169 skive 2: en side som sender plassene ({ primary, tools, more }), får hodets faste regel (slotActionsHtml). En liste er
    // den gamle regelen (tre synlige og resten under «Mer»).
    const acts = config.actions ? config.actions() : null;
    const rest = !acts ? ""
      : Array.isArray(acts) ? rowActionsHtml(acts, { moreLabel: T.more ?? "Mer" })
        : slotActionsHtml(acts, { moreLabel: T.more ?? "Mer", narrow: isNarrow() });
    const pair = config.save && !config.save.hidden
      ? `<button type="button" id="formSaveBtn" class="row-action-btn btn-save" disabled>${escapeHtml(T.save)}</button>` +
        `<button type="button" id="formCancelLink" class="row-action-btn btn-cancel" disabled>${escapeHtml(T.cancel)}</button>` +
        (rest ? `<span class="form-actions-sep" aria-hidden="true"></span>` : "")
      : "";
    const actions = pair + rest;
    const back = config.backHref
      ? `<a href="${escapeHtml(config.backHref)}" class="back-link" id="formBackLink">${escapeHtml(T.back)}</a>`
      : `<a class="back-link" id="formBackLink" href="#">${escapeHtml(T.back)}</a>`;
    // Produkteier 13.09: handlingsraden står på samme linje som tilbake-lenka, så navnet får hele
    // bredden under.
    return `<div class="form-page-head">
      <div class="form-page-topline">
        ${back}
        ${actions ? `<div class="form-page-actions"><div class="row-actions">${actions}</div></div>` : ""}
      </div>
      <div class="form-page-title-row">
        <div class="form-page-title">
          <span class="form-page-type">${escapeHtml(T.typeLabel)}</span>
          <h1 id="formPageTitle" class="${title ? "" : "is-untitled"}">${escapeHtml(title || T.untitled)}</h1>
          <div class="form-page-state">${status}<span id="formPageDirty" class="form-state-badge is-clean">${escapeHtml(T.savedAll)}</span></div>
          ${config.titleNote ? config.titleNote() : ""}
        </div>
      </div>
    </div>`;
  }

  function languagesHtml() {
    const L = config.languages;
    if (!L) return "";
    const T = texts();
    const current = L.current();
    return `<div class="form-page-languages" role="group" aria-label="${escapeHtml(T.contentLocale)}">
      <span class="content-locale-label">${escapeHtml(T.contentLocale)}</span>
      ${L.locales.map((loc) => `<button type="button" class="content-locale-pill${loc === current ? " active" : ""}" data-form-locale="${escapeHtml(loc)}" aria-pressed="${loc === current}">${escapeHtml(L.labels[loc] ?? loc)}${L.required === loc ? ` <span class="content-locale-required">${escapeHtml(T.required)}</span>` : ""}</button>`).join("")}
    </div>`;
  }

  // Fanelinja (variant A, produkteier 13.09): som nivå to i toppmenyen, rett under hodet. Alle
  // fanenes innhold ligger i DOM-en; bytte viser og skjuler, så ingenting går tapt mellom fanene.
  function tabsHtml() {
    if (!config.tabs) return "";
    const items = config.tabs.items();
    if (!state.tab || !items.some((t) => t.id === state.tab)) state.tab = items[0]?.id ?? null;
    const label = config.tabs.label ? ` aria-label="${escapeHtml(config.tabs.label)}"` : "";
    return `<div class="form-page-tabs" role="tablist"${label}>${items.map((t) =>
      `<button type="button" role="tab" id="formTab-${escapeHtml(t.id)}" class="form-page-tab${t.id === state.tab ? " active" : ""}" data-form-tab-btn="${escapeHtml(t.id)}" aria-selected="${t.id === state.tab}" tabindex="${t.id === state.tab ? 0 : -1}"${t.panel ? ` aria-controls="${escapeHtml(t.panel)}"` : ""}>${escapeHtml(t.label)}</button>`).join("")}</div>`;
  }

  function applyTab() {
    if (!config.tabs) return;
    for (const b of host.querySelectorAll("[data-form-tab-btn]")) {
      const on = b.dataset.formTabBtn === state.tab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
      // Én tabstopp for hele fanelinja; piltastene flytter innenfor.
      b.tabIndex = on ? 0 : -1;
    }
    // setHidden, ikke bare attributtet: paneler med egen display-regel ville ellers slått `hidden` (#975).
    for (const panel of host.querySelectorAll("[data-form-tab]")) setHidden(panel, panel.dataset.formTab !== state.tab);
  }

  function render() {
    host.innerHTML = `${headerHtml()}${languagesHtml()}${tabsHtml()}<div class="form-page-body">${config.body()}</div>`;
    applyTab();
    reflectDirty();
    config.afterRender?.(host);
  }

  function reflectDirty() {
    if (config.isDirty) state.dirty = !!config.isDirty();
    const T = texts();
    const badge = host.querySelector("#formPageDirty");
    if (badge) {
      // #1171: «Alt lagret» bare når noe ER lagret. En ny side som aldri er lagret, sier ingenting der før man skriver.
      const neverSaved = !state.dirty && Boolean(config.isNew?.());
      badge.textContent = state.dirty ? T.unsaved : neverSaved ? "" : T.savedAll;
      badge.classList.toggle("is-dirty", state.dirty);
      badge.classList.toggle("is-clean", !state.dirty);
      setHidden(badge, neverSaved);
    }
    const off = !state.dirty || state.saving || state.busy;
    const btn = host.querySelector("#formSaveBtn");
    if (btn) btn.disabled = off;
    const cancel = host.querySelector("#formCancelLink");
    if (cancel) cancel.disabled = off;
    // Mens noe pågår (lagring, generering) står språkpillene også stille: et bytte ville tegnet om
    // skjemaet under den jobben som skriver til det.
    for (const pill of host.querySelectorAll("[data-form-locale]")) pill.disabled = state.busy;
  }

  function refreshTitle() {
    const T = texts();
    const h1 = host.querySelector("#formPageTitle");
    if (!h1) return;
    const title = (config.title() ?? "").trim();
    h1.textContent = title || T.untitled;
    h1.classList.toggle("is-untitled", !title);
  }

  function selectTab(id) {
    if (id === state.tab) return;
    state.tab = id;
    applyTab();
    config.tabs?.onChange?.(id);
  }

  // ⚠️ Skjemaet eier ikke `host` alene: på Seksjoner og Klasser tegner LISTA i samme element, og
  // lytterne under blir stående der. «Ulagret» gjelder derfor bare mens skjemaets hode står i
  // `host`. Uten dette merket et tastetrykk i listas søkefelt sida som ulagret, og «ulagret» fra et
  // skjema man hadde forlatt levde videre — lista spurte «forlate uten å lagre?» uten noe å lagre
  // (prod 2.154.2, 13.11.2026).
  function isShown() { return host.querySelector(".form-page-head") !== null; }

  /** Er noe ulagret NÅ? Det ene stedet spørsmålet før man forlater sida leser fra. */
  function hasUnsaved() {
    if (!isShown()) state.dirty = false;
    else if (config.isDirty) state.dirty = !!config.isDirty();
    return state.dirty;
  }

  function markDirty() { if (!state.dirty) { state.dirty = true; reflectDirty(); } }
  function markClean() { state.dirty = false; reflectDirty(); }

  function confirmLeave() {
    if (!hasUnsaved()) return true;
    return window.confirm(texts().leaveConfirm);
  }

  async function save() {
    if (!config.save || state.saving) return;
    state.saving = true;
    reflectDirty();
    try {
      const ok = await config.save.onSave();
      if (ok !== false) markClean();
    } finally {
      state.saving = false;
      reflectDirty();
    }
  }

  function installGuards() {
    if (guardInstalled) return;
    guardInstalled = true;
    window.addEventListener("beforeunload", (event) => {
      // Ikke `hasUnsaved()`: for sider med `isDirty` leste denne alltid det sist speilede svaret, og
      // det skal den fortsette med. Bare «vises skjemaet?» er nytt.
      if (!isShown() || !state.dirty) return;
      if (Date.now() - leaveAnsweredAt < LEAVE_ANSWER_MS) return;
      event.preventDefault();
      event.returnValue = "";
    });
    // Lenker som forlater sida (toppmeny, nivå to, tilbake): spør først når noe er ulagret.
    document.addEventListener("click", (event) => {
      const a = event.target instanceof Element ? event.target.closest("a[href]") : null;
      // 2.126.0: en nedlastingslenke forlater ikke sida. Eksporten laster ned med en slik lenke, og
      // forfatteren med ulagrede endringer fikk spørsmålet to ganger — avbrøt hen det andre, kom ingen fil.
      if (!a || a.target === "_blank" || a.hasAttribute("download") || a.getAttribute("href")?.startsWith("#")) return;
      if (!confirmLeave()) { event.preventDefault(); event.stopPropagation(); return; }
      if (state.dirty) leaveAnsweredAt = Date.now();
    }, true);
  }

  host.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const back = target.closest("#formBackLink");
    if (back && !config.backHref) {
      event.preventDefault();
      if (confirmLeave()) {
        // «← Tilbake til kurset» forlater sida fra kode (`location.href`), ikke med en lenke: husk svaret her også,
        // ellers spør nettleseren en gang til (QA-porten 2.158.1).
        if (state.dirty) leaveAnsweredAt = Date.now();
        config.onBack?.();
      }
      return;
    }
    const cancel = target.closest("#formCancelLink");
    if (cancel) {
      event.preventDefault();
      // Avbryt = forkast det ulagrede og vis det som er lagret. Ikke navigering: man blir på sida.
      if (!state.dirty) return;
      const T = texts();
      if (!window.confirm(T.discardConfirm ?? T.leaveConfirm)) return;
      markClean();
      if (config.save?.onDiscard) config.save.onDiscard();
      else window.location.reload();
      return;
    }
    if (target.closest("#formSaveBtn")) { save(); return; }
    const tabBtn = target.closest("[data-form-tab-btn]");
    if (tabBtn && config.tabs) { selectTab(tabBtn.dataset.formTabBtn); return; }
    const pill = target.closest("[data-form-locale]");
    if (pill && config.languages) {
      if (pill.classList.contains("active")) return;
      const loc = pill.dataset.formLocale;
      if (config.languages.onChange(loc) === false) return;
      // Etter språket, ikke elementet: onChange kan ha tegnet hodet på nytt (refreshHeader), og da
      // er `pill` et løsrevet element — sammenligning mot det slo av markeringen på alle pillene.
      for (const b of host.querySelectorAll("[data-form-locale]")) {
        const on = b.dataset.formLocale === loc;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", String(on));
      }
    }
  });
  // Standard tastaturmodell for faner: fokus følger piltastene, og visningen bytter med det.
  host.addEventListener("keydown", (event) => {
    const btn = event.target instanceof Element ? event.target.closest("[data-form-tab-btn]") : null;
    if (!btn || !config.tabs) return;
    const buttons = [...host.querySelectorAll("[data-form-tab-btn]")];
    const i = buttons.indexOf(btn);
    let next = null;
    if (event.key === "ArrowRight") next = buttons[(i + 1) % buttons.length];
    else if (event.key === "ArrowLeft") next = buttons[(i - 1 + buttons.length) % buttons.length];
    else if (event.key === "Home") next = buttons[0];
    else if (event.key === "End") next = buttons[buttons.length - 1];
    if (!next) return;
    event.preventDefault();
    next.focus();
    selectTab(next.dataset.formTabBtn);
  });
  // Skriving i et felt gjør skjemaet ulagret. Sider som lagrer felt for felt (operasjoner) markerer
  // dem med data-form-untracked.
  host.addEventListener("input", (event) => {
    const el = event.target instanceof Element ? event.target : null;
    if (!el || el.closest("[data-form-untracked]")) return;
    if (el.matches("input, textarea, select")) { markDirty(); if (el.matches("[data-form-title]")) refreshTitle(); }
  });
  host.addEventListener("change", (event) => {
    const el = event.target instanceof Element ? event.target : null;
    if (!el || el.closest("[data-form-untracked]")) return;
    if (el.matches("input, textarea, select")) markDirty();
  });

  narrowQuery?.addEventListener?.("change", () => { if (isShown()) api.refreshHeader(); });

  const api = {
    state,
    render,
    refreshTitle,
    /** Tegn hodet (tittel, status, handlinger) og språkpillene på nytt; fanene og kroppen står. */
    refreshHeader() {
      const head = host.querySelector(".form-page-head");
      if (head) head.outerHTML = headerHtml();
      const langs = host.querySelector(".form-page-languages");
      if (langs) langs.outerHTML = languagesHtml();
      reflectDirty();
    },
    /** Les «ulagret» på nytt (sider med `isDirty`). */
    refreshDirty: reflectDirty,
    /** Slå Lagre, Avbryt og språkpillene av mens en jobb pågår. */
    setBusy(on) { state.busy = !!on; reflectDirty(); },
    /** Fanens knapp (for merking utenfra). */
    tabButton(id) { return host.querySelector(`[data-form-tab-btn="${id}"]`); },
    markDirty,
    markClean,
    confirmLeave,
    /**
     * QA-porten 2.190.0: sida har selv spurt om ulagrede endringer og fått ja, og forlater sida fra kode (`location.href`). Svaret
     * gjelder den ene navigeringen, så nettleseren ikke spør en gang til (samme regel som for lenker og «Tilbake», #1155).
     */
    leaveAnswered() { leaveAnsweredAt = Date.now(); },
    save,
    installGuards,
    /**
     * Et ANNET element åpnes: start på første fane. Uten dette åpnet neste seksjon på «Innstillinger» fordi forrige
     * ble forlatt der, med navnefeltet skjult (#1155). Kalles før `render()`; samme element tegnet på nytt beholder fanen.
     */
    resetTab() { state.tab = config.tabs?.initial ?? null; },
    /** Bytt fane fra sida (f.eks. fra en lenke). */
    showTab(id) { if (config.tabs) selectTab(id); },
    get tab() { return state.tab; },
  };
  return api;
}
