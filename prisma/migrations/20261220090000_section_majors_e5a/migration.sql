-- #1140 etappe 5a (doc/design/PLAN_1140_E5.md): tall på seksjonsversjoner, en rad per kurs og seksjon, og versjonen på lesingen.
--
-- Ren utvidelse, trygg under rullering:
--   - Gammel kode (2.217.0) ser ikke de nye kolonnene og den nye tabellen. Den publiserer seksjoner uten tall og skriver lesinger
--     uten versjon; ny kode tåler begge (versjon uten tall: seksjonens levende versjon gjelder; lesing uten versjon: `readMajor` 0).
--   - Den unike nøkkelen på lesinger utvides med `readMajor`. Gammel kode slår opp med de tre gamle feltene og oppretter bare når
--     ingen rad finnes, og `readMajor` får standardverdien 0. Ny kode lager først en rad nummer to for samme deltaker, kurs og
--     seksjon når deltakeren leser en NYERE hovedversjon; det kan ikke skje før 5b, for alle står på hovedversjon 1 til da.
-- Kan kjøres på nytt (`IF NOT EXISTS`, og tilbakefyllingene rører bare rader som mangler verdi).
-- Tilbakerulling: koden til 2.217.0 uten opprydding. Kolonnene og tabellen kan stå.

-- 1. Hoved- og underversjon på seksjonsversjoner.
ALTER TABLE "CourseSectionVersion" ADD COLUMN IF NOT EXISTS "versionMajor" INTEGER;
ALTER TABLE "CourseSectionVersion" ADD COLUMN IF NOT EXISTS "versionMinor" INTEGER;

-- Versjonene som har vært ute, får 1.0, 1.1, … etter løpenummer: de med publiseringsdato, den levende, og den som var levende da
-- seksjonen fulgte et kurs inn i arkivet (eldre rader kan mangle dato, sectionCommands.ts «2.101.0»). Første publiserte blir 1.0
-- uansett hvor mange utkast som kom før. Utkast får ikke tall. Seksjoner som alt har en versjon med tall, røres ikke.
WITH published AS (
  SELECT v."id", ROW_NUMBER() OVER (PARTITION BY v."sectionId" ORDER BY v."versionNo") - 1 AS minor
  FROM "CourseSectionVersion" v
  JOIN "CourseSection" s ON s."id" = v."sectionId"
  WHERE (v."publishedAt" IS NOT NULL OR s."activeVersionId" = v."id" OR s."activeVersionIdBeforeArchive" = v."id")
    AND NOT EXISTS (SELECT 1 FROM "CourseSectionVersion" n WHERE n."sectionId" = v."sectionId" AND n."versionMajor" IS NOT NULL)
)
UPDATE "CourseSectionVersion" v
SET "versionMajor" = 1, "versionMinor" = p.minor
FROM published p
WHERE p."id" = v."id";

-- 2. Raden per kurs og seksjon.
CREATE TABLE IF NOT EXISTS "CourseSectionRequirement" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "shownSectionMajor" INTEGER NOT NULL,
    "minSectionMajor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseSectionRequirement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CourseSectionRequirement_courseId_sectionId_key" ON "CourseSectionRequirement"("courseId", "sectionId");
CREATE INDEX IF NOT EXISTS "CourseSectionRequirement_sectionId_idx" ON "CourseSectionRequirement"("sectionId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CourseSectionRequirement_courseId_fkey') THEN
    ALTER TABLE "CourseSectionRequirement" ADD CONSTRAINT "CourseSectionRequirement_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CourseSectionRequirement_sectionId_fkey') THEN
    ALTER TABLE "CourseSectionRequirement" ADD CONSTRAINT "CourseSectionRequirement_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CourseSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  -- Vist er alltid minst like høy som kravet, som for moduler.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CourseSectionRequirement_shown_not_below_min') THEN
    ALTER TABLE "CourseSectionRequirement" ADD CONSTRAINT "CourseSectionRequirement_shown_not_below_min" CHECK ("shownSectionMajor" >= "minSectionMajor");
  END IF;
END $$;

-- Alle seksjoner som ligger i et kurs, står på hovedversjon 1 (ingen kode før 5b kan lage en høyere).
INSERT INTO "CourseSectionRequirement" ("id", "courseId", "sectionId", "shownSectionMajor", "minSectionMajor", "createdAt", "updatedAt")
SELECT DISTINCT ON (ci."courseId", ci."sectionId")
  'csr_' || md5(ci."courseId" || ':' || ci."sectionId"), ci."courseId", ci."sectionId", 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "CourseItem" ci
WHERE ci."itemType" = 'SECTION' AND ci."sectionId" IS NOT NULL
ON CONFLICT ("courseId", "sectionId") DO NOTHING;

-- 3. Versjonen på lesingen.
ALTER TABLE "CourseSectionRead" ADD COLUMN IF NOT EXISTS "sectionVersionId" TEXT;
ALTER TABLE "CourseSectionRead" ADD COLUMN IF NOT EXISTS "readMajor" INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CourseSectionRead_sectionVersionId_fkey') THEN
    ALTER TABLE "CourseSectionRead" ADD CONSTRAINT "CourseSectionRead_sectionVersionId_fkey" FOREIGN KEY ("sectionVersionId") REFERENCES "CourseSectionVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Nøkkelen får hovedversjonen med. Den nye lages før den gamle fjernes, så det aldri er et øyeblikk uten.
-- Å fjerne den gamle er en LEMPING, ikke en innstramming, og må derfor komme FØR koden som trenger den (5b lager en rad nummer
-- to for samme deltaker, kurs og seksjon; med den gamle nøkkelen ville det feilet). Gammel kode (2.217.0) trenger ikke nøkkelen:
-- den slår opp raden og oppretter bare når ingen finnes, og radene den lager, har `readMajor` 0 og er fortsatt unike under den
-- nye. Så lenge 5b ikke er ute, finnes det aldri to rader, og 5a kan rulles tilbake uten opprydding. Etter 5b er laveste
-- versjon å rulle tilbake til 5a (doc/design/PLAN_1140_E5.md, «Utrulling»).
CREATE UNIQUE INDEX IF NOT EXISTS "CourseSectionRead_userId_courseId_sectionId_readMajor_key" ON "CourseSectionRead"("userId", "courseId", "sectionId", "readMajor");
DROP INDEX IF EXISTS "CourseSectionRead_userId_courseId_sectionId_key";
