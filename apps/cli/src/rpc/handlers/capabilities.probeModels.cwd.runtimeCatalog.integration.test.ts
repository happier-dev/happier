import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { registerCapabilitiesHandlers } from './capabilities';
import { createOwnerMachineRpcTestClient } from './encryptedRpc.testkit';

const mocks = vi.hoisted(() => ({
  probeModels: vi.fn(),
  resolveProbeBackendContext: vi.fn(),
}));

vi.mock('@/capabilities/probes/agentModelsProbe', () => ({
  probeAgentModelsBestEffort: mocks.probeModels,
}));

vi.mock('./capabilitiesProbeContext', () => ({
  resolveProbeBackendContext: mocks.resolveProbeBackendContext,
}));

vi.mock('@/agent/catalog/registry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/agent/catalog/registry')>()),
  resolveCatalogAgentConnectedServiceIds: () => [],
  AGENTS: {
    opencode: { id: 'opencode' },
    codex: { id: 'codex', needsAccountSettingsForProbes: true },
    claude: { id: 'claude' },
  },
}));

function createClient(dependencies: Parameters<typeof registerCapabilitiesHandlers>[1] = {}) {
  return createOwnerMachineRpcTestClient({
    machineId: 'machine-test',
    registerHandlers: (manager, filesystemEffectAdmission) =>
      registerCapabilitiesHandlers(manager, { filesystemEffectAdmission, ...dependencies }),
  });
}

function createCall(dependencies: Parameters<typeof registerCapabilitiesHandlers>[1] = {}) {
  return createClient(dependencies).call;
}

/** The probe gets what is left of the caller's time. */
const atMost = (ms: number) => expect.toSatisfy((value: number) => value > ms - 1_000 && value <= ms);

