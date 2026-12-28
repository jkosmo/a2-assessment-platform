import { env } from "../../config/env.js";
import type { MonitorHealthSnapshot } from "../../observability/workerHealth.js";
import { runCourseReminderSchedule, type CourseReminderCycle } from "./courseReminderService.js";

// #497: scheduled background job that sends course due-date reminders (due-soon + overdue) to
// enrolled participants. Only runs when a notification channel is active
// (PARTICIPANT_NOTIFICATION_CHANNEL !== "disabled"); failures are logged and never crash the worker.
// Env-gated setInterval class, same shape as EntraUserSyncMonitor.

// Jobben går én gang i døgnet og ved oppstart, og «snart frist» gjelder én bestemt dato. En kjøring som feilet (databasen var full i
// 11 sekunder under utrullingen av 2.230.0), ble før ikke tatt igjen, og forvarselet for dagen kunne utebli. Nå prøver den igjen, i
// opptil en time. Det som alt er sendt og ført, sendes ikke igjen: hver påminnelse har en nøkkel per dag i revisjonssporet. Feiler
// databasen akkurat mellom sendingen og føringen, kan den ene mottakeren få e-posten to ganger (kjent mangel).
//
// #1220: gikk kjøringen bra, men noen e-poster ble avvist, prøves de igjen hver time, inntil tre ganger. En time fordi e-posttjenesten
// har en grense per time, og få forsøk fordi en feil adresse aldri går gjennom. En e-post som ble avbrutt underveis, kan ha gått fram
// og sendes ikke på nytt i samme døgn.
export const REMINDER_RETRY_DELAY_MS = 5 * 60 * 1000;
export const REMINDER_MAX_RETRIES = 12;
export const REMINDER_DELIVERY_RETRY_DELAY_MS = 60 * 60 * 1000;
export const REMINDER_MAX_DELIVERY_RETRIES = 3;

const newCycle = (): CourseReminderCycle => ({ asOf: new Date(), uncertain: new Set() });

/** Hvor mange e-poster som kan sendes på nytt, fra sammendraget av kjøringen. */
function retryableDeliveries(summary: unknown): number {
  const count = (summary as { failedRetryable?: unknown } | null | undefined)?.failedRetryable;
  return typeof count === "number" ? count : 0;
}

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
  private deliveryRetriesUsed = 0;
  private cycle = newCycle();
  private running = false;
  private tickStartedAt: Date | null = null;
  private lastCycleAt: Date | null = null;
  private lastError: string | null = null;
  private lastSummary: unknown | null = null;

  constructor(
    private readonly pollIntervalMs = env.COURSE_REMINDER_INTERVAL_MS,
    private readonly runSchedule: (cycle: CourseReminderCycle) => Promise<unknown> = (cycle) => runCourseReminderSchedule(cycle),
    private readonly retryDelayMs = REMINDER_RETRY_DELAY_MS,
    private readonly deliveryRetryDelayMs = REMINDER_DELIVERY_RETRY_DELAY_MS,
  ) {}

  private get enabled(): boolean {
    return env.PARTICIPANT_NOTIFICATION_CHANNEL !== "disabled";
  }

  start() {
    if (this.timer || !this.enabled) {
      return; // notification channel disabled → don't schedule
    }
    this.beginCycle();
    this.timer = setInterval(() => this.beginCycle(), this.pollIntervalMs);
  }

  /** En ordinær kjøring, med sin egen dato og sine egne forsøk. */
  private beginCycle() {
    if (this.running) return; // en kjøring som fortsatt går, beholder datoen sin
    this.clearRetry();
    this.retriesUsed = 0;
    this.deliveryRetriesUsed = 0;
    this.cycle = newCycle();
    void this.tick();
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
    this.retryAfter(this.retryDelayMs);
  }

  private scheduleDeliveryRetry() {
    if (!this.timer || this.deliveryRetriesUsed >= REMINDER_MAX_DELIVERY_RETRIES) return;
    this.deliveryRetriesUsed += 1;
    this.retryAfter(this.deliveryRetryDelayMs);
  }

  private retryAfter(delayMs: number) {
    this.clearRetry();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.tick();
    }, delayMs);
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
      this.lastSummary = await this.runSchedule(this.cycle);
      this.lastCycleAt = new Date();
      this.lastError = null;
      this.retriesUsed = 0;
      if (retryableDeliveries(this.lastSummary) > 0) this.scheduleDeliveryRetry();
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
