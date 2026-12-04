-- #1140 etappe 3a (doc/design/PLAN_1140_E3.md, punkt 1, «Vendingen»): hvert kurs står på en hovedversjon av hver modul det har.
--
-- Bare data, ingen skjemaendring (utvidelse, trygg under rullering). Begge delene kan kjøres på nytt: de rører bare rader som
-- mangler (`NOT EXISTS`, `IS NULL`). Etter dette viser hvert kurs det samme som før, låst: den aktive versjonens hovedversjon.
--
-- Tilbakerulling til 2.206.x: `UPDATE "CourseModuleRequirement" SET "shownModuleMajor" = NULL;` gir oppførselen fra før (tomt =
-- følger modulens nyeste). Radene fra del 1 kan stå: de er det `syncModuleRequirements` ville laget.

-- 1. Moduler i et kurs UTEN kravrad får en: krav og vist = modulens nåværende hovedversjon (den høyeste med nummer, ellers 1),
--    som `syncModuleRequirements` gir en ny modul i kurset. Ellers ville de fulgt modulens nyeste for alltid. Uten rad teller
--    ingen bestått i kurset (`passCountsForCourse`); med rad teller beståtte på nåværende hovedversjon. Telles på stage-kopien
--    først (doc/design/PLAN_1140_E3.md).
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
-- En gammel container kan legge den samme modulen i det samme kurset mens migreringen går (QA-porten 2026-12-04). Uten dette
-- feiler migreringen på den unike nøkkelen, og `prisma migrate deploy` nekter å gå videre før noen retter den for hånd.
ON CONFLICT ("courseId", "moduleId") DO NOTHING;

-- 2. Den viste hovedversjonen der feltet er tomt: den aktive versjonens hovedversjon (det deltakerne får i dag); for en modul
--    arkivert med kurset, versjonen den kommer tilbake med; ellers den høyeste publiserte; ellers kravet. Aldri under kravet
--    (CHECK-en "CourseModuleRequirement_shown_not_below_min").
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
