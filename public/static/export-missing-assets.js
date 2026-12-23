/**
 * export-missing-assets.js — bildene en eksportpakke sier manglet i bildelageret (2.225.0).
 *
 * Tjeneren lager pakka uten det som mangler, og fører det i `missingAssets` på hver seksjon (`loadSectionAssetsForExport`).
 * Alle flatene som lager eller tar imot en pakke, leser den samme vei, så meldingen forfatteren får, lages ett sted:
 * kurseksporten, seksjonseksporten og «Dupliser» for en seksjon (`kind: "export"`), og kursimporten, seksjonsimporten og
 * «Erstatt fra fil» (`kind: "import"`: den som importerer, har ikke nødvendigvis sett advarselen ved eksporten).
 */

const SHOWN_NAMES = 5;

/** Filnavnene, ett per bilde, i pakkas rekkefølge. Tom liste når ingenting manglet. */
export function missingAssetNames(envelope) {
  const sections = [];
  // En hel pakke, et kurselement løftet ut av en kursfil (`{ type, section }`), eller en bar seksjon (#937: importen tar alle tre).
  if (envelope?.section) sections.push(envelope.section);
  else if (Array.isArray(envelope?.missingAssets)) sections.push(envelope);
  for (const item of envelope?.course?.course?.items ?? []) {
    if (item?.section) sections.push(item.section);
  }
  return sections
    .flatMap((section) => (Array.isArray(section.missingAssets) ? section.missingAssets : []))
    .map((asset) => String(asset?.filename || asset?.sourceId || "?"));
}

/**
 * Setningen til forfatteren, eller `null` når ingenting manglet. Flere enn fem navn: de fem første og «…».
 * @param {"export" | "import"} [kind] «er utelatt» (fila ble laget nå) eller «fila mangler» (fila ble laget før).
 */
export function missingAssetsNotice(envelope, tf, kind = "export") {
  const names = missingAssetNames(envelope);
  if (names.length === 0) return null;
  const shown = names.slice(0, SHOWN_NAMES).join(", ") + (names.length > SHOWN_NAMES ? " …" : "");
  const key = `adminContent.${kind === "import" ? "import" : "export"}.missingImages${names.length === 1 ? "One" : "Many"}`;
  return tf(key, { count: names.length, names: shown });
}
