// #934 skive 5a-2 (doc/DESIGN_934.md, «5a-2»): versjonsnummeret på en modulversjon, hoved.mindre, og kravet per kurs.
//
// Nummeret settes ett sted: der modulens aktive versjon settes (`publishModuleVersion` i adminContentRepository.ts), under
// den eksklusive innholdslåsen. Det endres aldri etterpå. `versionNo` står som løpenummer.
//
// 5a-3 (på i prod siden 2026-11-06): en hovedversjon hever kravet bare i kursene som fikk hovedversjon (`raiseModuleRequirementInCourse`).
// Den globale hevingen fra #997, tilbakefyllingen og sammenligningsrapporten er fjernet (2026-11-08).
//
// Historikk uten nummer: en modul kan ha versjoner som ble publisert før 5a-2, eller av gammel kode under utrullingen. De får
// nummer før den neste gir noe videre (`numberModuleHistory`). #997-sporet (`SUPERSEDED` og revisjonshendelsen) leses der for
// å se hvor en hovedversjon startet. Det skrives ikke lenger, men radene står.
import type { ContentWriteTx } from "../../db/contentLock.js";
import type { DbTransactionClient } from "../../db/transaction.js";
import { AppError } from "../../errors/AppError.js";
import { auditActions, auditEntityTypes } from "../../observability/auditEvents.js";

export type ModuleVersionKind = "major" | "minor";
export type ModuleVersionNumber = { major: number; minor: number };

export type NumberingVersion = {
  id: string;
  versionNo: number;
  publishedAt: Date | null;
  createdAt: Date;
  versionMajor: number | null;
  versionMinor: number | null;
  /** Har versjonen vært ute? Publisert, aktiv nå, eller noen har levert på den. Et utkast får ikke nummer. */
  live: boolean;
};

function isHigher(a: ModuleVersionNumber, b: ModuleVersionNumber) {
  return a.major > b.major || (a.major === b.major && a.minor > b.minor);
}

/**
 * Nummerene versjonene uten nummer skal ha, i publiseringsrekkefølge. Ren funksjon.
 *   - Første versjon er 1.0, også om den står som revisjon: det var ingen å ta noe fra.
 *   - En versjon i `revisions` starter en ny hovedversjon, og plasseres der revisjonen skjedde. De andre er mindre. Da ligger
 *     alle versjoner som var ute før revisjonen, under den, så et sent vedtak på en av dem ikke kan telle.
 *   - En versjon som har nummer, beholder det. Det er det «et nummer som er gitt, endres ikke» betyr, og det gjør en ny
 *     kjøring ufarlig.
 */
export function numberModuleVersions(
  versions: NumberingVersion[],
  revisions: ReadonlyMap<string, Date | null>,
): Map<string, ModuleVersionNumber> {
  const order = (v: NumberingVersion) => Math.max((v.publishedAt ?? v.createdAt).getTime(), revisions.get(v.id)?.getTime() ?? 0);
  const walk = versions.filter((v) => v.live).sort((a, b) => order(a) - order(b) || a.versionNo - b.versionNo);
  const key = (n: ModuleVersionNumber) => `${n.major}.${n.minor}`;
  const taken = new Set(
    versions.flatMap((v) => (v.versionMajor !== null && v.versionMinor !== null ? [key({ major: v.versionMajor, minor: v.versionMinor })] : [])),
  );

  const assigned = new Map<string, ModuleVersionNumber>();
  let current: ModuleVersionNumber | null = null;
  for (const version of walk) {
    if (version.versionMajor !== null && version.versionMinor !== null) {
      const own: ModuleVersionNumber = { major: version.versionMajor, minor: version.versionMinor };
      if (!current || isHigher(own, current)) current = own;
      continue;
    }
    const major = revisions.has(version.id);
    let next: ModuleVersionNumber = !current
      ? { major: 1, minor: 0 }
      : major
        ? { major: current.major + 1, minor: 0 }
        : { major: current.major, minor: current.minor + 1 };
    // Bare mulig når en versjon uten nummer ligger foran en med nummer i rekkefølgen. Se «Kjente mangler» nr. 39.
    while (taken.has(key(next))) {
      next = major && current ? { major: next.major + 1, minor: 0 } : { major: next.major, minor: next.minor + 1 };
    }
    taken.add(key(next));
    assigned.set(version.id, next);
    current = next;
  }
  return assigned;
}

