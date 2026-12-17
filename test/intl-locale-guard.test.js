import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ─────────────────────────────────────────────────────────────────────────────
// DEKNINGSVAKT (#1199): språket til Intl går gjennom `intlLocale` (static/format-display.js).
//
// Chromium kjenner ikke «nn» i Intl og faller tilbake til amerikansk: kursbeviset sto som «December 11, 2026» på
// nynorsk, tall som «1,234.5», og æ, ø og å ble sortert som a og o. `intlLocale` gjør «nn» om til «nb».
//
// 2.210.1 rettet de felles hjelperne, men ikke stedene som kalte Intl selv (#1185 rettet bare slettedatoen). Feilen ble
// funnet ett sted om gangen fordi enhets- og DOM-testene kjører i Node, og Node kjenner «nn». Derfor en vakt som leser
// koden: et Intl-kall, `toLocale*String` eller `localeCompare` som får brukerens språk, skal få det gjennom `intlLocale`.
//
// Hva vakta ikke ser: et kall der språket står på neste linje. Den leser én linje om gangen.
// ─────────────────────────────────────────────────────────────────────────────

const PUBLIC = fileURLToPath(new URL("../public", import.meta.url));
const EXEMPT = ["static/vendor/"];

const CALL = /(\bIntl\.\w+\s*\(|\.toLocale(?:Date|Time)?String\s*\(|\.localeCompare\s*\()/;
const USER_LOCALE = /\b(currentLocale|locale|getLocale|lang|language)\b/;
const KOMMENTAR = /^\s*(\/\/|\*|\/\*)/;

// Linjer som bruker språket, men aldri sender «nn» videre. Hver med grunn; en oppføring som ikke treffer noe lenger,
// feiler (se testen nederst).
const ALLOWED = [
  {
    rel: "static/admin-content-settings-tab.js",
    contains: 'ctx.currentLocale === "en-GB" ? "en-GB" : "nb-NO"',
    reason: "velger selv mellom en-GB og nb-NO",
  },
  {
    rel: "static/content-status-badge.js",
    contains: 'english ? locale : "nb"',
    reason: "sender språket bare når det er engelsk, ellers nb",
  },
];

function walk(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : entry.endsWith(".js") ? [full] : [];
  });
}

const files = walk(PUBLIC)
  .map((file) => ({ rel: file.slice(PUBLIC.length + 1).replace(/\\/g, "/"), src: readFileSync(file, "utf8") }))
  .filter(({ rel }) => !EXEMPT.some((prefix) => rel.startsWith(prefix)));

function intlLines() {
  const out = [];
  for (const { rel, src } of files) {
    src.split("\n").forEach((text, index) => {
      if (KOMMENTAR.test(text) || !CALL.test(text) || !USER_LOCALE.test(text)) return;
      out.push({ rel, line: index + 1, text });
    });
  }
  return out;
}

describe("språket til Intl går gjennom intlLocale (#1199)", () => {
  const lines = intlLines();

  it("finner kallene den skal sjekke", () => {
    // Uten denne er vakta grønn hvis stien er feil. Per 2026-12-11: 16 linjer med intlLocale.
    expect(lines.filter((l) => l.text.includes("intlLocale(")).length).toBeGreaterThan(10);
  });

  it("ingen kall sender brukerens språk rett til Intl", () => {
    const brudd = lines.filter(
      (l) => !l.text.includes("intlLocale(") && !ALLOWED.some((a) => a.rel === l.rel && l.text.includes(a.contains)),
    );
    expect(
      brudd.map((b) => `${b.rel}:${b.line}: ${b.text.trim().slice(0, 120)}`).join("\n"),
      "Chromium kjenner ikke «nn» i Intl. Bruk `intlLocale(...)` fra static/format-display.js rundt språket,\n" +
        "eller de felles hjelperne der (createDateFormatter, createDateTimeFormatter, createNumberFormatter).",
    ).toBe("");
  });

  it("hvert unntak treffer fortsatt en linje", () => {
    const døde = ALLOWED.filter((a) => !lines.some((l) => l.rel === a.rel && l.text.includes(a.contains)));
    expect(døde.map((a) => `${a.rel}: «${a.contains}»`).join("\n"), "Unntaket treffer ikke lenger noe: fjern det.").toBe(
      "",
    );
  });
});
