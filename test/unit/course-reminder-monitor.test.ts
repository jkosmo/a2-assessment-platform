import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { warmModuleGraph } from "../support/moduleGraphWarmup.js";

// #497 — CourseReminderMonitor is env-gated on PARTICIPANT_NOTIFICATION_CHANNEL and must never crash
// the worker when a schedule run throws. We toggle the channel via a mutable mock env object.

const mockEnv = {
  PARTICIPANT_NOTIFICATION_CHANNEL: "log" as string,
  COURSE_REMINDER_INTERVAL_MS: 86_400_000,
};

vi.mock("../../src/config/env.js", () => ({ env: mockEnv }));
vi.mock("../../src/modules/course/courseReminderService.js", () => ({
  runCourseReminderSchedule: vi.fn().mockResolvedValue({ sent: 0 }),
}));

const { CourseReminderMonitor, REMINDER_MAX_DELIVERY_RETRIES, REMINDER_MAX_RETRIES } = await import("../../src/modules/course/CourseReminderMonitor.js");

afterEach(() => {
  mockEnv.PARTICIPANT_NOTIFICATION_CHANNEL = "log";
  vi.clearAllMocks();
});

// #994: modulgrafen leses her, ikke i første test. Se test/support/moduleGraphWarmup.ts.
warmModuleGraph(() => import("../../src/modules/course/CourseReminderMonitor.js"));