/** En `module_passes_superseded`-rad i revisjonssporet, lest ut. */
export type RevisionTrailEvent = {
  at: Date;
  /** Versjonen revisjonen pekte på. */
  versionId: string | null;
  supersededCount: number | null;
};

/**
 * Hvilke versjoner startet en ny hovedversjon, og når? Ren funksjon. Svaret er versjonen og tidspunktet for siste revisjon.
 *   - En rad i revisjonssporet med minst én bestått.
 *   - En revisjon uten beståtte blir mindre: den rørte ingen (doc/DESIGN_934.md).
 *   - En revisjon på en versjon som alt var ute (samme versjon, eller en som ble aktivert på nytt), gir også ny hovedversjon.
 *     I historikken er ingen nummer gitt ennå. Uten dette kunne et vedtak på en eldre versjon, fattet etter revisjonen, telle
 *     under den nye regelen (Codex, 2026-11-05).
 *   - En versjon som `supersededByVersionId` peker på, men som ikke har en rad med beståtte i sporet: da vet vi ikke når, men
 *     statusraden viser at noen mistet en bestått. Den regnes som ny hovedversjon, også om sporet har en annen rad med null
 *     beståtte. `module_passes_superseded` slettes ikke av oppryddingen, så dette skal ikke finnes; lesespørringen i
 *     `scripts/maintenance/module-credit-precheck.sql` sjekker det.
 */
export function findVersionsStartingMajor(trail: RevisionTrailEvent[], supersededByVersionIds: Iterable<string>): Map<string, Date | null> {
  const starts = new Map<string, Date | null>();
  for (const event of trail) {
    if (!event.versionId || !event.supersededCount) continue;
    const known = starts.get(event.versionId);
    if (!known || event.at > known) starts.set(event.versionId, event.at);
  }
  for (const versionId of supersededByVersionIds) {
    if (!starts.has(versionId)) starts.set(versionId, null);
  }
  return starts;
}

function metadataOf(json: string): { moduleVersionId?: unknown; supersededCount?: unknown } {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as { moduleVersionId?: unknown; supersededCount?: unknown }) : {};
  } catch {
    return {};
  }
}

type TrailReader = Pick<DbTransactionClient, "auditEvent">;

/**
 * Gir nummer til versjoner som har vært ute, men mangler det. Returnerer nummerene som ble gitt. Gjør ingenting på en modul
 * som er i orden, utover å lese versjonene.
 */
export async function numberModuleHistory(locked: ContentWriteTx, moduleId: string): Promise<Map<string, ModuleVersionNumber>> {
  const rows = await locked.moduleVersion.findMany({
    where: { moduleId },
    select: {
      id: true, versionNo: true, publishedAt: true, createdAt: true, versionMajor: true, versionMinor: true,
      _count: { select: { submissions: true } },
      activeForModules: { select: { id: true } },
    },
  });
  // Publisert er ikke nok som kjennetegn: testdata og gamle rader kan være aktive, eller ha innleveringer, uten
  // `publishedAt`. Et vedtak på en versjon uten nummer ville aldri kunne telle.
  const versions: NumberingVersion[] = rows.map((row) => ({
    id: row.id,
    versionNo: row.versionNo,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    versionMajor: row.versionMajor,
    versionMinor: row.versionMinor,
    live: row.publishedAt !== null || row.activeForModules.length > 0 || row._count.submissions > 0,
  }));
  if (!versions.some((v) => v.live && v.versionMajor === null)) return new Map();

  const trailRows = await locked.auditEvent.findMany({
    where: { entityType: auditEntityTypes.module, entityId: moduleId, action: auditActions.adminContent.modulePassesSuperseded },
    select: { timestamp: true, metadataJson: true },
  });
  const trail: RevisionTrailEvent[] = trailRows.map((row) => {
    const metadata = metadataOf(row.metadataJson);
    return {
      at: row.timestamp,
      versionId: typeof metadata.moduleVersionId === "string" ? metadata.moduleVersionId : null,
      supersededCount: typeof metadata.supersededCount === "number" ? metadata.supersededCount : null,
    };
  });
  const superseded = await locked.certificationStatus.findMany({
    where: { moduleId, supersededByVersionId: { not: null } },
    distinct: ["supersededByVersionId"],
    select: { supersededByVersionId: true },
  });

  const assigned = numberModuleVersions(
    versions,
    findVersionsStartingMajor(trail, superseded.flatMap((row) => (row.supersededByVersionId ? [row.supersededByVersionId] : []))),
  );
  for (const [id, number] of assigned) {
    await locked.moduleVersion.update({ where: { id }, data: { versionMajor: number.major, versionMinor: number.minor } });
  }
  return assigned;
}

