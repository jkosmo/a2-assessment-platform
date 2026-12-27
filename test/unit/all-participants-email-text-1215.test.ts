import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error — ren JS-modul uten typer
import { translations } from "../../public/i18n/admin-content-translations.js";

// #1215 (produkteier 27.12.2026): kurs tildelt «Alle deltakere» gir ingen egen e-post om kurset. Skjermen og rolleguiden lovet det
// motsatte. Testen binder tekstene til regelen: endres regelen, skal tekstene endres i samme slengen.
const les = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");
const INGEN_EPOST: Record<string, RegExp> = {
  "en-GB": /no separate e-mail about the course/,
  nb: /ingen egen e-post om kurset/,
  nn: /ingen eigen e-post om kurset/,
};

describe("#1215 — tekstene om «Alle deltakere» følger e-postregelen", () => {
  it("regelen: systemklassen er ikke med i e-posten om nye kurs", () => {
    expect(les("src/modules/course/courseAssignmentNotice.ts")).toMatch(/JOIN "Class" c\s+ON [^\n]*AND c\."isSystem" = false/);
  });

  it.each(Object.keys(INGEN_EPOST))("teksten i klassen og under «Hvem ser kurset» sier det samme (%s)", (locale) => {
    for (const key of ["classes.systemRequiredNote", "courses.visibilityHelp"]) {
      expect(translations[locale][key], key).toMatch(INGEN_EPOST[locale]);
    }
  });

  it("rolleguiden sier det samme", () => {
    expect(les("doc/roles/admin-content.md")).toMatch(/\| Egen e-post om kurset \| Nei \| Nei /);
  });
});
