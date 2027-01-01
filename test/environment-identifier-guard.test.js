import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findResourceNames, RESOURCE_NAME_PATTERNS } from "../scripts/azure/public-identifiers.mjs";

// ─────────────────────────────────────────────────────────────────────────────
// DEKNINGSVAKT: A-2s miljøidentifikatorer skal ikke ligge i et OFFENTLIG repo.
//
// Repoet er publisert under GPL-3 så andre kan bruke og bygge videre på plattformen. Det er en
// bevisst beslutning — men det betyr at alt som beskriver VÅRE miljøer må bli liggende lokalt.
//
// ⚠️ Ingen av verdiene er legitimasjon. En tenant-ID kan slås opp offentlig for ethvert domene, og
// en subscription-ID gir ingen tilgang uten autentisering og en RBAC-tildeling. Risikoen er
// AGGREGERINGEN: tenant + abonnement + ressursgruppenavn + produksjonsverter + navnet på
// driftskontoen beskriver målet presist nok til at en phishing-e-post leser som om den kom
// innenfra.
//
// Konsekvensen av at de ikke er hemmeligheter er verdt å si høyt: denne vakta er IKKE en
// sikkerhetsgrense. Havner en ekte nøkkel i repoet, må den ROTERES. Å fjerne den fra `main` er
// teater — verdien ligger i historikken.
//
// Verdiene bor i `doc/ENVIRONMENTS.local.md` (gitignorert), malen i `doc/ENVIRONMENTS.example.md`.
//
// Navn på ressurser finnes på to måter (#1207): etter formen på navnet, som virker i CI, og etter de ekte verdiene i
// den lokale fila, når den finnes. Vakta ser bare filer. Det arbeidsflytene publiserer, tar
// `scripts/azure/mask-public-output.mjs`, med de samme mønstrene.
// ─────────────────────────────────────────────────────────────────────────────

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// GUID-er som er LIKE FOR HELE VERDEN og derfor skal bli liggende. Å plassholde dem ville gjort
// infrastrukturen uleselig for den som gjenbruker prosjektet — og de er ikke våre.
//
// Ny innebygd rolle i bruk? Legg den til her, med navn. At det krever en bevisst handling er
// poenget: da ser den som legger den til at lista finnes.
const WELL_KNOWN = new Map([
  ["4633458b-17de-408a-b874-0445c86b69e6", "Key Vault Secrets User (innebygd rolle)"],
  ["4633458b-17de-408a-b874-0445c86b69e0", "Key Vault Secrets User — skrivefeil i doc/design/334, beholdt for sporbarhet"],
  ["ba92f5b4-2d11-453d-a403-e96b0029c9fe", "Storage Blob Data Contributor (innebygd rolle)"],
  ["f1a07417-d97a-45cb-824c-7a7467783830", "Role Based Access Control Administrator (innebygd rolle)"],
  ["b24988ac-6180-42a0-ab88-20f7382dd24c", "Contributor (innebygd rolle)"],
  ["00000003-0000-0000-c000-000000000000", "Microsoft Graph (velkjent app-ID)"],
]);

// Rene eksempel-/testverdier. `00000000-...-0000000000NN` og liknende er åpenbart syntetiske.
const SYNTHETIC = /^0{8}-0{4}-0{4}-0{4}-0{11}[0-9a-f]$/;

const GUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

// Personidentifiserende driftskontoer. Et generisk `person@a-2.no` i et eksempel er greit.
const OPERATOR_ACCOUNTS = [/\bjko@a-2\.no\b/i, /\bjoakim\.kosmo@gmail\.com\b/i];

// Filtyper der en GUID kan være ekte konfigurasjon. Kildekode og tester er utelatt: der er GUID-er
// nesten alltid fikstureringsdata, og å skanne dem ville gitt støy uten funn.
const SCANNED = /\.(md|ya?ml|ps1|bicep|json|sh)$/i;

