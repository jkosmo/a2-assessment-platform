// #1140 etappe 4d: sender en ferdig produsert kursfil til «Oppdater dette kurset» med forfatterens agent-token.
// (No shebang: vite-node evaluates this file when tests import it. Run it via `node <path>`.)
//
// Ett kall: POST /api/admin/content/courses/import med mode "updateExisting" og targetId = kursets id fra fila (`origin`).
// På et publisert kurs havner alt i kursets utkast; ingenting publiseres. Skriptet kaller aldri en publish-adresse.
//
// Library usage (also consumed by test/m2-course-import-agent-token-1140-e4c.test.ts):
//   import { sendCourseUpdate } from ".../send-course-update.mjs";
// CLI usage:
//   node scripts/send-course-update.mjs --file work/kurs-<navn>-oppdatert.json --base-url https://<installation>
// Auth (CLI): A2_AUTH_BEARER=<token>. The token stays in the environment — never written to files or echoed.
//
// Exit codes: 0 sent · 2 refused by the platform (nothing was changed; see the message) · 3 could not send — deliver the
// file to the author instead · 4 unknown (the author checks the course first) · 1 usage or file error.

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import process from "node:process";

// What the author must do for each refusal the platform gives. The platform's own message is printed next to it.
const FRESH_EXPORT = "Ask the author for a fresh export of the course, unpack it into a new folder, and carry the changes over.";
const REFUSALS = {
  import_course_changed: `The course was changed after the file was exported. ${FRESH_EXPORT}`,
  origin_stale: `An element was changed after the export. ${FRESH_EXPORT}`,
  origin_discarded: `The file carries a draft the author has discarded since the export. ${FRESH_EXPORT}`,
  import_target_changed: "The course changed while the file was being read. Send the same file once more.",
  import_skill_outdated: "The platform asks for a newer edition of this skill. Tell the author to install the newest edition, then start from a fresh export.",
  origin_mismatch: "The file does not belong to this course. Check that the export and the course are the same.",
};

const NEVER_SENT_CODES = new Set(["ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN"]);

/**
 * Sends one course file. Never throws for an answer from the platform; returns what happened:
 *   outcome "sent"         — 201. `draft` is set when the course is published (everything is in the course's draft).
 *   outcome "refused"      — the platform read the request and said no; nothing was changed. `code`, `message`, `advice`.
 *   outcome "deliver_file" — this route is not open to the token here (older platform, expired token, no network, or a
 *                            course the token's user does not own): give the author the file to upload instead. `reason`.
 *   outcome "unknown"      — the request may have gone through (the connection broke before the answer, or a 5xx): the
 *                            author must open the course and look before anything is sent or uploaded. `reason`.
 */
