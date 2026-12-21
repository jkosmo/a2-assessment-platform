import { describe, expect, it } from "vitest";
import { coursesToOffer, isActiveCourse } from "../../public/static/course-option-filter.js";

// 2.202.0: kursvelgerne på Resultater og Status viser som standard bare aktive kurs (publisert, ikke arkivert).
const KURS = [
  { id: "a", published: true, archived: false },
  { id: "u", published: false, archived: false },
  { id: "x", published: false, archived: true },
  { id: "px", published: true, archived: true },
  { id: "gammel" }, // svar uten feltene: regnes som aktivt
];

describe("coursesToOffer", () => {
  it("gir bare aktive kurs som standard, i serverens rekkefølge", () => {
    expect(coursesToOffer(KURS).map((c) => c.id)).toEqual(["a", "gammel"]);
  });

  it("gir alle med avkrysningen", () => {
    expect(coursesToOffer(KURS, { showAll: true }).map((c) => c.id)).toEqual(["a", "u", "x", "px", "gammel"]);
  });

  it("lar et valgt kurs stå selv om det ellers er skjult", () => {
    expect(coursesToOffer(KURS, { selectedId: "x" }).map((c) => c.id)).toEqual(["a", "x", "gammel"]);
  });

  it("tomt valg holder ikke noe kurs igjen", () => {
    expect(coursesToOffer([{ id: "", published: false }], { selectedId: "" })).toEqual([]);
  });

  it("tåler at lista mangler", () => {
    expect(coursesToOffer(undefined)).toEqual([]);
  });
});

describe("isActiveCourse", () => {
  it("arkivert er ikke aktivt, også når det står som publisert", () => {
    expect(isActiveCourse({ published: true, archived: true })).toBe(false);
  });
  it("upublisert er ikke aktivt", () => {
    expect(isActiveCourse({ published: false, archived: false })).toBe(false);
  });
});
