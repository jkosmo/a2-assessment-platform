-- #1140 etappe 3c (doc/design/PLAN_1140_E3.md, punkt 5): e-posten til kursets eiere når en modul i kurset får en ny hovedversjon.
--
-- Utvidelse, trygg under rullering: én ny tabell. Ingen gammel container leser eller skriver den, og ingen rader lages her —
-- radene lages når en hovedversjon publiseres, fra 2.210.0. Kan kjøres på nytt (`IF NOT EXISTS`, og fremmednøklene bare når de
-- mangler). Tilbakerulling: koden til 2.209.0; tabellen kan stå (ingen leser den).
CREATE TABLE IF NOT EXISTS "ModuleMajorNotice" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "moduleId" TEXT NOT NULL,
    "versionMajor" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "reason" TEXT,
    "queuedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "bundledIntoId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ModuleMajorNotice_pkey" PRIMARY KEY ("id")
);

-- Raden e-posten ble slått sammen med (én e-post per kurs og eier). For en base der tabellen fantes uten kolonnen.
ALTER TABLE "ModuleMajorNotice" ADD COLUMN IF NOT EXISTS "bundledIntoId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "ModuleMajorNotice_courseId_moduleId_versionMajor_userId_key" ON "ModuleMajorNotice"("courseId", "moduleId", "versionMajor", "userId");

CREATE INDEX IF NOT EXISTS "ModuleMajorNotice_status_createdAt_idx" ON "ModuleMajorNotice"("status", "createdAt");

CREATE INDEX IF NOT EXISTS "ModuleMajorNotice_moduleId_idx" ON "ModuleMajorNotice"("moduleId");

CREATE INDEX IF NOT EXISTS "ModuleMajorNotice_userId_idx" ON "ModuleMajorNotice"("userId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ModuleMajorNotice_courseId_fkey') THEN
    ALTER TABLE "ModuleMajorNotice" ADD CONSTRAINT "ModuleMajorNotice_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ModuleMajorNotice_moduleId_fkey') THEN
    ALTER TABLE "ModuleMajorNotice" ADD CONSTRAINT "ModuleMajorNotice_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES "Module"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ModuleMajorNotice_userId_fkey') THEN
    ALTER TABLE "ModuleMajorNotice" ADD CONSTRAINT "ModuleMajorNotice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