export async function sendCourseUpdate({ baseUrl, headers, envelope, runId, fetchImpl = fetch }) {
  const courseId = envelope?.course?.course?.origin?.courseId;
  if (envelope?.scope !== "course" || typeof courseId !== "string" || courseId.length === 0) {
    throw new Error("This is not an update file: it has no course id (origin). Only a file produced from the course's export can be sent.");
  }
  // The file's own run id when it has one the API accepts, so the file and the call share a trace.
  const fromFile = envelope?.provenance?.agentRunId;
  const agentRunId = runId
    ?? (typeof fromFile === "string" && /^[a-zA-Z0-9._-]{1,64}$/.test(fromFile) ? fromFile : `aar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  let response;
  let text = "";
  try {
    response = await fetchImpl(`${String(baseUrl).replace(/\/+$/, "")}/api/admin/content/courses/import`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ payload: envelope, mode: "updateExisting", targetId: courseId, agentRunId }),
    });
    text = await response.text();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const causeCode = error?.cause?.code ?? error?.code ?? "";
    // Only when the request provably never left (no such host, connection refused, no DNS) is it safe to say nothing changed.
    const neverSent = !response && (NEVER_SENT_CODES.has(causeCode) || /ENOTFOUND|ECONNREFUSED|EAI_AGAIN/.test(detail));
    if (neverSent) return { outcome: "deliver_file", runId: agentRunId, courseId, reason: `could not reach the installation (${detail})` };
    return { outcome: "unknown", runId: agentRunId, courseId, reason: `the connection failed before the answer was read (${detail})` };
  }
  if (response.status >= 500) {
    return { outcome: "unknown", runId: agentRunId, courseId, status: response.status, reason: `the installation answered ${response.status}` };
  }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  const code = json?.error ?? null;
  const message = json?.message ?? null;

  if (response.status === 201) {
    return {
      outcome: "sent",
      runId: agentRunId,
      courseId,
      draft: json?.draft ?? null,
      summary: json?.summary ?? null,
      links: json?.links ?? null,
      warnings: { cue: json?.cueWarnings ?? [], rubric: json?.rubricWarnings ?? [], alt: json?.altWarnings ?? [] },
    };
  }
  if (response.status === 401) {
    return { outcome: "deliver_file", runId: agentRunId, courseId, status: 401, reason: "the token has expired or was revoked" };
  }
  if (response.status === 403) {
    return {
      outcome: "deliver_file",
      runId: agentRunId,
      courseId,
      status: 403,
      code,
      reason: code === "agent_token_scope"
        ? "this installation does not let a token update a course yet (older platform)"
        : "the token's user is not an owner of this course; an owner must upload the file",
    };
  }
  return {
    outcome: "refused",
    runId: agentRunId,
    courseId,
    status: response.status,
    code,
    message: message ?? text.slice(0, 500),
    ...(json?.issues ? { issues: json.issues } : {}),
    advice: REFUSALS[code] ?? "Show the author the platform's message. Nothing was changed.",
  };
}

function parseArgs(argv, env) {
  // No default installation: it comes from --base-url or A2_BASE_URL.
  const args = { file: undefined, baseUrl: env.A2_BASE_URL };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--file") args.file = argv[++i];
    else if (argv[i] === "--base-url") args.baseUrl = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!args.file || !args.baseUrl) {
    throw new Error(
      "Usage: send-course-update.mjs --file <kurs-oppdatert.json> --base-url <url>\n" +
        "(--base-url can be omitted when the A2_BASE_URL env var points at the target installation)",
    );
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2), process.env);
  if (!process.env.A2_AUTH_BEARER) throw new Error("Set A2_AUTH_BEARER to the author's agent token (aat_…).");
  const envelope = JSON.parse(await readFile(args.file, "utf8"));
  console.log(`Target installation: ${args.baseUrl}`);
  const result = await sendCourseUpdate({ baseUrl: args.baseUrl, headers: { authorization: `Bearer ${process.env.A2_AUTH_BEARER}` }, envelope });
  console.log(`agentRunId: ${result.runId}`);

  if (result.outcome === "sent") {
    const base = String(args.baseUrl).replace(/\/+$/, "");
    console.log(result.draft
      ? "SENT: the changes are in the course's draft. Nothing has changed for participants; the author reviews the course and presses «Publiser»."
      : "SENT: the course is not published, so the changes were written straight into it. Nothing was published.");
    console.log(`Course: ${base}${result.links?.course ?? `/admin-content/courses/${result.courseId}`}`);
    if (result.summary) {
      const s = result.summary;
      console.log(`Updated: ${s.updatedSections} sections, ${s.updatedModules} modules · new: ${s.createdSections} sections, ${s.createdModules} modules · removed: ${s.removedSections} sections, ${s.removedModules} modules`);
      for (const clone of s.clonedIds ?? []) console.log(`Copy made of another author's ${clone.type === "MODULE" ? "module" : "section"} (original ${clone.originalId} is untouched).`);
    }
    console.log("Do not send this file again: the working set is now behind the platform. More changes start from a fresh export.");
    return;
  }
  if (result.outcome === "deliver_file") {
    console.log(`DELIVER FILE: ${result.reason}. Nothing was changed. Give the author ${args.file} to upload («Importer kurs» → «Oppdater dette kurset»).`);
    process.exitCode = 3;
    return;
  }
  if (result.outcome === "unknown") {
    const base = String(args.baseUrl).replace(/\/+$/, "");
    console.log(`UNKNOWN: ${result.reason}. The update may or may not have been made. Do not send again and do not hand over the file yet:`);
    console.log(`ask the author to open ${base}/admin-content/courses/${result.courseId} and say whether the course has a draft with the changes.`);
    console.log("If it has: treat it as SENT. If not: give the author the file to upload.");
    process.exitCode = 4;
    return;
  }
  console.log(`REFUSED (${result.status}${result.code ? ` ${result.code}` : ""}): ${result.message}`);
  for (const issue of result.issues ?? []) console.log(`  ${JSON.stringify(issue).slice(0, 300)}`);
  console.log(`Nothing was changed. ${result.advice}`);
  process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
