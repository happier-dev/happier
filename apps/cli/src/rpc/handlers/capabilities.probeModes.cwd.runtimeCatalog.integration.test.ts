import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { registerCapabilitiesHandlers } from './capabilities';
import { createOwnerMachineRpcTestClient } from './encryptedRpc.testkit';

const mocks = vi.hoisted(() => ({
  probeModes: vi.fn(),
  resolveProbeBackendContext: vi.fn(),
}));

vi.mock('@/capabilities/probes/agentModesProbe', () => ({
  probeAgentModesBestEffort: mocks.probeModes,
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
  },
}));

function createCall() {
  return createOwnerMachineRpcTestClient({
    machineId: 'machine-test',
    registerHandlers: (manager, filesystemEffectAdmission) => registerCapabilitiesHandlers(manager, { filesystemEffectAdmission }),
  }).call;
}

/** The probe gets what is left of the caller's time. */
const atMost = (ms: number) => expect.toSatisfy((value: number) => value > ms - 1_000 && value <= ms);

describe('capabilities.invoke(cli.* probeModes)', () => {
  beforeEach(() => {
    mocks.probeModes.mockReset();
    mocks.resolveProbeBackendContext.mockReset();
    mocks.resolveProbeBackendContext.mockImplementation(async (params: Record<string, unknown>) => ({
      backendTarget: params.backendTarget,
      credentials: null,
      accountSettings: null,
    }));
  });

  it('passes params.cwd through to probeAgentModesBestEffort when provided', async () => {
    mocks.probeModes.mockResolvedValue({
      provider: 'opencode',
      availableModes: [{ id: 'plan', name: 'Plan' }],
      source: 'dynamic',
    });

    const cwd = '/tmp/happier-probe-cwd';
    await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.opencode',
      method: 'probeModes',
      params: { timeoutMs: 1234, cwd },
    });

    expect(mocks.probeModes).toHaveBeenCalledTimes(1);
    expect(mocks.probeModes).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'opencode',
      cwd,
      timeoutMs: atMost(1234),
    }));
  });

  it('does not forward connected-service selections to the mode probe', async () => {
    mocks.probeModes.mockResolvedValue({ provider: 'opencode', availableModes: [], source: 'static' });
    await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.opencode',
      method: 'probeModes',
      params: { connectedServices: { v: 1, bindingsByServiceId: {} } },
    });
    expect(mocks.probeModes).toHaveBeenCalledWith(expect.not.objectContaining({ connectedServices: expect.anything() }));
  });

  it('uses a long enough default timeout when timeoutMs is omitted', async () => {
    mocks.probeModes.mockResolvedValue({
      provider: 'opencode',
      availableModes: [{ id: 'plan', name: 'Plan' }],
      source: 'dynamic',
    });

    await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.opencode',
      method: 'probeModes',
      params: { cwd: '/tmp/happier-probe-cwd' },
    });

    expect(mocks.probeModes).toHaveBeenCalledTimes(1);
    expect(mocks.probeModes).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: atMost(30_000) }));
  });

  it('supports probeModes for ACP-backed catalog entries', async () => {
    mocks.probeModes.mockResolvedValue({
      provider: 'codex',
      availableModes: [{ id: 'default', name: 'Default' }],
      source: 'dynamic',
    });

    const result = await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.codex',
      method: 'probeModes',
      params: { timeoutMs: 12_345, cwd: '/tmp/happier-probe-cwd' },
    });

    expect(result).toEqual({
      ok: true,
      result: {
        provider: 'codex',
        availableModes: [{ id: 'default', name: 'Default' }],
        source: 'dynamic',
      },
    });
    expect(mocks.probeModes).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'codex',
      cwd: '/tmp/happier-probe-cwd',
      timeoutMs: atMost(12_345),
    }));
  });

  it('forwards resolved Codex backend-mode settings to the probe once', async () => {
    mocks.probeModes.mockResolvedValue({
      provider: 'codex',
      availableModes: [{ id: 'default', name: 'Default' }],
      source: 'static',
    });
    mocks.resolveProbeBackendContext.mockResolvedValue({
      backendTarget: undefined,
      credentials: { token: 'token', encryption: null },
      accountSettings: { codexBackendMode: 'appServer' },
    });

    await createCall()(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.codex',
      method: 'probeModes',
      params: { cwd: '/tmp/happier-probe-cwd' },
    });

    expect(mocks.resolveProbeBackendContext).toHaveBeenCalledTimes(1);
    expect(mocks.probeModes).toHaveBeenCalledTimes(1);
    expect(mocks.probeModes).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'codex',
      accountSettings: { codexBackendMode: 'appServer' },
      credentials: { token: 'token', encryption: null },
    }));
  });
});
