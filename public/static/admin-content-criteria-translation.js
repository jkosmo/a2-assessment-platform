/**
 * #1217: vurderingskriteriene på alle språkene, ved lagring og fra «Fyll inn det som mangler».
 *
 * Et kriterium er lagret som ren tekst, som en tekst per språk eller som et objekt (doc/FEATURE_SURFACE_MAP.md §48). Tekstene leses ut av
 * formen, oversettes og legges tilbake i samme form. Poeng, vekt og synlighet sendes aldri til oversetteren.
 */
import { apiFetch } from "/static/api-client.js";
import { supportedLocales } from "/static/i18n/admin-content-translations.js";
import { isCandidateVisible } from "/static/admin-content-preview.js";
import { asLocaleMap, changedFieldTranslations, translationPairs } from "/static/admin-content-localized-copy.js";

function isTextForm(raw) {
  if (typeof raw === "string") return true;
  const keys = raw && typeof raw === "object" ? Object.keys(raw) : [];
  return keys.length > 0 && keys.every((key) => supportedLocales.includes(key));
}

/** Tekstene i et kriterium som språkkart. Bare felt som finnes i formen. */
function textsOf(raw) {
  if (isTextForm(raw)) return { description: asLocaleMap(raw) };
  return { label: asLocaleMap(raw?.label), description: asLocaleMap(raw?.description) };
}

function withTexts(raw, texts) {
  if (isTextForm(raw)) return texts.description;
  const next = { ...raw };
  for (const [field, map] of Object.entries(texts)) if (Object.keys(map).length > 0) next[field] = map;
  return next;
}

/**
 * Ett kall per par av kilde og mål, samtidig. `pairs`: [{ sourceLocale, target, fields: ["<id-plass>:<felt>"] }]. Et felt oversetteren ikke
 * ga tilbake (feilet, eller forkastet fordi skalaen ble endret), står ikke i svaret.
 */
async function requestTranslations(pairs, ids, texts, getHeaders) {
  const translated = [];
  await Promise.all(pairs.map(async ({ sourceLocale, target, fields }) => {
    const byIndex = new Map();
    for (const key of fields) {
      const [index, field] = key.split(":");
      if (!byIndex.has(index)) byIndex.set(index, { id: ids[Number(index)] });
      byIndex.get(index)[field] = texts[Number(index)][field][sourceLocale];
    }
    try {
      const result = await apiFetch("/api/admin/content/generate/rubric/localize", getHeaders, {
        method: "POST",
        body: JSON.stringify({ criteria: [...byIndex.values()], sourceLocale, targetLocale: target }),
      });
      const answers = new Map((result?.criteria ?? []).map((c) => [c.id, c]));
      for (const key of fields) {
        const [index, field] = key.split(":");
        const text = answers.get(ids[Number(index)])?.[field];
        if (typeof text === "string" && text.trim()) translated.push({ key, target, text: text.trim() });
      }
    } catch {
      // Språket mangler i svaret, og den som kaller, sier fra.
    }
  }));
  return translated;
}

/**
 * Ved lagring: bare tekstene som er endret siden sist lagret, fra språket som ble endret, til språkene som ikke ble det (som oppgaveteksten,
 * #1177). Et språk som ikke ble oversatt, står TOMT: den gamle teksten er en oversettelse av noe som ikke står der lenger.
 *
 * @returns {Promise<{ criteria: object, failedLocales: string[] }>}
 */
export async function translateChangedCriteria(criteria, savedCriteria, { editLocale, getHeaders }) {
  const ids = Object.keys(criteria ?? {});
  const texts = ids.map((id) => textsOf(criteria[id]));
  const fields = {};
  ids.forEach((id, index) => {
    const saved = savedCriteria?.[id];
    const savedTexts = saved === undefined ? {} : textsOf(saved);
    for (const [field, current] of Object.entries(texts[index])) fields[`${index}:${field}`] = { current, saved: savedTexts[field] ?? {} };
  });
  const pairs = translationPairs(changedFieldTranslations(fields, { editLocale, locales: supportedLocales }));
  if (pairs.length === 0) return { criteria, failedLocales: [] };

  const translated = await requestTranslations(pairs, ids, texts, getHeaders);
  const found = new Map(translated.map(({ key, target, text }) => [`${key}>${target}`, text]));
  const failed = new Set();
  const touched = new Set();
  for (const { target, fields: keys } of pairs) {
    for (const key of keys) {
      const [index, field] = key.split(":");
      touched.add(Number(index));
      const text = found.get(`${key}>${target}`);
      if (text) texts[Number(index)][field][target] = text;
      else {
        delete texts[Number(index)][field][target];
        failed.add(target);
      }
    }
  }
  return {
    criteria: Object.fromEntries(ids.map((id, index) => [id, touched.has(index) ? withTexts(criteria[id], texts[index]) : criteria[id]])),
    failedLocales: [...failed],
  };
}

/**
 * «Fyll inn det som mangler»: bare hullene. Et språk som har tekst, beholder den. Skjulte kriterier fylles også, fordi KI-vurdereren leser
 * dem på deltakerens språk, men et hull i et skjult kriterium stopper ikke publiseringen og regnes ikke som feilet.
 *
 * @param {string[]} sourceOrder språkene det helst oversettes fra
 */
export async function fillCriteriaGaps(criteria, { sourceOrder, getHeaders }) {
  const ids = Object.keys(criteria ?? {});
  const texts = ids.map((id) => textsOf(criteria[id]));
  const plan = {};
  texts.forEach((fields, index) => {
    for (const [field, map] of Object.entries(fields)) {
      const sourceLocale = [...sourceOrder, ...supportedLocales].find((locale) => map[locale]);
      const targetLocales = supportedLocales.filter((locale) => !map[locale]);
      if (sourceLocale && targetLocales.length > 0) plan[`${index}:${field}`] = { sourceLocale, targetLocales };
    }
  });
  const pairs = translationPairs(plan);
  for (const { key, target, text } of await requestTranslations(pairs, ids, texts, getHeaders)) {
    const [index, field] = key.split(":");
    texts[Number(index)][field][target] = text;
  }
  const failed = new Set();
  texts.forEach((fields, index) => {
    if (!isCandidateVisible(criteria[ids[index]])) return;
    for (const map of Object.values(fields)) {
      if (Object.keys(map).length === 0) continue;
      for (const locale of supportedLocales) if (!map[locale]) failed.add(locale);
    }
  });
  return {
    criteria: Object.fromEntries(ids.map((id, index) => [id, withTexts(criteria[id], texts[index])])),
    failedLocales: [...failed],
  };
}
