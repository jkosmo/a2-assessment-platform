import { escapeHtml } from "./html-escape.js";
import { pickLocalizedText } from "/static/i18n-locale.js";
// «Kopier» i prompt-bokser i forhåndsvisningen (#1079). Importeres for virkningen, ikke for et navn.
import "/static/content-blocks.js";
/**
 * admin-content-preview.js
 *
 * Shared participant-preview rendering for admin-content pages.
 * Used by both the conversational shell and the advanced editor.
 *
 * Exports:
 *   localizeValueForLocale(value, locale) → string
 *   buildPreviewHtml(data, opts)          → HTML string
 */


/**
 * Et lagret felt lest som ren tekst for ett valgt språk. Tar imot ren streng, JSON-kodet språkkart
 * eller et språkkart som objekt.
 *
 * ⚠️ Rekkefølgen er IKKE vår egen lenger (19.09). Fram til nå sto kjeden `[locale, "nb", "en-GB"]`
 * skrevet her, ved siden av serverens `[locale, standardspråket, "en-GB"]` — to utgaver av samme
 * regel, der bare den ene ville fulgt med om organisasjonens standardspråk ble endret. Da ville
 * forhåndsvisningen vist forfatteren noe annet enn deltakeren får, som er nøyaktig det den finnes
 * for å hindre.
 *
 * Kjeden bor nå i `pickLocalizedText` (i18n-locale.js), som speiler `pickLocalizedValue` på
 * tjeneren.
 *
 * v1.2.29 (#361): tomme strenger må telle som «mangler for dette språket» og falle videre — et
 * kart som `{en-GB:"X", nb:""}` ga ellers blank tittel på nb. Den delte hjelperen gjør det samme.
 */
export function localizeValueForLocale(value, locale) {
  if (!value) return "";
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return pickLocalizedText(parsed, locale);
      }
    } catch {
      // ren streng — vises som den er
    }
    return value;
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    return pickLocalizedText(value, locale);
  }
  return String(value);
}

function localizeOptionList(options, locale) {
  if (!Array.isArray(options)) return [];
  return options.map((option) => localizeValueForLocale(option, locale)).filter(Boolean);
}