const SKIP = [
  "package-lock.json",
  "doc/ENVIRONMENTS.local.md", // gitignorert, men kan ligge i arbeidstreet
  "test/environment-identifier-guard.test.js", // denne fila, som nødvendigvis nevner verdiene
];

// Adressen til stage (fra 2026-11-22 på en egen server, ikke i Azure) skal heller ikke inn i repoet. Den kan ikke skrives
// her, fordi denne fila er sporet. Vakta leser den fra feltet `baseUrl` i den gitignorerte `.stage-service.json`, i denne
// arbeidskopien eller i hovedarbeidskopien (git worktree), og hopper over sjekken der fila mangler, som i CI.
const SHARED_DOMAINS = new Set(["azurewebsites.net", "azure.com", "windows.net", "localhost"]);

/** Denne arbeidskopien, og hovedarbeidskopien når dette er en git worktree: der ligger de lokale filene. */
function localRoots() {
  const roots = [ROOT];
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: ROOT, encoding: "utf8" }).trim();
    roots.push(`${common.replace(/[\\/]+\.git$/, "")}/`);
  } catch {
    // Ikke en git-arbeidskopi: bare ROOT.
  }
  return roots;
}

function localStageHost() {
  for (const root of localRoots()) {
    try {
      const { baseUrl } = JSON.parse(readFileSync(`${root}.stage-service.json`, "utf8"));
      if (typeof baseUrl === "string" && baseUrl.trim()) return new URL(baseUrl.trim()).hostname.toLowerCase();
    } catch {
      // Ingen fil her; prøv neste.
    }
  }
  return null;
}