/** Modulens nåværende hovedversjon. En modul som aldri har vært ute, står på 1: første publisering gir 1.0. */
export async function currentModuleMajor(locked: ContentWriteTx, moduleId: string): Promise<number> {
  await numberModuleHistory(locked, moduleId);
  const highest = await locked.moduleVersion.aggregate({ where: { moduleId }, _max: { versionMajor: true } });
  return highest._max.versionMajor ?? 1;
}

/**
 * Nummeret versjonen skal ha etter denne publiseringen. Kalles bare fra `publishModuleVersion` i adminContentRepository.ts.
 * Her er de to siste radene i sannhetstabellen:
 *   - en versjon som har nummer, får ikke ny hovedversjon. Et nummer som er gitt, endres ikke;
 *   - en versjon med lavere hovedversjon enn den høyeste kan ikke publiseres. Da ville kravet aldri kunne oppfylles.
 *     «Gjenopprett» lager en ny versjon av den.
 */
export async function resolvePublishNumber(
  locked: ContentWriteTx,
  moduleId: string,
  moduleVersionId: string,
  kind: ModuleVersionKind,
): Promise<ModuleVersionNumber> {
  await numberModuleHistory(locked, moduleId);
  const rows = await locked.moduleVersion.findMany({
    where: { moduleId, versionMajor: { not: null }, versionMinor: { not: null } },
    select: { id: true, versionMajor: true, versionMinor: true },
  });
  let highest: ModuleVersionNumber | null = null;
  let own: ModuleVersionNumber | null = null;
  for (const row of rows) {
    const number: ModuleVersionNumber = { major: row.versionMajor as number, minor: row.versionMinor as number };
    if (!highest || isHigher(number, highest)) highest = number;
    if (row.id === moduleVersionId) own = number;
  }
  if (own && highest) {
    if (kind === "major") {
      throw new AppError(
        "module_version_number_fixed",
        409,
        "This version has been published before, so it cannot become a new major version. Save a new version and publish that. Nothing was published.",
      );
    }
    if (own.major < highest.major) {
      throw new AppError(
        "module_version_outdated",
        409,
        "This version belongs to an older major version of the module and cannot be published again. Restore it as a new version instead. Nothing was published.",
      );
    }
    return own;
  }
  if (!highest) return { major: 1, minor: 0 };
  return kind === "major" ? { major: highest.major + 1, minor: 0 } : { major: highest.major, minor: highest.minor + 1 };
}

/**
 * #934 skive 5a-3: kurset fikk hovedversjon på grunn av en ny versjon av modulen. Kravet heves i dette kurset, og bare her: et
 * kurs som valgte mindre, beholder sitt. Det senkes aldri (ett unntak: `lowerModuleRequirementAfterUndo`, #1201). Svarer om det faktisk ble hevet. Kalles fra
 * `applyCourseVersionChange`, i transaksjonen som lager hovedversjonen.
 *
 * #1140 etappe 3 (planlesingen, MÅ 2): den viste hovedversjonen løftes i samme skriving, og FØR kravet: CHECK-en (vist ≥ krav)
 * sjekkes straks. Kravet kan dermed aldri passere den viste, heller ikke fra «Publiser nye versjoner» mens 3a står alene.
 *
 * 2.211.0 (#1140 3d): en ny rad får den viste i selve innsettingen, så feltet kan bli påkrevd (3e) uten at en gammel container
 * under utrullingen får feil. En rad som fantes, løftes av `setShownModuleMajor` som før.
 */
