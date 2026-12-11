import { resolveInitialLocale } from "/static/i18n-locale.js";
import { intlLocale } from "/static/format-display.js";
import { localizeCertLevel as sharedLocalizeCertLevel } from "/static/cert-level.js";
import { showToast } from "/static/toast.js";
import { describeApiError } from "/static/api-error.js";
import { lagLokalisertRessurs } from "/static/localized-resource.js";
import { localeLabels, supportedLocales, translations } from "/static/i18n/certificate-translations.js";
import { apiFetch, buildConsoleHeaders, getConsoleConfig } from "/static/api-client.js";

const appVersionLabel = document.getElementById("appVersion");
const localeSelect = document.getElementById("localeSelect");
const printBtn = document.getElementById("printBtn");
const certState = document.getElementById("certState");
const certificateEl = document.getElementById("certificate");

let currentLocale = resolveInitialLocale(supportedLocales);
// Identity used for mock-mode headers; in entra mode the Bearer token (added by apiFetch)
// authenticates and these x-user-* values are ignored.
let identity = {
  userId: "participant-1",
  email: "participant@company.com",
  name: "Platform Participant",
  department: "Consulting",
  roles: ["PARTICIPANT"],
};


function t(key) {
  return translations[currentLocale]?.[key] ?? translations["en-GB"][key] ?? key;
}

function headers() {
  return buildConsoleHeaders({
    userId: identity.userId,
    email: identity.email,
    name: identity.name,
    department: identity.department,
    roles: Array.isArray(identity.roles) ? identity.roles.join(",") : (identity.roles ?? ""),
    locale: currentLocale,
  });
}

function applyTranslations() {
  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(key);
  }
  document.documentElement.lang = currentLocale;
}

function formatDate(value) {
  if (!value) return "-";
  try {
    return new Intl.DateTimeFormat(intlLocale(currentLocale), { dateStyle: "long" }).format(new Date(value));
  } catch {
    return String(value);
  }
}

// #1045: logikken som sto her var riktig — oppslag med reserve — og er nå den delte
// `localizeCertLevel` i /static/cert-level.js, så kursbevis, profil og konsoll sier samme ord.
const localizeCertLevel = (level) => sharedLocalizeCertLevel(level, t, { empty: "-" });

function showState(messageKey) {
  certificateEl.hidden = true;
  certState.hidden = false;
  certState.textContent = t(messageKey);
}

function renderCertificate(data) {
  document.getElementById("certName").textContent = data.participantName ?? "-";
  document.getElementById("certCourse").textContent = data.courseTitle ?? data.courseId ?? "-";
  // #1145: et kurs tatt utenfor plattformen har ingen kjent dato. Da står «Status: Tatt utenfor plattformen», ikke
  // «Fullført: Tatt utenfor plattformen».
  const outside = data.source === "external";
  const completedLabel = document.getElementById("certCompletedAtLabel");
  completedLabel.textContent = t(outside ? "certificate.status" : "certificate.completedAt");
  completedLabel.setAttribute("data-i18n", outside ? "certificate.status" : "certificate.completedAt");
  document.getElementById("certCompletedAt").textContent = outside ? t("certificate.takenOutside") : formatDate(data.completedAt);
  // ⚠️ #1046: linja sto med «Certification level: -» når nivået manglet, mens modultallet rett
  // under skjules helt i samme tilfelle. To ulike svar på samme spørsmål, i samme fil — og på et
  // dokument som skrives ut og arkiveres.
  const nivå = data.certificationLevel ? localizeCertLevel(data.certificationLevel) : "";
  document.getElementById("certLevel").textContent = nivå;
  document.getElementById("certLevelWrap").hidden = !nivå;
  // #934: et kursbevis gjelder sin hovedversjon. Vises fra versjon 2 (se certificate.html).
  const versjon = Number.isInteger(data.versionMajor) && data.versionMajor > 1 ? String(data.versionMajor) : "";
  document.getElementById("certVersion").textContent = versjon;
  document.getElementById("certVersionWrap").hidden = !versjon;
  const modulesWrap = document.getElementById("certModulesWrap");
  if (typeof data.moduleCount === "number" && data.moduleCount > 0) {
    document.getElementById("certModules").textContent = String(data.moduleCount);
    modulesWrap.hidden = false;
  } else {
    modulesWrap.hidden = true;
  }
  document.getElementById("certId").textContent = data.certificateId ?? "-";

  // #580: render the platform-wide diploma background behind the text when one is configured.
  if (data.certificateBackgroundUrl) {
    certificateEl.style.backgroundImage = `url("${data.certificateBackgroundUrl}")`;
    certificateEl.classList.add("has-background");
  } else {
    certificateEl.style.backgroundImage = "";
    certificateEl.classList.remove("has-background");
  }

  certState.hidden = true;
  certificateEl.hidden = false;
}