/** Verdiene i tabellene i den lokale fila, som { name, value }. En GUID gir også de åtte første tegnene. */
function parseLocalValues(markdown) {
  const values = [];
  for (const [, name, cell] of markdown.matchAll(/^\|\s*`<([A-Z0-9_]+)>`\s*\|([^|]*)\|/gm)) {
    const value = (/`([^`]+)`/.exec(cell)?.[1] ?? cell).trim();
    if (value.length < 6) continue; // tom eller «—»
    values.push({ name, value });
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value)) values.push({ name: `${name} (avkortet)`, value: value.slice(0, 8) });
  }
  return values;
}

function localValues() {
  for (const root of localRoots()) {
    try {
      return parseLocalValues(readFileSync(`${root}doc/ENVIRONMENTS.local.md`, "utf8"));
    } catch {
      // Ingen fil her; prøv neste.
    }
  }
  return [];
}

const lineOf = (src, index) => src.slice(0, index).split("\n").length;

/** Kun SPOREDE filer. En lokal, ignorert fil er nettopp der verdiene skal ligge. */
function trackedFiles() {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  return out.split("\0").filter(Boolean);
}

// Alle sporede tekstfiler, også kildekode og tester: et navn havner like gjerne som standardverdi i et skript.
const BINARY = /\.(png|jpe?g|gif|webp|ico|pdf|zip|woff2?|ttf|pptx|docx|xlsx)$/i;

describe("miljøidentifikatorer lekker ikke ut i det offentlige repoet", () => {
  const files = trackedFiles().filter((f) => SCANNED.test(f) && !SKIP.includes(f));
  const sources = [];
  for (const file of trackedFiles().filter((f) => !SKIP.includes(f) && !BINARY.test(f))) {
    try { sources.push({ file, src: readFileSync(`${ROOT}${file}`, "utf8") }); } catch { /* slettet, ikke committet ennå */ }
  }

  it("KONTROLLASSERTION: vakta finner faktisk filer å skanne", () => {
    // ⚠️ Uten denne blir forbudet under grønt av å måle NULL — feiler `git ls-files`, eller endres
    // filtypene, ville vakta bestått uten å dekke noe. Den fella har gitt oss en falsk
    // «47 av 47 er lokalisert» før.
    expect(files.length, "fant ingen sporede filer å skanne — leter vakta riktig sted?")
      .toBeGreaterThan(50);
    expect(sources.length).toBeGreaterThan(500);
  });

  // Oppdiktede navn, med samme form som de ekte.
  const INVENTED = {
    "ressursgruppe": ["rg-eksempel-app-production", "rg-eksempel-app-stg", "rg-eksempel-backup"],
    "Key Vault": ["ek-prd-kv-abc234", "ek-stg-kv-abcdef"],
    "databaseserver": ["eksempel-app-prd-pg-abc234", "eksempel-drill-pg-abcdef", "eksempel-app-prd-pg-restore-202601010000"],
    "lagringskonto": ["ekprdrestoreabc234", "ekstgassetsabcdef"],
    "hvelv for sikkerhetskopi": ["eksempel-app-prd-bkv-abc234"],
    "avkortet ID": ["1a2b3c4d-…", "1a2b3c4d…", "1a2b3c4d-..."],
  };

  it("kjenner igjen hver type navn, og lar plassholdere og vanlige ord være", () => {
    expect(Object.keys(INVENTED).sort()).toEqual(RESOURCE_NAME_PATTERNS.map((p) => p.kind).sort());
    for (const [kind, names] of Object.entries(INVENTED)) {
      for (const name of names) expect(findResourceNames(`tekst \`${name}\` tekst`).map((h) => h.kind), name).toEqual([kind]);
    }
    for (const ok of ["<PROD_PG_SERVER>", "daily-pg-policy", "plattform-kv-config", "${appNamePrefix}-${envCode}-pg-${suffix}", "rg-production-do-not-delete", "commit 1a2b3c4d.", "12345678…"]) {
      expect(findResourceNames(ok), ok).toEqual([]);
    }
  });

  it("ingen ressursnavn eller avkortede ID-er i sporede filer", () => {
    // Den ene fila har oppdiktede navn som prøver maskeringen. De ekte verdiene letes det etter der også, i testen under.
    const hits = sources.filter(({ file }) => file !== "test/unit/mask-public-output.test.ts").flatMap(({ file, src }) => findResourceNames(src).map((h) => `${file}:${lineOf(src, h.index)}  ${h.kind}: bruk ${h.placeholder}`));
    expect(hits, `\nNavn på Azure-ressurser i sporede filer:\n${hits.join("\n")}\n\nVerdien hører hjemme i doc/ENVIRONMENTS.local.md.\n`).toEqual([]);
  });

  it("leser navn, verdi og avkortet ID fra tabellene i den lokale fila", () => {
    const text = "| `<A_NAME>` | `rg-noe` |\n| `<AN_ID>` | `1a2b3c4d-0000-0000-0000-000000000000` — merknad |\n| `<PLAIN>` | Uten kode |\n| `<EMPTY>` | — |\n";
    expect(parseLocalValues(text).map((v) => `${v.name}=${v.value}`)).toEqual([
      "A_NAME=rg-noe", "AN_ID=1a2b3c4d-0000-0000-0000-000000000000", "AN_ID (avkortet)=1a2b3c4d", "PLAIN=Uten kode",
    ]);
  });

  const values = localValues();
  it.skipIf(values.length === 0)("ingen av verdiene i den lokale ENVIRONMENTS.local.md står i sporede filer", () => {
    expect(values.length).toBeGreaterThan(20);
    const hits = [];
    for (const { file, src } of sources) {
      const lower = src.toLowerCase();
      for (const { name, value } of values) {
        const i = lower.indexOf(value.toLowerCase());
        if (i >= 0) hits.push(`${file}:${lineOf(src, i)}  <${name}>`);
      }
    }
    expect(hits, `\nVerdier fra doc/ENVIRONMENTS.local.md i sporede filer. Bruk plassholderen som står bak:\n${hits.join("\n")}\n`).toEqual([]);
  });

  it("hver plassholder i bruk er forklart i malen", () => {
    const example = readFileSync(`${ROOT}doc/ENVIRONMENTS.example.md`, "utf8");
    const used = new Set(sources.flatMap(({ src }) => src.match(/<(?:PROD|STAGING|RESTORED|DEPLOY_SP|ENTRA_SYNC|APP_ROLE)_[A-Z0-9_]+>/g) ?? []));
    expect(used.size).toBeGreaterThan(15);
    expect([...used].filter((name) => !example.includes(`| \`${name}\` |`))).toEqual([]);
  });

  it("ingen ukjente GUID-er i sporede filer", () => {
    const hits = [];
    for (const file of files) {
      const src = readFileSync(`${ROOT}${file}`, "utf8");
      for (const m of src.matchAll(GUID)) {
        const guid = m[0].toLowerCase();
        if (WELL_KNOWN.has(guid) || SYNTHETIC.test(guid)) continue;
        const line = src.slice(0, m.index).split("\n").length;
        hits.push(`${file}:${line}  ${guid}`);
      }
    }

    expect(
      hits,
      `\nGUID-er som ikke er velkjente Azure-konstanter:\n${hits.join("\n")}\n\n`
      + "Er dette en av VÅRE identifikatorer: bruk en plassholder (<PROD_SUBSCRIPTION_ID> osv.) og\n"
      + "legg verdien i doc/ENVIRONMENTS.local.md.\n"
      + "Er det en innebygd Azure-rolle eller en velkjent app-ID: legg den i WELL_KNOWN over, MED navn.\n",
    ).toEqual([]);
  });

  it("ingen navngitte driftskontoer i sporede filer", () => {
    const hits = [];
    for (const { file, src } of sources) {
      for (const pattern of OPERATOR_ACCOUNTS) {
        const m = pattern.exec(src);
        if (!m) continue;
        const line = src.slice(0, m.index).split("\n").length;
        hits.push(`${file}:${line}  ${m[0]}`);
      }
    }

    expect(
      hits,
      `\nDriftskontoer i sporede filer:\n${hits.join("\n")}\n\n`
      + "Bruk <PROD_ADMIN_UPN> / <STAGING_ADMIN_UPN>, eller en åpenbart generisk adresse\n"
      + "som person@example.com i et eksempel.\n",
    ).toEqual([]);
  });

  const stageHost = localStageHost();
  it.skipIf(!stageHost)("adressen til stage (fra den lokale .stage-service.json) står ikke i sporede filer", () => {
    // Domenet også, ikke bare vertsnavnet: en annen adresse på samme domene beskriver det samme stedet. Unntatt delte
    // domener, der domenet alene ikke sier noe om oss.
    const domain = stageHost.split(".").slice(-2).join(".");
    const needles = SHARED_DOMAINS.has(domain) ? [stageHost] : [stageHost, domain];
    const hits = [];
    for (const { file, src } of sources) {
      const lower = src.toLowerCase();
      for (const needle of needles) {
        const i = lower.indexOf(needle);
        if (i >= 0) hits.push(`${file}:${src.slice(0, i).split("\n").length}`);
      }
    }
    expect(
      hits,
      `\nAdressen til stage står i sporede filer:\n${hits.join("\n")}\n\n`
      + "Les den fra STAGE_BASE_URL eller .stage-service.json (scripts/test/stage-base-url.mjs), og skriv den i\n"
      + "doc/ENVIRONMENTS.local.md, ikke i repoet.\n",
    ).toEqual([]);
  });

  it("malen finnes, og peker på den lokale fila", () => {
    // Vakta forteller folk å legge verdier i en fil. Finnes ikke malen, er beskjeden en blindvei.
    const example = readFileSync(`${ROOT}doc/ENVIRONMENTS.example.md`, "utf8");
    expect(example).toContain("doc/ENVIRONMENTS.local.md");
    expect(example).toContain("<PROD_SUBSCRIPTION_ID>");
  });
});
