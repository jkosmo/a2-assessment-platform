-- #1153 (doc/design/PLAN_1153_KOPIER_HUSKER_OPPHAVET.md): en kopi husker elementet den er kopi av.
--
-- Bare tillegg (#811): en valgfri kolonne med fremmednøkkel til samme tabell (ON DELETE SET NULL) og indeks, på Module,
-- CourseSection og Course. Ingen tilbakefylling: opphavet til eksisterende kopier er ikke kjent. Gammel kode under utrullingen
-- leser og skriver ikke kolonnen; en kopi den lager i de minuttene, får ingen kobling (kjent mangel).

ALTER TABLE "Module" ADD COLUMN "copiedFromId" TEXT;
ALTER TABLE "CourseSection" ADD COLUMN "copiedFromId" TEXT;
ALTER TABLE "Course" ADD COLUMN "copiedFromId" TEXT;

CREATE INDEX "Module_copiedFromId_idx" ON "Module"("copiedFromId");
CREATE INDEX "CourseSection_copiedFromId_idx" ON "CourseSection"("copiedFromId");
CREATE INDEX "Course_copiedFromId_idx" ON "Course"("copiedFromId");

ALTER TABLE "Module" ADD CONSTRAINT "Module_copiedFromId_fkey" FOREIGN KEY ("copiedFromId") REFERENCES "Module"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CourseSection" ADD CONSTRAINT "CourseSection_copiedFromId_fkey" FOREIGN KEY ("copiedFromId") REFERENCES "CourseSection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Course" ADD CONSTRAINT "Course_copiedFromId_fkey" FOREIGN KEY ("copiedFromId") REFERENCES "Course"("id") ON DELETE SET NULL ON UPDATE CASCADE;
