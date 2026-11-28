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
