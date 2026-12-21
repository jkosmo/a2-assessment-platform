import { describe, expect, it, vi } from "vitest";
import {
  OVER_COURSE_KEY,
  OVER_LIST_KEY,
  courseIsDirectlyBelow,
  goBackToCourse,
  isOverCourse,
  isOverList,
  markIfOverCourse,
  markIfOverListPage,
  mayCreateMarker,
  navigationType,
  pageIsDirectlyBelow,
  returnToFromSearch,
  safeReturnTo,
} from "../../public/static/return-to.js";
import { safeReturnTo as fromSectionsState } from "../../public/static/admin-content-sections-state.js";
import { hrefWithTab, hrefWithoutTab, tabFromSearch, tabUrlName } from "../../public/static/form-page.js";

// #1170: produsentens tilbake fører dit man kom fra, og fanen står i adressen. Historikken selv (history.back, popstate) prøves
// i nettleseren (test/e2e/producer-navigation-1170.spec.ts); her de rene reglene.

const ORIGIN = "https://app.example";
const KURS = "/admin-content/courses/k1";

describe("#1170 — én kontroll av opphavet", () => {
  it("seksjonen og modulen bruker samme funksjon (sections-state eksporterer den videre)", () => {
    expect(fromSectionsState).toBe(safeReturnTo);
  });

  it("returnTo leses fra søket og kontrolleres", () => {
    expect(returnToFromSearch(`?id=s1&returnTo=${encodeURIComponent(KURS)}`)).toBe(KURS);
    // Det modulens gamle kontroll slapp gjennom: en sti som løses ut av forfatterflaten.
    expect(returnToFromSearch(`?returnTo=${encodeURIComponent("/admin-content/../login")}`)).toBeNull();
    expect(returnToFromSearch("?returnTo=https%3A%2F%2Fondsinnet.example")).toBeNull();
    expect(returnToFromSearch("")).toBeNull();
  });
});

describe("#1170 — ligger kurset rett under?", () => {
  const base = { returnTo: KURS, referrer: `${ORIGIN}${KURS}`, origin: ORIGIN, historyLength: 3 };

  it("ja, når forrige side var samme kurs og fanen har historikk", () => {
    expect(courseIsDirectlyBelow(base)).toBe(true);
    // Søket og fanen på kurset teller ikke.
    expect(courseIsDirectlyBelow({ ...base, referrer: `${ORIGIN}${KURS}?tab=settings` })).toBe(true);
  });

  it("nei i en ny fane (Ctrl-klikk): ingen historikk å gå tilbake i", () => {
    expect(courseIsDirectlyBelow({ ...base, historyLength: 1 })).toBe(false);
  });

  it("nei når forrige side var noe annet, et annet kurs, en annen vert, eller ingen", () => {
    expect(courseIsDirectlyBelow({ ...base, referrer: `${ORIGIN}/admin-content/courses/k2` })).toBe(false);
    expect(courseIsDirectlyBelow({ ...base, referrer: `${ORIGIN}/admin-content/sections` })).toBe(false);
    expect(courseIsDirectlyBelow({ ...base, referrer: `https://annen.example${KURS}` })).toBe(false);
    expect(courseIsDirectlyBelow({ ...base, referrer: "" })).toBe(false);
    expect(courseIsDirectlyBelow({ ...base, returnTo: null })).toBe(false);
  });
});

/** Et lite vindu med historikk: `entries` og `index`, som nettleserens. */
function fakeWindow({ referrer = "", length = 2, state = null, navType = "navigate", href = `${ORIGIN}/admin-content/sections?id=s1&returnTo=${encodeURIComponent(KURS)}` } = {}) {
  const win = {
    document: { referrer },
    location: { origin: ORIGIN, href },
    performance: { getEntriesByType: (kind) => (kind === "navigation" && navType ? [{ type: navType }] : []) },
    history: {
      state,
      length,
      back: vi.fn(),
      replaceState: vi.fn((next, _title, url) => { win.history.state = next; win.location.href = String(url); }),
    },
  };
  return win;
}

