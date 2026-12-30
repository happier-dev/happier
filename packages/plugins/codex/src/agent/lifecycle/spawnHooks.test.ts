import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  augmentCodexDaemonSpawnEnv,
  resolveCodexDaemonSpawnPrerequisites,
} from './spawnHooks.js';

async function createExecutableShim(name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-spawn-hooks-'));
  const path = join(root, process.platform === 'win32' ? `${name}.cmd` : name);
  await writeFile(path, process.platform === 'win32' ? '@echo off\r\necho ok\r\n' : '#!/bin/sh\necho ok\n', 'utf8');
  if (process.platform !== 'win32') {
    await chmod(path, 0o755);
  }
  return path;
}

describe('resolveCodexDaemonSpawnPrerequisites', () => {
  it('uses the admitted Provider tool check on the final connected-service pass', async () => {
    const runSystemTool = vi.fn(async () => ({ ok: true, stdout: 'codex-cli 0.147.0' }));
    const tools = { resolveManagedInstallable: vi.fn(), runSystemTool };
    const runtimeSelection = { hasExternalModelBinding: true };
    await expect(resolveCodexDaemonSpawnPrerequisites({
      payload: { agentId: 'codex', runtimeSelection },
    }, { tools })).resolves.toEqual({ decision: 'allow' });
    await expect(resolveCodexDaemonSpawnPrerequisites({
      payload: { agentId: 'codex', runtimeSelection: {
        ...runtimeSelection, providerToolPrerequisitesAdmitted: true, env: { CONNECTED_SERVICE: 'present' },
      } },
    }, { tools })).resolves.toEqual({ decision: 'allow' });
    expect(runSystemTool).toHaveBeenCalledTimes(1);
  });

  it('uses canonical Agent identity for a provider-bound nonliteral runtime target', async () => {
    const runSystemTool = vi.fn(async () => ({
      ok: true as const,
      stdout: 'codex-cli 0.147.0',
      stderr: '',
    }));

    await expect(resolveCodexDaemonSpawnPrerequisites({
      payload: {
        agentId: 'codex',
        targetRef: { kind: 'backend', backendId: 'codex-acp-proxy', sourceKind: 'plugin' },
        runtimeSelection: {
          agentRuntimeSelection: { codexBackendMode: 'appServer' },
          hasExternalModelBinding: true,
        },
      },
    }, {
      tools: { resolveManagedInstallable: vi.fn(), runSystemTool },
    })).resolves.toEqual({ decision: 'allow' });
    expect(runSystemTool).toHaveBeenCalledTimes(1);
    expect(runSystemTool.mock.calls[0]?.[0]).not.toHaveProperty('timeoutMs');
  });

  it('checks the installed Codex version for a provider-bound app-server spawn', async () => {
    const runSystemTool = vi.fn(async () => ({
      ok: true as const,
      stdout: 'codex-cli 0.144.3',
      stderr: '',
    }));

    for (const installedVersion of ['0.144.3', '0.145.0', '0.146.0']) {
      runSystemTool.mockResolvedValueOnce({
        ok: true,
        stdout: `codex-cli ${installedVersion}`,
        stderr: '',
      });
      await expect(resolveCodexDaemonSpawnPrerequisites({
        payload: {
          agentId: 'codex',
          targetRef: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
          runtimeSelection: {
            agentRuntimeSelection: { codexBackendMode: 'appServer' },
            hasExternalModelBinding: true,
          },
        },
      }, {
        tools: { resolveManagedInstallable: vi.fn(), runSystemTool },
      })).resolves.toMatchObject({
        decision: 'deny',
        reasonCode: 'codex_provider_runtime_unsupported',
      });
    }

    runSystemTool.mockResolvedValueOnce({ ok: true, stdout: 'codex-cli 0.147.0', stderr: '' });
    await expect(resolveCodexDaemonSpawnPrerequisites({
      payload: {
        agentId: 'codex',
        targetRef: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        runtimeSelection: { hasExternalModelBinding: true },
      },
    }, {
      tools: { resolveManagedInstallable: vi.fn(), runSystemTool },
    })).resolves.toEqual({ decision: 'allow' });

    runSystemTool.mockResolvedValueOnce({ ok: true, stdout: 'codex-cli 1.0.0', stderr: '' });
    await expect(resolveCodexDaemonSpawnPrerequisites({
      payload: {
        agentId: 'codex',
        targetRef: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        runtimeSelection: { hasExternalModelBinding: true },
      },
    }, {
      tools: { resolveManagedInstallable: vi.fn(), runSystemTool },
    })).resolves.toEqual({ decision: 'allow' });
  });

  it('requests Codex ACP through the daemon tool-resolution context', async () => {
    const commandPath = await createExecutableShim('codex-acp');
    const resolveManagedInstallable = vi.fn(async () => ({
      ok: true as const,
      command: commandPath,
      args: [],
    }));
    try {
      await expect(resolveCodexDaemonSpawnPrerequisites({
        payload: {
          runtimeSelection: {
            agentRuntimeSelection: { codexBackendMode: 'acp' },
          },
        },
      }, {
        tools: { resolveManagedInstallable },
      })).resolves.toEqual({ decision: 'allow' });

      expect(resolveManagedInstallable).toHaveBeenCalledWith(expect.objectContaining({
        installableId: 'codex-acp',
        sourcePreference: 'system-first',
      }));
    } finally {
      await rm(dirname(commandPath), { recursive: true, force: true });
    }
  });

  it('fails closed when ACP mode lacks daemon tool-resolution context', async () => {
    await expect(resolveCodexDaemonSpawnPrerequisites({
      payload: {
        runtimeSelection: {
          agentRuntimeSelection: { codexBackendMode: 'acp' },
        },
      },
    })).resolves.toMatchObject({
      decision: 'deny',
      reasonCode: 'codex_acp_unavailable',
    });
  });

  it('returns typed prerequisite diagnostics from daemon tool resolution failures', async () => {
    await expect(resolveCodexDaemonSpawnPrerequisites({
      payload: {
        runtimeSelection: {
          agentRuntimeSelection: { codexBackendMode: 'acp' },
        },
      },
    }, {
      tools: {
        resolveManagedInstallable: async () => ({
          ok: false as const,
          errorMessage: 'Configured Codex ACP executable /tmp/CodexTools/CodexACP is missing.',
        }),
      },
    })).resolves.toMatchObject({
      decision: 'deny',
      reasonCode: 'codex_acp_unavailable',
      errorMessage: 'Configured Codex ACP executable /tmp/CodexTools/CodexACP is missing.',
    });
  });

  it('allows app-server mode without resolving Codex ACP', async () => {
    const resolveManagedInstallable = vi.fn(async () => ({
      ok: false as const,
      errorMessage: 'unexpected call',
    }));

    await expect(resolveCodexDaemonSpawnPrerequisites({
      payload: {
        runtimeSelection: {
          agentRuntimeSelection: { codexBackendMode: 'appServer' },
        },
      },
    }, {
      tools: { resolveManagedInstallable },
    })).resolves.toEqual({ decision: 'allow' });
    expect(resolveManagedInstallable).not.toHaveBeenCalled();
  });
});

