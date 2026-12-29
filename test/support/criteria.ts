/** #1217: en modul kan ikke publiseres med vurderingskriterier på ett språk. Testdata med samme tekst på alle tre. */
export const criterionInAllLanguages = (text = "0-4") => ({ nb: text, nn: text, "en-GB": text });