export async function raiseModuleRequirementInCourse(locked: ContentWriteTx, courseId: string, moduleId: string, major: number): Promise<boolean> {
  const created = await locked.courseModuleRequirement.createMany({
    data: [{ courseId, moduleId, minModuleMajor: major, shownModuleMajor: major }],
    skipDuplicates: true,
  });
  if (created.count > 0) return true;
  await setShownModuleMajor(locked, courseId, [{ moduleId, major }]);
  const raised = await locked.courseModuleRequirement.updateMany({
    where: { courseId, moduleId, minModuleMajor: { lt: major } },
    data: { minModuleMajor: major },
  });
  return raised.count > 0;
}

/** #1201: kravet slik det står i kurset nå (`null`: ingen rad). Leses rett før hevingen, så en angret hovedversjon kan sette det tilbake. */
export async function findModuleRequirementInCourse(locked: ContentWriteTx, courseId: string, moduleId: string): Promise<number | null> {
  const row = await locked.courseModuleRequirement.findFirst({ where: { courseId, moduleId }, select: { minModuleMajor: true } });
  return row?.minModuleMajor ?? null;
}

/**
 * #1201 (doc/design/PLAN_1201.md): DET ENE UNNTAKET fra «kravet senkes aldri». Hovedversjonen av kurset som hevet kravet, er angret
 * innen fristen, og kravet settes tilbake til det som gjaldt før. Betinget: bare en rad som finnes og fortsatt har kravet hevingen
 * satte. En rad som er endret eller borte (en mindre versjon i timen kan lage rader på nytt), røres ikke. Den viste hovedversjonen
 * røres aldri: innholdet blir stående, og «vist er minst kravet» holder når kravet bare går ned. Kalles bare fra
 * `undoCourseMajorVersion`. Svarer om kravet ble senket.
 */
export async function lowerModuleRequirementAfterUndo(locked: ContentWriteTx, courseId: string, moduleId: string, raisedTo: number, backTo: number): Promise<boolean> {
  if (backTo >= raisedTo) return false;
  const lowered = await locked.courseModuleRequirement.updateMany({ where: { courseId, moduleId, minModuleMajor: raisedTo }, data: { minModuleMajor: backTo } });
  return lowered.count > 0;
}

/**
 * #1140 etappe 3 (doc/design/PLAN_1140_E3.md, punkt 1): skriveren av `shownModuleMajor` for rader som FINNES, hovedversjonen
 * kurset viser av modulen. Løfter bare: en lavere verdi settes til `major`; en høyere står. (Feltet er påkrevd fra 2.212.0, #1140
 * 3e, så et tomt felt finnes ikke lenger.) Kalleren sørger for at `major` er minst kravet (CHECK-en i databasen sier det samme).
 *
 * Kalles fra `raiseModuleRequirementInCourse` (kurset fikk hovedversjon på grunn av modulen) og (3b) `adoptModuleMajorsInCourse`
 * («Ta i bruk»). Nye rader får feltet i selve innsettingen (2.211.0, #1140 3d): `syncModuleRequirements` og
 * `raiseModuleRequirementInCourse`. Bare disse tre skriver feltet. Vakt: test/participant-module-version-guard.test.js.
 */
export async function setShownModuleMajor(locked: ContentWriteTx, courseId: string, entries: Array<{ moduleId: string; major: number }>): Promise<void> {
  for (const { moduleId, major } of entries) {
    await locked.courseModuleRequirement.updateMany({
      where: { courseId, moduleId, shownModuleMajor: { lt: major } },
      data: { shownModuleMajor: major },
    });
  }
}

/**
 * #1140 etappe 1 (doc/DESIGN_1140.md): hovedversjonen kursene VISER av modulene. Hver kravrad har en (påkrevd fra 2.212.0, #1140
 * 3e); et kurs som mangler her, har ingen rad for modulen og følger modulens nyeste. Den ENE leseren av `shownModuleMajor`
 * (vakt: participant-module-version-guard).
 * Regelen for hvem som får hva, bor i `participantModuleVersion.ts`. Etappe 3 bruker den også til filteret for mindre versjoner
 * (`filterCoursesOnModuleLine`) og arven ved «Dupliser kurs» (`syncModuleRequirements`).
 */
