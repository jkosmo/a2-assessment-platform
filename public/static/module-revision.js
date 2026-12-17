// #1177 skive 3 (prinsipp 6): det fanen eller lista så da den ble åpnet, sendt med lagringen og «Døp om». Er modulen lagret et annet
// sted siden, svarer tjeneren 409 `module_changed` og skriver ingenting. Uten nummeret (en fane fra før utrullingen) lagres det
// som før.

/** Redigererens bundel: nyeste versjonsnummer og arbeidstittelen slik den er lagret. Tom uten bundel (en modul som ikke finnes ennå). */
export function moduleRevisionFromBundle(bundle) {
  if (!bundle?.module) return {};
  const newest = (bundle.versions?.moduleVersions ?? []).reduce((max, version) => Math.max(max, Number(version?.versionNo) || 0), 0);
  return {
    expectedVersionNo: newest,
    ...(typeof bundle.module.storedTitle === "string" ? { expectedTitle: bundle.module.storedTitle } : {}),
  };
}

/** En rad i modullista: `latestVersionNo` og `storedTitle`. */
export function moduleRevisionFromRow(row) {
  if (!row) return {};
  return {
    expectedVersionNo: Number(row.latestVersionNo) || 0,
    ...(typeof row.storedTitle === "string" ? { expectedTitle: row.storedTitle } : {}),
  };
}
