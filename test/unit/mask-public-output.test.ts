import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error — ren .mjs uten typer
import { findLeftovers, maskPublicOutput } from "../../scripts/azure/mask-public-output.mjs";

// #1207: resultatet av what-if havner i en åpen kommentar eller en åpen logg. Alle navn og ID-er her er oppdiktede.
const SUB = "1a2b3c4d-1111-2222-3333-444455556666";
const RG = "rg-eksempel-app-production";
const CONTEXT = { resourceGroup: RG, subscriptionId: SUB };

const WHAT_IF = JSON.stringify({
  changes: [
    { id: `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.KeyVault/vaults/ek-prd-kv-abc234`, changeType: "Modify" },
    { id: `/subscriptions/${SUB.toUpperCase()}/resourcegroups/rg-noe-annet/providers/Microsoft.DataProtection/BackupVaults/eksempel-prd-bkv-abc234` },
    { name: "eksempel-prd-pg-abc234", host: "eksempel-prd-pg-abc234.postgres.database.azure.com" },
    { name: "ekprdassetsabc234", alert: "eksempel-prd-latency-abc234", restored: "eksempel-prd-pg-restore-202601010000" },
    { emailReceivers: [{ emailAddress: "drift.person@example.com" }], sku: "Standard_B2s", tier: "Burstable" },
  ],
}, null, 2);

describe("maskPublicOutput", () => {
  it("lar ingen ID, adresse eller ressursnavn stå igjen", () => {
    // Kontroll: teksten har alt som skal bort, og kontrollen ser det.
    expect(findLeftovers(WHAT_IF, CONTEXT).length).toBeGreaterThanOrEqual(8);

    const masked = maskPublicOutput(WHAT_IF, CONTEXT);

    expect(findLeftovers(masked, CONTEXT)).toEqual([]);
    for (const secret of [SUB, RG, "abc234", "rg-noe-annet", "drift.person"]) expect(masked.toLowerCase()).not.toContain(secret.toLowerCase());
  });

  it("er fortsatt til å lese: type ressurs, slags navn og endringen står", () => {
    const masked = maskPublicOutput(WHAT_IF, CONTEXT);
    expect(masked).toContain("/subscriptions/<GUID>/resourceGroups/<RESOURCE_GROUP>/providers/Microsoft.KeyVault/vaults/ek-prd-kv-<SUFFIX>");
    for (const kept of ["Modify", "Standard_B2s", "Burstable", "eksempel-prd-latency-<SUFFIX>"]) expect(masked).toContain(kept);
  });

  it.each(["eksempel-prd-latency-abc234", "eksempel-prd-app-abc234", "eksempel-prod-openai-weu-abc234"])("tar %s også når ingen annen ressurs røper endelsen", (name) => {
    expect(findLeftovers(name, CONTEXT)).toEqual(["annet ressursnavn"]);
    expect(maskPublicOutput(name, CONTEXT)).toBe(name.replace("abc234", "<SUFFIX>"));
  });

  it("lar vanlige ord på seks bokstaver stå", () => {
    const text = "eksempel-prd-worker-health eksempel-prd-pg-abcdef";
    expect(maskPublicOutput(text, CONTEXT)).toBe("eksempel-prd-worker-health eksempel-prd-pg-<SUFFIX>");
  });

  it("tar ressursgruppa også der den står alene", () => {
    expect(maskPublicOutput(`ResourceGroupNotFound: '${RG}' finnes ikke`, CONTEXT)).toBe("ResourceGroupNotFound: '<RESOURCE_GROUP>' finnes ikke");
  });
});

describe("findLeftovers", () => {
  it.each([
    ["GUID", "objekt 99998888-7777-4666-8555-444433332222"],
    ["e-postadresse", "varsel til noen@example.com"],
    ["ressursgruppe", `gruppa ${RG}`],
    ["abonnement i en ressurs-ID", "/subscriptions/kortnavn/providers"],
    ["ressursgruppe i en ressurs-ID", "/resourceGroups/noe/providers"],
    ["Key Vault", "ek-prd-kv-abc234"],
    ["hvelv for sikkerhetskopi", "eksempel-prd-bkv-abc234"],
    ["avkortet ID", "abonnement 1a2b3c4d-…"],
  ])("sier fra om %s", (kind, text) => {
    expect(findLeftovers(text, CONTEXT)).toContain(kind);
  });
});

