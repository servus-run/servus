import { describe, expect, it } from "vitest";
import type { Service } from "../../src/shared/types.js";
import {
  dashboardPollingIntervalMs,
  serviceAttention,
  sortProjectsFailureFirst,
  sortServicesFailureFirst,
} from "../../src/web/DashboardOverview.js";
import {
  appendTelemetrySample,
  buildSparklinePath,
  computeLoadSummary,
  formatBinaryBytes,
  formatBinaryPair,
  formatSparklineDelta,
  formatUptime,
  MAX_TELEMETRY_SAMPLES,
} from "../../src/web/HostSparklines.js";
import {
  buildMonitorSearchParams,
  isServiceSortKey,
  isStorageSortKey,
  normalizeMonitorSearch,
} from "../../src/web/MonitorPage.js";

function makeService(overrides: Partial<Service> & Pick<Service, "id" | "name">): Service {
  return {
    projectId: "proj-1",
    image: "nginx:alpine",
    port: 80,
    hostname: `${overrides.name}.internal`,
    replicas: 1,
    revision: 1,
    deployedRevision: 1,
    state: "running",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    lastError: null,
    ...overrides,
  };
}

describe("Wave 3 Track A: Host telemetry binary units, load summary, and sparklines", () => {
  it("formats 1024-based binary byte units consistently across B, KiB, MiB, GiB, TiB", () => {
    expect(formatBinaryBytes(0)).toBe("0 B");
    expect(formatBinaryBytes(-10)).toBe("0 B");
    expect(formatBinaryBytes(Number.NaN)).toBe("0 B");
    expect(formatBinaryBytes(512)).toBe("512 B");
    expect(formatBinaryBytes(1536)).toBe("1.5 KiB");
    expect(formatBinaryBytes(1024 ** 2)).toBe("1 MiB");
    expect(formatBinaryBytes(512 * 1024 ** 2)).toBe("512 MiB");
    expect(formatBinaryBytes(18.2 * 1024 ** 3)).toBe("18.2 GiB");
    expect(formatBinaryBytes(2 * 1024 ** 4)).toBe("2 TiB");

    expect(formatBinaryPair(3.5 * 1024 ** 3, 8 * 1024 ** 3)).toBe("3.5 / 8 GiB");
    expect(formatBinaryPair(512 * 1024 ** 2, 8 * 1024 ** 3)).toBe("512 MiB / 8 GiB");
    expect(formatBinaryPair(0, 64 * 1024 ** 3)).toBe("0 B / 64 GiB");

    expect(formatUptime(45)).toBe("0m");
    expect(formatUptime(3900)).toBe("1h 5m");
    expect(formatUptime(86400 * 3 + 7200)).toBe("3d 2h");
  });

  it("computes unclamped load capacity percentages and high-load thresholds honestly", () => {
    expect(computeLoadSummary(0.86, 4)).toEqual({
      cpuCount: 4,
      loadRatioPct: 22,
      highLoad: false,
      severity: "ok",
    });
    expect(computeLoadSummary(3.0, 4)).toEqual({
      cpuCount: 4,
      loadRatioPct: 75,
      highLoad: false,
      severity: "warn",
    });
    expect(computeLoadSummary(6.0, 4)).toEqual({
      cpuCount: 4,
      loadRatioPct: 150,
      highLoad: true,
      severity: "crit",
    });
  });

  it("builds bounded sparkline SVG paths and maintains a rolling 20-sample history buffer", () => {
    expect(buildSparklinePath([])).toEqual({
      linePath: "",
      areaPath: "",
      min: 0,
      max: 0,
      delta: 0,
    });

    const single = buildSparklinePath([44], 80, 20, 2);
    expect(single.linePath).toBe("M0,10 L80,10");
    expect(single.delta).toBe(0);
    expect(formatSparklineDelta([44])).toBe("baseline");

    const flat = buildSparklinePath([40, 40, 40], 80, 20, 2);
    expect(flat.linePath).toBe("M0,10 L80,10");
    expect(formatSparklineDelta([40, 40, 40])).toBe("0%");

    const rising = buildSparklinePath([10, 30, 20, 50], 80, 20, 2);
    expect(rising.min).toBe(10);
    expect(rising.max).toBe(50);
    expect(rising.delta).toBe(40);
    expect(rising.linePath).toBe("M0,18 L26.7,10 L53.3,14 L80,2");
    expect(rising.areaPath).toBe("M0,18 L26.7,10 L53.3,14 L80,2 L80,20 L0,20 Z");
    expect(formatSparklineDelta([10, 30, 20, 50])).toBe("+40%");
    expect(formatSparklineDelta([50, 35])).toBe("-15%");

    let history = appendTelemetrySample([], { sampledAt: "t1", loadPct: 20, memPct: 40, diskPct: 30 });
    history = appendTelemetrySample(history, { sampledAt: "t1", loadPct: 22, memPct: 41, diskPct: 30 });
    expect(history).toHaveLength(1);
    expect(history[0]?.loadPct).toBe(22);

    for (let i = 2; i <= 25; i++) {
      history = appendTelemetrySample(history, {
        sampledAt: `t${i}`,
        loadPct: i,
        memPct: 40,
        diskPct: 30,
      });
    }
    expect(history).toHaveLength(MAX_TELEMETRY_SAMPLES);
    expect(history[0]?.sampledAt).toBe("t6");
    expect(history[history.length - 1]?.sampledAt).toBe("t25");
  });
});