describe("CourseReminderMonitor (#497)", () => {
  it("does not schedule when the notification channel is disabled", () => {
    mockEnv.PARTICIPANT_NOTIFICATION_CHANNEL = "disabled";
    const run = vi.fn().mockResolvedValue({});
    const monitor = new CourseReminderMonitor(1000, run);
    monitor.start();
    expect(monitor.getStatus().enabled).toBe(false);
    expect(run).not.toHaveBeenCalled();
    monitor.stop();
  });

  it("runs an immediate tick on start when enabled", async () => {
    const run = vi.fn().mockResolvedValue({ sent: 2 });
    const monitor = new CourseReminderMonitor(1_000_000, run);
    monitor.start();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const status = monitor.getStatus();
    expect(status.enabled).toBe(true);
    expect(status.lastError).toBeNull();
    expect(status.lastSummary).toEqual({ sent: 2 });
    monitor.stop();
  });

  it("swallows a schedule error without crashing and records lastError", async () => {
    const run = vi.fn().mockRejectedValue(new Error("boom"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const monitor = new CourseReminderMonitor(1_000_000, run);
    monitor.start();
    await vi.waitFor(() => expect(monitor.getStatus().lastError).toBe("boom"));
    monitor.stop();
    warn.mockRestore();
  });

  // Jobben går én gang i døgnet. Under utrullingen av 2.230.0 var databasen full i 11 sekunder, og kjøringen ble ikke tatt igjen.
  describe("en kjøring som feiler, prøves igjen", () => {
    const DAY = 86_400_000;
    const RETRY = 300_000;
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("etter fem minutter, og ikke mer når den lykkes", async () => {
      const run = vi.fn().mockRejectedValueOnce(new Error("Too many database connections")).mockResolvedValue({ sent: 1 });
      const monitor = new CourseReminderMonitor(DAY, run);
      monitor.start();
      await vi.advanceTimersByTimeAsync(RETRY - 1);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(run).toHaveBeenCalledTimes(2);
      expect(monitor.getStatus()).toMatchObject({ lastError: null, lastSummary: { sent: 1 } });
      await vi.advanceTimersByTimeAsync(DAY - RETRY - 1);
      expect(run).toHaveBeenCalledTimes(2);
      monitor.stop();
    });

    it("gir seg etter en time, og begynner på nytt ved neste ordinære kjøring", async () => {
      const run = vi.fn().mockRejectedValue(new Error("nede"));
      const monitor = new CourseReminderMonitor(DAY, run);
      monitor.start();
      await vi.advanceTimersByTimeAsync(DAY - 1);
      expect(run).toHaveBeenCalledTimes(1 + REMINDER_MAX_RETRIES);
      await vi.advanceTimersByTimeAsync(1 + RETRY);
      expect(run).toHaveBeenCalledTimes(1 + REMINDER_MAX_RETRIES + 2);
      monitor.stop();
    });

    it("ikke etter stop(), heller ikke når kjøringen feiler etterpå", async () => {
      let fail!: (error: Error) => void;
      const run = vi.fn().mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
      const monitor = new CourseReminderMonitor(DAY, run);
      monitor.start();
      monitor.stop();
      fail(new Error("for sent"));
      await vi.advanceTimersByTimeAsync(DAY);
      expect(run).toHaveBeenCalledTimes(1);

      const waiting = new CourseReminderMonitor(DAY, vi.fn().mockRejectedValue(new Error("nede")));
      waiting.start();
      await vi.advanceTimersByTimeAsync(1);
      waiting.stop();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  // #1220: kjøringen gikk bra, men e-posttjenesten avviste noen av e-postene. Før ble de ikke prøvd igjen før neste døgn, og da er
  // forvarselet for dagen borte.
  describe("e-poster som ikke ble levert, prøves igjen (#1220)", () => {
    const DAY = 86_400_000;
    const HOUR = 3_600_000;
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-27T22:30:00.000Z"));
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("etter en time, og ikke mer når alle er levert", async () => {
      const run = vi.fn().mockResolvedValueOnce({ failed: 2, failedRetryable: 2 }).mockResolvedValue({ failed: 0, failedRetryable: 0 });
      const monitor = new CourseReminderMonitor(DAY, run);
      monitor.start();
      await vi.advanceTimersByTimeAsync(HOUR - 1);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(run).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(DAY - HOUR - 1);
      expect(run).toHaveBeenCalledTimes(2);
      expect(monitor.getStatus().lastError).toBeNull();
      monitor.stop();
    });

    it("gir seg etter tre forsøk, og neste ordinære kjøring har sine egne", async () => {
      const run = vi.fn().mockResolvedValue({ failed: 1, failedRetryable: 1 });
      const monitor = new CourseReminderMonitor(DAY, run);
      monitor.start();
      await vi.advanceTimersByTimeAsync(DAY - 1);
      expect(run).toHaveBeenCalledTimes(1 + REMINDER_MAX_DELIVERY_RETRIES);
      await vi.advanceTimersByTimeAsync(1 + HOUR);
      expect(run).toHaveBeenCalledTimes(1 + REMINDER_MAX_DELIVERY_RETRIES + 2);
      monitor.stop();
    });

    it("KONTROLL: ikke når de som feilet kan ha gått fram, og ikke etter stop()", async () => {
      const uncertainOnly = vi.fn().mockResolvedValue({ failed: 1, failedRetryable: 0 });
      const monitor = new CourseReminderMonitor(DAY, uncertainOnly);
      monitor.start();
      await vi.advanceTimersByTimeAsync(DAY - 1);
      expect(uncertainOnly).toHaveBeenCalledTimes(1);
      monitor.stop();

      const stopped = new CourseReminderMonitor(DAY, vi.fn().mockResolvedValue({ failed: 1, failedRetryable: 1 }));
      stopped.start();
      await vi.advanceTimersByTimeAsync(1);
      stopped.stop();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("forsøk etter midnatt (UTC) gjelder dagen kjøringen startet, og husker hvilke som kan ha gått; neste døgn er en ny dag", async () => {
      const seen: Array<{ asOf: string; uncertain: Set<string> }> = [];
      const run = vi.fn().mockImplementation(async (cycle: { asOf: Date; uncertain: Set<string> }) => {
        seen.push({ asOf: cycle.asOf.toISOString(), uncertain: cycle.uncertain });
        if (seen.length === 1) return { failed: 1, failedRetryable: 1 };
        if (seen.length === 2) throw new Error("databasen er nede");
        return { failed: 0, failedRetryable: 0 };
      });
      vi.setSystemTime(new Date("2026-12-27T23:30:00.000Z"));
      const monitor = new CourseReminderMonitor(DAY, run);
      monitor.start();
      // Forsøkene går 00:30 og 00:35 den 28.
      await vi.advanceTimersByTimeAsync(HOUR + 300_000);
      expect(new Date().toISOString()).toBe("2026-12-28T00:35:00.000Z");
      expect(seen.map((s) => s.asOf)).toEqual(Array(3).fill("2026-12-27T23:30:00.000Z"));
      expect(seen[1].uncertain).toBe(seen[0].uncertain);
      expect(seen[2].uncertain).toBe(seen[0].uncertain);
      await vi.advanceTimersByTimeAsync(DAY - HOUR - 300_000);
      expect(seen).toHaveLength(4);
      expect(seen[3].asOf).toBe("2026-12-28T23:30:00.000Z");
      expect(seen[3].uncertain).not.toBe(seen[0].uncertain);
      monitor.stop();
    });
  });

  it("stop() is safe when never started", () => {
    const monitor = new CourseReminderMonitor(1000, vi.fn());
    expect(() => monitor.stop()).not.toThrow();
  });
});
