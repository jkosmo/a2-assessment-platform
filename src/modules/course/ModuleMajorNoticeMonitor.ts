import { env } from "../../config/env.js";
import type { MonitorHealthSnapshot } from "../../observability/workerHealth.js";
import { runModuleMajorNoticeSchedule } from "./moduleMajorNotice.js";

// #1140 etappe 3c: jobben som sender e-posten til kurseierne om en ny hovedversjon av en modul (moduleMajorNotice.ts). Samme form
// som CourseAssignmentEmailMonitor: setInterval i worker-rollen, feil logges og velter aldri workeren.
//
// Kjører hvert minutt når varselkanalen ikke er `disabled`. Ingen egen bryter, som #1142: `PARTICIPANT_NOTIFICATION_CHANNEL=disabled`
// på workeren er nødstoppen. Av: radene venter, og tas når kanalen er på igjen. Tempoet styres av jobben (høyst én e-post per 20 min),
// ikke av hvor ofte den går.
//
// Verifisering etter utrulling: `moduleMajorNoticeMonitor` i workerens helsesvar, med siste sammendrag (`lastSummary`).

export const MODULE_MAJOR_NOTICE_INTERVAL_MS = 60_000;

export class ModuleMajorNoticeMonitor {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private tickStartedAt: Date | null = null;
  private lastCycleAt: Date | null = null;
  private lastError: string | null = null;
  private lastSummary: unknown | null = null;

  constructor(
    private readonly pollIntervalMs = MODULE_MAJOR_NOTICE_INTERVAL_MS,
    private readonly runSchedule: () => Promise<unknown> = () => runModuleMajorNoticeSchedule(),
  ) {}

  private get enabled(): boolean {
    return env.PARTICIPANT_NOTIFICATION_CHANNEL !== "disabled";
  }

  start() {
    if (this.timer || !this.enabled) {
      return; // av → ikke planlagt
    }
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  // #809: samme øyeblikksbilde som de andre jobbene, for workerens helsesjekk, med siste sammendrag.
  health(): MonitorHealthSnapshot {
    return {
      name: "moduleMajorNoticeMonitor",
      enabled: this.enabled,
      intervalMs: this.pollIntervalMs,
      running: this.running,
      tickStartedAt: this.tickStartedAt?.toISOString() ?? null,
      lastCycleAt: this.lastCycleAt?.toISOString() ?? null,
      lastError: this.lastError,
      lastSummary: this.lastSummary,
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
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      console.warn(`[#1140] Module major notice schedule failed: ${this.lastError}`);
    } finally {
      this.running = false;
      this.tickStartedAt = null;
    }
  }
}
