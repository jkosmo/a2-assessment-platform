// #1153 (doc/design/PLAN_1153_KOPIER_HUSKER_OPPHAVET.md; produkteier 28.11.2026, doc/DECISIONS.md «Kopier husker opphavet»): en kopi
// husker elementet den er kopi av (`copiedFromId` på Module, CourseSection og Course).
//
// REGELEN for skrivingen: bare på en rad som LAGES, bare av den som lager den (`createModule`, `createSection`, `createCourse`), og
// aldri endret etterpå. Id-en slås opp her, i samme transaksjon som raden lages: en id som ikke finnes, eller som hører til en annen
// type, gir ingen kobling og ingen feil (et rått fremmednøkkelbrudd ville rullet tilbake hele importen). En fil fra en annen
// installasjon peker på id-er som ikke finnes her, og gir derfor ingen kobling (avgjørelse 2).
import type { DbTransactionClient } from "../../db/transaction.js";

export type CopyType = "MODULE" | "SECTION" | "COURSE";
type CopyReader = Pick<DbTransactionClient, "module" | "courseSection" | "course">;

/** Id-en når elementet finnes som denne typen, ellers null. */
export async function resolveCopiedFrom(client: CopyReader, type: CopyType, id: string | null | undefined): Promise<string | null> {
  if (typeof id !== "string" || id.trim() === "") return null;
  const where = { where: { id }, select: { id: true } } as const;
  const found = type === "MODULE"
    ? await client.module.findUnique(where)
    : type === "SECTION"
      ? await client.courseSection.findUnique(where)
      : await client.course.findUnique(where);
  return found?.id ?? null;
}

export type CopyLink = { id: string; title: string; archived: boolean };
export type CopyLinks = { copiedFrom: CopyLink | null; copyCount: number };

/**
 * #1153: for hver rad i en liste, originalen den er kopi av og hvor mange kopier den har — regnet i minnet fra radene lista alt har
 * hentet (også de arkiverte), uten nye spørringer. Arkiverte kopier telles ikke (avgjørelse 6: arkivert er ute av veien). Er
 * originalen ikke blant radene (finnes ikke lenger), er `copiedFrom` null. `titleOf` gir visningsnavnet slik lista viser det.
 */
export function copyLinksFor<T extends { id: string; copiedFromId: string | null; archivedAt: Date | null }>(
  rows: readonly T[],
  titleOf: (row: T) => string,
): Map<string, CopyLinks> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!row.copiedFromId || row.archivedAt) continue;
    counts.set(row.copiedFromId, (counts.get(row.copiedFromId) ?? 0) + 1);
  }
  const out = new Map<string, CopyLinks>();
  for (const row of rows) {
    const original = row.copiedFromId ? byId.get(row.copiedFromId) : undefined;
    out.set(row.id, {
      copiedFrom: original ? { id: original.id, title: titleOf(original), archived: original.archivedAt !== null } : null,
      copyCount: counts.get(row.id) ?? 0,
    });
  }
  return out;
}

/**
 * #1153: det åpnede elementets opphav og kopier (ikke arkiverte; avgjørelse 6), for detaljen. To små spørringer. Navnet på
 * visningsspråket (`titleOf` får den lagrede teksten).
 */
export async function findCopyDetail(
  client: CopyReader,
  type: CopyType,
  id: string,
  titleOf: (stored: string) => string,
): Promise<{ copiedFrom: CopyLink | null; copies: CopyLink[] }> {
  const select = { id: true, title: true, archivedAt: true, copiedFromId: true } as const;
  type Row = { id: string; title: string; archivedAt: Date | null; copiedFromId: string | null };
  const one = (rowId: string): Promise<Row | null> => type === "MODULE"
    ? client.module.findUnique({ where: { id: rowId }, select })
    : type === "SECTION"
      ? client.courseSection.findUnique({ where: { id: rowId }, select })
      : client.course.findUnique({ where: { id: rowId }, select });
  const many = (where: { copiedFromId: string; archivedAt: null }): Promise<Row[]> => type === "MODULE"
    ? client.module.findMany({ where, select, orderBy: { createdAt: "asc" } })
    : type === "SECTION"
      ? client.courseSection.findMany({ where, select, orderBy: { createdAt: "asc" } })
      : client.course.findMany({ where, select, orderBy: { createdAt: "asc" } });
  const self = await one(id);
  if (!self) return { copiedFrom: null, copies: [] };
  const [original, copies] = await Promise.all([
    self.copiedFromId ? one(self.copiedFromId) : Promise.resolve(null),
    many({ copiedFromId: id, archivedAt: null }),
  ]);
  const link = (row: Row): CopyLink => ({ id: row.id, title: titleOf(row.title), archived: row.archivedAt !== null });
  return { copiedFrom: original ? link(original) : null, copies: copies.map(link) };
}
