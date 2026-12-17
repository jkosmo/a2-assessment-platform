// #1177 skive 2 (produkteier 28.11): administratorens rapporter og vurderingskøene viser den nyeste publiserte versjonens tittel,
// ikke modulens arbeidstittel (som kan holde en upublisert omdøping). Uten publisert versjon, eller med en versjon gammel kode
// laget (`title === null`), er modulens tittel reserven.
import { describe, expect, it } from "vitest";
import { publishedModuleTextSelect, publishedModuleTitle } from "../../src/modules/content/moduleTitle.js";

const working = { title: "Arbeidstittel (upublisert omdøping)", description: "Utkastets beskrivelse" };

describe("publishedModuleTitle", () => {
  it("den nyeste publiserte versjonens tittel vinner over modulens arbeidstittel", () => {
    expect(publishedModuleTitle({ ...working, versions: [{ title: "Publisert tittel", description: "Publisert" }] })).toBe("Publisert tittel");
  });

  it("ingen publisert versjon: modulens tittel", () => {
    expect(publishedModuleTitle({ ...working, versions: [] })).toBe(working.title);
  });

  it("en versjon uten tittel (gammel kode): modulens tittel", () => {
    expect(publishedModuleTitle({ ...working, versions: [{ title: null, description: "Gammel" }] })).toBe(working.title);
  });

  it("utvalget gir den nyeste publiserte versjonen først, og bare den", () => {
    expect(publishedModuleTextSelect.versions).toMatchObject({
      where: { publishedAt: { not: null } },
      orderBy: { versionNo: "desc" },
      take: 1,
    });
  });
});
