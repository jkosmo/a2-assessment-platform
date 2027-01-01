// Masks Azure command output before a workflow publishes it (#1207).
//
// The repository is public, so a comment on a pull request AND the log of a workflow run are public. GitHub hides
// secrets in logs, but not in a comment, and it hides nothing that is only a repository variable.
//
// Usage:
//   node scripts/azure/mask-public-output.mjs <raw-file> <public-file>
//
// The values to look for come from the environment (never from the command line, which GitHub prints):
//   MASK_RESOURCE_GROUP, MASK_SUBSCRIPTION_ID   required
//   MASK_EXTRA                                  optional, further values separated by newline
//
// Exit code 0: <public-file> is written and checked. Anything else: nothing is written, so there is nothing to publish.
// Messages name the KIND of value that was left, never the value.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { EMAIL, findResourceNames, GUID } from "./public-identifiers.mjs";

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The six characters Bicep adds to every name. With a digit they cannot be a word. Without one they can («-worker-health»),
// so then only the types whose name always ends there count. Once found they are replaced everywhere, which also covers
// hostnames and storage accounts.
const SUFFIX_WITH_DIGIT = /-(?:prd|prod|stg)(?:-[a-z0-9]+)*-((?=[a-z]*[0-9])[a-z0-9]{6})(?![a-z0-9-])/gi;
const SUFFIX_BY_TYPE = /-(?:prd|prod|stg)-(?:plan|law|appi|ag|acs|kv|pg|bkv)-([a-z]{6})(?![a-z0-9-])/gi;

/** The text with every ID, e-mail address, resource group and name suffix replaced by a placeholder. */
export function maskPublicOutput(text, { resourceGroup, known = [] }) {
  const suffixes = new Set([...text.matchAll(SUFFIX_WITH_DIGIT), ...text.matchAll(SUFFIX_BY_TYPE)].map((match) => match[1].toLowerCase()));
  let masked = text
    .replace(GUID, "<GUID>")
    .replace(EMAIL, "<EMAIL>")
    .replace(/(\/resourceGroups\/)[^/"'\s]+/gi, "$1<RESOURCE_GROUP>")
    .replace(new RegExp(escapeRegExp(resourceGroup), "gi"), "<RESOURCE_GROUP>");
  for (const value of known) masked = masked.replace(new RegExp(escapeRegExp(value), "gi"), "<MASKED>");
  for (const suffix of suffixes) masked = masked.replace(new RegExp(suffix, "gi"), "<SUFFIX>");
  // Whatever still looks like one of our names (another resource group, a server restored by hand) goes as a whole.
  for (const { value } of findResourceNames(masked)) masked = masked.split(value).join("<RESOURCE_NAME>");
  return masked;
}

/** The kinds of value that are still readable in `text`. Empty = safe to publish. */
export function findLeftovers(text, { resourceGroup, subscriptionId, known = [] }) {
  const lower = text.toLowerCase();
  const left = new Set(findResourceNames(text).map((hit) => hit.kind));
  if (lower.includes(resourceGroup.toLowerCase())) left.add("ressursgruppe");
  if (lower.includes(subscriptionId.toLowerCase())) left.add("abonnements-ID");
  if (known.some((value) => lower.includes(value.toLowerCase()))) left.add("annen kjent verdi");
  if (text.match(GUID)) left.add("GUID");
  if (text.match(SUFFIX_WITH_DIGIT)) left.add("annet ressursnavn");
  if (text.match(EMAIL)) left.add("e-postadresse");
  if (/\/subscriptions\/(?!<)[^/\s"']/i.test(text)) left.add("abonnement i en ressurs-ID");
  if (/\/resourceGroups\/(?!<)[^/\s"']/i.test(text)) left.add("ressursgruppe i en ressurs-ID");
  return [...left];
}

function main([rawFile, publicFile]) {
  if (!rawFile || !publicFile) throw new Error("Usage: mask-public-output.mjs <raw-file> <public-file>");
  // A file from an earlier step must not survive a failed run and be published in its place.
  rmSync(publicFile, { force: true });
  const resourceGroup = process.env.MASK_RESOURCE_GROUP?.trim();
  const subscriptionId = process.env.MASK_SUBSCRIPTION_ID?.trim();
  for (const [name, value] of Object.entries({ MASK_RESOURCE_GROUP: resourceGroup, MASK_SUBSCRIPTION_ID: subscriptionId })) {
    // Without the value the check cannot tell whether it is still in the text. Stop instead of publishing unchecked.
    if (!value) throw new Error(`${name} is missing. Nothing is published.`);
  }
  const known = (process.env.MASK_EXTRA ?? "").split(/\r?\n/).map((value) => value.trim()).filter((value) => value.length >= 5);
  const masked = maskPublicOutput(readFileSync(rawFile, "utf8"), { resourceGroup, known });
  const left = findLeftovers(masked, { resourceGroup, subscriptionId, known });
  if (left.length > 0) throw new Error(`The output still contains: ${left.join(", ")}. Nothing is published.`);
  writeFileSync(publicFile, masked);
  console.log("The output is masked and checked.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