describe("Wave 3 Track A: Failure-first sorting and adaptive polling", () => {
  it("always ranks failed and attention services above manual saved drag-order", () => {
    const healthyB = makeService({ id: "b", name: "beta", state: "running" });
    const healthyA = makeService({ id: "a", name: "alpha", state: "running" });
    const deploying = makeService({ id: "d", name: "deploy-worker", state: "deploying" });
    const failedTwo = makeService({ id: "f2", name: "failed-two", state: "failed" });
    const failedOne = makeService({ id: "f1", name: "failed-one", state: "failed" });
    const pendingEdit = makeService({
      id: "p",
      name: "pending-edit",
      state: "running",
      revision: 3,
      deployedRevision: 2,
    });

    expect(serviceAttention(failedOne)).toBe(4);
    expect(serviceAttention(deploying)).toBe(1);
    expect(serviceAttention(pendingEdit)).toBe(1);
    expect(serviceAttention(healthyA)).toBe(0);

    const savedOrder = ["b", "a", "p", "d", "f2", "f1"];
    const sorted = sortServicesFailureFirst(
      [healthyA, healthyB, deploying, failedOne, failedTwo, pendingEdit],
      savedOrder,
    );

    expect(sorted.map((s) => s.id)).toEqual(["f2", "f1", "p", "d", "b", "a"]);
  });

  it("always ranks projects with failures or attention ahead of manual saved project order", () => {
    const entries = [
      { project: { id: "p-healthy-1", name: "Alpha" }, score: 0 },
      { project: { id: "p-healthy-2", name: "Beta" }, score: 0 },
      { project: { id: "p-deploying", name: "Gamma" }, score: 1 },
      { project: { id: "p-failed", name: "Delta" }, score: 4 },
      { project: { id: "p-error", name: "Epsilon" }, score: 5 },
    ];
    const savedOrder = ["p-healthy-2", "p-healthy-1", "p-deploying", "p-failed", "p-error"];

    const sorted = sortProjectsFailureFirst(entries, savedOrder);
    expect(sorted.map((e) => e.project.id)).toEqual([
      "p-error",
      "p-failed",
      "p-deploying",
      "p-healthy-2",
      "p-healthy-1",
    ]);
  });

  it("polls faster only when workloads are deploying/pending/failed and pauses when hidden", () => {
    expect(dashboardPollingIntervalMs([{ state: "running" }, { state: "stopped" }], "visible")).toBe(15_000);
    expect(dashboardPollingIntervalMs(undefined, "visible")).toBe(15_000);
    expect(dashboardPollingIntervalMs([{ state: "running" }, { state: "deploying" }], "visible")).toBe(5_000);
    expect(dashboardPollingIntervalMs([{ state: "pending" }], "visible")).toBe(5_000);
    expect(dashboardPollingIntervalMs([{ state: "failed" }], "visible")).toBe(5_000);
    expect(dashboardPollingIntervalMs([{ state: "failed" }], "hidden")).toBe(false);
  });
});

describe("Wave 3 Track A: Monitor URL search state normalization", () => {
  it("normalizes raw string and boolean query params while rejecting invalid values and non-admin tabs", () => {
    expect(
      normalizeMonitorSearch(
        {
          tab: "storage",
          q: "postgres",
          sort: "size",
          dir: "ascending",
          group: "false",
          eventType: "container",
          hideExec: "1",
          unmanaged: "0",
        },
        true,
      ),
    ).toEqual({
      tab: "storage",
      q: "postgres",
      sort: "size",
      dir: "ascending",
      group: false,
      eventType: "container",
      hideExec: true,
      unmanaged: false,
    });

    expect(
      normalizeMonitorSearch(
        {
          tab: "events",
          sort: "invalidField",
          dir: "sideways",
          group: "maybe",
          eventType: "unknownType",
          hideExec: "nope",
          unmanaged: true,
        },
        false,
      ),
    ).toEqual({
      tab: "services",
      unmanaged: true,
    });

    expect(isServiceSortKey("networkRxBytes")).toBe(true);
    expect(isServiceSortKey("size")).toBe(false);
    expect(isStorageSortKey("size")).toBe(true);
    expect(isStorageSortKey("memoryBytes")).toBe(false);
  });

  it("builds tidy URL search params omitting defaults while preserving active filters and sort direction", () => {
    expect(
      buildMonitorSearchParams({
        tab: "services",
        sort: "memoryBytes",
        dir: "descending",
        group: true,
        eventType: "all",
        hideExec: false,
        unmanaged: true,
      }),
    ).toEqual({});

    expect(
      buildMonitorSearchParams({
        tab: "services",
        sort: "memoryBytes",
        dir: "ascending",
        group: false,
        q: "api",
      }),
    ).toEqual({
      dir: "ascending",
      group: false,
      q: "api",
    });

    expect(
      buildMonitorSearchParams({
        tab: "events",
        eventType: "container",
        hideExec: true,
        q: "oom",
      }),
    ).toEqual({
      tab: "events",
      eventType: "container",
      hideExec: true,
      q: "oom",
    });

    expect(
      buildMonitorSearchParams({
        tab: "storage",
        sort: "project",
        dir: "ascending",
        unmanaged: false,
      }),
    ).toEqual({
      tab: "storage",
      sort: "project",
      dir: "ascending",
      unmanaged: false,
    });
  });
});
