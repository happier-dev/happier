import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

import type { Metadata } from '@/api/types';
import type { readProcessIdentityByPid } from '../processIdentity';
import type { TrackedSession } from '../types';
import { reconcileAgentRuntimeRestartDisposition } from './reconcileAgentRuntimeRestartDisposition';

function tracked(overrides: Partial<TrackedSession> = {}): TrackedSession {
  return {
    trackingKey: legacyPidSessionTrackingKey(overrides.pid ?? 85855),
    pid: 85855,
    startedBy: 'daemon',
    happySessionId: 'session-restarted',
    reattachedFromDiskMarker: true,
    spawnOptions: {
      directory: '/workspace',
      backendTarget: {
        kind: 'backend',
        backendId: 'grok',
        sourceKind: 'built_in',
      },
    },
    ...overrides,
  };
}

describe('reconcileAgentRuntimeRestartDisposition', () => {
  it.each<{
    label: string;
    release?: string;
    retire?: boolean;
    mutable?: boolean;
    node?: boolean;
    ownFolder?: boolean;
    channel?: 'alpha';
    principal?: 'other';
    observedStart?: number;
    ownSession?: boolean;
  }>([
    { label: 'a proven 0.2 terminal', release: '0.2.30', retire: true },
    { label: 'an unknown executable version' },
    { label: 'a mutable executable link', release: '0.2.30', mutable: true },
    { label: 'a Node script advertised as 0.2', release: '0.2.30', node: true },
    { label: 'a marker outside the service data folder', release: '0.2.30', ownFolder: false },
    { label: 'an alpha beside 0.2', release: '0.2.30', channel: 'alpha' as const },
    { label: 'a 0.3 prerelease terminal', release: '0.3.0-alpha.1' },
    { label: 'a terminal owned by another OS user', release: '0.2.30', principal: 'other' as const },
    { label: 'a reused PID', release: '0.2.30', observedStart: 2_000 },
    { label: 'a terminal from another Home or Account', release: '0.2.30', ownSession: false },
  ])('retires only a verified stable service survivor ($label)', async (example) => {
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'happier-legacy-terminal-'));
    try {
      const current = tracked({
        startedBy: 'terminal', reattachedFromDiskMarker: example.ownFolder !== false,
        processStartTimeMs: 1_000, agentRuntimeDaemonServiceAuthorityFilePath: '/runner-authority.json',
      });
      const executable = join(dir, 'versions', example.release ?? 'unknown', process.platform === 'win32' ? 'happier.exe' : 'happier');
      await mkdir(dirname(executable), { recursive: true });
      await writeFile(executable, '', { mode: 0o755 });
      const pointer = join(dir, 'current');
      if (example.mutable) await symlink(dirname(executable), pointer, 'junction');
      const readProcessIdentity: typeof readProcessIdentityByPid = async pid => ({
        pid, command: executable, processOwnership: example.principal ?? 'self',
        processStartTimeMs: example.observedStart ?? 1_000,
        executablePath: example.node ? process.execPath : example.mutable ? join(pointer, process.platform === 'win32' ? 'happier.exe' : 'happier') : executable,
      });
      const retireSession = vi.fn(async (_sessionId: string, _legacyTerminal?: TrackedSession) => ({ status: 'stopped' as const }));
      await reconcileAgentRuntimeRestartDisposition({
        trackedSessions: [current], deferRunnerAuthorityReattach: true, retireSession,
        legacyTerminals: { channel: example.channel ?? 'stable',
          readProcessIdentity, ownsSession: async () => example.ownSession !== false },
      });
      expect(retireSession.mock.calls).toEqual(example.retire ? [[current.happySessionId, current]] : []);
      expect(current.agentRuntimeRunnerRestartDisposition).toBe(example.retire ? 'runner_authority_unavailable' : undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps an exact V2 runner attach-pending until the session-control owner refreshes its authority', async () => {
    const current = tracked({
      agentRuntimeDaemonServiceAuthorityFilePath:
        '/tmp/happier/runner-authority.json',
    });
    const acquireRegistryLease = vi.fn(async () => ({
      registry: {
        contributes: { agentDefinitionsById: new Map() },
        agentRuntimesByAgentId: new Map(),
      },
      release: async () => undefined,
    }));

    await reconcileAgentRuntimeRestartDisposition({
      trackedSessions: [current],
      deferRunnerAuthorityReattach: true,
      acquireRegistryLease: acquireRegistryLease as never,
    });

    expect(current.agentRuntimeRunnerRestartDisposition).toBeUndefined();
    expect(acquireRegistryLease).not.toHaveBeenCalled();
  });

  it('keeps a directly identified runner usable after the session-control owner attaches its refreshed authority', async () => {
    const current = tracked({
      processStartTimeMs: 1_000,
      processCommandHash: 'f'.repeat(64),
      agentRuntimeDaemonServiceAuthorityFilePath:
        '/tmp/happier/runner-authority.json',
      agentRuntimeDaemonServiceCapabilityHash:
        `sha256:${'a'.repeat(64)}`,
      runnerAgentSourceCustodyV1: {
        kind: 'managed',
        immutableGenerationId: 'generation-1',
        installSource: 'localPath',
      },
    });
    const acquireRegistryLease = vi.fn();

    await reconcileAgentRuntimeRestartDisposition({
      trackedSessions: [current],
      acquireRegistryLease: acquireRegistryLease as never,
    });

    expect(current.agentRuntimeRunnerRestartDisposition).toBeUndefined();
    expect(acquireRegistryLease).not.toHaveBeenCalled();
  });

  it('retires only the daemon-started survivor whose Connected Account model address ended with the previous daemon', async () => {
    const attached = (sessionId: string, pid: number, ref: Record<string, unknown>) => tracked({
      pid,
      trackingKey: legacyPidSessionTrackingKey(pid),
      happySessionId: sessionId,
      processStartTimeMs: 1_000,
      processCommandHash: 'f'.repeat(64),
      agentRuntimeDaemonServiceAuthorityFilePath: '/tmp/happier/runner-authority.json',
      agentRuntimeDaemonServiceCapabilityHash: `sha256:${'a'.repeat(64)}`,
      runnerAgentSourceCustodyV1: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'localPath' },
      spawnOptions: { ...tracked().spawnOptions!, modelSelection: { v: 2, updatedAt: 1, ref } as never },
    });
    const model = { agentTargetKey: 'agent:pi', modelId: 'example' };
    const connected = attached('session-connected', 1001, { ...model, source: 'connected_account', endpointTemplateId: 'api',
      purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' } });
    const native = attached('session-native', 1002, { ...model, source: 'native' });
    const terminalConnected: TrackedSession = {
      ...connected,
      trackingKey: legacyPidSessionTrackingKey(1003),
      pid: 1003,
      happySessionId: 'session-terminal-connected',
      startedBy: 'terminal',
    };
    const retireSession = vi.fn(async () => ({ status: 'stopped' }) as never);

    await reconcileAgentRuntimeRestartDisposition({ trackedSessions: [connected, native, terminalConnected], retireSession,
      acquireRegistryLease: vi.fn() as never });

    expect(retireSession.mock.calls).toEqual([['session-connected']]);
    expect(native.agentRuntimeRunnerRestartDisposition).toBeUndefined();
    expect(terminalConnected.agentRuntimeRunnerRestartDisposition).toBeUndefined();
  });

  it('fails closed for a catalogued native Agent before its lazy runtime registration activates', async () => {
    const current = tracked();
    await reconcileAgentRuntimeRestartDisposition({
      trackedSessions: [current],
      acquireRegistryLease: (async () => ({
        registry: {
          contributes: {
            agentDefinitionsById: new Map([[
              'grok',
              {
                id: 'grok',
                provenance: 'first_party',
                source: { kind: 'bundled' },
                pluginId: 'happier.agent.grok',
                definition: {
                  kindVersion: 1,
                  id: 'grok',
                  ownedBackendIds: ['grok'],
                },
                richDefinition: {
                  provenance: 'first_party',
                  definition: {
                    id: 'grok',
                    title: 'Grok',
                    runtime: { kind: 'native' },
                    primary: 'sessions',
                    capabilities: {
                      sessions: {
                        open: ['create', 'resume'],
                        delivery: ['newTurn'],
                        cancel: true,
                        configuration: false,
                        compaction: { events: true },
                      },
                    },
                  },
                },
              },
            ]]),
          },
          agentRuntimesByAgentId: new Map(),
        },
        release: async () => undefined,
      })) as never,
    });

    expect(current.agentRuntimeRunnerRestartDisposition)
      .toBe('runner_authority_unavailable');
  });

  it('leaves an older terminal running and still says why its Session can\'t be resumed beside it', async () => {
    const current = tracked({ startedBy: 'terminal' });
    const retireSession = vi.fn();
    await reconcileAgentRuntimeRestartDisposition({ trackedSessions: [current], retireSession,
      acquireRegistryLease: (async () => ({ registry: { contributes: { agentDefinitionsById: new Map() } }, release: async () => undefined })) as never });
    expect(current.agentRuntimeRunnerRestartDisposition).toBe('runner_authority_unavailable');
    expect(retireSession).not.toHaveBeenCalled();
  });

  it('marks only a current daemon-owned native Agent runtime unavailable after restart', async () => {
    const current = tracked();
    const release = vi.fn(async () => undefined);
    const acquireRegistryLease = vi.fn(async () => ({
      registry: {
        contributes: {
          agentDefinitionsById: new Map([[
            'grok',
            {
              id: 'grok',
              provenance: 'first_party',
              source: { kind: 'bundled' },
              pluginId: 'happier.agent.grok',
              definition: { kindVersion: 1, id: 'grok', ownedBackendIds: ['grok'] },
              richDefinition: {
                provenance: 'first_party',
                definition: {
                  id: 'grok',
                  title: 'Grok',
                  runtime: { kind: 'native' },
                  primary: 'sessions',
                  capabilities: {
                    sessions: {
                      open: ['create', 'resume'],
                      delivery: ['newTurn'],
                      cancel: true,
                      configuration: false,
                      compaction: { events: true },
                    },
                  },
                },
              },
            },
          ]]),
        },
        agentRuntimesByAgentId: new Map([[
          'grok',
          {
            hasPrimaryRuntime: true,
            pluginId: 'happier.agent.grok',
            agentId: 'grok',
            generation: 'current-generation',
            isCurrent: () => true,
          },
        ]]),
      },
      release,
    }));

    await reconcileAgentRuntimeRestartDisposition({
      trackedSessions: [current],
      acquireRegistryLease: acquireRegistryLease as never,
    });

    expect(current.agentRuntimeRunnerRestartDisposition).toBe('runner_authority_unavailable');
    expect(release).toHaveBeenCalledOnce();
  });

  it('retires one exact stale session through the canonical stop owner after fencing every tracked pid', async () => {
    const first = tracked({
      pid: 85855,
      agentRuntimeRunnerRestartDisposition: 'runner_authority_unavailable',
    });
    const sibling = tracked({
      pid: 85856,
      agentRuntimeRunnerRestartDisposition: 'runner_authority_unavailable',
    });
    const trackedSessions = new Map([
      [first.trackingKey, first],
      [sibling.trackingKey, sibling],
    ]);
    const acquireRegistryLease = vi.fn();
    const retireSession = vi.fn(async (sessionId: string) => {
      expect(sessionId).toBe('session-restarted');
      expect(first.agentRuntimeRunnerRestartDisposition)
        .toBe('runner_authority_unavailable');
      expect(sibling.agentRuntimeRunnerRestartDisposition)
        .toBe('runner_authority_unavailable');
      trackedSessions.clear();
      return { status: 'stopped' as const };
    });

    await reconcileAgentRuntimeRestartDisposition({
      trackedSessions: trackedSessions.values(),
      acquireRegistryLease: acquireRegistryLease as never,
      retireSession,
    });

    expect(acquireRegistryLease).not.toHaveBeenCalled();
    expect(retireSession).toHaveBeenCalledTimes(1);
    expect(retireSession).toHaveBeenCalledWith('session-restarted');
    expect(trackedSessions.size).toBe(0);
  });

  it('does not start a second retirement after daemon quiescence begins during the first', async () => {
    let quiescing = false;
    const first = tracked({
      pid: 85855,
      happySessionId: 'session-restarted-first',
      agentRuntimeRunnerRestartDisposition: 'runner_authority_unavailable',
    });
    const second = tracked({
      pid: 85856,
      happySessionId: 'session-restarted-second',
      agentRuntimeRunnerRestartDisposition: 'runner_authority_unavailable',
    });
    const retireSession = vi.fn(async () => {
      quiescing = true;
      return { status: 'stopped' as const };
    });

    const results = await reconcileAgentRuntimeRestartDisposition({
      trackedSessions: [first, second],
      retireSession,
      isShuttingDown: () => quiescing,
    });

    expect(retireSession).toHaveBeenCalledOnce();
    expect(retireSession).toHaveBeenCalledWith('session-restarted-first');
    expect(results).toEqual([{
      sessionId: 'session-restarted-first',
      result: { status: 'stopped' },
    }]);
  });

  it('keeps an incompletely retired restart survivor fenced for a later exact stop or resume retry', async () => {
    const current = tracked();
    const retireSession = vi.fn(async () => ({
      status: 'incomplete' as const,
      reason: 'runner_exit_timeout' as const,
    }));

    await reconcileAgentRuntimeRestartDisposition({
      trackedSessions: [current],
      acquireRegistryLease: (async () => ({
        registry: {
          contributes: { agentDefinitionsById: new Map() },
          agentRuntimesByAgentId: new Map(),
        },
        release: async () => undefined,
      })) as never,
      retireSession,
    });

    expect(retireSession).toHaveBeenCalledOnce();
    expect(current.agentRuntimeRunnerRestartDisposition)
      .toBe('runner_authority_unavailable');
  });

  it('fails closed from durable canonical runtime identity when the successor catalog entry is unavailable', async () => {
    const current = tracked({
      spawnOptions: undefined,
      happySessionMetadataFromLocalWebhook: {
        path: '/workspace',
        host: 'host',
        homeDir: '/home/user',
        happyHomeDir: '/home/user/.happier',
        happyLibDir: '/home/user/.happier/lib',
        happyToolsDir: '/home/user/.happier/tools',
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'grok',
          agent: {},
        },
      } satisfies Metadata,
    });
    await reconcileAgentRuntimeRestartDisposition({
      trackedSessions: [current],
      acquireRegistryLease: (async () => ({
        registry: {
          contributes: { agentDefinitionsById: new Map() },
          agentRuntimesByAgentId: new Map(),
        },
        release: async () => undefined,
      })) as never,
    });

    expect(current.agentRuntimeRunnerRestartDisposition)
      .toBe('runner_authority_unavailable');
  });

  it('leaves a generic reattached runner usable when the current registry has no primary Agent runtime', async () => {
    const generic = tracked({
      spawnOptions: {
        directory: '/workspace',
        backendTarget: {
          kind: 'backend',
          backendId: 'review-bot',
          configuredBackendId: 'review-bot',
          sourceKind: 'configured',
        },
      },
    });
    const retireSession = vi.fn();
    await reconcileAgentRuntimeRestartDisposition({
      trackedSessions: [generic],
      acquireRegistryLease: (async () => ({
        registry: {
          contributes: { agentDefinitionsById: new Map() },
          agentRuntimesByAgentId: new Map(),
        },
        release: async () => undefined,
      })) as never,
      retireSession,
    });

    expect(generic.agentRuntimeRunnerRestartDisposition).toBeUndefined();
    expect(retireSession).not.toHaveBeenCalled();
  });
});
