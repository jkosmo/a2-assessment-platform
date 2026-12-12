// Lenkene i e-post (compliance 2026-11-06). Adressen kommer fra innstillingen PUBLIC_APP_BASE_URL, som må stå på både
// appen og workeren, for begge sender e-post. Uten innstilling, eller med en ugyldig verdi: ingen lenke, og e-posten går
// uten. Det gjør innstillingen til bryteren som slår lenkene på, og lar #1143 bytte adresse uten kodeendring.
//
// Lenken inneholder bare en id, aldri innlogging. En videresendt lenke gir ikke tilgang til noe.
import { env, parsePublicAppOrigin } from "../../config/env.js";
import { getEmailLinkLabel, type EmailLinkKind } from "../../i18n/notificationMessages.js";
import type { SupportedLocale } from "../../i18n/locale.js";
import type { EmailLink } from "./illustratedEmail.js";

// #1142: `{ page: "myCourses" }` er «Mine kurs» uten id: den samlede e-posten om nye kurs kan nevne flere kurs.
// #1140 etappe 3c: `{ adminCourseId }` er kurset i innholdsadministrasjonen (kursbyggeren), for e-posten til kursets eiere.
export type EmailLinkTarget =
  | { courseId: string }
  | { moduleId: string }
  | { courseId: string; threadId: string }
  | { page: "myCourses" }
  | { adminCourseId: string };

function targetPath(target: EmailLinkTarget): string {
  if ("adminCourseId" in target) return `/admin-content/courses/${encodeURIComponent(target.adminCourseId)}`;
  if ("page" in target) return "/participant";
  if ("moduleId" in target) return `/participant?moduleId=${encodeURIComponent(target.moduleId)}`;
  if ("threadId" in target) return `/participant?courseId=${encodeURIComponent(target.courseId)}&threadId=${encodeURIComponent(target.threadId)}`;
  return `/participant?courseId=${encodeURIComponent(target.courseId)}`;
}

/** Lenken til malen, eller null når lenker ikke er slått på eller id-en mangler (en rad i køen fra før lenkene). */
export function buildEmailLink(locale: SupportedLocale, kind: EmailLinkKind, target: EmailLinkTarget | null): EmailLink | null {
  const origin = parsePublicAppOrigin(env.PUBLIC_APP_BASE_URL);
  if (!origin || !target) return null;
  return { url: `${origin}${targetPath(target)}`, label: getEmailLinkLabel(locale, kind) };
}
