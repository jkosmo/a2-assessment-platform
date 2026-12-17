-- #1179 (doc/design/PLAN_1179_FORKAST_UTKAST.md): «Forkast utkast» for moduler og seksjoner.
--
-- Bare tillegg (#811): det høyeste versjonsnummeret som er forkastet. Den som deler ut neste nummer, leser
-- max(versionNo, discardedUpToVersionNo) + 1, så et forkastet nummer aldri brukes på nytt (en gammel fane som så det, ville ellers
-- passert konfliktsjekken, og revisjonsloggen hatt to versjoner med samme nummer). Gammel kode under utrullingen leser ikke kolonnen;
-- den kan bare dele ut et brukt nummer om noen forkaster i det vinduet (kjent mangel).

ALTER TABLE "Module" ADD COLUMN "discardedUpToVersionNo" INTEGER;
ALTER TABLE "CourseSection" ADD COLUMN "discardedUpToVersionNo" INTEGER;
