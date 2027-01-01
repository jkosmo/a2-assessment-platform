import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ─────────────────────────────────────────────────────────────────────────────
// VAKT: deployen skal alltid verifiseres av en maskin, og porten skal ikke rope ulv.
//
// ⚠️ MÅLT HENDELSE 2026-09-09. Prod-deployen av 2.63.0 lyktes, men jobben feilet — stabilitets-
// sjekken ga opp to minutter for tidlig. Fra kjøringsloggen:
//
//   poll 1–22  (~8 min): gammel container serverte fortsatt forrige versjon
//   poll 23–30 (~5 min): appen svarte ikke i det hele tatt mens ny container startet
//   ga opp 20:27 — /version svarte 2.63.0 klokken 20:29
//
// To ting gikk galt samtidig, og det andre er det alvorlige:
//
//   1. Budsjettet var for stramt for en kald B1-start med migrasjoner ved oppstart.
//   2. Røyktesten sto på `if: success()` og ble derfor HOPPET OVER. En deploy som faktisk hadde
//      lykkes gikk uverifisert av maskinen, nøyaktig i det tilfellet der noe uvanlig skjedde.
//
// Å slå av instrumentet når noe er uvanlig er den verste varianten. En port der rødt betyr «uflaks»
// like ofte som «ekte feil» lærer oss å ignorere den — og da slipper en ekte feil gjennom.
// ─────────────────────────────────────────────────────────────────────────────