export async function findShownModuleMajors(
  client: Pick<DbTransactionClient, "courseModuleRequirement">,
  // 2.210.0: `moduleIds` kan utelates når `courseIds` er gitt (alle låste moduler i kursene, for merket i kurslista).
  where: { moduleIds: string[]; courseIds?: string[] } | { moduleIds?: undefined; courseIds: string[] },
): Promise<Array<{ courseId: string; moduleId: string; shownModuleMajor: number }>> {
  if (where.moduleIds?.length === 0 || where.courseIds?.length === 0) return [];
  const rows = await client.courseModuleRequirement.findMany({
    where: {
      ...(where.moduleIds ? { moduleId: { in: where.moduleIds } } : {}),
      ...(where.courseIds ? { courseId: { in: where.courseIds } } : {}),
    },
    select: { courseId: true, moduleId: true, shownModuleMajor: true },
  });
  return rows;
}

/**
 * #1140 etappe 3b (punkt 3): modulens nyeste hovedversjon som har vært ute (den høyeste med nummer; nummer gis bare ved
 * publisering). Ren lesing, for kursbyggerens rader og settet av nye versjoner. En modul som aldri har vært ute, mangler i svaret.
 */
export async function findNewestModuleMajors(client: Pick<DbTransactionClient, "moduleVersion">, moduleIds: string[]): Promise<Map<string, number>> {
  if (moduleIds.length === 0) return new Map();
  const rows = await client.moduleVersion.groupBy({
    by: ["moduleId"],
    where: { moduleId: { in: [...new Set(moduleIds)] }, versionMajor: { not: null } },
    _max: { versionMajor: true },
  });
  return new Map(rows.flatMap((row) => (row._max.versionMajor === null ? [] : [[row.moduleId, row._max.versionMajor] as const])));
}

/** Hovedversjonen kurset står på av modulen (`null`: ingen kravrad for modulen i kurset, følger nyeste), og den nyeste som finnes. */
export type CourseModuleMajor = { shownMajor: number | null; newestMajor: number | null };

/**
 * #1140 etappe 3b (punkt 3): for kursbyggerens rader og «Ta i bruk». Leser den viste gjennom den ene leseren.
 */
export async function findCourseModuleMajors(
  client: Pick<DbTransactionClient, "courseModuleRequirement" | "moduleVersion">,
  courseId: string,
  moduleIds: string[],
): Promise<Map<string, CourseModuleMajor>> {
  const out = new Map<string, CourseModuleMajor>();
  if (moduleIds.length === 0) return out;
  const shown = new Map((await findShownModuleMajors(client, { moduleIds, courseIds: [courseId] })).map((row) => [row.moduleId, row.shownModuleMajor]));
  const newest = await findNewestModuleMajors(client, moduleIds);
  for (const moduleId of moduleIds) out.set(moduleId, { shownMajor: shown.get(moduleId) ?? null, newestMajor: newest.get(moduleId) ?? null });
  return out;
}

/** «Ta i bruk» som ikke kan gjøres: lavere enn kurset står på, eller høyere enn den nyeste publiserte. */
export type ModuleMajorProblem = { moduleId: string; title: string | null; major: number; shownMajor: number; newestMajor: number; reason: "lower" | "too_high" };

/**
 * #1140 etappe 3b (punkt 3): regelen for `shownMajor` i elementlista. Bare opp, og ikke høyere enn modulens nyeste publiserte
 * hovedversjon. Grunnlinja er det kurset står på nå; en modul uten kravrad (ny i kurset) følger nyeste, så der er grunnlinja den
 * nyeste. Svarer med problemene, eller en tom liste. Ren lesing: lagringen av utkastet sjekker med denne, og skrivingen
 * (`adoptModuleMajorsInCourse`) sjekker det samme på nytt under låsen.
 */
export async function findModuleMajorProblems(
  client: Pick<DbTransactionClient, "courseModuleRequirement" | "moduleVersion" | "module">,
  courseId: string,
  entries: Array<{ moduleId: string; major: number }>,
): Promise<ModuleMajorProblem[]> {
  if (entries.length === 0) return [];
  const majors = await findCourseModuleMajors(client, courseId, entries.map((entry) => entry.moduleId));
  const problems: Array<Omit<ModuleMajorProblem, "title">> = [];
  for (const { moduleId, major } of entries) {
    const known = majors.get(moduleId);
    const newestMajor = known?.newestMajor ?? 1;
    const shownMajor = known?.shownMajor ?? newestMajor;
    if (major < shownMajor) problems.push({ moduleId, major, shownMajor, newestMajor, reason: "lower" });
    else if (major > newestMajor) problems.push({ moduleId, major, shownMajor, newestMajor, reason: "too_high" });
  }
  if (problems.length === 0) return [];
  const titles = new Map((await client.module.findMany({ where: { id: { in: problems.map((p) => p.moduleId) } }, select: { id: true, title: true } })).map((row) => [row.id, row.title]));
  return problems.map((problem) => ({ ...problem, title: titles.get(problem.moduleId) ?? null }));
}

