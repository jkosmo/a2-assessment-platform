import { supportedLocales } from "/static/i18n/admin-content-translations.js";
import { LEGACY_STRING_LOCALE } from "/static/localized-value.js";

/**
 * #982: hva en KOPI skal si om innholdets oversettelsesstatus.
 *
 * ⚠️ Trukket ut av `admin-content-shell.js` fordi regelen ikke var testbar der — den var en
 * modul-lokal funksjon, og en e2e måtte laste et helt modulbunt for å komme til den. En regel som
 * bare kan prøves gjennom hele flaten, blir i praksis ikke prøvd.
 *
 * Invarianten (#892): en tekst som ikke er oversatt skal se uoversatt ut. Fyller man alle tre
 * lokaler med samme tekst, kan ingen etterpå skille «oversatt til bokmål» fra «det sto bokmål der
 * fra før». `missingLocalesFor` finner ingenting å savne, publiseringsgaten slipper modulen
 * gjennom, og en nynorskdeltaker får bokmål uten at noe sier fra.
 */

/**
 * Et lokalisert språkkart, eller null hvis verdien er én tekst uten språkmerke.
 *
 * ⚠️ Verdien kan være en JSON-STRENG, ikke et objekt — lokaliserte tekster lagres som tekst i
 * databasen. `typeof value === "object"` alene traff derfor ikke et lagret kart i det hele tatt,
 * og hele objekt-grenen sto ubrukt mens streng-grenen gjorde skaden.
 */
export function parseLocalizedMap(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null; // ren streng = ett språk, ikke oversatt
  }
}

/**
 * Kopiens tittel, med samme oversettelsesstatus som originalen.
 *
 * Returnerer:
 *   - ren streng  → originalen var uoversatt, og kopien er det også
 *   - fullt kart  → alle språk var oversatt
 *   - delvis kart → bare de språkene som faktisk hadde tekst
 */
export function buildLocalizedCopyValue(value, { locales, suffix, fallbackLabel }) {
  const withSuffix = (text) => `${text} ${suffix}`.trim();
  const map = parseLocalizedMap(value);

  if (map) {
    const filled = {};
    for (const locale of locales) {
      const text = String(map[locale] ?? "").trim();
      if (text) filled[locale] = withSuffix(text);
    }
    if (Object.keys(filled).length > 0) return filled;
  }

  const fallback = typeof value === "string" ? value.trim() : "";
  return withSuffix(fallback || fallbackLabel);
}

/**
 * Sant når kartet mangler minst ett språk.
 *
 * Kalleren trenger dette fordi opprettelsen (`localizedTextSchema`) godtar EN STRENG eller ALLE
 * TRE — ikke noe imellom. Et delvis kart må derfor settes med en PATCH etterpå.
 */
export function isPartialLocalizedMap(value, locales) {
  return Boolean(value)
    && typeof value === "object"
    && !Array.isArray(value)
    && locales.some((locale) => !value[locale]);
}

/**
 * #982: hva vi beholder fra et oversettelsessvar.
 *
 * ⚠️ Skrev tidligere `draft?.taskText ?? taskText` — altså kildeteksten — inn i mållokalen når
 * svaret var tomt. Kartet så komplett ut, og en oversettelse som aldri kom ble umulig å skille fra
 * en ekte. Regelen er trukket ut hit fordi den lå inne i en funksjon som gjør nettverkskall, og
 * dermed bare kunne prøves gjennom hele forfatterflaten.
 *
 * Returnerer `null` når svaret ikke er en oversettelse i det hele tatt — da skal lokalen SLIPPES,
 * ikke fylles. Ellers de feltene som faktisk har innhold; et felt som mangler er ikke oversatt, og
 * skal heller ikke fylles med kilde.
 */
export function selectTranslatedDraftFields(draft) {
  if (!draft?.taskText) return null;
  const fields = { taskText: draft.taskText };
  if (draft.assessorExpectedContent) fields.assessorExpectedContent = draft.assessorExpectedContent;
  if (draft.candidateTaskConstraints) fields.candidateTaskConstraints = draft.candidateTaskConstraints;
  return fields;
}

