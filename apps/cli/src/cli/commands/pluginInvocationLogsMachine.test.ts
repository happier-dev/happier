import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';

import {
  createRpcCallError,
  DaemonPluginInvocationLogReadResponseV1Schema,
} from '@happier-dev/protocol';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';

const boundaries = vi.hoisted(() => ({
  readStoredCredentials: vi.fn(),
  fetchServerFeaturesSnapshot: vi.fn(),
  callMachineRpc: vi.fn(),
  resolveCurrentAccountMachineTarget: vi.fn(),
}));


vi.mock('@/api/machine/resolveCurrentAccountMachineTarget', () => ({
  resolveCurrentAccountMachineTarget: boundaries.resolveCurrentAccountMachineTarget,
}));

vi.mock('@/features/serverFeaturesClient', () => ({
  fetchServerFeaturesSnapshot: boundaries.fetchServerFeaturesSnapshot,
}));

vi.mock('@/persistence', () => ({
  readStoredCredentials: boundaries.readStoredCredentials,
}));

vi.mock('@/session/transport/rpc/machineRpc', () => ({
  callExactMachineRpc: boundaries.callMachineRpc,
}));

import {
  readPluginInvocationLogsOnMachine,
  resolvePluginInvocationLogTarget,
} from './pluginInvocationLogsMachine';

const target = {
  serverIdentityId: 'srv_plugin_logs',
  serverLabel: 'https://public.example.test',
  serverUrl: 'https://api.example.test',
  machineId: 'machine-2',
  machineLabel: 'build-host',
} as const;

let releaseHome: () => void;
afterEach(() => releaseHome());
beforeEach(() => {
  releaseHome = publishServerHttpRuntimeOrigin('https://api.example.test', 'https');
  boundaries.readStoredCredentials.mockReset();
  boundaries.fetchServerFeaturesSnapshot.mockReset();
  boundaries.callMachineRpc.mockReset();
  boundaries.resolveCurrentAccountMachineTarget.mockReset();
  boundaries.readStoredCredentials.mockResolvedValue({ token: 'token-1', encryption: null });
  boundaries.fetchServerFeaturesSnapshot.mockResolvedValue({
    status: 'ready',
    features: {
      capabilities: {
        serverIdentity: { serverIdentityId: 'srv_plugin_logs' },
        server: { canonicalServerUrl: 'https://public.example.test' },
      },
    },
  });
});

describe('plugin invocation log exact-machine transport', () => {
  it('selects only the requested current machine from the authenticated inventory', async () => {
    boundaries.resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'selected',
      target: { machineId: 'machine-2', machineLabel: 'build-host' },
    });

    await expect(resolvePluginInvocationLogTarget({ requestedMachineId: 'machine-2' })).resolves.toEqual({
      kind: 'selected',
      target,
    });
    expect(boundaries.resolveCurrentAccountMachineTarget).toHaveBeenCalledWith({
      token: 'token-1',
      serverHttpBaseUrl: 'https://api.example.test',
      requestedMachineId: 'machine-2',
    });
  });

  it('refuses an explicit revoked machine instead of selecting another inventory entry', async () => {
    boundaries.resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'unavailable',
      code: 'machine_not_current',
      message: 'The selected machine is no longer active.',
    });

    await expect(resolvePluginInvocationLogTarget({ requestedMachineId: 'machine-stale' })).resolves.toMatchObject({
      kind: 'unavailable',
      code: 'machine_not_current',
    });
  });

  it('preserves a refusal from the exact selected Machine', async () => {
    boundaries.callMachineRpc.mockRejectedValue(createRpcCallError({
      error: 'Forbidden',
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
    }));

    await expect(readPluginInvocationLogsOnMachine({
      target,
      request: { pluginId: 'acme.example', occurrenceId: 'generation-1', correlationId: 'correlation-1' },
    })).resolves.toEqual({ kind: 'unavailable', code: RPC_ERROR_CODES.FORBIDDEN });
  });

  it.each([false, true])('presents the exact Machine refusal for plugins logs (json: %s)', async (json) => {
    boundaries.resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'selected',
      target: { machineId: target.machineId, machineLabel: target.machineLabel },
    });
    boundaries.callMachineRpc.mockRejectedValue(createRpcCallError({
      error: 'Forbidden',
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
    }));
    const { handlePluginsCommand } = await import('./plugins');
    const output = captureStdoutJsonOutput();
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const previousExitCode = process.exitCode;
    try {
      await handlePluginsCommand(['logs', 'acme.example', '--machine', target.machineId, ...(json ? ['--json'] : [])]);
      expect(process.exitCode).toBe(1);
      if (json) expect(output.json()).toMatchObject({ ok: false, error: { code: RPC_ERROR_CODES.FORBIDDEN } });
      else expect(stderr.mock.calls.flat().join('\n')).toContain(RPC_ERROR_CODES.FORBIDDEN);
    } finally {
      process.exitCode = previousExitCode;
      stderr.mockRestore();
      output.restore();
    }
  });

  it('maps an older target daemon that lacks the method to a typed unsupported result without fallback', async () => {
    boundaries.callMachineRpc.mockRejectedValue(createRpcCallError({
      error: 'Method not found',
      errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND,
    }));

    await expect(readPluginInvocationLogsOnMachine({
      target,
      request: {
        pluginId: 'acme.example',
        occurrenceId: 'generation-1',
        correlationId: 'correlation-1',
      },
    })).resolves.toEqual({ kind: 'unavailable', code: 'daemon_plugin_log_read_unsupported' });
    expect(boundaries.callMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-2',
      method: RPC_METHODS.DAEMON_PLUGIN_INVOCATION_LOGS_READ,
      request: expect.objectContaining({
        target: {
          serverIdentityId: 'srv_plugin_logs',
          machineId: 'machine-2',
        },
        query: {
          pluginId: 'acme.example',
          occurrenceId: 'generation-1',
          correlationId: 'correlation-1',
        },
      }),
    }));
  });

  it('preserves the exact host-stamped correlation filter and cancellation boundary', async () => {
    boundaries.callMachineRpc.mockResolvedValue(DaemonPluginInvocationLogReadResponseV1Schema.parse({
      version: 1,
      kind: 'available',
      records: [],
      cursor: 0,
      hasMore: false,
      logId: 'active-log',
      cursorReset: false,
    }));

    await expect(readPluginInvocationLogsOnMachine({
      target,
      request: { pluginId: 'acme.example', correlationId: 'only-this-invocation' },
    })).resolves.toMatchObject({ kind: 'available', records: [] });
    expect(boundaries.callMachineRpc).toHaveBeenLastCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        query: { pluginId: 'acme.example', correlationId: 'only-this-invocation' },
      }),
    }));

    const callsBeforeCancellation = boundaries.callMachineRpc.mock.calls.length;
    const controller = new AbortController();
    const cancelled = new Error('cancelled');
    controller.abort(cancelled);
    await expect(readPluginInvocationLogsOnMachine({
      target,
      request: { pluginId: 'acme.example' },
      signal: controller.signal,
    })).rejects.toBe(cancelled);
    expect(boundaries.callMachineRpc).toHaveBeenCalledTimes(callsBeforeCancellation);
  });
});