/** `400 course_item_major_invalid`, med navnene, så forfatteren vet hvilken modul det gjelder. */
export function moduleMajorInvalidError(problems: ModuleMajorProblem[]) {
  return new AppError(
    "course_item_major_invalid",
    400,
    "A course can only take a newer major version of a module into use, and only one that has been published. Nothing was saved.",
    { items: problems },
  );
}

/**
 * #1140 etappe 3b (punkt 3): «Ta i bruk». Kurset går over til en nyere hovedversjon av modulene. Kalles der elementene skrives
 * (`writeCourseItemRows`, etter `syncModuleRequirements`), i samme transaksjon, under innholdslåsen. Regelen sjekkes her på nytt
 * (`findModuleMajorProblems`): en feil gir `400 course_item_major_invalid`, og ingenting er skrevet (transaksjonen rulles tilbake).
 * Svarer med modulene kurset faktisk gikk opp på: de som var låst på en lavere hovedversjon. `syncModuleRequirements` har gått
 * først, så hver modul i lista har en rad; uten rad (`null` under) er ingenting å løfte.
 */
export async function adoptModuleMajorsInCourse(
  locked: ContentWriteTx,
  courseId: string,
  entries: Array<{ moduleId: string; major: number }>,
): Promise<Array<{ moduleId: string; major: number }>> {
  if (entries.length === 0) return [];
  const problems = await findModuleMajorProblems(locked, courseId, entries);
  if (problems.length > 0) throw moduleMajorInvalidError(problems);
  const before = await findCourseModuleMajors(locked, courseId, entries.map((entry) => entry.moduleId));
  const adopted = entries.filter(({ moduleId, major }) => {
    const shown = before.get(moduleId)?.shownMajor ?? null;
    return shown !== null && major > shown;
  });
  await setShownModuleMajor(locked, courseId, entries);
  return adopted;
}

/**
 * #1140 etappe 3 (punkt 2): kursene av `courseIds` som står på linja `major` av modulen, og derfor får en mindre versjon av den.
 * Et kurs på en eldre hovedversjon er fryst og får ingenting. Et kurs UTEN kravrad for modulen følger modulens nyeste, og står
 * derfor på linja. Samme lesing som deltakerregelen. (Et tomt felt finnes ikke fra 2.212.0, #1140 3e.)
 */
export async function filterCoursesOnModuleLine(
  client: Pick<DbTransactionClient, "courseModuleRequirement">,
  moduleId: string,
  major: number,
  courseIds: string[],
): Promise<string[]> {
  if (courseIds.length === 0) return [];
  const shown = new Map((await findShownModuleMajors(client, { moduleIds: [moduleId], courseIds })).map((row) => [row.courseId, row.shownModuleMajor]));
  return courseIds.filter((courseId) => {
    const lock = shown.get(courseId);
    return lock === undefined || lock === major;
  });
}

/**
 * #1140 etappe 3c (punkt 5): kursene av `courseIds` som står på en hovedversjon av modulen LAVERE enn `major`. De har en nyere
 * tilgjengelig og må ta den i bruk selv («Ta i bruk»). Et kurs uten kravrad for modulen følger modulens nyeste og er ikke med. Utvalget for e-posten
 * til kurseierne (moduleMajorNotice.ts): radene lages for disse kursene, tallet på modulsida er det samme, og jobben sjekker det
 * samme rett før sendingen (kurset har tatt den i bruk i mellomtiden: ingen e-post).
 */
export async function filterCoursesBehindModuleMajor(
  client: Pick<DbTransactionClient, "courseModuleRequirement">,
  moduleId: string,
  major: number,
  courseIds: string[],
): Promise<string[]> {
  if (courseIds.length === 0) return [];
  const shown = new Map((await findShownModuleMajors(client, { moduleIds: [moduleId], courseIds })).map((row) => [row.courseId, row.shownModuleMajor]));
  return courseIds.filter((courseId) => {
    const lock = shown.get(courseId);
    return lock !== undefined && lock < major;
  });
}