const les = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("deployen verifiseres av en maskin, uansett utfall", () => {
  // Begge utrullingene (#1205 del 3): deploy-azure.yml hadde `if: success()` til 2027-01-01, fordi vakta bare leste deploy-app.yml.
  const UTRULLINGER = ["deploy-app.yml", "deploy-azure.yml"];

  it.each(UTRULLINGER)("⚠️ %s: røyktesten kjører alltid — ikke bare når alt gikk bra", (fil) => {
    const yml = les(`../../.github/workflows/${fil}`);
    const linjer = yml.split("\n");

    const steg: { navn: string; betingelse: string | null }[] = [];
    linjer.forEach((linje, i) => {
      if (!linje.includes("name: Post-deploy /healthz smoke test")) return;
      // Betingelsen står rett under navnet, etter eventuelle kommentarer.
      const neste = linjer.slice(i + 1).map((l) => l.trim()).find((l) => !l.startsWith("#")) ?? "";
      steg.push({ navn: "smoke", betingelse: neste.startsWith("if:") ? neste : null });
    });

    // ⚠️ Kontrollcase: finner vi ingen steg, måler vakta ingenting og ville stått grønn.
    // Én jobb siden #1205 del 2: stage rulles ikke ut fra GitHub.
    expect(steg.length, "ventet røyktesten i prod-jobben").toBe(1);

    const feil = steg.filter((s) => s.betingelse !== "if: always()");
    expect(
      feil.map((s) => s.betingelse ?? "(ingen betingelse)").join("\n"),
      "`if: success()` gjør at verifiseringen hoppes over nettopp når noe uvanlig skjedde.\n" +
        "Feilet deployen på ekte, feiler røyktesten også — og da sier den det.",
    ).toBe("");
  });

  it.each(UTRULLINGER)("⚠️ %s har bare prod-jobben, og den starter bare når noen ber om prod fra main", (fil) => {
    // #1205 del 2 og 3: vilkåret mistet sjekken av stage-jobben. De tre som står igjen, er det som hindrer en utilsiktet
    // utrulling, sammen med godkjenningen i GitHub-miljøet `production`.
    const yml = les(`../../.github/workflows/${fil}`).replace(/\r\n/g, "\n");
    const utløsere = yml.slice(yml.indexOf("\non:\n"), yml.indexOf("\npermissions:\n"));
    expect([...utløsere.matchAll(/^ {2}([\w-]+):$/gm)].map((treff) => treff[1]), "bare start for hånd").toEqual(["workflow_dispatch"]);
    const jobber = yml.slice(yml.indexOf("\njobs:\n"));
    expect([...jobber.matchAll(/^ {2}([\w-]+):$/gm)].map((treff) => treff[1])).toEqual(["deploy-production"]);
    expect(jobber).toMatch(/^ {4}environment: production$/m);

    const vilkår = (jobber.match(/^ {4}if: (.*)$/m) ?? [])[1]?.split(" && ");
    expect(vilkår).toEqual([
      "github.event_name == 'workflow_dispatch'",
      "github.ref_name == github.event.repository.default_branch",
      "github.event.inputs.deploy_production == 'true'",
    ]);
  });

  it("⚠️ tålmodighetsbudsjettet dekker en kald B1-start med migrasjoner", () => {
    // ⚠️ Vakta LESTE FEIL ENHET fram til 19.09. Den fant «45 runder» og ganget med 35 s — tallet
    // fra en runde der HTTP-kallet bruker hele tidsavbruddet. Men når den gamle containeren
    // fortsatt svarer, koster en runde bare pausen (~21 s), og 45 runder rakk ~16 min, ikke ~26.
    // Prod-deployen av 2.73.0 ga opp etter 17 min på en app som var oppe fem minutter senere.
    //
    // Budsjettet er nå en FRIST, og vakta leser den direkte — ingen omregning, ingen antakelse om
    // hvor lang en runde er.
    const ps = les("../../scripts/azure/deploy-environment.ps1");
    const rad = ps.split("\n").find((l) => l.includes("[int]$MaxWaitMinutes ="));
    expect(rad, "fant ikke fristen — kontrollcase").toBeTruthy();

    const minutter = Number((rad?.match(/=\s*(\d+)/) ?? [])[1]);
    expect(Number.isFinite(minutter), `kunne ikke lese tallet fra: ${rad}`).toBe(true);

    expect(
      minutter,
      `Fristen er ${minutter} min. Verste målte kaldstart var ~13 min (2.63.0, med to migrasjoner\n` +
        "ved oppstart på én B1-instans), og 2.73.0 brukte ~22 min. Under ~20 min er marginen borte,\n" +
        "og da feiler jobben på en deploy som lyktes.",
    ).toBeGreaterThanOrEqual(20);
  });

  it("⚠️ budsjettet telles ikke i runder — enheten er selve feilen vakta finnes for", () => {
    // Kontrollcase mot tilbakefall: en «forenkling» tilbake til et antall forsøk ville gjeninnført
    // avstanden mellom det budsjettet sier og det det faktisk gjør.
    const ps = les("../../scripts/azure/deploy-environment.ps1");
    expect(
      ps.includes("MaxConsecutiveFailures"),
      "Budsjettet er tilbake i runder. En runde varer ulikt (~21 s når gammel container svarer,\n" +
        "~35 s når den ikke svarer), så et antall runder måler ikke tid. Bruk MaxWaitMinutes.",
    ).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// VAKT: workeren skal kjøre den nye pakken, ikke bare være frisk.
//
// ⚠️ MÅLT 2026-11-07. Stage-utrullingen av 2.140.0 la pakken på workeren, helsesjekken svarte 200 og
// kjøringen ble grønn — men `startedAt` var uendret, og den gamle koden kjørte videre. Rettelsen i
// KI-vurderingen (som kjører i workeren) så ut til å være ute uten å være det. Helsesjekken kan ikke se
// det: den gamle prosessen er frisk.
// ─────────────────────────────────────────────────────────────────────────────

describe("workeren kjører den nye pakken etter utrulling", () => {
  const ps = les("../../scripts/azure/deploy-environment.ps1");
  const linjer = ps.split("\n");
  const linjeMed = (tekst: string) => linjer.findIndex((l) => l.includes(tekst) && !l.trimStart().startsWith("#"));

  it("⚠️ oppstartstiden leses FØR pakken legges ut, og sammenlignes ETTER helsesjekken", () => {
    const før = linjeMed("$workerStartedAtBefore = Get-ProcessStartedAt");
    const utrulling = linjeMed("Invoke-WebAppDeploy -ResourceGroup $ResourceGroupName -AppName $workerAppName");
    const helse = linjeMed('Wait-Healthy -Url "https://$workerAppName.azurewebsites.net/healthz"');
    const sammenligning = linjeMed("Assert-WorkerRestarted -Url");

    // Kontrollcase: finnes ikke stegene, måler vakta ingenting.
    expect([før, utrulling, helse, sammenligning].every((i) => i >= 0), "fant ikke stegene i skriptet").toBe(true);
    expect(før, "oppstartstiden må leses før workeren får ny pakke").toBeLessThan(utrulling);
    expect(sammenligning, "sammenligningen må komme etter helsesjekken av workeren").toBeGreaterThan(helse);
    expect(linjer[sammenligning], "sammenligningen må få verdien fra før utrullingen").toContain("-Before $workerStartedAtBefore");
  });

  it("⚠️ uendret oppstartstid gir omstart, og feiler utrullingen om den fortsatt er uendret", () => {
    const start = ps.indexOf("function Assert-WorkerRestarted");
    const slutt = ps.indexOf("\nfunction ", start + 1);
    expect(start, "fant ikke Assert-WorkerRestarted").toBeGreaterThanOrEqual(0);
    const kropp = ps.slice(start, slutt);
    expect(kropp).toContain("az webapp restart");
    expect(kropp, "en worker som fortsatt kjører gammel kode, skal feile utrullingen, ikke melde grønt").toMatch(/\bthrow\b/);
  });

  it("⚠️ en ny prosess godtas bare når den rapporterer versjonen som ble rullet ut", () => {
    // QA 2026-11-07: ny `startedAt` alene kan være en omstart av den GAMLE pakken.
    const idx = les("../../src/index.ts");
    expect(idx, "workerens svar må ha versjonen").toMatch(/version:\s*appVersion/);
    const start = ps.indexOf("function Wait-StartedAtChanged");
    const kropp = ps.slice(start, ps.indexOf("\nfunction ", start + 1));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(kropp, "ventingen må sammenligne versjonen").toMatch(/\$version -eq \$ExpectedVersion/);
    const kall = linjer[linjeMed("Assert-WorkerRestarted -Url")] ?? "";
    expect(kall).toContain("-ExpectedVersion $packageVersion");
    expect(linjeMed("$packageVersion = "), "versjonen må være lest før sjekken").toBeLessThan(linjeMed("Assert-WorkerRestarted -Url"));
  });

  it("⚠️ sjekken venter på en treg omstart før den starter på nytt eller feiler", () => {
    // MÅLT 2026-11-07: en omstart på B1 tar ~15 min. Første versjon ga opp etter 10 og gjorde en vellykket
    // utrulling rød. Ventetiden må dekke en omstart, og den må komme FØR omstarten.
    const start = ps.indexOf("function Assert-WorkerRestarted");
    const kropp = ps.slice(start, ps.indexOf("\nfunction ", start + 1));
    const minutter = Number((kropp.match(/\[int\]\$WaitMinutes\s*=\s*(\d+)/) ?? [])[1]);
    expect(minutter, "ventetiden må dekke en omstart på B1 (~15 min)").toBeGreaterThanOrEqual(18);
    const venter = kropp.indexOf("Wait-StartedAtChanged");
    expect(venter, "ventingen må komme før omstarten").toBeGreaterThanOrEqual(0);
    expect(venter).toBeLessThan(kropp.indexOf("az webapp restart"));
    // Etter omstarten er det `$WaitMinutes` som gjelder: den må dekke en treg omstart.
    const etterOmstart = kropp.slice(kropp.indexOf("az webapp restart"));
    expect(etterOmstart).toContain("-Minutes $WaitMinutes");
  });

  it("⚠️ ventetiden FØR omstarten er kort: pakken starter ikke workeren av seg selv", () => {
    // MÅLT 2026-11-07 (2.141.0 på stage): workeren var uendret etter 20 min, og en eksplisitt omstart tok 33 s.
    // 20 min venting før omstart la et kvarter til hver utrulling uten å gi noe.
    const start = ps.indexOf("function Assert-WorkerRestarted");
    const kropp = ps.slice(start, ps.indexOf("\nfunction ", start + 1));
    const minutter = Number((kropp.match(/\[int\]\$InitialWaitMinutes\s*=\s*(\d+)/) ?? [])[1]);
    expect(minutter, "fant ikke InitialWaitMinutes").toBeGreaterThan(0);
    expect(minutter, "ventetiden før omstart skal være kort").toBeLessThanOrEqual(8);
    const førOmstart = kropp.slice(0, kropp.indexOf("az webapp restart"));
    expect(førOmstart).toContain("-Minutes $InitialWaitMinutes");
  });

  it("⚠️ oppstartstiden leses som tekst, ikke gjennom ConvertFrom-Json", () => {
    // PowerShell 7 gjør ISO-tider om til DateTime; to like tider kunne da sammenlignes ulikt, eller omvendt.
    const start = ps.indexOf("function Get-ProcessStartedAt");
    const kropp = ps.slice(start, ps.indexOf("\n}", start));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(kropp).not.toContain("ConvertFrom-Json");
    expect(kropp).not.toContain("Invoke-RestMethod");
    expect(kropp).toContain('"startedAt"');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// VAKT: porten skal stå der arbeidet er.
//
// ⚠️ MÅLT KONSEKVENS. CI kjørte bare på pull request og på push til `main`. Alt arbeid skjer på
// `dev`, og PR-er til main åpnes med uker mellomrom. `npm test` sto derfor RØD i to uker — elleve
// DOM-tester falt på «document is not defined» — og ble oppdaget først da dev → main ble åpnet.
//
// Det er samme feilklasse som har truffet oss flere ganger: et signal ingen ser, er ikke et signal.
// ─────────────────────────────────────────────────────────────────────────────

describe("CI kjører der arbeidet skjer", () => {
  // Én gren fra 2026-12-21 (doc/DECISIONS.md, «Én gren»): arbeidet skjer på `main`, og `dev` er lagt ned. Vakta krevde før
  // at CI også kjørte på `dev`; nå krever den at ingen annen arbeidsgren står i lista, så en ny `dev` ikke kommer tilbake
  // uten at avgjørelsen tas opp igjen.
  it("⚠️ CI utløses av pushes til main, og main er den eneste grenen", () => {
    const yml = les("../../.github/workflows/ci.yml");
    const start = yml.indexOf("on:");
    const slutt = yml.indexOf("\nenv:", start);
    expect(start, "fant ikke on-blokken — kontrollcase").toBeGreaterThanOrEqual(0);

    const blokk = yml.slice(start, slutt);
    expect(blokk, "main skal utløse CI: det er der arbeidet skjer").toMatch(/^\s*-\s*main\s*$/m);

    const grener = [...blokk.matchAll(/^\s*-\s*(\S+)\s*$/gm)].map((treff) => treff[1]);
    expect(grener, "bare main: en gren til betyr to sannheter om hva som er i prod (doc/DECISIONS.md, «Én gren»)").toEqual(["main"]);
  });

  it("⚠️ eldre CI-kjøringer avbrytes, så køen ikke tester mellomtilstander", () => {
    const yml = les("../../.github/workflows/ci.yml");
    expect(yml, "uten concurrency stables kjøringene ved raske pushes").toContain("concurrency:");
    expect(yml).toContain("cancel-in-progress: true");
  });
});
