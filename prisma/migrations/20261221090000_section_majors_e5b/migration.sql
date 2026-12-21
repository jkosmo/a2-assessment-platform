-- #1140 etappe 5b (doc/design/PLAN_1140_E5.md): seksjoner publiseres som mindre eller hovedversjon, og lesinger telles etter
-- hovedversjonen som ble lest.
--
-- Ren utvidelse. Forutsetter at 5a (2.218.0) er ute: 5a-koden gir tall ved publisering og leser raden per kurs og seksjon, så en
-- 5a-container under utrullingen viser ikke en ny hovedversjon til et kurs som står på en eldre.
-- Tilbakerulling: til 5a (2.218.0) så lenge ingen seksjon har hovedversjon 2. Kolonnen kan stå.

-- 1. Tidsregelen fryses. Radene som finnes nå, bærer kravene om ny lesing som ble stilt før 5b; de står. Nye rader (standard
--    false) leses ikke av tidsregelen: etter 5b er det hovedversjonen av seksjonen som stiller kravet.
ALTER TABLE "CourseVersion" ADD COLUMN IF NOT EXISTS "legacyReadRule" BOOLEAN NOT NULL DEFAULT false;
UPDATE "CourseVersion" SET "legacyReadRule" = true;

-- 2. Radene per kurs og seksjon fylles en gang til (QA-porten på 5a): en container fra før 5a kan ha lagt en seksjon i et kurs
--    under utrullingen av 5a, uten rad. Uten rad følger kurset den levende versjonen, og ville tatt en hovedversjon 2 uten
--    «Ta i bruk». Alle står fortsatt på 1: ingen kode før 5b kan lage en hovedversjon.
INSERT INTO "CourseSectionRequirement" ("id", "courseId", "sectionId", "shownSectionMajor", "minSectionMajor", "createdAt", "updatedAt")
SELECT DISTINCT ON (ci."courseId", ci."sectionId")
  'csr_' || md5(ci."courseId" || ':' || ci."sectionId"), ci."courseId", ci."sectionId", 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "CourseItem" ci
WHERE ci."itemType" = 'SECTION' AND ci."sectionId" IS NOT NULL
ON CONFLICT ("courseId", "sectionId") DO NOTHING;
