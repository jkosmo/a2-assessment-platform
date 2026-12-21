// 2.220.0: skillets versjon skal være synlig der folk og agenter faktisk ser den, og den skal følge package.json uten at
// noen må huske det. Tallet står tre steder (beskrivelsen ChatGPTs ferdighetsoversikt viser, hovedteksten agenten leser,
// og SKILL_VERSION som stemples i importfila), og zip-fila pakkes av de samme filene.
//
// Testene her er porten i CI: `prebuild` skriver ikke i CI, så en versjon som er økt uten at skillet fulgte med, gir rødt.

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error — .mjs-skript brukt som bibliotek
import { SKILL_VERSION_TARGETS, buildSync, readSkillVersion, syncSkillVersion } from "../../scripts/sync-skill-version.mjs";
// @ts-expect-error — .mjs-skript brukt som bibliotek
import { buildSkillZip, readZipSkillVersions } from "../../scripts/package-authoring-skill.mjs";
import { SKILL_VERSION, skillProvenance } from "../../skills/a2-authoring-api/scripts/skill-provenance.mjs";

const ROT = path.resolve(__dirname, "../..");
const SKILL = path.join(ROT, "skills", "a2-authoring-api");
const pkg = JSON.parse(readFileSync(path.join(ROT, "package.json"), "utf8")) as { version: string; scripts: Record<string, string> };

type Target = { key: string; file: string; found: string | null; changed: boolean };

const rydd: string[] = [];
afterAll(() => {
  for (const mappe of rydd) rmSync(mappe, { recursive: true, force: true });
});

/** En kopi av de to filene med merkene, ved siden av en package.json med et annet tall. */
function kopiMedVersjon(version: string, linjeskift: "\n" | "\r\n" = "\n") {
  const rot = mkdtempSync(path.join(tmpdir(), "skill-version-"));
  rydd.push(rot);
  const skill = path.join(rot, "skills", "a2-authoring-api");
  mkdirSync(path.join(skill, "scripts"), { recursive: true });
  writeFileSync(path.join(rot, "package.json"), JSON.stringify({ version }));
  for (const fil of ["SKILL.md", "scripts/skill-provenance.mjs"]) {
    const tekst = readFileSync(path.join(SKILL, fil), "utf8").replaceAll("\r\n", "\n");
    writeFileSync(path.join(skill, fil), linjeskift === "\n" ? tekst : tekst.replaceAll("\n", "\r\n"));
  }
  return { rot, skill };
}

describe("skillets versjon følger package.json", () => {
  it("står likt alle tre steder i repoet — kontrollcase: tre steder er lest", async () => {
    const { version, targets } = (await syncSkillVersion({ write: false })) as { version: string; targets: Target[] };
    expect(version).toBe(pkg.version);
    expect(targets.map((t) => t.key)).toEqual(["description", "body", "provenance"]);
    for (const t of targets) expect(t.found, `${t.file} (${t.key}) — kjør npm run skill:sync`).toBe(pkg.version);
    expect(SKILL_VERSION).toBe(pkg.version);
    expect(skillProvenance().toolVersion).toBe(pkg.version);
  });

  it("beskrivelsen BEGYNNER med versjonen, så den synes i ferdighetsoversikten uten å åpne skillet", () => {
    const forside = readFileSync(path.join(SKILL, "SKILL.md"), "utf8").replaceAll("\r\n", "\n");
    expect(forside).toMatch(new RegExp(`^description: >\\n  v${pkg.version.replaceAll(".", "\\.")} – Builds draft courses`, "m"));
    // Det tekniske navnet er uendret: et nytt navn ville gitt en ny ferdighet i stedet for en oppdatering.
    expect(forside).toMatch(/^name: a2-authoring-api$/m);
  });

  it("hovedteksten sier versjonen og hva agenten gjør med den", () => {
    const forside = readFileSync(path.join(SKILL, "SKILL.md"), "utf8").replaceAll("\r\n", "\n");
    const start = forside.indexOf("\n## Version\n");
    const slutt = forside.indexOf("\n## ", start + 1);
    expect(start, "fant ikke avsnittet «Version»").toBeGreaterThan(0);
    const avsnitt = forside.slice(start, slutt);
    expect(avsnitt).toContain(`This is **a2-authoring-api v${pkg.version}**.`);
    expect(avsnitt).toMatch(/Asked which version you are/);
    expect(avsnitt).toMatch(/Never assume the `main` branch is the right version/);
    expect(avsnitt).toMatch(/On a mismatch, tell the author both numbers and wait/);
    expect(avsnitt).toMatch(/When you deliver an import file, say which skill version produced it/);
  });

  it("en versjonsøkning skrives inn alle tre steder, og en ny kjøring endrer ingenting", async () => {
    const { rot, skill } = kopiMedVersjon("9.8.7");
    const forste = (await syncSkillVersion({ write: true, skillDir: skill, root: rot })) as { targets: Target[] };
    expect(forste.targets.every((t) => t.changed)).toBe(true);

    const forside = readFileSync(path.join(skill, "SKILL.md"), "utf8");
    const stempel = readFileSync(path.join(skill, "scripts/skill-provenance.mjs"), "utf8");
    expect(forside).toContain("  v9.8.7 – Builds draft courses");
    expect(forside).toContain("This is **a2-authoring-api v9.8.7**.");
    expect(stempel).toContain('export const SKILL_VERSION = "9.8.7";');
    // Bare tallene er byttet: ingenting annet i filene er rørt.
    const original = readFileSync(path.join(SKILL, "SKILL.md"), "utf8").replaceAll("\r\n", "\n");
    expect(forside.replaceAll("9.8.7", pkg.version)).toBe(original);

    const andre = (await syncSkillVersion({ write: true, skillDir: skill, root: rot })) as { targets: Target[] };
    expect(andre.targets.every((t) => !t.changed && t.found === "9.8.7")).toBe(true);
  });

  it("uten `write` skrives ingenting, men avviket meldes", async () => {
    const { rot, skill } = kopiMedVersjon("9.8.7");
    const for_ = readFileSync(path.join(skill, "SKILL.md"), "utf8");
    const svar = (await syncSkillVersion({ write: false, skillDir: skill, root: rot })) as { targets: Target[] };
    expect(svar.targets.map((t) => t.changed)).toEqual([true, true, true]);
    expect(readFileSync(path.join(skill, "SKILL.md"), "utf8")).toBe(for_);
  });

  it("virker på en utsjekk med Windows-linjeskift, og beholder dem", async () => {
    const { rot, skill } = kopiMedVersjon("9.8.7", "\r\n");
    await syncSkillVersion({ write: true, skillDir: skill, root: rot });
    const forside = readFileSync(path.join(skill, "SKILL.md"), "utf8");
    expect(forside).toContain("description: >\r\n  v9.8.7 – Builds");
    expect(forside.replaceAll("\r\n", "").includes("\n")).toBe(false);
  });

  it("et merke som er fjernet for hånd, gir feil i stedet for en stille halv synkronisering", async () => {
    const { rot, skill } = kopiMedVersjon("9.8.7");
    const fil = path.join(skill, "SKILL.md");
    writeFileSync(fil, readFileSync(fil, "utf8").replace("This is **a2-authoring-api v", "This is a2-authoring-api v"));
    await expect(syncSkillVersion({ write: true, skillDir: skill, root: rot })).rejects.toThrow(/body/);
  });
});

