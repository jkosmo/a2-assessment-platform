// #1177: workeren fyller modulversjoner uten tittel, i stedet for et manuelt skript i prod. Ingen runde i oppstartsfristen (den gamle
// koden går fortsatt under en utrulling); etter den kjører runden, og en runde som feiler, står i helsesvaret uten å stoppe workeren.
import { describe, expect, it, vi } from "vitest";
import { ModuleVersionTextRefillMonitor } from "../../src/modules/content/ModuleVersionTextRefillMonitor.js";

describe("ModuleVersionTextRefillMonitor", () => {
  it("i oppstartsfristen: ingen runde, og sammendraget sier hvorfor", async () => {
    const round = vi.fn(async () => ({ withoutTitle: 0, filled: 0 }));
    const monitor = new ModuleVersionTextRefillMonitor(60_000, round, 15 * 60_000);
    await monitor.tick();
    expect(round).not.toHaveBeenCalled();
    expect(monitor.health().lastSummary).toEqual({ skipped: "startup_grace" });
  });

  it("etter fristen: runden kjører, og sammendraget står i helsesvaret", async () => {
    const round = vi.fn(async () => ({ withoutTitle: 2, filled: 2 }));
    const monitor = new ModuleVersionTextRefillMonitor(60_000, round, 0);
    await monitor.tick();
    expect(round).toHaveBeenCalledTimes(1);
    expect(monitor.health()).toMatchObject({ name: "moduleVersionTextRefillMonitor", lastSummary: { withoutTitle: 2, filled: 2 }, lastError: null, running: false });
    expect(monitor.health().lastCycleAt).not.toBeNull();
  });

  it("en runde som feiler: feilen står i helsesvaret, og runden regnes som ferdig (workeren blir ikke «stalled»)", async () => {
    const monitor = new ModuleVersionTextRefillMonitor(60_000, async () => { throw new Error("db nede"); }, 0);
    await monitor.tick();
    expect(monitor.health()).toMatchObject({ lastError: "db nede", running: false });
    expect(monitor.health().lastCycleAt).not.toBeNull();
  });

  it("stoppet: ingen ny runde", async () => {
    const round = vi.fn(async () => ({ withoutTitle: 0, filled: 0 }));
    const monitor = new ModuleVersionTextRefillMonitor(60_000, round, 0);
    monitor.stop();
    await monitor.tick();
    expect(round).not.toHaveBeenCalled();
  });
});
