-- #1177 skive 1 (doc/design/PLAN_1177_MODUL_TITTEL_I_UTKASTET.md): tittelen og beskrivelsen hører til modulversjonen.
--
-- Bare tillegg (#811): to valgfrie kolonner, fylt fra modulen for alle versjoner som finnes. Gammel kode under utrullingen
-- leser og skriver ikke kolonnene; en versjon den lager i de minuttene, får `title = NULL`, og leseren (`moduleVersionText`)
-- tar da modulens tittel og beskrivelse, slik gammel kode gjorde.

ALTER TABLE "ModuleVersion" ADD COLUMN "title" TEXT;
ALTER TABLE "ModuleVersion" ADD COLUMN "description" TEXT;

UPDATE "ModuleVersion" AS mv
SET "title" = m."title", "description" = m."description"
FROM "Module" AS m
WHERE mv."moduleId" = m."id";
