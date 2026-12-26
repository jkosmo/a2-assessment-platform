-- #1204, andre og siste steg: tabellen for e-posten til kurseierne om en ny hovedversjon av en modul fjernes.
--
-- Første steg (2.227.0) sluttet å lage radene og å sende e-posten. Den versjonen kjører i prod på både web og worker fra 26.12.2026,
-- og verken web eller worker der leser eller skriver tabellen. Bare nøytraliseringen etter en kopi fra prod gjorde det, og den kjøres
-- for hånd på stage.
--
-- ⚠️ Etter dette steget kan vi bare gå tilbake til kode fra 2.227.0 eller nyere. Eldre kode skriver raden i samme transaksjon som en ny
-- hovedversjon av en modul, og publiseringen ville feilet.
--
-- Koden kjenner ikke lenger hendelsen `module_major_notice`. Ligger det en igjen i køen, merkes den som levert her, slik 2.227.0 gjorde:
-- ingenting sendes, og den feiler ikke som ukjent type. Kan kjøres på nytt.
UPDATE "OutboxEvent"
SET "status" = 'delivered', "deliveredAt" = (now() AT TIME ZONE 'UTC'), "lockedBy" = NULL, "lockedAt" = NULL, "lastError" = NULL
WHERE "type" = 'module_major_notice' AND "status" = 'pending';

DROP TABLE IF EXISTS "ModuleMajorNotice";
