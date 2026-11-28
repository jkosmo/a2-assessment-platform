/**
 * #1177 skive 1: tittelen og beskrivelsen er en del av modulversjonen (prinsipp 2, doc/DECISIONS.md «felles prinsipper»; plan:
 * doc/design/PLAN_1177_MODUL_TITTEL_I_UTKASTET.md). Mønsteret er seksjonens (`sectionTitle.ts`, #1163).
 *
 * `title === null` er det ENE merket på en versjon gammel kode laget (migreringen fylte alle som fantes; gammel kode under
 * utrullingen skriver ikke kolonnene). Da leses både tittelen og beskrivelsen fra modulen, slik gammel kode gjorde. En versjon
 * med tittel leses alltid fra seg selv, også når beskrivelsen er tom: tom beskrivelse er en gyldig verdi, og en reserve på den
 * ville vist deltakerne beskrivelsen i et upublisert utkast.
 */
export type ModuleText = { title: string; description: string | null };

/**
 * Begge feltene er påkrevd i typen (gjennomgangen av skive 1): en leser som henter bare tittelen, skal få en typefeil, ikke vise
 * deltakerne en tom beskrivelse uten et ord.
 */
export function moduleVersionText(
  version: { title: string | null; description: string | null } | null | undefined,
  module: { title: string; description: string | null },
): ModuleText {
  if (version && typeof version.title === "string") {
    return { title: version.title, description: version.description };
  }
  return { title: module.title, description: module.description };
}

/** Utvalget en versjon trenger for `moduleVersionText`. */
export const moduleVersionTextSelect = { title: true, description: true } as const;

/**
 * #1177 skive 2 (produkteier 28.11, spørsmål 1): administratorens rapporter og vurderingskøene viser den NYESTE PUBLISERTE
 * versjonens tekst (én modul, ett navn i en rapport), også for en arkivert modul. «Nyeste» er høyeste `versionNo` med
 * `publishedAt` satt. Spres inn i et `module`-utvalg: `module: { select: { id: true, ...publishedModuleTextSelect } }`.
 */
export const publishedModuleTextSelect = {
  title: true,
  description: true,
  versions: {
    where: { publishedAt: { not: null } },
    orderBy: { versionNo: "desc" },
    take: 1,
    select: { title: true, description: true },
  },
} as const;

/** Tittelen i den nyeste publiserte versjonen; uten publisert versjon (eller en fra gammel kode) modulens. */
export function publishedModuleTitle(module: {
  title: string;
  description: string | null;
  versions: Array<{ title: string | null; description: string | null }>;
}): string {
  return moduleVersionText(module.versions[0] ?? null, module).title;
}

/**
 * #1177 skive 2 (produkteier 28.11, spørsmål 1): der det finnes en innlevering, ser DELTAKEREN tittelen i versjonen hen leverte på
 * (resultater, e-post om vurdering, manuell vurdering og anke).
 */
export function submissionModuleTitle(submission: {
  module: { title: string; description: string | null };
  moduleVersion: { title: string | null; description: string | null } | null;
}): string {
  return moduleVersionText(submission.moduleVersion, submission.module).title;
}