describe("#1170 — merket på oppføringen", () => {
  it("bare en ny navigering lager et nytt merke; oppfriskning og fram/tilbake gjør det ikke (QA-porten 2.201.0)", () => {
    expect(navigationType(fakeWindow({ navType: "back_forward" }))).toBe("back_forward");
    expect(navigationType({})).toBeNull();
    expect(mayCreateMarker("navigate")).toBe(true);
    for (const navType of ["back_forward", "reload", "prerender", null]) {
      expect(mayCreateMarker(navType)).toBe(false);
      const kurs = fakeWindow({ referrer: `${ORIGIN}${KURS}`, navType });
      expect(markIfOverCourse(KURS, kurs)).toBe(false);
      expect(kurs.history.replaceState).not.toHaveBeenCalled();
      const liste = fakeWindow({ referrer: `${ORIGIN}/admin-content/courses`, href: `${ORIGIN}${KURS}`, navType });
      expect(markIfOverListPage("/admin-content/courses", liste)).toBe(false);
      expect(liste.history.replaceState).not.toHaveBeenCalled();
    }
  });

  it("et merke som alt står, gjelder også etter en oppfriskning eller fram/tilbake", () => {
    expect(markIfOverCourse(KURS, fakeWindow({ navType: "reload", state: { [OVER_COURSE_KEY]: KURS } }))).toBe(true);
    expect(markIfOverListPage("/admin-content/courses", fakeWindow({ navType: "back_forward", state: { [OVER_LIST_KEY]: true } }))).toBe(true);
  });

  it("merkes når kurset ligger rett under, og eksisterende tilstand står", () => {
    const win = fakeWindow({ referrer: `${ORIGIN}${KURS}`, state: { annet: 1 } });
    expect(markIfOverCourse(KURS, win)).toBe(true);
    expect(win.history.state).toEqual({ annet: 1, [OVER_COURSE_KEY]: KURS });
    expect(isOverCourse(KURS, win)).toBe(true);
    // Et annet kurs er ikke det som ligger under.
    expect(isOverCourse("/admin-content/courses/k2", win)).toBe(false);
  });

  it("merket overlever en oppfriskning (referrer kan da være hva som helst)", () => {
    const win = fakeWindow({ referrer: "", state: { [OVER_COURSE_KEY]: KURS } });
    expect(markIfOverCourse(KURS, win)).toBe(true);
    expect(win.history.replaceState).not.toHaveBeenCalled();
  });

  it("merkes ikke i en ny fane eller fra et annet sted — kontrollcase", () => {
    const nyFane = fakeWindow({ referrer: `${ORIGIN}${KURS}`, length: 1 });
    expect(markIfOverCourse(KURS, nyFane)).toBe(false);
    expect(nyFane.history.replaceState).not.toHaveBeenCalled();
    const bokmerke = fakeWindow({ referrer: "" });
    expect(markIfOverCourse(KURS, bokmerke)).toBe(false);
    expect(markIfOverCourse(null, fakeWindow({ referrer: `${ORIGIN}${KURS}` }))).toBe(false);
  });

  it("kurset og modulen: lista (egen side) rett under merkes; ny fane og en annen forrige side gjør det ikke", () => {
    const fraLista = fakeWindow({ referrer: `${ORIGIN}/admin-content/courses?filter=published`, href: `${ORIGIN}${KURS}` });
    expect(markIfOverListPage("/admin-content/courses", fraLista)).toBe(true);
    expect(fraLista.history.state).toEqual({ [OVER_LIST_KEY]: true });
    expect(isOverList(fraLista)).toBe(true);
    const nyFane = fakeWindow({ referrer: `${ORIGIN}/admin-content/courses`, length: 1 });
    expect(markIfOverListPage("/admin-content/courses", nyFane)).toBe(false);
    const fraModul = fakeWindow({ referrer: `${ORIGIN}/admin-content/module/m1/conversation` });
    expect(markIfOverListPage("/admin-content", fraModul)).toBe(false);
    expect(pageIsDirectlyBelow({ path: "/admin-content", referrer: `${ORIGIN}/admin-content`, origin: ORIGIN, historyLength: 2 })).toBe(true);
  });

  it("lista rett under leses fra sitt eget merke", () => {
    expect(isOverList(fakeWindow({ state: { [OVER_LIST_KEY]: true } }))).toBe(true);
    expect(isOverList(fakeWindow({ state: {} }))).toBe(false);
    expect(isOverList(fakeWindow({ state: null }))).toBe(false);
  });
});

