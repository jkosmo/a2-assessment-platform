// #1177 skive 3: det redigereren og lista sender med lagringen og «Døp om» (konfliktsjekken, 409 `module_changed`).
import { describe, expect, it } from "vitest";
import { moduleRevisionFromBundle, moduleRevisionFromRow } from "../../public/static/module-revision.js";

describe("moduleRevisionFromBundle", () => {
  it("det nyeste versjonsnummeret (ikke det første i lista) og den lagrede tittelen", () => {
    const bundle = { module: { storedTitle: '{"nb":"Tittel"}' }, versions: { moduleVersions: [{ versionNo: 2 }, { versionNo: 5 }, { versionNo: 3 }] } };
    expect(moduleRevisionFromBundle(bundle)).toEqual({ expectedVersionNo: 5, expectedTitle: '{"nb":"Tittel"}' });
  });
  it("uten versjoner: 0; uten lagret tittel (eldre tjener): bare nummeret", () => {
    expect(moduleRevisionFromBundle({ module: {}, versions: { moduleVersions: [] } })).toEqual({ expectedVersionNo: 0 });
  });
  it("uten bundel (en modul som ikke finnes ennå): ingenting, så lagringen går som før", () => {
    expect(moduleRevisionFromBundle(null)).toEqual({});
  });
});

describe("moduleRevisionFromRow", () => {
  it("radens nyeste nummer og lagrede tittel", () => {
    expect(moduleRevisionFromRow({ latestVersionNo: 4, storedTitle: "Navn" })).toEqual({ expectedVersionNo: 4, expectedTitle: "Navn" });
  });
  it("en rad uten versjoner: 0", () => {
    expect(moduleRevisionFromRow({ latestVersionNo: null })).toEqual({ expectedVersionNo: 0 });
  });
});
