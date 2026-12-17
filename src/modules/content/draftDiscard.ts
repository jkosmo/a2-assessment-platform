/**
 * #1179 (doc/design/PLAN_1179_FORKAST_UTKAST.md; produkteier 29.11.2026): hva «Forkast utkast» sletter, for moduler og seksjoner.
 *
 * Utkastet er versjonene OVER den aktive (publiserte) som aldri er publisert: `publishedAt` og hovednummeret er tomme. Er en av dem
 * publisert (en publisert, ikke aktiv versjon over den aktive), kan ingenting forkastes: den kan ha innleveringer. Uten aktiv versjon
 * (aldri publisert, avpublisert, arkivert) finnes det ingen publisert versjon å falle tilbake til, og knappen vises ikke.
 *
 * Tjeneren sier dette selv (`discardable` i lista, modulbunten og seksjonsdetaljen), så knappen og forkastingen aldri er uenige.
 * Forkastingen sjekker i tillegg at ingen innlevering henger på versjonene (gamle rader), under innholdslåsen.
 */
export type DraftCandidate = { id: string; versionNo: number; publishedAt: Date | null; versionMajor?: number | null };

export type DiscardableDraft = { versionNos: number[]; versionIds: string[]; keepsVersionNo: number };

export function discardableDraft(
  active: { versionNo: number } | null | undefined,
  versions: DraftCandidate[],
  archived = false,
): DiscardableDraft | null {
  if (!active || archived) return null;
  const above = versions.filter((version) => version.versionNo > active.versionNo);
  if (above.length === 0) return null;
  if (above.some((version) => version.publishedAt !== null || (version.versionMajor ?? null) !== null)) return null;
  const sorted = [...above].sort((a, b) => a.versionNo - b.versionNo);
  return { versionNos: sorted.map((version) => version.versionNo), versionIds: sorted.map((version) => version.id), keepsVersionNo: active.versionNo };
}

/** Lista har bare den nyeste versjonen: den sier at noe kan forkastes, og hvilken versjon som står igjen, ikke hvilke numre. */
export function discardableForList(draft: DiscardableDraft | null) {
  return draft ? { keepsVersionNo: draft.keepsVersionNo } : null;
}

/** Det klienten får: numrene og versjonen som står igjen, ikke id-ene. */
export function discardableForClient(draft: DiscardableDraft | null) {
  return draft ? { versionNos: draft.versionNos, keepsVersionNo: draft.keepsVersionNo } : null;
}
