/**
 * #1177 skive 3 (gjennomgangen): fyll modulversjoner uten tittel fra modulen, ETTER en utrulling.
 *
 * Gammel kode som skriver versjoner i minuttene en utrulling tar, setter ikke `ModuleVersion.title`. Etter skive 3 er `Module.title`
 * arbeidstittelen, og reserven (`moduleVersionText`) ville vist en upublisert omdøping for slike versjoner. Migreringen
 * `20261129010000_module_version_text_refill` gjør det samme, men kjører i SAMME utrulling som den første fyllingen når prod får
 * skive 1–4 samlet. Derfor kjøres dette én gang etter at prod-utrullingen er ferdig (og da er ingen gammel kode igjen). Samme regel
 * som migreringene; bare rader uten tittel. Kan kjøres på nytt.
 *
 *   node dist/src/scripts/refillModuleVersionText.js           tørrkjøring: hvor mange rader det gjelder
 *   node dist/src/scripts/refillModuleVersionText.js --apply   fyller
 *
 * Skriver bare antall. Ingen titler eller id-er. Under innholdslåsen, som all skriving til innholdstabellene (ingen rå SQL).
 */
async function main() {
  const apply = process.argv.includes("--apply");
  const { prisma } = await import("../db/prisma.js");
  const { runContentWrite } = await import("../db/contentLock.js");
  try {
    const before = await prisma.moduleVersion.count({ where: { title: null } });
    if (!apply || before === 0) {
      console.log(JSON.stringify({ event: "refill_module_version_text", dryRun: !apply, withoutTitle: before }));
      return;
    }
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
    const after = await prisma.moduleVersion.count({ where: { title: null } });
    console.log(JSON.stringify({ event: "refill_module_version_text", dryRun: false, withoutTitle: before, filled, remaining: after }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
