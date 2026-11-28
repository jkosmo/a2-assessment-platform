// #1177 skive 1: `title === null` er det ENE merket på en versjon gammel kode laget; da leses tittel og beskrivelse fra modulen.
// En versjon med tittel leses fra seg selv, også med tom beskrivelse (planlesingen: ellers ville et upublisert utkasts beskrivelse
// nådd deltakerne).
import { describe, expect, it } from "vitest";
import { moduleVersionText } from "../../src/modules/content/moduleTitle.js";

const module = { title: "Arbeidstittel", description: "Utkastets beskrivelse" };

describe("moduleVersionText", () => {
  it("en versjon med tittel leses fra seg selv", () => {
    expect(moduleVersionText({ title: "V-tittel", description: "V-beskrivelse" }, module)).toEqual({ title: "V-tittel", description: "V-beskrivelse" });
  });

  it("tom beskrivelse i versjonen er en verdi, ikke en reserve", () => {
    expect(moduleVersionText({ title: "V-tittel", description: null }, module)).toEqual({ title: "V-tittel", description: null });
  });

  it("en versjon uten tittel (gammel kode) leses fra modulen, begge feltene", () => {
    expect(moduleVersionText({ title: null, description: "Gammel" }, module)).toEqual(module);
  });

  it("ingen versjon: modulens", () => {
    expect(moduleVersionText(null, module)).toEqual(module);
    expect(moduleVersionText(undefined, { title: "T", description: null })).toEqual({ title: "T", description: null });
  });

  it("en tom tittel er også en verdi (bare null er merket)", () => {
    expect(moduleVersionText({ title: "", description: "D" }, module)).toEqual({ title: "", description: "D" });
  });
});