// #896 S1: `audience` is "author" (default) or "participant". The participant view is what
// the Forhaandsvisning tab promises - so the answer key, the rationale and the assessor
// expectation must not appear there. It approximates the learner page; it is not the same
// component, so it is a rehearsal of the content, not a pixel-faithful rendering.
function renderPreviewMcqQuestions(questions, locale, t, tf, audience = "author") {
  if (!Array.isArray(questions) || questions.length === 0) return "";
  const forParticipant = audience === "participant";
  const localize = (v) => localizeValueForLocale(v, locale);

  const questionItems = questions
    .map((question, index) => {
      const stem = localize(question?.stem ?? "");
      const rationale = localize(question?.rationale ?? "");
      const options = localizeOptionList(question?.options, locale);
      // #1077: i «velg alle som stemmer» er fasiten flere alternativer; alle markeres, og alle står
      // som riktig svar. Deltakerens visning viser ingen av dem.
      const multiple = question?.questionType === "multiple";
      // Leveranse 2: «sett i rekkefølge» — elementene står i riktig rekkefølge for forfatteren, og
      // baklengs for deltakerens visning (deltakeren får dem stokket, aldri i riktig rekkefølge).
      // Leveranse 3: «fyll inn» — spørsmålet med lukka og et tekstfelt for deltakeren; forfatteren ser
      // i tillegg de godkjente svarene. Deltakerens visning viser dem aldri.
      if (question?.questionType === "fill") {
        return `
        <article class="preview-mcq-item">
          <div class="preview-mcq-question-header">${escapeHtml(tf("shell.preview.questionNumber", { number: index + 1 }))}</div>
          <div class="preview-mcq-stem">${escapeHtml(stem)}</div>
          <input type="text" class="preview-mcq-fill" disabled aria-label="${escapeHtml(t("shell.preview.fillField"))}" />
          ${forParticipant ? "" : `<div class="preview-mcq-meta">
            <span class="preview-mcq-meta-label">${escapeHtml(t("shell.preview.acceptedAnswers"))}</span>
            <span>${escapeHtml(options.join(" · "))}</span>
          </div>`}
          ${rationale && !forParticipant ? `<div class="preview-mcq-meta">
            <span class="preview-mcq-meta-label">${escapeHtml(t("shell.preview.rationale"))}</span>
            <span>${escapeHtml(rationale)}</span>
          </div>` : ""}
        </article>`;
      }
      if (question?.questionType === "order") {
        const items = forParticipant ? [...options].reverse() : options;
        return `
        <article class="preview-mcq-item">
          <div class="preview-mcq-question-header">${escapeHtml(tf("shell.preview.questionNumber", { number: index + 1 }))}</div>
          <div class="preview-mcq-stem">${escapeHtml(stem)}</div>
          <ol class="preview-mcq-options" type="1">
            ${items.map((item) => `<li class="preview-mcq-option">${escapeHtml(item)}</li>`).join("")}
          </ol>
          ${forParticipant ? "" : `<div class="preview-mcq-meta">
            <span class="preview-mcq-meta-label">${escapeHtml(t("shell.preview.correctAnswer"))}</span>
            <span>${escapeHtml(t("shell.preview.orderIsAnswer"))}</span>
          </div>`}
          ${rationale && !forParticipant ? `<div class="preview-mcq-meta">
            <span class="preview-mcq-meta-label">${escapeHtml(t("shell.preview.rationale"))}</span>
            <span>${escapeHtml(rationale)}</span>
          </div>` : ""}
        </article>`;
      }
      const correctAnswers = multiple
        ? (question?.correctAnswers ?? []).map((answer) => localize(answer)).filter(Boolean)
        : [localize(question?.correctAnswer ?? "")].filter(Boolean);
      const correctAnswer = correctAnswers.join(" · ");
      const optionItems = options
        .map((option) => {
          const isCorrect = !forParticipant && correctAnswers.includes(option);
          return `<li class="preview-mcq-option${isCorrect ? " correct" : ""}">${escapeHtml(option)}</li>`;
        })
        .join("");

      const rationaleHtml = rationale && !forParticipant
        ? `<div class="preview-mcq-meta">
            <span class="preview-mcq-meta-label">${escapeHtml(t("shell.preview.rationale"))}</span>
            <span>${escapeHtml(rationale)}</span>
          </div>`
        : "";

      return `
        <article class="preview-mcq-item">
          <div class="preview-mcq-question-header">${escapeHtml(tf("shell.preview.questionNumber", { number: index + 1 }))}</div>
          <div class="preview-mcq-stem">${escapeHtml(stem)}</div>
          <ol class="preview-mcq-options" type="A">
            ${optionItems}
          </ol>
          ${forParticipant ? "" : `<div class="preview-mcq-meta">
            <span class="preview-mcq-meta-label">${escapeHtml(t("shell.preview.correctAnswer"))}</span>
            <span>${escapeHtml(correctAnswer)}</span>
          </div>`}
          ${rationaleHtml}
        </article>`;
    })
    .join("");

  return `
    <div class="preview-section-label">${escapeHtml(t("shell.preview.mcqSection"))}</div>
    <div class="preview-mcq-list">
      ${questionItems}
    </div>`;
}

/**
 * Build the full preview panel innerHTML from module data.
 *
 * @param {object} data
 *   title           – string or localized object
 *   description     – string or localized object (optional)
 *   taskText        – string or localized object (optional)
 *   assessorExpectedContent    – string or localized object (optional, assessor-only)
 *   candidateTaskConstraints – string or localized object (optional, visible to candidate)
 *   mcqQuestions    – array (optional)
 *   versionChain    – string, e.g. "Modul v2 · MCQ v1" (optional)
 *   badgeClass      – "live" | "draft" | "shell"
 *   badgeText       – string
 *   emptyText       – string shown when nothing is loaded (optional)
 * @param {object} opts
 *   locale          – string, preview locale
 *   t(key)          – translation function
 *   tf(key, vars)   – interpolating translation function
 */
