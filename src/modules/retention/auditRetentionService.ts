import { OPERATIONAL_LOG_RETENTION_DAYS } from "../../config/retention.js";
import { logOperationalEvent } from "../../observability/operationalLog.js";
import { auditActions } from "../../observability/auditEvents.js";
import { operationalEvents } from "../../observability/operationalEvents.js";
import { auditRetentionRepository } from "./auditRetentionRepository.js";

/**
 * Audit event action types that are purely operational and carry no compliance
 * value. These are high-frequency system events that do not represent user
 * data access or changes, and are safe to purge after OPERATIONAL_LOG_RETENTION_DAYS.
 *
 * All other action types (submission_viewed, user_pseudonymized, decision_created,
 * appeal_*, submission_created, etc.) are considered compliance-critical and are
 * retained indefinitely.
 *
 * #1202: two of these are also what an administrator's manual action used to be logged as (retrying a failed assessment,
 * starting a user sync). Those now have their own events (`failed_assessment_retried`, `org_sync_started_by_admin`), which
 * must NOT be added here: they say who did it, and are kept.
 */
export const OPERATIONAL_ACTION_TYPES: ReadonlySet<string> = new Set([
  auditActions.orgSync.completed,
  auditActions.orgSync.recordFailed,
  auditActions.assessment.assessmentJobEnqueued,
  auditActions.certification.recertificationStatusUpserted,
]);

export type AuditRetentionResult = {
  deletedCount: number;
  cutoffDate: Date;
};

/**
 * Deletes operational-category audit events older than OPERATIONAL_LOG_RETENTION_DAYS.
 * Compliance-critical events (access logs, pseudonymisation records, etc.) are not
 * affected.
 */
export async function runAuditRetentionScan(): Promise<AuditRetentionResult> {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - OPERATIONAL_LOG_RETENTION_DAYS);

  const result = await auditRetentionRepository.deleteOperationalAuditEventsOlderThan(
    Array.from(OPERATIONAL_ACTION_TYPES),
    cutoffDate,
  );

  logOperationalEvent(operationalEvents.retention.auditScanCompleted, {
    deletedCount: result.count,
    cutoffDate: cutoffDate.toISOString(),
    retentionDays: OPERATIONAL_LOG_RETENTION_DAYS,
  });

  return { deletedCount: result.count, cutoffDate };
}
