// Kursvelgerne på Resultater og Status (2.202.0): som standard bare AKTIVE kurs — publisert og ikke arkivert. Lista var full av
// gamle, arkiverte og upubliserte kurs. Avkrysningen «Vis også upubliserte og arkiverte kurs» gir alle, med merkene som før.
//
// Et kurs som alt er valgt, står i lista selv om det ellers ville vært skjult: ellers ville velgeren hoppet til et annet kurs
// (eller «Alle kurs»), og rapporten under endret seg uten at noen ba om det.

/** Aktivt = publisert og ikke arkivert. Et kurs uten feltene (eldre svar) regnes som aktivt. */
export function isActiveCourse(course) {
  return course.published !== false && course.archived !== true;
}

/**
 * Kursene velgeren skal tilby. `showAll` er avkrysningen; `selectedId` er kurset som står valgt nå.
 * Rekkefølgen er serverens.
 */
export function coursesToOffer(courses, { showAll = false, selectedId = "" } = {}) {
  const list = Array.isArray(courses) ? courses : [];
  if (showAll) return list;
  return list.filter((course) => isActiveCourse(course) || (selectedId !== "" && course.id === selectedId));
}
