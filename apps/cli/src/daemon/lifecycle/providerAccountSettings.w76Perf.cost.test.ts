import { setImmediate } from "node:timers/promises";
import { lstat, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat) };
});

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
  it("reports directory probe errors while discovering provider homes", async () => {
    const base = await mkdtemp(join(tmpdir(), "provider-settings-"));
    const root = join(base, "materialized");
    const selection = join(base, "profile");
    const denial = Object.assign(new Error("Directory access denied"), { code: "EACCES" });
    const onUnhandled = vi.fn();
    const onError = vi.fn();
    state.roots = [{ name: "materialized", path: root }];
    state.selections = [{ serviceDirectoryName: "anthropic", kind: "profile", selectionId: "p1", directory: selection }];
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(lstat).mockImplementation(async (path, options) => {
      if (path === join(root, "claude")) throw denial;
      if (path === join(selection, "claude", "claude-home")) await setImmediate();
      return fs.lstat(path, options);
    });
    let published: unknown;
    const runtime = createProviderAccountSettingsController({
      scopeKey: "acct-1",
      activeServerDir: base,
      materializationBaseDir: base,
      processEnv: { HOME: base },
      onError,
      apiMachine: {
        updateDaemonState: async (fn: (s: unknown) => unknown) => { published = fn({ startedAt: 1 }); },
      } as never,
    });
    process.on("unhandledRejection", onUnhandled);
    try {
      await runtime.refresh();
      expect(published).toMatchObject({
        providerSettingsV1: { claude: { status: "error", reason: "provider_settings_failed" } },
      });
      expect(onError.mock.calls).toEqual([[denial]]);
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", onUnhandled);
      vi.mocked(lstat).mockReset();
      await runtime.stop();
      await rm(base, { recursive: true, force: true });
    }
  });
});
