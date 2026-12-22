-- #1203, første av to steg: hash-kjeden i revisjonssporet brukes ikke lenger.
--
-- Kolonnene `prevHash` og `payloadHash` blir STÅENDE i dette steget. De fjernes i en senere utrulling, når ingen kjørende
-- kode leser dem (regelen fra #963 og #1005: en kolonne fjernes først i en senere utrulling enn den der koden sluttet å røre den).
--
-- ⚠️ Standardverdi, ikke `DROP NOT NULL`. Under utrullingen kjører gammel og ny kode samtidig (web og worker byttes hver for
-- seg). Ny kode nevner ikke kolonnen og får tom streng. Gammel kode leser `payloadHash` på siste rad før hver skriving, som et
-- påkrevd felt; en tom verdi (NULL) der kunne stoppet all logging i gammel kode. En tom streng leser den som før.
ALTER TABLE "AuditEvent" ALTER COLUMN "payloadHash" SET DEFAULT '';