/**
 * #1014: samme invariant, men for MCQ — og med én kobling til som ikke finnes i utkastet.
 *
 * ⚠️ Trukket ut av `admin-content-shell.js` av samme grunn som resten av denne fila: regelen var en
 * modul-lokal funksjon bak et `apiFetch`, og en test måtte laste et helt modulbunt for å nå den.
 * Da jeg fjernet kildefyllingen sto alle fire suitene grønne — 1321 enhet, 6 DOM, 312 e2e — over
 * deltakervendt innhold jeg nettopp hadde endret. En regel som bare kan prøves gjennom hele flaten,
 * blir i praksis ikke prøvd.
 */

/** Hvor det riktige svaret ligger blant alternativene. -1 hvis det ikke er ett av dem. */
export function mcqCorrectAnswerIndexes(questions) {
  return (questions ?? []).map((question) =>
    (question?.options ?? []).findIndex((option) => option === question?.correctAnswer));
}

/**
 * #1077: posisjonene til de riktige alternativene — én for «single», flere for «multiple» (velg alle
 * som stemmer). Alternativ og svar sammenlignes som verdier (tekst eller språkkart), ikke som
 * objekter: et spørsmål som har vært gjennom JSON, har ikke de samme objektene lenger.
 */
export function mcqCorrectPositions(question) {
  const options = question?.options ?? [];
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (question?.questionType === "multiple") {
    return [...new Set((question.correctAnswers ?? []).map((answer) => options.findIndex((option) => same(option, answer))))]
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
  }
  const i = options.findIndex((option) => same(option, question?.correctAnswer));
  return i >= 0 ? [i] : [];
}

/**
 * #1077: bærer typen og fasiten over fra spørsmålet slik det var (`source`) til det samme spørsmålet
 * bygget på nytt (`target`) — oversatt, slått sammen eller lest tilbake fra skjemaet. Flere steder
 * bygger et spørsmål på nytt av stamme, alternativer og ett svar; uten dette ble et «velg alle som
 * stemmer» et vanlig spørsmål ved neste lagring, uten at noen så det. Fasiten følger POSISJONENE,
 * så den holder på alle språk av konstruksjon (alternativene står i samme rekkefølge).
 */
export function carryMcqAnswerKey(target, source) {
  // Leveranse 2: i «sett i rekkefølge» er rekkefølgen fasiten, og den står likt på alle språk.
  if (source?.questionType === "order" && target) {
    return { ...target, questionType: "order", correctAnswer: (target.options ?? [])[0] ?? target.correctAnswer };
  }
  // Leveranse 3: i «fyll inn» er alternativene de godkjente svarene; det første står i `correctAnswer`.
  if (source?.questionType === "fill" && target) {
    return { ...target, questionType: "fill", correctAnswer: (target.options ?? [])[0] ?? target.correctAnswer };
  }
  if (source?.questionType !== "multiple" || !target) return target;
  const positions = mcqCorrectPositions(source);
  const options = target.options ?? [];
  return {
    ...target,
    questionType: "multiple",
    correctAnswers: positions.map((i) => options[i]).filter((option) => option !== undefined),
    correctAnswer: options[positions[0]] ?? target.correctAnswer,
  };
}

/** Fjerner ett språk fra et spørsmål — stem, svar, rasjonale og alle alternativer. */
export function dropMcqQuestionLocale(question, locale) {
  if (!question) return;
  delete question.stem?.[locale];
  delete question.correctAnswer?.[locale];
  delete question.rationale?.[locale];
  (question.options ?? []).forEach((option) => delete option?.[locale]);
}

