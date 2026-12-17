// The record of a course file delivered from a working copy (2026-12-01).
//
// produce-course.mjs writes it beside the package (package.json) when a course file is delivered —
// a new course or an update. It lives with the working copy, not with the import file: what goes
// stale after an import is the copy, wherever the file was written. A second course file from the
// same copy then stops until the author has said whether the first was imported: a new course made
// again becomes a second course, and an update made again carries the versions from before the
// first one, which the platform refuses as out of date.
//
// adjust-from-export.mjs clears it when it unpacks an export made AFTER the delivery — that export is
// what the platform holds now. An older export, or a file the skill made itself, is refused instead.

import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DELIVERED_MARKER = "delivered-course.json";

const SKILL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The record in a working folder, or null when there is none. An unreadable record counts as one. */
export function readDeliveryRecord(dir) {
  const file = path.join(dir, DELIVERED_MARKER);
  if (!existsSync(file)) return null;
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    return record && typeof record === "object" ? record : {};
  } catch {
    return {};
  }
}

/** Remove the record from a working folder (nothing happens when there is none). */
export function clearDeliveryRecord(dir) {
  rmSync(path.join(dir, DELIVERED_MARKER), { force: true });
}

/** True for a package inside the skill itself (examples/): its folder is not a working copy. */
export function insideSkill(file) {
  const relative = path.relative(SKILL_ROOT, path.resolve(file));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}
