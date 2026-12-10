import { describe, expect, it } from "vitest";
import type { BackgroundServiceContext } from "@happier-dev/plugin-sdk/background-services";
import { CHANNEL_DELIVERIES_COLLECTION, CHANNEL_STATE_COLLECTION } from "./collections.js";
import { runConversationOutwardDeliveryCycle } from "./outwardDeliverySupervisor.js";

describe("W80 Channels outwardDeliverySupervisor parallel discovery cost contract", () => {
  it("overlaps binding discovery and changed-state lookups concurrently via Promise.all", async () => {
    let inFlight = 0;
    let peak = 0;
    const stateQuery = async () => {
      inFlight += 1;
      if (inFlight > peak) peak = inFlight;
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      return { rows: [], nextCursor: undefined, changeCursor: 1 };
    };
    const emptyCol = {
      get: async () => null,
      put: async () => ({ status: "updated" as const, revision: 1 }),
      forget: async () => ({ status: "deleted" as const }),
      batch: async () => ({ status: "updated" as const, results: [] }),
      watch: () => ({ dispose() {} }),
      query: stateQuery,
    };
    const context = {
      signal: new AbortController().signal,
      services: {
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        actions: {
          getCurrentExecutionRouting: async () => ({
            serverIdentityId: "s",
            machineId: "m",
            machineInstallationId: "i",
            pluginId: "happier.channels",
            materializationId: "mat",
          }),
        },
        targetedContributions: {
          observeForSelf: () => ({
            dispose() {},
            readCurrent: async () => ({
              occurrenceId: "o",
              sourceCustody: { kind: "development", registeredRootId: "r" },
              contributions: [],
            }),
          }),
        },
        storage: {
          account: {
            collection: (def: { id: string }) => {
              if (def.id === CHANNEL_STATE_COLLECTION.id || def.id === CHANNEL_DELIVERIES_COLLECTION.id) {
                return emptyCol;
              }
              throw new Error(def.id);
            },
          },
        },
      },
    } as unknown as BackgroundServiceContext;

    await runConversationOutwardDeliveryCycle({
      context,
      runDeleteFinalization: false,
      runDeliveryScan: false,
      changedStateRowIds: ["conn-1"],
      retentionSweep: { notBefore: Date.now() + 60_000 },
    });

    expect(peak).toBeGreaterThanOrEqual(2);
  });
});
