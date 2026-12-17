// #1170: opphavet («returnTo») og «ligger kurset eller lista rett under i historikken?» for produsentens sider.
//
// Mønsteret er deltakerens (#1158, participant.js `participantItemOverCourse`): appens tilbake og nettleserens tilbake fører til
// samme sted. Ligger det vi skal tilbake til rett under i historikken, går appens tilbake ett steg (`history.back()`), så
// nettleserens fram-knapp åpner elementet igjen. Ellers går den dit med en ny oppføring, som før.
//
// Bare rene funksjoner og tynne omslag rundt `window`; de rene er enhetstestet (test/unit/return-to-1170.test.js).

/**
 * #1052: hvor «Tilbake» skal føre, når det finnes to veier inn. (Flyttet hit fra admin-content-sections-state.js i #1170, så
 * seksjonen og modulen bruker samme kontroll; modulens svakere `opphavFraUrl` er borte.)
 *
 * ⚠️ EN ÅPEN OMDIRIGERING ER DET LETTESTE Å GJØRE FEIL HER. `returnTo` kommer fra URL-en, altså fra
 * hvem som helst som kan få en forfatter til å klikke på en lenke. Uten denne kontrollen ville
 * `?returnTo=https://ondsinnet.example/logg-inn` gjort vår egen «Tilbake»-knapp til et
 * phishing-hopp — fra en side forfatteren stoler på.
 *
 * Derfor en HVITELISTE, ikke en svarteliste: bare en relativ sti under `/admin-content/` slipper
 * gjennom. Alt annet — absolutte URL-er, andre verter, punktumsegmenter, `javascript:` — faller
 * bort og lar kalleren bruke sitt vanlige mål.
 *
 * `//vert` er verdt å nevne særskilt: den ser relativ ut fordi den starter med `/`, men nettleseren
 * leser den som protokollrelativ og går til en annen vert. En sjekk på «starter med /» alene er
 * derfor ikke nok.
 */
export function safeReturnTo(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  if (!value.startsWith("/admin-content/")) return null;

  // ⚠️ PREFIKSET ALENE ER IKKE NOK, OG MUTASJONSTESTING MÅTTE FORTELLE MEG DET.
  //
  // Første utgave hadde en sjekk mot protokollrelative stier, med en selvsikker kommentar om at
  // den var nødvendig. Den var DØD KODE: alt slikt er allerede avvist av prefikset over. Da jeg
  // fjernet den, ble ingen test rød.
  //
  // Den ekte veien ut sto derimot åpen: `/admin-content/../../evil` består prefikssjekken, og
  // nettleseren løser den til `/evil`. Vi løser derfor stien og krever at den FORTSATT ligger
  // under /admin-content/ etterpå — forskjellen mellom å sjekke hva strengen SER UT SOM, og hva
  // nettleseren faktisk GJØR med den.
  let løst;
  try {
    løst = new URL(value, "https://intern.invalid");
  } catch {
    return null;
  }
  if (løst.origin !== "https://intern.invalid") return null;
  if (!løst.pathname.startsWith("/admin-content/")) return null;
  // Kodede segmenter løses ikke av `URL()`, så de avvises for seg.
  if (/%2e|%2f/i.test(value)) return null;
  return value;
}

/** `returnTo` fra en søkestreng («?id=…&returnTo=…»), kontrollert. */
export function returnToFromSearch(search) {
  return safeReturnTo(new URLSearchParams(search ?? "").get("returnTo"));
}

/** Nøkkelen i `history.state` som sier at oppføringen ligger rett over kurset den kom fra (verdien er `returnTo`). */
export const OVER_COURSE_KEY = "a2OverCourse";
/** Nøkkelen i `history.state` som sier at oppføringen ligger rett over lista på samme side (seksjoner, klasser). */
export const OVER_LIST_KEY = "a2OverList";

/**
 * Ligger kurset rett under denne sida i historikken? Bare når fanen HAR historikk (`historyLength > 1`; en ny fane fra Ctrl-klikk
 * har det ikke) og forrige side var kurset `returnTo` peker på: samme vert, og samme sti (søket teller ikke).
 *
 * @param {{ returnTo: string|null, referrer: string, origin: string, historyLength: number }} input
 */
export function courseIsDirectlyBelow({ returnTo, referrer, origin, historyLength }) {
  return pageIsDirectlyBelow({ path: returnTo, referrer, origin, historyLength });
}