describe('capabilities.invoke(cli.* probeModels)', () => {
  beforeEach(() => {
    mocks.probeModels.mockReset();
    mocks.resolveProbeBackendContext.mockReset();
    mocks.resolveProbeBackendContext.mockImplementation(async (params: Record<string, unknown>) => ({
      backendTarget: params.backendTarget,
      credentials: null,
      accountSettings: null,
    }));
  });

  it('passes params.cwd through to probeAgentModelsBestEffort when provided', async () => {
    mocks.probeModels.mockResolvedValue({
      provider: 'opencode',
      availableModels: [{ id: 'default', name: 'Default' }],
      supportsFreeform: false,
      source: 'static',
    });

    const cwd = '/tmp/happier-probe-cwd';
    await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.opencode',
      method: 'probeModels',
      params: { timeoutMs: 1234, cwd },
    });

    expect(mocks.probeModels).toHaveBeenCalledTimes(1);
    expect(mocks.probeModels).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'opencode', cwd, timeoutMs: atMost(1234) }));
  });

  it('uses a long enough default timeout when timeoutMs is omitted', async () => {
    mocks.probeModels.mockResolvedValue({
      provider: 'opencode',
      availableModels: [{ id: 'default', name: 'Default' }],
      supportsFreeform: false,
      source: 'static',
    });

    await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.opencode',
      method: 'probeModels',
      params: { cwd: '/tmp/happier-probe-cwd' },
    });

    expect(mocks.probeModels).toHaveBeenCalledTimes(1);
    expect(mocks.probeModels).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: atMost(30_000) }));
  });

  it('supports probeModels for ACP-backed catalog entries', async () => {
    mocks.probeModels.mockResolvedValue({
      provider: 'codex',
      availableModels: [{ id: 'gpt-5.5', name: 'GPT 5.5' }],
      supportsFreeform: false,
      source: 'dynamic',
    });

    const result = await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.codex',
      method: 'probeModels',
      params: { timeoutMs: 12_345, cwd: '/tmp/happier-probe-cwd' },
    });

    expect(result).toEqual({
      ok: true,
      result: {
        provider: 'codex',
        availableModels: [{ id: 'gpt-5.5', name: 'GPT 5.5' }],
        supportsFreeform: false,
        source: 'dynamic',
      },
    });
    expect(mocks.probeModels).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'codex',
      cwd: '/tmp/happier-probe-cwd',
      timeoutMs: atMost(12_345),
    }));
  });

  it('forwards resolved account settings and credentials to the probe once', async () => {
    mocks.probeModels.mockResolvedValue({
      provider: 'opencode',
      availableModels: [{ id: 'default', name: 'Default' }],
      supportsFreeform: false,
      source: 'static',
    });
    mocks.resolveProbeBackendContext.mockResolvedValue({
      backendTarget: undefined,
      credentials: { token: 'token', encryption: null },
      accountSettings: { example: true },
    });

    await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.opencode',
      method: 'probeModels',
      params: { cwd: '/tmp/happier-probe-cwd' },
    });

    expect(mocks.resolveProbeBackendContext).toHaveBeenCalledTimes(1);
    expect(mocks.probeModels).toHaveBeenCalledTimes(1);
    expect(mocks.probeModels).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'opencode',
      accountSettings: { example: true },
      credentials: { token: 'token', encryption: null },
    }));
  });

  it('forwards resolved Codex backend-mode settings to the probe', async () => {
    mocks.probeModels.mockResolvedValue({
      provider: 'codex',
      availableModels: [{ id: 'default', name: 'Default' }],
      supportsFreeform: false,
      source: 'static',
    });
    mocks.resolveProbeBackendContext.mockResolvedValue({
      backendTarget: undefined,
      credentials: { token: 'token', encryption: null },
      accountSettings: { codexBackendMode: 'appServer' },
    });

    await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.codex',
      method: 'probeModels',
      params: { cwd: '/tmp/happier-probe-cwd' },
    });

    expect(mocks.resolveProbeBackendContext).toHaveBeenCalledTimes(1);
    expect(mocks.probeModels).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'codex',
      accountSettings: { codexBackendMode: 'appServer' },
      credentials: { token: 'token', encryption: null },
    }));
  });

  it('passes an explicit runtime-kind override through the canonical context owner', async () => {
    mocks.probeModels.mockResolvedValue({
      provider: 'codex',
      availableModels: [{ id: 'default', name: 'Default' }],
      supportsFreeform: false,
      source: 'static',
    });
    mocks.resolveProbeBackendContext.mockResolvedValue({
      backendTarget: undefined,
      credentials: { token: 'token', encryption: null },
      accountSettings: { codexBackendMode: 'appServer' },
    });

    await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.codex',
      method: 'probeModels',
      params: { cwd: '/tmp/happier-probe-cwd', runtimeKindOverride: 'appServer' },
    });

    expect(mocks.resolveProbeBackendContext).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'codex',
      runtimeKindOverride: 'appServer',
    }), expect.anything());
    expect(mocks.probeModels).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'codex',
      accountSettings: { codexBackendMode: 'appServer' },
      credentials: { token: 'token', encryption: null },
    }));
  });

  it('skips all Claude model observation when dynamic probing is disabled in account settings', async () => {
    mocks.resolveProbeBackendContext.mockResolvedValue({
      backendTarget: undefined,
      credentials: { token: 'token', encryption: null },
      accountSettings: { claudeDynamicModelProbeEnabled: false },
    });
    mocks.probeModels.mockResolvedValue({
      agentId: 'claude',
      availableModels: [{ id: 'default', name: 'Default' }],
      supportsFreeform: true,
      source: 'static',
    });
    const observe = vi.fn();
    const observeNative = vi.fn();
    const resolveNativeCatalogTarget = vi.fn();

    const result = await createCall({
      getAgentCatalogObservation: () => ({
        machineId: 'machine-test',
        service: { observe, observeNative },
      }),
      resolveNativeCatalogTarget,
    })(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.claude',
      method: 'probeModels',
      params: {},
    });

    expect(result).toMatchObject({ ok: true, result: { source: 'static' } });
    expect(resolveNativeCatalogTarget).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled();
    expect(observeNative).not.toHaveBeenCalled();
  });
});