describe("mask-public-output.mjs som steg i arbeidsflyten", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "mask-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  function run(text: string, env: Record<string, string>) {
    const raw = join(dir, "raw.txt");
    const out = join(dir, "public.txt");
    writeFileSync(raw, text);
    writeFileSync(out, "gammelt innhold");
    const result = spawnSync(process.execPath, ["scripts/azure/mask-public-output.mjs", raw, out], {
      encoding: "utf8",
      env: { ...process.env, MASK_RESOURCE_GROUP: "", MASK_SUBSCRIPTION_ID: "", MASK_EXTRA: "", ...env },
    });
    return { code: result.status, log: result.stdout + result.stderr, published: existsSync(out) ? readFileSync(out, "utf8") : null };
  }
  const ENV = { MASK_RESOURCE_GROUP: RG, MASK_SUBSCRIPTION_ID: SUB };

  it("skriver fila når alt er maskert", () => {
    const result = run(WHAT_IF, ENV);
    expect(result.code).toBe(0);
    expect(result.published).toContain("<RESOURCE_GROUP>");
  });

  it("feiler uten å etterlate noe å publisere når noe står igjen, og skriver ikke verdien i loggen", () => {
    // Maskeringen kjenner bare hele ID-er. En avkortet ID blir stående, og skal stoppe kjøringen.
    const result = run("abonnement <GUID> (/subscriptions/kortnavn/x)", ENV);
    expect(result.code).toBe(1);
    expect(result.published).toBeNull();
    expect(result.log).toContain("abonnement i en ressurs-ID");
    expect(result.log).not.toContain("kortnavn");
  });

  it.each(["MASK_RESOURCE_GROUP", "MASK_SUBSCRIPTION_ID"])("feiler når %s mangler, for da kan ikke kontrollen stoles på", (name) => {
    const result = run("ingenting å skjule", { ...ENV, [name]: " " });
    expect(result.code).toBe(1);
    expect(result.log).toContain(name);
    expect(result.published).toBeNull();
  });

  it("maskerer også de ekstra verdiene den får", () => {
    const result = run("domenet heter hemmelig-navn her", { ...ENV, MASK_EXTRA: "\nhemmelig-navn\n" });
    expect(result.published).toBe("domenet heter <MASKED> her");
  });
});

describe("bicep-whatif-prod.yml publiserer bare det maskerte", () => {
  const workflow = readFileSync(".github/workflows/bicep-whatif-prod.yml", "utf8");
  const steps = workflow.split(/\n {6}- name: /).slice(1);
  const indexOf = (text: string) => steps.findIndex((step) => step.includes(text));

  it("maskeringen kommer etter what-if og før kommentaren og loggen", () => {
    const mask = indexOf("whatif-prod.public.txt");
    expect(mask).toBeGreaterThan(indexOf("az deployment group what-if"));
    expect(indexOf("createComment")).toBeGreaterThan(mask);
    expect(indexOf("cat \"$RUNNER_TEMP")).toBeGreaterThan(mask);
  });

  it("bare maskeringssteget leser råfila", () => {
    const readers = steps.filter((step) => step.includes("whatif-prod.raw.txt"));
    expect(readers).toHaveLength(2); // den som skriver den, og maskeringen
  });

  it("maskeringen er kopien fra før grenen til pull requesten hentes", () => {
    const keep = indexOf("cp scripts/azure/mask-public-output.mjs scripts/azure/public-identifiers.mjs");
    expect(keep).toBeGreaterThan(-1);
    expect(keep).toBeLessThan(steps.findIndex((step) => step.startsWith("Checkout PR branch")));
    expect(workflow).toContain("node \"$RUNNER_TEMP/mask/mask-public-output.mjs\"");
    expect(workflow).not.toContain("node scripts/azure/mask");
  });

  it("ingen steg kjører videre etter en feil", () => {
    expect(workflow).not.toMatch(/continue-on-error|always\(\)|failure\(\)/);
  });
});

describe("navn på ressursgrupper hentes fra hemmeligheter, som GitHub skjuler i loggen", () => {
  it.each(["deploy-app.yml", "deploy-azure.yml", "bicep-whatif-prod.yml", "smoke-azure-web-runtime.yml", "verify-production-azure-auth.yml"])("%s", (file) => {
    const workflow = readFileSync(`.github/workflows/${file}`, "utf8");
    const uses = workflow.match(/\$\{\{[^}]*(?:AZURE_RESOURCE_GROUP|AZURE_BACKUP_RESOURCE_GROUP|DEPLOY_PRINCIPAL_ID|OBSERVABILITY_ALERT_EMAIL|BUDGET_CONTACT_EMAIL)[^}]*\}\}/g) ?? [];
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use).toMatch(/^\$\{\{ secrets\./);
  });
});
