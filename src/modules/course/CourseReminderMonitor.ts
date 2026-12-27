import { env } from "../../config/env.js";
import type { MonitorHealthSnapshot } from "../../observability/workerHealth.js";
import { runCourseReminderSchedule } from "./courseReminderService.js";

// #497: scheduled background job that sends course due-date reminders (due-soon + overdue) to
// enrolled participants. Only runs when a notification channel is active
// (PARTICIPANT_NOTIFICATION_CHANNEL !== "disabled"); failures are logged and never crash the worker.
// Env-gated setInterval class, same shape as EntraUserSyncMonitor.

// Jobben går én gang i døgnet og ved oppstart, og «snart frist» gjelder én bestemt dato. En kjøring som feilet (databasen var full i
// 11 sekunder under utrullingen av 2.230.0), ble før ikke tatt igjen, og forvarselet for dagen kunne utebli. Nå prøver den igjen, i
// opptil en time. Det som alt er sendt og ført, sendes ikke igjen: hver påminnelse har en nøkkel per dag i revisjonssporet. Feiler
// databasen akkurat mellom sendingen og føringen, kan den ene mottakeren få e-posten to ganger (kjent mangel).
export const REMINDER_RETRY_DELAY_MS = 5 * 60 * 1000;
export const REMINDER_MAX_RETRIES = 12;

export type CourseReminderMonitorStatus = {
  enabled: boolean;
  lastCycleAt: string | null;
  lastError: string | null;
  lastSummary: unknown | null;
};

export class CourseReminderMonitor {
  private timer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private retriesUsed = 0;
  private running = false;
  private tickStartedAt: Date | null = null;
  private lastCycleAt: Date | null = null;
  private lastError: string | null = null;
  private lastSummary: unknown | null = null;

  constructor(
    private readonly pollIntervalMs = env.COURSE_REMINDER_INTERVAL_MS,
    private readonly runSchedule: () => Promise<unknown> = () => runCourseReminderSchedule({ asOf: new Date() }),
    private readonly retryDelayMs = REMINDER_RETRY_DELAY_MS,
  ) {}

  private get enabled(): boolean {
    return env.PARTICIPANT_NOTIFICATION_CHANNEL !== "disabled";
  }

  start() {
    if (this.timer || !this.enabled) {
      return; // notification channel disabled → don't schedule
    }
    void this.tick();
    this.timer = setInterval(() => {
      // En ny ordinær kjøring har sine egne forsøk.
      this.clearRetry();
      this.retriesUsed = 0;
      void this.tick();
    }, this.pollIntervalMs);
  }

  stop() {
    this.clearRetry();
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private clearRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private scheduleRetry() {
    // Stoppet mens kjøringen pågikk, eller brukt opp forsøkene: neste ordinære kjøring tar over.
    if (!this.timer || this.retriesUsed >= REMINDER_MAX_RETRIES) return;
    this.retriesUsed += 1;
    this.clearRetry();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.tick();
    }, this.retryDelayMs);
  }

  getStatus(): CourseReminderMonitorStatus {
    return {
      enabled: this.enabled,
      lastCycleAt: this.lastCycleAt?.toISOString() ?? null,
      lastError: this.lastError,
      lastSummary: this.lastSummary,
    };
  }

  // #809: standardized snapshot for the worker readiness check.
  health(): MonitorHealthSnapshot {
    return {
      name: "courseReminderMonitor",
      enabled: this.enabled,
      intervalMs: this.pollIntervalMs,
      running: this.running,
      tickStartedAt: this.tickStartedAt?.toISOString() ?? null,
      lastCycleAt: this.lastCycleAt?.toISOString() ?? null,
      lastError: this.lastError,
    };
  }

  private async tick() {
    if (this.running || !this.enabled) return;
    this.running = true;
    this.tickStartedAt = new Date();
    try {
      this.lastSummary = await this.runSchedule();
      this.lastCycleAt = new Date();
      this.lastError = null;
      this.retriesUsed = 0;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      console.warn(`[#497] Course reminder schedule failed: ${this.lastError}`);
      this.scheduleRetry();
    } finally {
      this.running = false;
      this.tickStartedAt = null;
    }
  }
}