describe("#1170 — tilbake til kurset", () => {
  it("går ett steg tilbake når kurset ligger rett under (som nettleserens tilbake)", () => {
    const win = fakeWindow({ state: { [OVER_COURSE_KEY]: KURS } });
    goBackToCourse(KURS, win);
    expect(win.history.back).toHaveBeenCalledTimes(1);
    expect(win.location.href).not.toBe(KURS);
  });

  it("ellers til kurset med en ny oppføring — kontrollcase", () => {
    const win = fakeWindow({ state: null });
    goBackToCourse(KURS, win);
    expect(win.history.back).not.toHaveBeenCalled();
    expect(win.location.href).toBe(KURS);
  });
});

describe("#1170 — fanen i adressen (form-page.js)", () => {
  const KURSFANER = ["rediger", "innstillinger"];
  const SEKSJONSFANER = ["rediger", "forhandsvisning", "innstillinger"];
  const MODULFANER = ["edit", "preview", "settings"];

  it("de norske interne navnene oversettes til modulens", () => {
    expect(tabUrlName("rediger")).toBe("edit");
    expect(tabUrlName("forhandsvisning")).toBe("preview");
    expect(tabUrlName("innstillinger")).toBe("settings");
    expect(tabUrlName("settings")).toBe("settings");
  });

  it("adressen gir fanen; ingen eller ukjent verdi gir første fane", () => {
    expect(tabFromSearch("?id=s1&tab=settings", SEKSJONSFANER)).toBe("innstillinger");
    expect(tabFromSearch("?tab=preview", SEKSJONSFANER)).toBe("forhandsvisning");
    expect(tabFromSearch("?tab=settings", MODULFANER)).toBe("settings");
    expect(tabFromSearch("", KURSFANER)).toBe("rediger");
    expect(tabFromSearch("?tab=preview", KURSFANER)).toBe("rediger");
    expect(tabFromSearch("?tab=tull", MODULFANER)).toBe("edit");
    // Det interne navnet er ikke adressens.
    expect(tabFromSearch("?tab=innstillinger", KURSFANER)).toBe("rediger");
  });

  it("skriver fanen inn, og første fane står uten parameter", () => {
    expect(hrefWithTab("/admin-content/courses/k1", "innstillinger", KURSFANER)).toBe("/admin-content/courses/k1?tab=settings");
    expect(hrefWithTab("/admin-content/courses/k1?tab=settings", "rediger", KURSFANER)).toBe("/admin-content/courses/k1");
    expect(hrefWithTab("/admin-content/module/m1/conversation?tab=preview", "settings", MODULFANER)).toBe("/admin-content/module/m1/conversation?tab=settings");
  });

  it("resten av adressen står: returnTo, `?new` uten verdi og `#…`", () => {
    const href = `https://app.example/admin-content/sections?id=s1&returnTo=${encodeURIComponent(KURS)}#main`;
    expect(hrefWithTab(href, "innstillinger", SEKSJONSFANER))
      .toBe(`https://app.example/admin-content/sections?id=s1&returnTo=${encodeURIComponent(KURS)}&tab=settings#main`);
    expect(hrefWithTab("/deltakere/klasser?new", "innstillinger", KURSFANER)).toBe("/deltakere/klasser?new&tab=settings");
    expect(hrefWithoutTab("/deltakere/klasser?id=c1&tab=settings")).toBe("/deltakere/klasser?id=c1");
    expect(hrefWithoutTab("/deltakere/klasser?id=c1")).toBe("/deltakere/klasser?id=c1");
  });
});