describe("zip-fila bærer samme versjon", () => {
  it("de pakkede filene sier versjonen i package.json — kontrollcase: en gammel mappe gir et annet tall", async () => {
    const zip = await buildSkillZip();
    expect(await readZipSkillVersions(zip)).toEqual({ description: pkg.version, body: pkg.version, provenance: pkg.version });

    const { skill } = kopiMedVersjon("9.8.7");
    cpSync(path.join(SKILL, "SKILL.md"), path.join(skill, "SKILL.md"));
    const gammel = readFileSync(path.join(skill, "scripts/skill-provenance.mjs"), "utf8").replace(`"${pkg.version}"`, '"1.2.3"');
    writeFileSync(path.join(skill, "scripts/skill-provenance.mjs"), gammel);
    expect((await readZipSkillVersions(await buildSkillZip(skill))).provenance).toBe("1.2.3");
  });

  it("hvert merke leses med samme regel i mappa og i zip-fila", () => {
    const forside = readFileSync(path.join(SKILL, "SKILL.md"), "utf8");
    const merker = (SKILL_VERSION_TARGETS as { key: string; file: string }[]).filter((t) => t.file === "SKILL.md");
    expect(merker.map((t) => readSkillVersion(t, forside))).toEqual([pkg.version, pkg.version]);
  });
});

describe("byggesteget stopper aldri et bygg", () => {
  it("i CI skrives ingenting — testene over er porten der", async () => {
    const { rot, skill } = kopiMedVersjon("9.8.7");
    const for_ = readFileSync(path.join(skill, "SKILL.md"), "utf8");
    expect(await buildSync({ env: { CI: "true" }, skillDir: skill, root: rot })).toBe("ci");
    expect(readFileSync(path.join(skill, "SKILL.md"), "utf8")).toBe(for_);
  });

  it("lokalt skrives tallet inn, og neste bygg endrer ingenting", async () => {
    const { rot, skill } = kopiMedVersjon("9.8.7");
    expect(await buildSync({ env: {}, skillDir: skill, root: rot })).toBe("synced");
    expect(readFileSync(path.join(skill, "scripts/skill-provenance.mjs"), "utf8")).toContain('SKILL_VERSION = "9.8.7"');
    expect(await buildSync({ env: {}, skillDir: skill, root: rot })).toBe("unchanged");
  });

  it("mangler skillmappa (et bygg uten skills/), hoppes det over uten feil", async () => {
    const { rot } = kopiMedVersjon("9.8.7");
    expect(await buildSync({ env: {}, skillDir: path.join(rot, "finnes-ikke"), root: rot })).toBe("skipped");
  });
});

describe("synkroniseringen er koblet inn i det som alt kjøres", () => {
  it("bygget, pakkingen og `npm version` kaller den", () => {
    // Importen tåler at skriptet mangler (et bygg som bare har med src/): da skjer ingenting, og bygget går videre.
    expect(pkg.scripts.prebuild).toBe("node -e \"import('./scripts/sync-skill-version.mjs').then(m=>m.buildSync(),()=>{})\"");
    expect(pkg.scripts["skill:sync"]).toBe("node scripts/sync-skill-version.mjs");
    expect(pkg.scripts.version).toContain("node scripts/sync-skill-version.mjs");
    const pakking = readFileSync(path.join(ROT, "scripts/package-authoring-skill.mjs"), "utf8");
    expect(pakking).toMatch(/await syncSkillVersion\(\{ write: true \}\)/);
  });
});