function populateLocaleSelect() {
  localeSelect.innerHTML = "";
  for (const locale of supportedLocales) {
    const option = document.createElement("option");
    option.value = locale;
    option.textContent = localeLabels[locale] ?? locale;
    option.selected = locale === currentLocale;
    localeSelect.appendChild(option);
  }
}

async function loadVersion() {
  try {
    const body = await apiFetch("/version", { headers: {} });
    appVersionLabel.textContent = `v${body.version ?? "unknown"}`;
  } catch {
    appVersionLabel.textContent = "unknown";
  }
}

async function loadIdentityDefaults() {
  try {
    const config = await getConsoleConfig();
    const def = config?.identityDefaults?.participant;
    if (def) identity = { ...identity, ...def };
  } catch {
    /* fall back to built-in defaults */
  }
}

// #1046: kursbeviset viser `courseTitle` fra serveren, som lokaliseres ved HENTING (#1027).
//
// ⚠️ Denne flaten var IKKE med i sveipet for #1042 — den sto ikke i QA-funnet, og ingen hadde rørt
// fila siden juni. Inventaret i #1046 fant den: det dypeste laget manglet alt, akkurat som
// produkteierens diagnose forutså. Kursnavnet på et utskrevet bevis sto på feil språk.
const bevis = lagLokalisertRessurs({
  hentSpråk: () => currentLocale,
  hent: () => {
    const id = new URLSearchParams(window.location.search).get("id");
    return apiFetch(`/api/courses/completions/${encodeURIComponent(id)}`, headers);
  },
  tegn: (data) => renderCertificate(data),
  påFeil: (error) => {
    // ⚠️ #1046: alle feil ble vist som «beviset finnes ikke». En 403 og en nettverksfeil er ikke
    // det samme som at beviset er borte — tilstanden beholdes, men årsaken sies nå.
    showState("certificate.notFound");
    showToast(describeApiError(error, t).headline, "error");
  },
});

async function loadCertificate() {
  const id = new URLSearchParams(window.location.search).get("id");
  if (!id) {
    showState("certificate.missingId");
    return;
  }
  await bevis.last();
}

printBtn.addEventListener("click", () => window.print());
localeSelect.addEventListener("change", () => {
  currentLocale = supportedLocales.includes(localeSelect.value) ? localeSelect.value : "en-GB";
  localStorage.setItem("participant.locale", currentLocale);
  applyTranslations();
  // ⚠️ `applyTranslations` oversetter bare etikettene. Kursnavnet kommer fra serveren og må hentes.
  bevis.oppdaterVedSpråkbytte();
});

// #1162: kursbeviset åpnes i samme fane, og lenken tilbake fører dit deltakeren kom fra. Lenken i profilen bærer `fra=profil`;
// alle andre (kursraden, det eldre beviset i kurset, en lenke uten opphav) fører til «Mine kurs». Teksten følger språkbyttet,
// fordi den går gjennom data-i18n som resten av siden.
const backLink = document.getElementById("certBackLink");
if (backLink && new URLSearchParams(window.location.search).get("fra") === "profil") {
  // QA 2.173.0: til fanen «Beståtte kurs», som nettleserens tilbake gjør. Uten fanen i adressen åpnet profilen på «Statistikk».
  backLink.href = "/profile#courses";
  backLink.setAttribute("data-i18n", "certificate.backToProfile");
}

populateLocaleSelect();
applyTranslations();
loadVersion();
loadIdentityDefaults().then(loadCertificate);