/**
 * Fletter én oversettelse inn i språkkartene. Muterer `localizedQuestions`, som er formen kalleren
 * bygger opp over flere språk.
 *
 * ⚠️ `options` og `correctAnswer` FLYTTER SAMMEN, og det er ikke pynt. `localizedTextIdentity`
 * bygger identiteten av hele språkkartet, og svaret må være identisk med ett av alternativene.
 * Slippes et språk fra svaret mens alternativet beholder det, matcher svaret ingen — og da blir
 * spørsmålet, med skjemaets egne ord, stille ubesvarbart for ALLE, ikke bare for det språket.
 *
 * Derfor hentes svaret for målspråket fra det oversatte ALTERNATIVET på kildesvarets plass, ikke
 * fra modellens egen oversettelse av svaret: identiteten holder av konstruksjon, ikke fordi
 * modellen tilfeldigvis oversatte de to likt.
 *
 * `stem` og `rationale` er ikke koblet til noe og behandles hver for seg — et manglende rasjonale
 * skal ikke koste et ellers godt oversatt spørsmål.
 */
export function applyMcqTranslation(localizedQuestions, translatedQuestions, { targetLocale, correctIndexes }) {
  const oversatte = Array.isArray(translatedQuestions) ? translatedQuestions : [];

  (localizedQuestions ?? []).forEach((lokalisert, index) => {
    const oversatt = oversatte[index];
    if (!oversatt) {
      dropMcqQuestionLocale(lokalisert, targetLocale);
      return;
    }

    if (oversatt.stem) lokalisert.stem[targetLocale] = oversatt.stem;
    else delete lokalisert.stem[targetLocale];

    if (oversatt.rationale) lokalisert.rationale[targetLocale] = oversatt.rationale;
    else delete lokalisert.rationale[targetLocale];

    const oversatteAlternativer = Array.isArray(oversatt.options) ? oversatt.options : [];
    const svarplass = correctIndexes?.[index] ?? -1;
    const kanBygges = lokalisert.options.length > 0
      && oversatteAlternativer.length === lokalisert.options.length
      && oversatteAlternativer.every((option) => typeof option === "string" && option.trim())
      && svarplass >= 0
      && svarplass < oversatteAlternativer.length;

    if (!kanBygges) {
      lokalisert.options.forEach((option) => delete option[targetLocale]);
      delete lokalisert.correctAnswer[targetLocale];
      return;
    }

    oversatteAlternativer.forEach((option, optionIndex) => {
      lokalisert.options[optionIndex][targetLocale] = option;
    });
    lokalisert.correctAnswer[targetLocale] = oversatteAlternativer[svarplass];
  });
}

/**
 * Uttrekksplanen steg 3: de to normalisererne som handler om SEMANTIKKEN i lagret flerspråklig
 * tekst. De hører hjemme her, sammen med resten av reglene om hva et delvis oversatt felt betyr —
 * ikke i en 7 700-linjers skallfil der de bare var nådd gjennom e2e.
 */

