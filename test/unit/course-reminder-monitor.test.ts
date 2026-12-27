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

const { CourseReminderMonitor, REMINDER_MAX_RETRIES } = await import("../../src/modules/course/CourseReminderMonitor.js");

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

  it("stop() is safe when never started", () => {
    const monitor = new CourseReminderMonitor(1000, vi.fn());
    expect(() => monitor.stop()).not.toThrow();
  });
});
