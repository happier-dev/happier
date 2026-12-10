import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  listInFlight: 0,
  maxListInFlight: 0,
  roots: [] as Array<{ name: string; path: string }>,
  selections: [] as Array<{ serviceDirectoryName: string; kind: string; selectionId: string; directory: string }>,
  receivedTargetIds: [] as string[],
}));

vi.mock("@/daemon/connectedServices/materialize/cleanup/ConnectedServiceMaterializedHomeCleanupScheduler", () => ({
  listConnectedServiceMaterializedIdentityRoots: vi.fn(async () => {
    state.listInFlight += 1;
    if (state.listInFlight > state.maxListInFlight) state.maxListInFlight = state.listInFlight;
    await new Promise((r) => setTimeout(r, 25));
    state.listInFlight -= 1;
    return state.roots;
  }),
}));

vi.mock("@/daemon/connectedServices/homes/inventory", () => ({
  listExistingConnectedServiceHomeSelections: vi.fn(async () => {
    state.listInFlight += 1;
    if (state.listInFlight > state.maxListInFlight) state.maxListInFlight = state.listInFlight;
    await new Promise((r) => setTimeout(r, 25));
    state.listInFlight -= 1;
    return state.selections;
  }),
}));

vi.mock("@/plugins/runtime/reload/singleton", () => ({
  pluginReloadController: {
    subscribe: () => () => {}, tryAcquireRuntimeRegistry: vi.fn(async () => ({
      registry: {
        contributes: {
          agents: [{
            id: "claude",
            pluginId: "claude",
            richDefinition: { definition: { accountSettings: { settingLocalIds: ["s1"] } } },
          }],
        },
        acquireAgentCatalogEntry: async () => ({
          getConnectedServiceStateSharingDescriptor: async () => ({
            nativeHome: {
              environmentKey: "CLAUDE_CONFIG_DIR",
              defaultRelativePath: ".claude",
              materializedDirectoryName: "claude-home",
            },
          }),
          applyAccountSettings: async (targets: readonly { id: string }[]) => {
            state.receivedTargetIds.push(...targets.map((t) => t.id));
            return { status: "applied" };
          },
        }),
      },
      release: async () => {},
    })),
  },
}));

vi.mock("@/settings/accountSettings/activeAccountSettingsSnapshot", () => ({
  getActiveAccountSettingsSnapshot: () => ({ scopeKey: "acct-1" }), subscribeActiveAccountSettingsKeys: () => () => {},
}));

import { createProviderAccountSettingsController } from "./providerAccountSettings";

describe("W76 Daemon provider account settings discovery concurrency cost contract", () => {
  it("overlaps materialized-root and home-selection enumeration and preserves deterministic target order", async () => {
    const base = await mkdtemp(join(tmpdir(), "w76-prov-settings-"));
    try {
      state.listInFlight = 0;
      state.maxListInFlight = 0;
      state.receivedTargetIds = [];
      const rootA = join(base, "mat-a");
      const rootB = join(base, "mat-b");
      const selA = join(base, "sel-a");
      await mkdir(join(rootA, "claude"), { recursive: true });
      await mkdir(join(rootB, "claude"), { recursive: true });
      await mkdir(join(selA, "claude", "claude-home"), { recursive: true });
      state.roots = [
        { name: "root-a", path: rootA },
        { name: "root-b", path: rootB },
      ];
      state.selections = [
        { serviceDirectoryName: "anthropic", kind: "profile", selectionId: "p1", directory: selA },
      ];

      const runtime = createProviderAccountSettingsController({
        scopeKey: "acct-1",
        activeServerDir: base,
        materializationBaseDir: base,
        processEnv: { HOME: base },
        onError: (err) => { throw err; },
        apiMachine: {
          updateDaemonState: vi.fn(async (fn: (s: unknown) => unknown) => { fn({ startedAt: 1 }); }),
        } as never,
      });

      await runtime.refresh();
      await runtime.stop();
      expect(state.maxListInFlight).toBe(2);
      expect(state.receivedTargetIds).toEqual(["native", "root-a", "root-b", "anthropic:profile:p1"]);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