describe('augmentCodexDaemonSpawnEnv', () => {
  it('publishes canonical Codex backend mode env for ACP and app-server modes', () => {
    expect(augmentCodexDaemonSpawnEnv({
      payload: {
        runtimeSelection: {
          agentRuntimeSelection: { codexBackendMode: 'acp' },
        },
      },
    })).toEqual({ HAPPIER_CODEX_BACKEND_MODE: 'acp' });

    expect(augmentCodexDaemonSpawnEnv({
      payload: {
        runtimeSelection: {
          agentRuntimeSelection: { codexBackendMode: 'appServer' },
        },
      },
    })).toEqual({ HAPPIER_CODEX_BACKEND_MODE: 'appServer' });
  });

  it('reopens a conversation from its recorded user home while that folder exists', async () => {
    const recordedHome = await mkdtemp(join(tmpdir(), 'happier-codex-recorded-home-'));
    const reopen = (agent: Readonly<Record<string, unknown>>, env?: Readonly<Record<string, string>>) =>
      augmentCodexDaemonSpawnEnv({
        payload: {
          runtimeSelection: {
            runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer', providerSessionId: 'thread-1', ...agent } },
            ...(env ? { env } : {}),
          },
        },
      });
    const today = { HAPPIER_CODEX_BACKEND_MODE: 'appServer' };
    try {
      expect(reopen({ home: 'user', homePath: recordedHome })).toEqual({ ...today, CODEX_HOME: recordedHome });
      // The start's own home (a connected account, a guest or a Profile) stays in charge.
      expect(reopen({ home: 'user', homePath: recordedHome }, { CODEX_HOME: '/selected-home' })).toEqual(today);
      expect(reopen({ home: 'connectedService', connectedServiceId: 'openai-codex', homePath: recordedHome })).toEqual(today);
    } finally {
      await rm(recordedHome, { recursive: true, force: true });
    }
    expect(reopen({ home: 'user', homePath: recordedHome })).toEqual(today);
  });
});
