// #1179 (doc/design/PLAN_1179_FORKAST_UTKAST.md): et versjonsnummer «Forkast utkast» har slettet, brukes aldri på nytt. For en
// seksjon som finnes, deler bare `nextSectionVersionNo` (sectionCommands.ts) ut neste nummer; det leser `discardedUpToVersionNo`.
// Vakta: hver `courseSectionVersion.create` i src/ står i en kjent funksjon, og de to som lager en versjon på en seksjon som finnes,
// bruker funksjonen. En ny vei som regner `versionNo + 1` selv, er rød. (Moduler har én: `getNextVersionNo` i adminContentCommands.ts.)
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(process.cwd(), "src");
function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}
const sources = files(SRC).map((full) => ({ file: path.relative(SRC, full).split(path.sep).join("/"), text: fs.readFileSync(full, "utf8").replace(/\r\n/g, "\n") }));

/** Funksjonen et treff står i: den siste `function navn(` / `async function navn(` før posisjonen. */
function enclosingFunction(text, index) {
  const re = /\n(?:export )?(?:async )?function ([A-Za-z0-9_]+)\(/g;
  let name = null;
  let match;
  while ((match = re.exec(text)) && match.index < index) name = match[1];
  return name;
}

// Ny seksjon (starter på sitt eget nummer) eller en seksjon som finnes (må bruke `nextSectionVersionNo`).
const NEW_SECTION = new Set(["course/sectionCommands.ts#createSection", "adminContent/contentImportService.ts#persistStagedSection"]);
const EXISTING_SECTION = new Set(["course/sectionCommands.ts#writeSectionDraft", "adminContent/contentImportService.ts#appendInactiveSectionVersion"]);

describe("#1179: neste versjonsnummer for en seksjon som finnes", () => {
  it("hver courseSectionVersion.create står i en kjent funksjon; de som lager på en seksjon som finnes, bruker nextSectionVersionNo", () => {
    const seen = [];
    for (const { file, text } of sources) {
      const re = /\.courseSectionVersion\.(create|createMany|upsert)\(/g;
      let match;
      while ((match = re.exec(text))) {
        const key = `${file.replace(/^modules\//, "")}#${enclosingFunction(text, match.index)}`;
        seen.push(key);
        if (EXISTING_SECTION.has(key)) {
          // Selve nummeret i `create` skal komme fra funksjonen: enten kallet, eller en variabel satt fra den i samme funksjon
          // (mutasjonen viste at «kalles et sted i funksjonen» ikke var nok).
          const fn = key.split("#")[1];
          const start = text.lastIndexOf(`function ${fn}(`, match.index);
          const argument = text.slice(match.index, match.index + 600);
          const value = /versionNo:\s*([^,\n]+)/.exec(argument)?.[1]?.trim() ?? "";
          const direct = /^await nextSectionVersionNo\(/.test(value);
          const viaVariable = /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
            && new RegExp(`const ${value} = await nextSectionVersionNo\\(`).test(text.slice(start, match.index));
          expect(direct || viaVariable, `${key}: versionNo (${value}) kommer fra nextSectionVersionNo`).toBe(true);
        }
      }
    }
    expect(seen.sort()).toEqual([...NEW_SECTION, ...EXISTING_SECTION].sort());
  });

  it("KONTROLL: nextSectionVersionNo leser det forkastede nummeret", () => {
    const text = sources.find((s) => s.file === "modules/course/sectionCommands.ts").text;
    const at = text.indexOf("export async function nextSectionVersionNo(");
    expect(text.slice(at, at + 800)).toMatch(/discardedUpToVersionNo/);
  });
});