export function buildPreviewHtml(data, { locale, t, tf }) {
  const localize = (v) => localizeValueForLocale(v, locale);
  const {
    title = "",
    description = "",
    taskText = "",
    assessorExpectedContent = "",
    candidateTaskConstraints = "",
    mcqQuestions = [],
    criteria = null,
    // B3 (#450): pre-built HTML for the drift banner rendered above criteria. Empty when
    // there is no drift. The shell is responsible for constructing this (i18n + handlers).
    driftBanner = "",
    versionChain = "",
    badgeClass = "shell",
    badgeText = "",
    emptyText = "",
    audience = "author",
  } = data;
  const forParticipant = audience === "participant";

  if (emptyText) {
    return `<p class="preview-empty">${escapeHtml(emptyText)}</p>`;
  }

  const localizedTitle = localize(title);
  const localizedDescription = localize(description);
  const localizedTask = localize(taskText);
  const localizedGuidance = localize(assessorExpectedContent);
  const localizedCandidateConstraints = localize(candidateTaskConstraints);
  const mcqCount = Array.isArray(mcqQuestions) ? mcqQuestions.length : 0;

  const titleHtml = localizedTitle
    ? `<div class="preview-module-title">${escapeHtml(localizedTitle)}</div>`
    : "";
  const descriptionHtml = localizedDescription
    ? `<p class="preview-description">${escapeHtml(localizedDescription)}</p>`
    : "";
  const versionChainHtml = versionChain
    ? `<p class="preview-version-chain">${escapeHtml(versionChain)}</p>`
    : "";
  const taskTextHtml = localizedTask
    ? `<div class="preview-section-label">${escapeHtml(t("adminContent.moduleVersion.taskText"))}</div>
       <div class="preview-text-block" data-markdown-source>${escapeHtml(localizedTask)}</div>`
    : "";
  const candidateConstraintsHtml = localizedCandidateConstraints
    ? `<div class="preview-section-label">${escapeHtml(t("adminContent.moduleVersion.candidateTaskConstraints"))}</div>
       <div class="preview-text-block preview-text-candidate-constraints" data-markdown-source>${escapeHtml(localizedCandidateConstraints)}</div>`
    : "";
  const assessorExpectedContentHtml = localizedGuidance && !forParticipant
    ? `<div class="preview-section-label">${escapeHtml(t("adminContent.moduleVersion.assessorExpectedContent"))}</div>
       <div class="preview-text-block preview-text-secondary" data-markdown-source>${escapeHtml(localizedGuidance)}</div>`
    : "";
  const mcqCountHtml = mcqCount > 0
    ? `<p class="preview-meta">${escapeHtml(tf("shell.mcq.countLabel", { count: mcqCount }))}</p>`
    : "";
  const mcqHtml = renderPreviewMcqQuestions(mcqQuestions, locale, t, tf, audience);
  // v1.1.81: when shell signals criteria-generation in flight AND no persisted/draft
  // criteria exist yet, show a placeholder section so users see something is coming.
  const criteriaLoadingText = data.criteriaLoadingText ?? "";
  const hasCriteria = criteria && typeof criteria === "object" && Object.keys(criteria).length > 0;
  const criteriaHtml = hasCriteria
    ? renderPreviewCriteria(criteria, t, tf, localize, audience, locale)
    : (criteriaLoadingText
      ? `<div class="preview-section-label">${escapeHtml(t("shell.criteria.title").replace(/\s*\(\{count\}\)\s*/, ""))}</div>
         <p class="preview-criteria-loading">${escapeHtml(criteriaLoadingText)}</p>`
      : "");

  return `
    <div class="preview-module-header">
      ${titleHtml}
      <span class="module-status-badge ${escapeHtml(badgeClass)} status-badge status-badge--${badgeClass === "live" ? "published" : "draft"}">${escapeHtml(badgeText)}</span>
    </div>
    ${descriptionHtml}
    ${versionChainHtml}
    ${taskTextHtml}
    ${candidateConstraintsHtml}
    ${assessorExpectedContentHtml}
    ${mcqCountHtml}
    ${mcqHtml}
    ${driftBanner}
    ${criteriaHtml}
  `.trim();
}

// #1124: SAMME regel som serveren (`isCandidateVisible` i src/modules/assessment/participantCriteria.ts).
// Manglende flagg er synlig (produkteier 2026-10-26) — skillet skriver aldri flagget, og
// forhåndsvisningen sa «skjult» om kriterier deltakeren faktisk får se. Bare `true` eller ingen verdi
// viser; `false` og alt annet holder tilbake. En streng («0–4: …») har ikke noe flagg, og er synlig.
export function isCandidateVisible(raw) {
  // (Et språkkart over en streng — { nb, nn, en-GB } — har ikke noe flagg, og faller ut som synlig.)
  if (!raw || typeof raw !== "object") return true;
  return raw.candidateVisible === undefined || raw.candidateVisible === true;
}

const CRITERION_LOCALES = ["nb", "nn", "en-GB"];
/** Plattformens skala når teksten ikke sier noe annet: vurdereren setter 0–4. */
const GRADER_SCALE_MAX = 4;

/** Skalaen teksten sier selv, eller `null`. Samme regel som `scaleOf` i skillets rubric-check.mjs: det første «a–b» er skalaen. */
function scaleInText(text) {
  const range = /(\d+)\s*[–-]\s*(\d+)/.exec(text);
  return range && Number(range[2]) > Number(range[1]) ? Number(range[2]) : null;
}

