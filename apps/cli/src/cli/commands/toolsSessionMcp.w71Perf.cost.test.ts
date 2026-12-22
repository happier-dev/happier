import { afterEach, describe, expect, it, vi } from "vitest";

describe("W71 CLI/daemon cold-import cost contracts", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/protocol/actions/actionSpecs");
    vi.doUnmock("@modelcontextprotocol/client");
    vi.doUnmock("@modelcontextprotocol/core");
    vi.doUnmock("@happier-dev/deployments");
    vi.doUnmock("@happier-dev/cli-common/machines/managed");
    vi.doUnmock("@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap");
    vi.doUnmock("@happier-dev/cli-common/machineSetup");
    vi.doUnmock("@happier-dev/protocol/registries");
    vi.doUnmock("@happier-dev/protocol/prompts/library/skills/skillActionOperations");
    vi.doUnmock("http-proxy");
    vi.doUnmock("./qrcode");
    vi.doUnmock("@/ui/qrcode");
    vi.doUnmock("fastify");
    vi.doUnmock("@happier-dev/agents");
    vi.resetModules();
  }, 60_000);

  it("loads toolsSessionMcp without eager actionSpecs or MCP SDK modules", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("toolsSessionMcp must not eagerly import @happier-dev/protocol/actions/actionSpecs");
    });
    vi.doMock("@modelcontextprotocol/client", () => {
      throw new Error("toolsSessionMcp must not eagerly import @modelcontextprotocol/client");
    });
    vi.doMock("@modelcontextprotocol/core", () => {
      throw new Error("toolsSessionMcp must not eagerly import @modelcontextprotocol/core");
    });

    const mod = await import("./toolsSessionMcp");
    expect(typeof mod.callSessionMcpTool).toBe("function");
    expect(typeof mod.callSessionToolOperation).toBe("function");
    expect(typeof mod.listSessionMcpTools).toBe("function");
  }, 60_000);

  it("loads environmentRegistryConfig, managedPresetOrigination, and agentIsolation/provisioning without root barrels", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/deployments", () => {
      throw new Error("environmentRegistryConfig must not import @happier-dev/deployments root barrel");
    });
    vi.doMock("@happier-dev/cli-common/machines/managed", () => {
      throw new Error("managedPresetOrigination must not import @happier-dev/cli-common/machines/managed barrel");
    });
    vi.doMock("@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap", () => {
      throw new Error("provisioning must not import @happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap");
    });
    vi.doMock("@happier-dev/cli-common/machineSetup", () => {
      throw new Error("provisioning must not import @happier-dev/cli-common/machineSetup barrel");
    });

    const envReg = await import("@/deployments/secrets/environmentRegistryConfig");
    const presetOrig = await import("@/api/managedPresetOrigination");
    const prov = await import("@/daemon/agentIsolation/provisioning");
    expect(typeof envReg.createEnvironmentRegistryConfigForHost).toBe("function");
    expect(typeof presetOrig.prepareOriginalAccountManagedPresetAcquire).toBe("function");
    expect(typeof prov.buildAgentIsolationProvisioningSteps).toBe("function");
  }, 60_000);

  it("loads createCliRegistryHost, createCliRegistryUpdateCheck, homeCarrierOrigin, ui/auth, and runnerBrokerReadinessApplication without eager heavy deps", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/registries", () => {
      throw new Error("createCliRegistryHost must not eagerly import @happier-dev/protocol/registries");
    });
    vi.doMock("@happier-dev/protocol/prompts/library/skills/skillActionOperations", () => {
      throw new Error("createCliRegistryUpdateCheck must not eagerly import skillActionOperations (diff)");
    });
    vi.doMock("http-proxy", () => {
      throw new Error("homeCarrierOrigin must not eagerly import http-proxy");
    });
    vi.doMock("@/ui/qrcode", () => {
      throw new Error("ui/auth must not eagerly import qrcode / qrcode-terminal");
    });
    vi.doMock("fastify", () => {
      throw new Error("runnerBrokerReadinessApplication must not eagerly import fastify");
    });

    const regHost = await import("@/registries/createCliRegistryHost");
    const regUpdate = await import("@/registries/updates/createCliRegistryUpdateCheck");
    const carrier = await import("@/daemon/peer/iroh/homeCarrierOrigin");
    const auth = await import("@/ui/auth");
    const readiness = await import("@/daemon/peer/mediation/loopback/runnerBrokerReadinessApplication");
    expect(typeof regHost.createCliRegistryHostV1).toBe("function");
    expect(typeof regUpdate.createCliRegistryUpdateCheck).toBe("function");
    expect(typeof carrier.createHomeCarrierOrigin).toBe("function");
    expect(typeof auth.authAndSetupMachineIfNeeded).toBe("function");
    expect(typeof readiness.createRunnerBrokerReadinessApplicationLifecycle).toBe("function");
  }, 60_000);

  it("loads clean CLI probe/permission/session leaf modules without @happier-dev/agents root barrel", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/agents", () => {
      throw new Error("clean CLI leaf modules must not import @happier-dev/agents root barrel");
    });

    const permSeed = await import("@/settings/permissions/permissionModeSeed");
    const probeCtx = await import("@/rpc/handlers/capabilitiesProbeContext");
    const modesProbe = await import("@/capabilities/probes/agentModesProbe");
    const followHydrator = await import("@/agent/runtime/session/follow/sessionFollowSourceHydrator");
    expect(typeof permSeed.resolvePermissionModeSeedForAgentStart).toBe("function");
    expect(typeof probeCtx.resolveProbeBackendContext).toBe("function");
    expect(typeof modesProbe.probeAgentModesBestEffort).toBe("function");
    expect(typeof followHydrator.createSessionFollowSourceHydrator).toBe("function");
  }, 60_000);
});