/**
 * Den generelle regelen: ligger sida `path` rett under (fanen har historikk, og forrige side var `path` på samme vert; søket
 * teller ikke)? Kurset under et element, eller lista under kurset og modulen.
 *
 * @param {{ path: string|null, referrer: string, origin: string, historyLength: number }} input
 */
export function pageIsDirectlyBelow({ path, referrer, origin, historyLength }) {
  if (!path || !referrer || !(historyLength > 1)) return false;
  let from;
  let target;
  try {
    from = new URL(referrer);
    target = new URL(path, origin);
  } catch {
    return false;
  }
  return from.origin === origin && target.origin === origin && from.pathname === target.pathname;
}

/**
 * #1170 (fullført): kurset og modulen er egne sider over sin liste (kurslista, modullista). Ligger lista rett under, merkes
 * oppføringen (`OVER_LIST_KEY`), og hodets tilbake-lenke går ett steg tilbake i stedet for å legge en ny oppføring til. Merket
 * står i `history.state` og overlever en oppfriskning; er det der fra før, står det.
 */
export function markIfOverListPage(listPath, win = window) {
  try {
    if (win.history.state?.[OVER_LIST_KEY] === true) return true;
    if (!mayCreateMarker(navigationType(win))) return false;
    const below = pageIsDirectlyBelow({
      path: listPath,
      referrer: win.document.referrer,
      origin: win.location.origin,
      historyLength: win.history.length,
    });
    if (!below) return false;
    win.history.replaceState({ ...(win.history.state ?? {}), [OVER_LIST_KEY]: true }, "", win.location.href);
    return true;
  } catch {
    return false; // historikk er en bekvemmelighet, ikke en forutsetning
  }
}

/**
 * QA-porten 2.201.0: hvordan sida ble lastet (`navigate`, `reload`, `back_forward`, …), eller null. Bare en ny navigering kan gi
 * et NYTT merke: ved en oppfriskning eller en tur fram og tilbake (Firefox laster sider med `beforeunload` på nytt i stedet for å
 * bruke hurtigbufferen) er `document.referrer` gammel og `history.length` hele fanens, og et merke satt da kunne latt «Tilbake»
 * gå ett steg tilbake fra fanens første oppføring (en knapp som ikke gjør noe). Et merke som alt står i `history.state`, gjelder.
 */
export function navigationType(win = window) {
  try {
    return win.performance?.getEntriesByType?.("navigation")?.[0]?.type ?? null;
  } catch {
    return null;
  }
}

/** Kan denne lastingen gi et nytt merke? Bare en ny navigering. */
export function mayCreateMarker(type) {
  return type === "navigate";
}

/**
 * Merk oppføringen sida står på når den er åpnet rett fra kurset. Merket står i `history.state`, så det overlever en
 * oppfriskning og en tur fram og tilbake. Er oppføringen merket fra før, står merket.
 */
export function markIfOverCourse(returnTo, win = window) {
  if (!returnTo) return false;
  try {
    if (win.history.state?.[OVER_COURSE_KEY] === returnTo) return true;
    if (!mayCreateMarker(navigationType(win))) return false;
    const below = courseIsDirectlyBelow({
      returnTo,
      referrer: win.document.referrer,
      origin: win.location.origin,
      historyLength: win.history.length,
    });
    if (!below) return false;
    win.history.replaceState({ ...(win.history.state ?? {}), [OVER_COURSE_KEY]: returnTo }, "", win.location.href);
    return true;
  } catch {
    return false; // historikk er en bekvemmelighet, ikke en forutsetning
  }
}

/** Står denne oppføringen rett over kurset `returnTo`? */
export function isOverCourse(returnTo, win = window) {
  try { return Boolean(returnTo) && win.history.state?.[OVER_COURSE_KEY] === returnTo; } catch { return false; }
}

/** Står denne oppføringen rett over lista på samme side? */
export function isOverList(win = window) {
  try { return win.history.state?.[OVER_LIST_KEY] === true; } catch { return false; }
}

/**
 * Tilbake til kurset: ett steg tilbake når kurset ligger rett under (som nettleserens tilbake), ellers til kurset med en ny
 * oppføring (bokmerke, lenke fra et annet sted, en ny fane, en ny oppføring inne i seksjonssida).
 */
export function goBackToCourse(returnTo, win = window) {
  if (isOverCourse(returnTo, win)) {
    win.history.back();
    return;
  }
  win.location.href = returnTo;
}
