import type { LocalizedTheme } from "./courseThemeService.js";
import type { ContentLifecycle } from "../content/lifecycle.js";
import type { ArchivedRetention } from "../content/archivedRetention.js";
import type { MajorUndoOffer } from "./courseVersioning.js";

export type CourseStatus = "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED";

export interface CourseListItem {
  id: string;
  title: string;
  description: string | null;
  /** #1093: satt plassering i «Mine kurs», eller null (alfabetisk). */
  sortOrder: number | null;
  /** 2.121.0: kursets navn i delingslenka (/kurs/<slug>). Settes ved første publisering. */
  slug: string | null;
  /** 2.102.0: lokalisert og alfabetisk. Bare lista over kurs («Mine kurs») fyller den. */
  themes?: LocalizedTheme[];
  moduleCount: number;
  progress: {
    completed: number;
    total: number;
    courseStatus: CourseStatus;
    // #714: per-type oppdeling så deltaker-UI kan vise «Moduler x/y · Seksjoner x/y» i stedet for
    // den misvisende «x/total moduler» (total = moduler + seksjoner).
    moduleCompleted: number;
    moduleTotal: number;
    sectionCompleted: number;
    sectionTotal: number;
  };
}

export interface CourseModuleEntry {
  moduleId: string;
  sortOrder: number;
  title: string;
  // #997: REVISED_RETAKE_REQUIRED = deltakeren besto en tidligere versjon, og modulen er revidert.
  moduleStatus: "NOT_STARTED" | "PASSED" | "IN_PROGRESS" | "REVISED_RETAKE_REQUIRED";
}

// A single step in the participant course sequence — either a module or a
// learning section (#491/P1), in sortOrder.
// courseItemId + discussionsEnabled (#495/T-QA-3): lar deltaker-UI feste diskusjonstråder på
// det konkrete CourseItem og skjule panelet når diskusjon er avskrudd for elementet.
// ⚠️ #996: `available` og `required` er TO spørsmål, og en modul kan svare ulikt på dem.
//
//   arkivert      → available: false, required: false   (tatt ut av sirkulasjon)
//   avpublisert   → available: false, required: TRUE    (midlertidig nede, teller fortsatt)
//   publisert     → available: true,  required: true
//
// Klienten utledet før «ikke påkrevd» fra `available: false` og tilbød «Avslutt kurset» i kurs
// serveren ikke ville utstedt bevis for. Feltet finnes for at den ikke skal måtte gjette.
export type CourseSequenceItem =
  // #934 skive 5a-3: `retakeRequired` finnes bare med den nye regelen, og sier til modulsiden at den skal tilby et nytt forsøk.
  | { type: "MODULE"; sortOrder: number; moduleId: string; courseItemId: string; title: string; moduleStatus: "NOT_STARTED" | "PASSED" | "IN_PROGRESS" | "REVISED_RETAKE_REQUIRED"; retakeRequired?: true; discussionsEnabled: boolean; available: boolean; required: boolean }
  // #944: `available` er PÅKREVD på begge variantene. Var det valgfritt på SECTION, ville en kaller
  // som glemte det fått `undefined` — som er falsy, men også umulig å skille fra «ikke vurdert».
  // Typen tvinger nå fram et svar, slik at neste sti ikke kan la det stå åpent i stillhet.
  // Seksjoner som i det hele tatt er med er både tilgjengelige og påkrevd ved konstruksjon (#958
  // filtrerer resten bort i døra), men feltene er PÅKREVD i typen på begge variantene — ellers ville
  // klienten fått `undefined`, som er falsy og umulig å skille fra «ikke vurdert».
  | { type: "SECTION"; sortOrder: number; sectionId: string; courseItemId: string; title: string; read: boolean; discussionsEnabled: boolean; available: boolean; required: boolean };

export interface CourseDetail extends CourseListItem {
  certificationLevel: string | null;
  publishedAt: string | null;
  discussionsEnabled: boolean;
  modules: CourseModuleEntry[];
  items: CourseSequenceItem[];
}

