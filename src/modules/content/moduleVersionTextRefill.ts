import { prisma } from "../../db/prisma.js";
import { runContentWrite } from "../../db/contentLock.js";

/**
 * #1177: fyll modulversjoner uten tittel fra modulen. Gammel kode under en utrulling skriver ikke `ModuleVersion.title`; etter skive 3
 * er `Module.title` arbeidstittelen, og reserven i `moduleVersionText` ville da vist en upublisert omdøping for slike versjoner.
 *
 * Bare rader med `title = NULL`, så det tåler å kjøres så ofte som helst. Kjøres av workeren (`ModuleVersionTextRefillMonitor`,
 * etter oppstartsfristen, når den gamle koden er borte) og for hånd med `src/scripts/refillModuleVersionText.ts`. Under innholdslåsen,
 * som all skriving til innholdstabellene. (Bygget inn i workeren 29.11.2026: å kjøre et skript i prod-containeren i Azure var et
 * steg ingen hadde prøvd.)
 */
export async function refillModuleVersionText(): Promise<{ withoutTitle: number; filled: number }> {
  const withoutTitle = await prisma.moduleVersion.count({ where: { title: null } });
  if (withoutTitle === 0) return { withoutTitle, filled: 0 };
  const filled = await runContentWrite(async (tx) => {
    const rows = await tx.moduleVersion.findMany({
      where: { title: null },
      select: { id: true, module: { select: { title: true, description: true } } },
    });
    let count = 0;
    for (const row of rows) {
      const result = await tx.moduleVersion.updateMany({
        where: { id: row.id, title: null },
        data: { title: row.module.title, description: row.module.description },
      });
      count += result.count;
    }
    return count;
  });
  return { withoutTitle, filled };
}
