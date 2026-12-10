import { describe, expect, it, vi } from "vitest";
import { InstalledPluginCapabilityEntryV1Schema } from "@happier-dev/protocol/capabilities";
import { createTemporaryComputerCreatorDependencies } from "./temporaryComputerCreatorDependencies";

const EXTERNAL_AGENT = { pluginId: "acme.ext", localId: "assistant" } as const;
describe("W66-P5 temporaryComputerCreatorDependencies resolveAgentPluginDistribution cost contracts", () => {
  it("skips readInstalledPlugins machine RPC (1 -> 0) when projected immutableGenerationId is missing", async () => {
    const readInstalledPlugins = vi.fn(async () => []);
    const execute = vi.fn(async () => ({ ok: true as const, result: { sources: [] } }));
    const composed = createTemporaryComputerCreatorDependencies({
      teamCredentialServerId: "srv-1",
      teamCredentialResources: [],
      teamCredentialResourceStatusByKey: new Map([["team-1:resource-1", { kind: "current" as const }]]),
      selectedTeamCredentialModel: null,
      agentCatalogMachineId: "machine-1",
      projectedAgentsById: { assistant: { id: "assistant", identity: EXTERNAL_AGENT, providerOwnedEnvironmentKeys: [], cli: { install: { managed: { kind: "managed_package" } } } } as never },
      installedPluginPackagesById: {
        "acme.ext": { id: "acme.ext", displayName: "Ext", version: "1.0.0", enabled: true, source: { kind: "package", locator: "@acme/ext" } } as never,
      },
      registryActionExecution: { scope: { serverId: "srv-1", accountId: "acct-1" }, isCurrent: () => true, execute: execute as never },
      readInstalledPlugins,
    });

    const res = await composed.dependencies.resolveAgentPluginDistribution({
      agentTarget: { kind: "agent", identity: EXTERNAL_AGENT },
      signal: new AbortController().signal,
    });
    expect(res).toBeNull();
    expect(readInstalledPlugins).toHaveBeenCalledTimes(0);
    expect(execute).toHaveBeenCalledTimes(0);
  });

  it("overlaps readInstalledPlugins with registries.sources.list (peak concurrency === 2)", async () => {
    let inFlight = 0;
    let peak = 0;
    let releaseBoth!: () => void;
    const bothEntered = new Promise<void>((r) => { releaseBoth = r; });

    const inventory = [InstalledPluginCapabilityEntryV1Schema.parse({
      pluginId: EXTERNAL_AGENT.pluginId, desiredGeneration: "gen-1", appliedGeneration: "gen-1",
      admittedIntegrity: `sha512-${"A".repeat(86)}==`, title: "Ext", description: null, version: "1.0.0", enabled: true,
      source: { kind: "package", locator: "@acme/ext" },
      install: { mode: "managed", manifestVersion: "2", trust: { pluginId: EXTERNAL_AGENT.pluginId, state: "trusted", approvedAtMs: 1, distribution: { kind: "npm", registryOrigin: "https://registry.npmjs.org", packageName: "@acme/ext" } } },
      compatibility: { status: "compatible", diagnostics: [] }, diagnostics: [],
    })];

    const composed = createTemporaryComputerCreatorDependencies({
      teamCredentialServerId: "srv-1",
      teamCredentialResources: [],
      teamCredentialResourceStatusByKey: new Map([["team-1:resource-1", { kind: "current" as const }]]),
      selectedTeamCredentialModel: null,
      agentCatalogMachineId: "machine-1",
      projectedAgentsById: { assistant: { id: "assistant", identity: EXTERNAL_AGENT, providerOwnedEnvironmentKeys: [], cli: { install: { managed: { kind: "managed_package" } } } } as never },
      installedPluginPackagesById: {
        "acme.ext": { id: "acme.ext", displayName: "Ext", version: "1.0.0", enabled: true, immutableGenerationId: "gen-1", source: { kind: "package", locator: "@acme/ext" } } as never,
      },
      registryActionExecution: {
        scope: { serverId: "srv-1", accountId: "acct-1" },
        isCurrent: () => true,
        execute: (async (actionId: string) => {
          if (actionId === "registries.sources.list") {
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            if (inFlight >= 2) releaseBoth();
            await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
            inFlight -= 1;
            return { ok: true as const, result: { sources: [] } };
          }
          return { ok: false as const, errorCode: "not_found", error: "not_found" };
        }) as never,
      },
      readInstalledPlugins: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        if (inFlight >= 2) releaseBoth();
        await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
        inFlight -= 1;
        return inventory;
      },
    });

    await composed.dependencies.resolveAgentPluginDistribution({
      agentTarget: { kind: "agent", identity: EXTERNAL_AGENT },
      signal: new AbortController().signal,
    });
    expect(peak).toBe(2);
  });
});
