import { describe, expect, it } from "vitest";
import { startTelemetryCollector } from "./collector.js";

describe("W76 Telemetry collector stale partition cleanup concurrency cost contract", () => {
  it("clears multiple withdrawn environment partitions concurrently", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const cleared: string[] = [];
    const stalePartitions = ["environment:stale-1", "environment:stale-2", "environment:stale-3", "environment:stale-4"];
    const runtime = {
      store: {
        async listPartitions() { return [...stalePartitions]; },
      },
      async clear(partition: string) {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        cleared.push(partition);
      },
    };
    const collector = await startTelemetryCollector({
      port: 0,
      runtime: runtime as never,
      readAssignments: async () => [],
      subscribeAssignmentsChanged: () => () => {},
    });
    await collector.stop();
    expect(cleared.sort()).toEqual([...stalePartitions].sort());
    expect(maxInFlight).toBe(4);
  });
});
