// #1177 skive 3: typene for module-revision.js (enhetstesten importerer den).
export type ModuleRevisionBody = { expectedVersionNo?: number; expectedTitle?: string };

export function moduleRevisionFromBundle(
  bundle: { module?: { storedTitle?: string } | null; versions?: { moduleVersions?: Array<{ versionNo?: number | null }> } } | null | undefined,
): ModuleRevisionBody;

export function moduleRevisionFromRow(row: { latestVersionNo?: number | null; storedTitle?: string } | null | undefined): ModuleRevisionBody;