export function normalizeModuleTitlePatch(title) {
  if (!title) return null;
  if (typeof title === "string") {
    const normalized = title.trim();
    if (!normalized) return null;
    // #892: en uoversatt tittel sendes som streng. Tidligere fylte buildLocalizedTextMap alle tre
    // språk med samme tekst, som fikk tittelen til å se oversatt ut og skjulte at den ikke var det.
    // Utkast som FAKTISK er oversatt kommer hit som objekt (localizeDraftAcrossLocales) og merges.
    return normalized;
  }
  if (typeof title !== "object") {
    return null;
  }

  const normalized = {};
  for (const locale of supportedLocales) {
    const value = title?.[locale];
    if (typeof value === "string" && value.trim()) {
      normalized[locale] = value.trim();
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null;
}

/**
 * #1163 skive 2 (prinsipp 3, doc/DECISIONS.md «felles prinsipper»): hva en lagring skal oversette.
 *
 * «Alt innhold oversettes bare ved lagring», og bare det som er endret, fra språket som ble endret. For hvert felt sammenlignes
 * det skjemaet har nå (`current`), med det som sist ble lagret (`saved`), språk for språk:
 *   - Ingen språk endret → feltet oversettes ikke. Et felt forfatteren ikke har rørt, skal ikke få en ny maskinoversettelse av
 *     seg selv (og et hull i det fylles av publiseringens «Fyll inn det som mangler», ikke av lagringen).
 *   - Kilden er språket forfatteren står i (`editLocale`) hvis det er endret, ellers det første endrede i `locales`. Kilden må
 *     ha tekst; et språk som er tømt, oversettes ikke fra.
 *   - Målene er de andre språkene som IKKE er endret. Har forfatteren selv skrevet på to språk i samme lagring, står begge.
 *
 * Felles for kurs, moduler og seksjoner: seksjonene bruker den fra 2.167.0, kurs fra 2.182.0 (#1178); moduler skal over i #1177.
 * Ren funksjon, så regelen kan prøves uten nettverket.
 *
 * @param {Record<string, { current: Record<string,string>|null|undefined, saved: Record<string,string>|null|undefined }>} fields
 * @param {{ editLocale?: string, locales: string[] }} options
 * @returns {Record<string, { sourceLocale: string, targetLocales: string[] }>} bare feltene som skal oversettes
 */
export function changedFieldTranslations(fields, { editLocale, locales }) {
  const text = (map, locale) => String(map?.[locale] ?? "").trim();
  const plan = {};
  for (const [field, { current, saved }] of Object.entries(fields ?? {})) {
    const changed = locales.filter((locale) => text(current, locale) !== text(saved, locale));
    const withText = changed.filter((locale) => text(current, locale).length > 0);
    if (withText.length === 0) continue;
    const sourceLocale = withText.includes(editLocale) ? editLocale : withText[0];
    const targetLocales = locales.filter((locale) => locale !== sourceLocale && !changed.includes(locale));
    if (targetLocales.length === 0) continue;
    plan[field] = { sourceLocale, targetLocales };
  }
  return plan;
}

/**
 * #1177 skive 4: planen fra `changedFieldTranslations` som par av kilde- og målspråk, med feltene hvert par skal ha. Ett kall
 * til oversetteren per par, som seksjonene og kursene gjør.
 *
 * @param {Record<string, { sourceLocale: string, targetLocales: string[] }>} plan
 * @returns {Array<{ sourceLocale: string, target: string, fields: string[] }>}
 */
export function translationPairs(plan) {
  const pairs = new Map();
  for (const [field, { sourceLocale, targetLocales }] of Object.entries(plan ?? {})) {
    for (const target of targetLocales) {
      const key = `${sourceLocale}>${target}`;
      if (!pairs.has(key)) pairs.set(key, { sourceLocale, target, fields: [] });
      pairs.get(key).fields.push(field);
    }
  }
  return [...pairs.values()];
}

/**
 * #1177 skive 4: en lagret tekst som språkkart, bare språkene som har tekst. En ren streng er skrevet på ett språk og leses som
 * bokmål, slik tjeneren leser den (`LEGACY_STRING_LOCALE`). Et JSON-kart i en streng leses som kartet.
 */
export function asLocaleMap(value) {
  const map = parseLocalizedMap(value);
  if (map) {
    return Object.fromEntries(Object.entries(map).filter(([, text]) => typeof text === "string" && text.trim()));
  }
  if (typeof value === "string" && value.trim()) return { [LEGACY_STRING_LOCALE]: value };
  return {};
}

/** Teksten på nøyaktig ett språk, uten reservespråk, uten mellomrom i endene. */
export function localeTextOf(value, locale) {
  return String(asLocaleMap(value)[locale] ?? "").trim();
}

/**
 * #1177 skive 4: et felt i Rediger lagt inn i det lagrede kartet. Skjemaet viser ett språk (`locale`).
 *
 * - Urørt (`value` er det skjemaet viste da det ble åpnet): kartet står som det er. Skjemaet viser et reservespråk når språket
 *   mangler, og den teksten skal ikke lagres som om den var skrevet på dette språket.
 * - Tømt i et valgfritt felt (`optional`; beskrivelsen, rammene for kandidaten): feltet er borte på alle språk. Teksten på de
 *   andre språkene er en oversettelse av noe som ikke står der lenger.
 * - Ellers: språket får den nye teksten (eller fjernes, når et påkrevd felt er tømt), de andre står.
 */
export function formValueIntoLocaleMap(base, locale, value, openedValue, { optional = false } = {}) {
  const map = asLocaleMap(base);
  if (value === openedValue) return map;
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    if (optional) return {};
    delete map[locale];
    return map;
  }
  map[locale] = text;
  return map;
}

/**
 * #1177 skive 4 (#902-klassen): et spørsmål fra Rediger lagt inn i det lokaliserte spørsmålet, språk for språk. Før ble hele
 * spørsmålet byttet ut med tekstene i redigeringsspråket ved et fanebytte, så de andre språkene forsvant; det var skjult fordi
 * hver lagring oversatte alt på nytt.
 *
 * Urørt (likt det skjemaet viste) gir det lagrede spørsmålet uendret. Ellers flettes stammen, alternativene (etter plass),
 * forklaringen og fasiten inn på `locale`. Fasiten følger plassene i skjemaet, så den er ett av alternativene på alle språk
 * (`localizedTextIdentity`); typen kommer fra skjemaet.
 */
export function mcqQuestionFromForm(base, locale, formQuestion, openedQuestion) {
  if (base && openedQuestion && JSON.stringify(formQuestion) === JSON.stringify(openedQuestion)) return base;
  const into = (stored, value) => {
    const map = asLocaleMap(stored);
    const text = String(value ?? "").trim();
    if (text) map[locale] = text;
    else delete map[locale];
    return map;
  };
  const formOptions = formQuestion?.options ?? [];
  const options = formOptions.map((text, index) => into(base?.options?.[index], text));
  const type = formQuestion?.questionType;
  const answerAt = (index) => (index >= 0 && index < options.length ? { ...options[index] } : into(base?.correctAnswer, formQuestion?.correctAnswer));
  const rationale = into(base?.rationale, formQuestion?.rationale);
  const question = {
    ...(type ? { questionType: type } : {}),
    stem: into(base?.stem, formQuestion?.stem),
    options,
    correctAnswer: answerAt(type === "order" || type === "fill" ? 0 : formOptions.indexOf(formQuestion?.correctAnswer)),
    ...(Object.keys(rationale).length > 0 ? { rationale } : {}),
  };
  if (type === "multiple") {
    question.correctAnswers = [...new Set((formQuestion.correctAnswers ?? []).map((answer) => formOptions.indexOf(answer)))]
      .filter((index) => index >= 0)
      .sort((a, b) => a - b)
      .map((index) => ({ ...options[index] }));
  }
  return question;
}

/** Spørsmålet på ett språk, i formen oversetteren tar imot (tekster, ikke kart). Typen og fasiten bæres over. */
export function projectMcqQuestion(question, locale) {
  const rationale = localeTextOf(question?.rationale, locale);
  return carryMcqAnswerKey({
    stem: localeTextOf(question?.stem, locale),
    options: (question?.options ?? []).map((option) => localeTextOf(option, locale)),
    correctAnswer: localeTextOf(question?.correctAnswer, locale),
    ...(rationale ? { rationale } : {}),
  }, question);
}

/** Samme spørsmål: type, stamme, alternativer, fasitens plasser og forklaring, på hvert språk. */
export function sameMcqQuestion(a, b, locales) {
  const shape = (question) => JSON.stringify({
    type: question?.questionType && question.questionType !== "single" ? question.questionType : "single",
    stem: locales.map((locale) => localeTextOf(question?.stem, locale)),
    options: (question?.options ?? []).map((option) => locales.map((locale) => localeTextOf(option, locale))),
    positions: mcqCorrectPositions(question),
    rationale: locales.map((locale) => localeTextOf(question?.rationale, locale)),
  });
  return shape(a) === shape(b);
}

/**
 * #1177 skive 4: hvilke spørsmål lagringen skal oversette. Et spørsmål er uendret når det står likt blant de lagrede (på
 * innhold, ikke på plass, så en ny rekkefølge er ingen endring). Et endret spørsmål oversettes fra språket forfatteren står i,
 * eller fra det første språket det har tekst på.
 *
 * @returns {Array<{ index: number, sourceLocale: string }>}
 */
export function changedMcqQuestions(current, saved, { editLocale, locales }) {
  const savedList = saved ?? [];
  return (current ?? []).flatMap((question, index) => {
    if (savedList.some((savedQuestion) => sameMcqQuestion(question, savedQuestion, locales))) return [];
    // Gjennomgangen av skive 4 (NO-GO): kilden er et språk der spørsmålet faktisk er ENDRET, ikke bare et språk med tekst.
    // Ellers ble den gamle nynorskteksten oversatt over en endring i bokmål når forfatteren lagret fra nynorsk.
    // Det lagrede motstykket er det som er likt på flest språk (likt antall: samme plass); et nytt spørsmål har ikke noe.
    const counterpart = savedCounterpart(question, savedList, index, locales);
    const withText = locales.filter((locale) => localeTextOf(question?.stem, locale));
    const changed = counterpart
      ? locales.filter((locale) => mcqLocaleShape(question, locale) !== mcqLocaleShape(counterpart, locale))
      : withText;
    const changedWithText = changed.filter((locale) => withText.includes(locale));
    const sourceLocale = changedWithText.includes(editLocale)
      ? editLocale
      : (changedWithText[0] ?? (withText.includes(editLocale) ? editLocale : (withText[0] ?? editLocale)));
    // Har forfatteren selv endret flere språk, står de (som `changedFieldTranslations`); bare de andre oversettes.
    const keepLocales = counterpart ? changedWithText.filter((locale) => locale !== sourceLocale) : [];
    return [{ index, sourceLocale, keepLocales }];
  });
}

/** Spørsmålet på ett språk som én streng: stamme, alternativer og forklaring. */
function mcqLocaleShape(question, locale) {
  return JSON.stringify([
    localeTextOf(question?.stem, locale),
    (question?.options ?? []).map((option) => localeTextOf(option, locale)),
    localeTextOf(question?.rationale, locale),
  ]);
}

function savedCounterpart(question, savedList, index, locales) {
  let best = null;
  let bestScore = 0;
  savedList.forEach((candidate, candidateIndex) => {
    // Likt på flest språk; plassen avgjør mellom like gode.
    const matches = locales.filter((locale) => mcqLocaleShape(question, locale) === mcqLocaleShape(candidate, locale)).length;
    const score = matches + (candidateIndex === index ? 0.5 : 0);
    if (score > bestScore) { best = candidate; bestScore = score; }
  });
  return best;
}

/**
 * #1177 skive 4: et oversatt spørsmål med forfatterens egen tekst på språkene hen selv endret (`keepLocales`). Bare tekstene byttes;
 * typen og fasitens plasser følger det oversatte, som har dem fra kilden.
 */
export function keepAuthoredLocales(translated, current, keepLocales) {
  if (!keepLocales?.length) return translated;
  const put = (target, source) => {
    const out = target && typeof target === "object" && !Array.isArray(target) ? { ...target } : {};
    for (const locale of keepLocales) {
      const text = localeTextOf(source, locale);
      if (text) out[locale] = text;
    }
    return out;
  };
  const merged = { ...translated, stem: put(translated?.stem, current?.stem) };
  merged.options = (translated?.options ?? []).map((option, i) => put(option, current?.options?.[i]));
  if (translated?.rationale || current?.rationale) merged.rationale = put(translated?.rationale, current?.rationale);
  if (translated?.correctAnswer) merged.correctAnswer = put(translated.correctAnswer, current?.correctAnswer);
  if (Array.isArray(translated?.correctAnswers)) {
    merged.correctAnswers = translated.correctAnswers.map((answer, i) => put(answer, current?.correctAnswers?.[i]));
  }
  return merged;
}

export function strictLocaleValue(value, locale) {
  if (!value) return "";
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      const maybe = JSON.parse(parsed);
      parsed = maybe && typeof maybe === "object" && !Array.isArray(maybe) ? maybe : null;
    } catch {
      // A plain string is written in one language. It belongs to no locale in particular, so
      // the caller decides what the source locale is — it is not "present" under any of them.
      parsed = null;
    }
    if (parsed === null) return "";
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) return "";
  const candidate = parsed[locale];
  return typeof candidate === "string" ? candidate : "";
}
