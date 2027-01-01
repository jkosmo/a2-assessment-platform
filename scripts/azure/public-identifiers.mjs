// What must not be published about the Azure environments, and how to recognise it (#1207).
//
// Two readers share these patterns, so that they cannot drift apart:
//   - test/environment-identifier-guard.test.js   tracked files in this public repository
//   - scripts/azure/mask-public-output.mjs        command output published by a workflow (PR comment, open log)
//
// The patterns describe the SHAPE of the names (see the naming in infra/azure/main.bicep). Never write a real
// name here: this file is tracked too. The real values live in doc/ENVIRONMENTS.local.md (gitignored).

const NAME = "[a-z0-9]+(?:-[a-z0-9]+)*";
// Every name carries its environment. Requiring it keeps ordinary words such as «daily-pg-policy» out.
const ENV = "(?:prd|prod|production|stg|stage|staging|drill)";

export const GUID = /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/gi;

export const EMAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;

/** One entry per kind of name. `placeholder` is what a writer should use instead. */
export const RESOURCE_NAME_PATTERNS = [
  {
    kind: "ressursgruppe",
    placeholder: "<PROD_RESOURCE_GROUP>, <STAGING_RESOURCE_GROUP> eller <PROD_BACKUP_RESOURCE_GROUP>",
    pattern: new RegExp(`\\brg-${NAME}-(?:${ENV}|backup)\\b`, "gi"),
  },
  {
    kind: "Key Vault",
    placeholder: "<PROD_KEY_VAULT> eller <STAGING_KEY_VAULT>",
    pattern: new RegExp(`\\b${NAME}-${ENV}-kv-[a-z0-9]+`, "gi"),
  },
  {
    kind: "databaseserver",
    placeholder: "<PROD_PG_SERVER>, <STAGING_PG_SERVER> eller <RESTORED_PG_SERVER>",
    pattern: new RegExp(`\\b${NAME}-${ENV}-pg-[a-z0-9]+`, "gi"),
  },
  {
    kind: "lagringskonto",
    placeholder: "<PROD_RESTORE_STORAGE_ACCOUNT>",
    // Storage accounts cannot have hyphens, so the parts run together: <prefix><env><purpose><suffix>.
    pattern: /\b[a-z0-9]{2,8}(?:prd|stg)(?:assets|restore|backup|export|logs)[a-z0-9]{6}\b/gi,
  },
  {
    kind: "hvelv for sikkerhetskopi",
    placeholder: "<PROD_BACKUP_VAULT>",
    pattern: new RegExp(`\\b${NAME}-${ENV}-bkv-[a-z0-9]+`, "gi"),
  },
  {
    kind: "avkortet ID",
    placeholder: "<PROD_SUBSCRIPTION_ID> eller en annen plassholder fra malen",
    // Eight hex characters followed by an ellipsis. A bare eight-character ID looks exactly like a short
    // commit hash, so that form is only found through the real values in the local file.
    pattern: /(?<![0-9a-z])(?=[a-f]*[0-9])(?=[0-9]*[a-f])[0-9a-f]{8}-?(?:…|\.\.\.)/gi,
  },
];

/** Every resource name or shortened ID in `text`, as { kind, placeholder, index, value }. */
export function findResourceNames(text) {
  const hits = [];
  for (const { kind, placeholder, pattern } of RESOURCE_NAME_PATTERNS) {
    for (const match of text.matchAll(pattern)) hits.push({ kind, placeholder, index: match.index, value: match[0] });
  }
  return hits;
}
