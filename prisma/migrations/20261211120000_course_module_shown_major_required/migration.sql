-- #1140 etappe 3e (doc/design/PLAN_1140_E3.md, «3d delt i to»): kontraktsteget. `shownModuleMajor` blir påkrevd.
--
-- Trygt under rullering bare når den gamle containeren er 2.211.x: fra 2.211.0 (3d) setter begge innsettingene feltet
-- (`syncModuleRequirements`, `raiseModuleRequirementInCourse` i moduleVersioning.ts), så en 2.211.x-container lager aldri en rad
-- uten det. 2.210.1 og eldre lager raden uten feltet og fyller det i neste setning; mot denne migreringen feiler hver lagring av
-- kurslista der. Derfor går denne ikke til et miljø før `/version` viser 2.211.x på både web og worker (regel 13 i CLAUDE.md).
--
-- Først fylles det som kan ha blitt tomt eller manglet siden 3a (`20261204120000_course_module_shown_major_fill`), med de samme
-- to setningene, tegn for tegn (test/m2-module-publish-turn-1140-e3.test.ts sjekker det). Så NOT NULL, og CHECK-en uten
-- `IS NULL OR`. Kan kjøres på nytt: utfyllingen rører bare rader som mangler, og de to siste setningene gir samme resultat.
--
-- Tilbakerulling:
--   - Koden til 2.211.x virker: den håndterer et tomt felt, men får det aldri. Skjemaet kan stå.
--   - Koden til 2.210.1 eller eldre virker IKKE: innsettingene der utelater feltet og feiler på NOT NULL. Må man dit, kjør først
--       ALTER TABLE "CourseModuleRequirement" ALTER COLUMN "shownModuleMajor" DROP NOT NULL;
--     (CHECK-en kan stå: en sjekk med tomt felt slipper gjennom). `SET "shownModuleMajor" = NULL` fra 3a-merknaden gjør
--     ingenting nyttig lenger etter dette.

-- 1. Moduler i et kurs UTEN kravrad får en: krav og vist = modulens nåværende hovedversjon (den høyeste med nummer, ellers 1),
--    som `syncModuleRequirements` gir en ny modul i kurset. Samme setning som i 3a-utfyllingen.
INSERT INTO "CourseModuleRequirement" ("id", "courseId", "moduleId", "minModuleMajor", "shownModuleMajor", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, ci."courseId", ci."moduleId", COALESCE(mx."major", 1), COALESCE(mx."major", 1), now(), now()
FROM (
  SELECT DISTINCT "courseId", "moduleId" FROM "CourseItem" WHERE "itemType" = 'MODULE' AND "moduleId" IS NOT NULL
) AS ci
LEFT JOIN (
  SELECT "moduleId", MAX("versionMajor") AS "major" FROM "ModuleVersion" GROUP BY "moduleId"
) AS mx ON mx."moduleId" = ci."moduleId"
WHERE NOT EXISTS (
  SELECT 1 FROM "CourseModuleRequirement" AS r WHERE r."courseId" = ci."courseId" AND r."moduleId" = ci."moduleId"
)
ON CONFLICT ("courseId", "moduleId") DO NOTHING;

-- 2. Den viste hovedversjonen der feltet er tomt: den aktive versjonens hovedversjon; for en modul arkivert med kurset, versjonen
--    den kommer tilbake med; ellers den høyeste publiserte; ellers kravet. Aldri under kravet. Samme setning som i 3a-utfyllingen.
UPDATE "CourseModuleRequirement" AS r
SET "shownModuleMajor" = GREATEST(
      r."minModuleMajor",
      COALESCE(
        (SELECT mv."versionMajor" FROM "Module" AS m JOIN "ModuleVersion" AS mv ON mv."id" = m."activeVersionId" WHERE m."id" = r."moduleId"),
        (SELECT mv."versionMajor" FROM "Module" AS m JOIN "ModuleVersion" AS mv ON mv."id" = m."activeVersionIdBeforeArchive" WHERE m."id" = r."moduleId"),
        (SELECT MAX(mv."versionMajor") FROM "ModuleVersion" AS mv WHERE mv."moduleId" = r."moduleId" AND mv."publishedAt" IS NOT NULL),
        r."minModuleMajor"
      )
    ),
    "updatedAt" = now()
WHERE r."shownModuleMajor" IS NULL;

-- 3. Påkrevd. Er en rad fortsatt tom, feiler migreringen her, og `prisma migrate deploy` stopper (ingen tom rad blir liggende).
ALTER TABLE "CourseModuleRequirement" ALTER COLUMN "shownModuleMajor" SET NOT NULL;

-- 4. CHECK-en fra `20261111120000_course_module_shown_major` uten `IS NULL OR`, med samme navn. Byttes i én setning, så det aldri
--    finnes et øyeblikk uten den.
ALTER TABLE "CourseModuleRequirement"
  DROP CONSTRAINT IF EXISTS "CourseModuleRequirement_shown_not_below_min",
  ADD CONSTRAINT "CourseModuleRequirement_shown_not_below_min" CHECK ("shownModuleMajor" >= "minModuleMajor");