/**
 * #1140 etappe 3c (punkt 5): merket i kurslista. Hvor mange av modulene i hvert kurs som har en nyere publisert hovedversjon enn
 * kurset står på. Samme regel som raden i kursbyggeren («Ny hovedversjon tilgjengelig»: `newestMajor > shownMajor`, bare med lås).
 * Bare låste moduler kan ligge bak, så det holder å lese låsene gjennom den ene leseren (`findShownModuleMajors`) per kurs.
 * `syncModuleRequirements` holder kravradene lik kursets moduler (en modul som tas ut, mister raden), så det leses ingen kobling
 * mellom kurs og element (vakt: test/content-in-use-guard.test.js). Kurs uten noen er ikke med.
 */
export async function countModulesBehindPerCourse(
  client: Pick<DbTransactionClient, "courseModuleRequirement" | "moduleVersion">,
  courseIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (courseIds.length === 0) return out;
  const locks = await findShownModuleMajors(client, { courseIds: [...courseIds] });
  if (locks.length === 0) return out;
  const newest = await findNewestModuleMajors(client, locks.map((row) => row.moduleId));
  for (const { courseId, moduleId, shownModuleMajor } of locks) {
    const top = newest.get(moduleId);
    if (top !== undefined && top > shownModuleMajor) out.set(courseId, (out.get(courseId) ?? 0) + 1);
  }
  return out;
}

/**
 * #1140 etappe 3 (avgjørelse 2, produkteier 2026-11-30): en eldre versjon i samme hovedversjon settes ikke live igjen. Den
 * gjenopprettes som ny versjon. Ellers kunne et kurs på en eldre linje vise en versjon som ble trukket tilbake (deltakerregelen
 * gir den publiserte med høyest mindre nummer).
 *
 * Kalles av kommandoen (`publishModuleVersion` i adminContentCommands.ts), ikke av skriveren: gjenopprettingen med kurset bruker
 * skriveren og skal virke som før. En versjon uten nummer (et utkast) og en versjon i en eldre hovedversjon slipper gjennom her;
 * den siste avvises av `resolvePublishNumber` (`module_version_outdated`).
 */
export async function assertNotOlderMinorOfLine(locked: ContentWriteTx, moduleId: string, moduleVersionId: string): Promise<void> {
  await numberModuleHistory(locked, moduleId);
  const own = await locked.moduleVersion.findUnique({ where: { id: moduleVersionId }, select: { moduleId: true, versionMajor: true, versionMinor: true } });
  if (!own || own.moduleId !== moduleId || own.versionMajor === null || own.versionMinor === null) return;
  const highest = await locked.moduleVersion.aggregate({ where: { moduleId }, _max: { versionMajor: true } });
  if ((highest._max.versionMajor ?? own.versionMajor) > own.versionMajor) return;
  const newer = await locked.moduleVersion.findFirst({
    where: { moduleId, versionMajor: own.versionMajor, versionMinor: { gt: own.versionMinor } },
    select: { versionMajor: true, versionMinor: true },
    orderBy: { versionMinor: "desc" },
  });
  if (newer) {
    throw new AppError(
      "module_version_older_minor",
      409,
      "A newer version of the same major version has been published, so this one cannot be put live again. Restore it as a new version instead. Nothing was published.",
      { version: `${own.versionMajor}.${own.versionMinor}`, newest: `${newer.versionMajor}.${newer.versionMinor}` },
    );
  }
}

/**
 * #934 skive 5a-3: hvilke av modulene som ligger i hvilke av kursene. Også arkiverte og avpubliserte teller.
 *
 * #1149 endrer ikke dette, med vilje. «Arkiverte kurs teller ikke som bruk» gjelder hva forfatteren ser som bruk, og hva
 * som stopper avpublisering og arkivering. Her er spørsmålet et annet: hvilke kurs en ny modulversjon gjelder i. Et arkivert
 * kurs har fortsatt kursbevis og krav per modul, og skal ha riktig versjon når det gjenopprettes.
 */
