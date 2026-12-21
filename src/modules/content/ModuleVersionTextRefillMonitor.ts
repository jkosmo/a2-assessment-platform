import type { MonitorHealthSnapshot } from "../../observability/workerHealth.js";
import { refillModuleVersionText } from "./moduleVersionTextRefill.js";

// #1177: fyllingen av modulversjoner uten tittel (moduleVersionTextRefill.ts), i workeren i stedet for et manuelt skript i prod.
// Samme form som ArchivedContentRetentionMonitor: ingen runde de første 15 minuttene etter oppstart (under en utrulling går den gamle
// koden fortsatt og kan lage nye rader uten tittel), så hver time. En runde som er ferdig, er fremdrift, også når den feilet.
// Verifisering: `moduleVersionTextRefillMonitor` i workerens helsesvar, med siste sammendrag.

export const MODULE_VERSION_TEXT_REFILL_INTERVAL_MS = 60 * 60_000;
export const MODULE_VERSION_TEXT_REFILL_STARTUP_GRACE_MS = 15 * 60_000;

export class ModuleVersionTextRefillMonitor {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopping = false;
  private tickStartedAt: Date | null = null;
  private lastCycleAt: Date | null = null;
  private lastError: string | null = null;
  private lastSummary: unknown | null = null;
  private readonly startedAt = Date.now();

  constructor(
    private readonly pollIntervalMs = MODULE_VERSION_TEXT_REFILL_INTERVAL_MS,
    private readonly runRound: () => Promise<{ withoutTitle: number; filled: number }> = refillModuleVersionText,
    private readonly startupGraceMs = MODULE_VERSION_TEXT_REFILL_STARTUP_GRACE_MS,
  ) {}

  start() {
    if (this.timer) return;
    this.stopping = false;
    // Første runde etter fristen, så hver time. Uten den første ventet en runde en hel time etter fristen.
    setTimeout(() => void this.tick(), this.startupGraceMs).unref?.();
    this.timer = setInterval(() => void this.tick(), this.pollIntervalMs);
  }

  stop() {
    this.stopping = true;
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  health(): MonitorHealthSnapshot {
    return {
      name: "moduleVersionTextRefillMonitor",
      enabled: true,
      intervalMs: this.pollIntervalMs,
      running: this.running,
      tickStartedAt: this.tickStartedAt?.toISOString() ?? null,
      lastCycleAt: this.lastCycleAt?.toISOString() ?? null,
      lastError: this.lastError,
      lastSummary: this.lastSummary,
      maxTickMs: 10 * 60_000,
    };
  }

  /** Én runde. Offentlig for testene; timeren kaller den. */
  async tick() {
    if (this.running || this.stopping) return;
    if (Date.now() - this.startedAt < this.startupGraceMs) {
      this.lastCycleAt = new Date();
      this.lastSummary = { skipped: "startup_grace" };
      return;
    }
    this.running = true;
    this.tickStartedAt = new Date();
    try {
      const summary = await this.runRound();
      this.lastSummary = summary;
      this.lastError = null;
      if (summary.filled > 0) console.log(`[#1177] Filled title on ${summary.filled} module version(s) written by old code`);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      console.warn(`[#1177] Module version text refill failed: ${this.lastError}`);
    } finally {
      this.lastCycleAt = new Date();
      this.running = false;
      this.tickStartedAt = null;
    }
  }
}
