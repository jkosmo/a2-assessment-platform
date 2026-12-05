-- #1177 skive 3 (doc/design/PLAN_1177_MODUL_TITTEL_I_UTKASTET.md, fra gjennomgangen av skive 2): fyll på nytt.
--
-- Versjoner gammel kode laget i minuttene etter migreringen `20261128220000_module_version_text` (under en utrulling), har
-- `title = NULL`. Etter skive 3 er `Module.title` arbeidstittelen, og reserven i `moduleVersionText` ville da vist en upublisert
-- omdøping for slike versjoner. Denne fyllingen kjøres i en LATERE utrulling enn den første, som #1163 gjorde for seksjoner:
-- da har ingen gammel kode lenger skrevet versjoner. Samme regel som første fylling; bare rader uten tittel. Kan kjøres på nytt.

UPDATE "ModuleVersion" AS mv
SET "title" = m."title", "description" = m."description"
FROM "Module" AS m
WHERE mv."moduleId" = m."id" AND mv."title" IS NULL;