export async function findModulePlacements(locked: ContentWriteTx, courseIds: string[], moduleIds: string[]): Promise<Array<{ courseId: string; moduleId: string }>> {
  const rows = await locked.courseItem.findMany({
    where: { courseId: { in: courseIds }, moduleId: { in: moduleIds } },
    select: { courseId: true, moduleId: true },
  });
  return rows.flatMap((row) => (row.moduleId ? [{ courseId: row.courseId, moduleId: row.moduleId }] : []));
}

/** #934 skive 5a-3: modulene som har vært ute før: publisert, med nummer, eller noen har levert på dem. */
export async function findModulesPublishedBefore(client: Pick<DbTransactionClient, "moduleVersion">, moduleIds: string[]): Promise<Set<string>> {
  if (moduleIds.length === 0) return new Set();
  const rows = await client.moduleVersion.findMany({
    where: {
      moduleId: { in: moduleIds },
      OR: [{ publishedAt: { not: null } }, { versionMajor: { not: null } }, { submissions: { some: {} } }],
    },
    distinct: ["moduleId"],
    select: { moduleId: true },
  });
  return new Set(rows.map((row) => row.moduleId));
}

/**
 * Kursets elementer er endret: en ny modul får krav lik sin nåværende hovedversjon, og en modul som er tatt ut, mister raden.
 * En modul som allerede ligger i kurset, står urørt: kravet senkes aldri, og heves bare av en hovedversjon. Kalles der
 * elementene skrives (`setCourseItems`, `setCourseModules` og kursskjemaet), i samme transaksjon.
 */
/**
 * `requirementsFrom` (produkteier 28.11.2026, «Dupliser kurs»): et kurs som lages som kopi, tar kildens krav for hver modul i
 * stedet for modulens nåværende hovedversjon. Ellers kunne et eldre bestått telle i kilden, men ikke i kopien.
 *
 * #1140 etappe 3 (punkt 1): en ny rad får også hovedversjonen kurset VISER:
 * modulens nåværende hovedversjon, eller kildens ved «Dupliser kurs» (som kravet, avgjørelse 10 fra 28.11). Har kilden ingen
 * kravrad for modulen, følger den modulens nyeste, og kopien får den nåværende. Aldri under kravet.
 *
 * 2.211.0 (#1140 3d): den viste står i selve innsettingen. Alle radene her er nye, så `setShownModuleMajor` trengs ikke etterpå.
 */
export async function syncModuleRequirements(locked: ContentWriteTx, courseId: string, options: { requirementsFrom?: string } = {}): Promise<void> {
  const items = await locked.courseItem.findMany({
    where: { courseId, itemType: "MODULE", moduleId: { not: null } },
    select: { moduleId: true },
  });
  const moduleIds = items.flatMap((item) => (item.moduleId ? [item.moduleId] : []));
  await locked.courseModuleRequirement.deleteMany({ where: { courseId, moduleId: { notIn: moduleIds } } });
  const existing = await locked.courseModuleRequirement.findMany({ where: { courseId }, select: { moduleId: true } });
  const known = new Set(existing.map((row) => row.moduleId));
  const missing = [...new Set(moduleIds)].filter((id) => !known.has(id));
  if (missing.length === 0) return;
  const inherited = options.requirementsFrom
    ? new Map((await locked.courseModuleRequirement.findMany({
        where: { courseId: options.requirementsFrom, moduleId: { in: missing } },
        select: { moduleId: true, minModuleMajor: true },
      })).map((row) => [row.moduleId, row.minModuleMajor]))
    : new Map<string, number>();
  const inheritedShown = options.requirementsFrom
    ? new Map((await findShownModuleMajors(locked, { moduleIds: missing, courseIds: [options.requirementsFrom] })).map((row) => [row.moduleId, row.shownModuleMajor]))
    : new Map<string, number>();
  const data: Array<{ courseId: string; moduleId: string; minModuleMajor: number; shownModuleMajor: number }> = [];
  for (const moduleId of missing) {
    const current = await currentModuleMajor(locked, moduleId);
    const minModuleMajor = inherited.get(moduleId) ?? current;
    data.push({ courseId, moduleId, minModuleMajor, shownModuleMajor: Math.max(minModuleMajor, inheritedShown.get(moduleId) ?? current) });
  }
  await locked.courseModuleRequirement.createMany({ data });
}