/**
 * Et kriterium på ÉN form, uansett hvordan det er lagret. Tre former finnes, og serveren leser alle tre
 * (`parseRubricCriteriaForPrompt` i AssessmentInputFactory.ts):
 *   - ren tekst: «0–4: 0 = …; 2 = …; 4 = …» (slik skillet leverer dem)
 *   - den samme teksten per språk: { nb, nn, "en-GB" }
 *   - objekt: { label, description, maxScore, weight, candidateVisible }
 * De to første blir et objekt med teksten som beskrivelse. Står skalaen ikke som et eget tall, leses den fra teksten på språket som
 * vises (`scaleFromText`), ellers fra vekten (de eldste rubrikkene har bare `{ weight }`).
 *
 * ⚠️ Les aldri `criteria[id].description` rett fra det lagrede. Klienten gjorde det, og et kriterium fra skillet så tomt ut; ble
 * noe annet i Innstillinger lagret, ble teksten slettet for KI-vurdereren og deltakeren (2.235.0).
 */
export function normalizeCriterion(raw, locale) {
  const keys = raw && typeof raw === "object" ? Object.keys(raw) : [];
  const isText = typeof raw === "string";
  const isTextPerLocale = keys.length > 0 && keys.every((key) => CRITERION_LOCALES.includes(key));
  const c = isText || isTextPerLocale ? { description: raw } : raw && typeof raw === "object" ? raw : {};
  if (Number(c.maxScore) > 0) return c;
  const text = localizeValueForLocale(c.description ?? "", locale);
  if (typeof text !== "string" || !text.trim()) {
    return Number(c.weight) > 0 ? { ...c, maxScore: Math.max(1, Math.round(Number(c.weight) * 10)) } : c;
  }
  return { ...c, maxScore: scaleInText(text) ?? GRADER_SCALE_MAX, scaleFromText: true };
}

/**
 * Skal tallet la være å lagres fordi teksten allerede sier det? Serveren leser skalaen fra teksten på deltakerens språk, og et eget
 * tall overstyrer den for ALLE språk. Kom tallet fra teksten, og sier teksten det fortsatt, hører det ikke hjemme i det lagrede (#1223).
 * Skriver forfatteren en ny skala i teksten uten å røre tallet (`numberUntouched`), er det teksten som gjelder: tallet er den gamle.
 */
export function scaleStaysInText(previous, description, maxScore, locale, numberUntouched = false) {
  if (!previous?.scaleFromText) return false;
  if (numberUntouched && scaleInText(localizeValueForLocale(description, locale)) !== null) return true;
  return normalizeCriterion({ description }, locale).maxScore === Number(maxScore);
}

/** Alle kriteriene i en rubrikk på én form. `null` og annet som ikke er en rubrikk, blir en tom. */
export function normalizeCriteria(criteria, locale) {
  if (!criteria || typeof criteria !== "object") return {};
  return Object.fromEntries(Object.entries(criteria).map(([id, raw]) => [id, normalizeCriterion(raw, locale)]));
}

/** Summen av skalaene, til `scalingRule.max_total`. Kriteriene kan stå på hvilken som helst av de tre formene. */
export function criteriaMaxTotal(criteria, locale) {
  return Object.values(normalizeCriteria(criteria, locale)).reduce((sum, c) => sum + (Number(c.maxScore) || 0), 0) || 1;
}