export interface AdminCourseListItem {
  id: string;
  // Lagringsformatet (språkkart som JSON) — forfatterkonsollet redigerer det og trenger hele kartet.
  title: string;
  // #1169 skive 4c: utkastets tittel (lagret tekst), bare når et utkast har en. «Døp om» i lista starter fra den.
  draftTitle?: string;
  // #1153: kurset dette er en kopi av (navnet på visningsspråket), og antallet kopier som ikke er arkivert.
  copiedFrom: { id: string; title: string; archived: boolean } | null;
  copyCount: number;
  // #1038: samme tittel valgt for leserens språk, av serveren. For flater som bare VISER kurset
  // (klasseskjermen) og ikke skal ha sin egen mening om hvilket språk som gjelder når ett mangler.
  displayTitle: string;
  description: string | null;
  certificationLevel: string | null;
  moduleCount: number;
  // #1094: plasseringen i «Mine kurs» (null = alfabetisk), så kurslista kan vise den.
  sortOrder: number | null;
  updatedAt: string;
  publishedAt: string | null;
  archivedAt: string | null;
  // #1046 steg B: tilstanden regnet ut av tjeneren, samme ord for modul, kurs og seksjon.
  lifecycle: ContentLifecycle;
  // #705-UX(F): antall deltakere som er midt i kurset (påbegynt, ikke fullført).
  inProgressCount: number;
  // #787 slice 5: may the viewer manage this course (admin, or an owner)? Drives whether the list shows
  // the edit/lifecycle actions — mirrors the ownership guard so we don't render buttons that 403.
  canManage: boolean;
  /** 2.102.0: lokalisert og alfabetisk, for filteret i kursoversikten. */
  themes: LocalizedTheme[];
  /** #934 skive 3: kursets versjon, vist som «v3.2» i lista. */
  versionMajor: number;
  versionMinor: number;
  /**
   * #1140 etappe 3c: hvor mange moduler i kurset som har en nyere hovedversjon enn kurset står på (merket «Ny hovedversjon»). 0 for
   * kurs forfatteren ikke forvalter og for arkiverte.
   */
  newerModuleMajors: number;
  /** #1140 etappe 5b: antall seksjoner med en nyere hovedversjon enn kurset står på. */
  newerSectionMajors: number;
  /** #1152 skive 4b: bare på arkiverte kurs. «Slettes <dato>», «beholdes» med koden, eller ukjent (content/archivedRetention.ts). */
  retention?: ArchivedRetention;
}

export interface AdminCourseDetail {
  id: string;
  title: string;
  description: string | null;
  certificationLevel: string | null;
  enrollmentPolicy: string;
  discussionsEnabled: boolean;
  /** 2.119.0: e-post til kursets eiere om nye spørsmål. */
  discussionOwnerNotifications: boolean;
  /** 2.121.0: delingslenkas navn; null til kurset er publisert første gang. */
  slug: string | null;
  /** #1093: plassering i «Mine kurs», eller null (alfabetisk). */
  sortOrder: number | null;
  /** 2.102.0: kursets tema i «Mine kurs». */
  themeIds: string[];
  updatedAt: string;
  publishedAt: string | null;
  archivedAt: string | null;
  /** #934 skive 3: kursets versjon, og hvor mange som har kursbevis for den nåværende hovedversjonen —
   *  dem en ny hovedversjon gjelder. Forfatterdialogen viser tallet og spør bare når det er over null. */
  versionMajor: number;
  versionMinor: number;
  certificateHolders: number;
  /** #934 skive 4b: hvor mange en ny hovedversjon sender e-post til (`findMajorVersionRecipients`): alle med
   *  kursbevis for kurset, aktive og ikke anonymiserte. Kan være høyere enn `certificateHolders`. */
  majorEmailRecipients: number;
  /** #1201: kan kursets nåværende hovedversjon angres nå, og til når? `null` når den ikke kan det. Kursbyggeren viser fristen og
   *  knappen «Angre hovedversjon» mens den løper. */
  majorUndo: MajorUndoOffer | null;
  /** #934 skive 4a: telleren kursskjemaet sender tilbake når det lagrer (`expectedRevision`). Har noen andre
   *  lagret kurset siden, avvises lagringen med 409 `course_changed`. */
  contentRevision: number;
  /** #1140 etappe 2: har kurset et lagret utkast? Utkastet selv hentes med `GET …/draft`. Et publisert kurs med utkast har
   *  `lifecycle: "published_with_draft"`; et avpublisert kurs kan ha en utkastrad liggende igjen (`hasDraft` sann, `draft`). */
  hasDraft: boolean;
  /** #1165: kan den som spør endre kurset (eier eller administrator)? Lesingen er åpen for alle forfattere. */
  canManage: boolean;
  lifecycle: ContentLifecycle;
  modules: Array<{
    moduleId: string;
    sortOrder: number;
    moduleTitle: string;
    moduleArchivedAt: string | null;
  }>;
}
