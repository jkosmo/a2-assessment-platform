-- #1201 skive B (doc/design/PLAN_1201.md): en hovedversjon av et kurs kan angres innen én time.
--
-- Ren utvidelse: én kolonne som kan være tom. Raden for en ny hovedversjon bærer det som trengs for å sette kurset tilbake
-- (versjonen før, kravene som ble hevet, og raden for versjonen som sluttet). Rader som finnes, står tomme og kan ikke angres.
-- En eldre container under utrullingen skriver ikke kolonnen; hovedversjonen den lager, har da ingen angreknapp.
-- Tilbakerulling: kolonnen kan stå.
ALTER TABLE "CourseVersion" ADD COLUMN IF NOT EXISTS "undoJson" TEXT;