// B2 (#449 redesign): render assessment criteria as content in the preview pane.
// `criteria` is the record-keyed shape stored on RubricVersion: { id: { label, description,
// maxScore, weight, candidateVisible } }. Tolerates two historical shapes — rich (with label
// + description) from #378 auto-gen, and sparse ({ weight }) from generic defaults. Returns
// empty string when no criteria — section just doesn't render.
function renderPreviewCriteria(criteria, t, tf, localize = (v) => (typeof v === "string" ? v : ""), audience = "author", locale) {
  if (!criteria || typeof criteria !== "object") return "";
  // A criterion with candidateVisible:false is deliberately withheld from the learner.
  const entries = Object.entries(normalizeCriteria(criteria, locale)).filter(
    ([, raw]) => audience !== "participant" || isCandidateVisible(raw),
  );
  if (entries.length === 0) return "";

  const items = entries.map(([id, c]) => {
    // v1.2.10: label + description kan være enten string (legacy auto-gen, direkte-edit)
    // eller locale-objekt (ekstern-LLM-handoff, fra v1.2.7+ prompt). Bruk localize-helperen
    // som håndterer begge format. Fallback til humaniseCriterionId hvis lokal-strengen er
    // tom — feks når LLM ikke fylte ut den valgte locale-en.
    const rawLabel = localize(c.label);
    const label = typeof rawLabel === "string" && rawLabel.trim()
      ? rawLabel
      : humaniseCriterionId(String(id));
    const description = (() => {
      const v = localize(c.description);
      return typeof v === "string" ? v : "";
    })();
    const maxScore = Number(c.maxScore) || 0;
    const candidateVisible = isCandidateVisible(c);
    const weightHtml = maxScore > 0
      ? `<span class="preview-criterion-weight">${escapeHtml(t("shell.criteria.weight"))}: ${maxScore}</span>`
      : "";
    const descHtml = description.trim()
      ? `<p class="preview-criterion-desc">${escapeHtml(description)}</p>`
      : "";
    // The marker answers an author's question ("does the learner see this?"), so showing it
    // in the participant view is the answer contradicting itself.
    const visibleHtml = candidateVisible && audience !== "participant"
      ? `<p class="preview-criterion-visible">✓ ${escapeHtml(t("shell.criteria.visibleToCandidate"))}</p>`
      : "";
    return `
      <li class="preview-criterion">
        <div class="preview-criterion-header">
          <span class="preview-criterion-title">${escapeHtml(label)}</span>
          ${weightHtml}
        </div>
        ${descHtml}
        ${visibleHtml}
      </li>`;
  }).join("");

  const totalWeight = entries.reduce((sum, [, c]) => sum + (Number(c.maxScore) || 0), 0);
  const totalHtml = totalWeight > 0
    ? `<p class="preview-criteria-total"><strong>${escapeHtml(t("shell.criteria.totalWeight"))}:</strong> ${totalWeight}</p>`
    : "";

  return `
    <div class="preview-section-label">${escapeHtml(tf("shell.criteria.title", { count: entries.length }))}</div>
    <ul class="preview-criteria-list">${items}</ul>
    ${totalHtml}
  `;
}

function humaniseCriterionId(id) {
  return String(id).replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * #1051: bytt de markdown-bærende blokkene fra escapet tekst til server-rendret HTML.
 *
 * ⚠️ HVORFOR TO FASER. `buildPreviewHtml` er synkron og ren, med fire monteringer. Å gjøre den
 * asynkron ville rippet gjennom alle. I stedet rendres teksten escapet først — som før — og denne
 * bytter den ut når serveren svarer. Deltakeren ser rendret markdown; ser forfatteren rå `##` i
 * forhåndsvisningen, «retter» hen det ved å fjerne markdownen, og da har vi undergravd fiksen fra
 * den andre siden.
 *
 * ⚠️ RENDRINGEN SKJER PÅ SERVEREN, IKKE HER. Samme `renderSectionMarkdown` som deltakeren får —
 * ett sanitiseringsregime. Klienten sanerer likevel på nytt før `innerHTML` (forsvar i dybden,
 * #814). Feiler kallet, står den escapede teksten igjen: dårligere, men aldri farlig.
 *
 * Et løpenummer sørger for at et sent svar fra en forrige render ikke overskriver en nyere.
 */
let hydreringsLøpenummer = 0;
export async function hydratePreviewMarkdown(container, { apiFetch, getHeaders, locale, sanitize }) {
  if (!container) return;
  const blokker = Array.from(container.querySelectorAll("[data-markdown-source]"));
  if (blokker.length === 0) return;
  const mitt = ++hydreringsLøpenummer;

  await Promise.all(blokker.map(async (blokk) => {
    const markdown = blokk.textContent ?? "";
    if (!markdown.trim()) return;
    try {
      const svar = await apiFetch("/api/admin/content/sections/preview", getHeaders, {
        method: "POST",
        // Modulens tekst: øvelsene i seksjoner (steg, skriv selv, repetisjonskort) tegnes ikke her, slik
        // deltakeren får den (tjeneren avgjør, ContentBlockVariant i contentBlocks.ts).
        body: JSON.stringify({ markdown, locale, variant: "moduleText" }),
      });
      if (mitt !== hydreringsLøpenummer) return; // en nyere render har tatt over
      if (typeof svar?.html !== "string" || !svar.html) return;
      blokk.innerHTML = sanitize ? sanitize(svar.html) : svar.html;
      blokk.classList.add("is-rendered");
    } catch {
      // Escapet tekst blir stående. Aldri farlig — bare mindre pen.
    }
  }));
}
