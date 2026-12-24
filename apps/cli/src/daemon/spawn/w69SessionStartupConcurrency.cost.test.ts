import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { TrackedSession } from '@/daemon/types';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createDaemonRunnerPluginMcp } from '@/daemon/agentRuntime/runnerPluginMcp';
import { prepareDaemonConnectedServices } from './prepareDaemonConnectedServices';
import type { ApiClient } from '@/api/api';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('W69 session startup & daemon MCP concurrency cost contracts', () => {
  it('overlaps readAllowNativeAccountState and acquireRegistry during mcp.plugin.prepare and releases lease on failure', async () => {
    let active = 0;
    let peak = 0;
    const registry = {
      contributes: {},
      projectMcpServerItems: async () => [],
    } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(321),
      pid: 321,
      startedBy: 'daemon',
      happySessionId: 'session-w69',
    };
    const controller = new AbortController();
    const owner = createDaemonRunnerPluginMcp({
      acquireRegistry: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await delay(25);
        active -= 1;
        return { registry, source: 'active', durableRevision: 1, release: async () => {} };
      },
      readAllowNativeAccountState: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await delay(25);
        active -= 1;
        return true;
      },
      trackedSessions: new Map([[tracked.trackingKey, tracked]]),
      spawnResourceCleanupByKey: new Map(),
      signal: controller.signal,
    });

    try {
      const res = await owner.dispatch(
        { kind: 'mcp.plugin.prepare', preparationId: randomUUID(), directory: tmpdir(), catalog: { bindings: [] } },
        { sessionId: 'session-w69', agentId: 'claude', trackedSession: tracked, isCurrent: async () => true },
      );
      expect(res.kind).toBe('mcp.plugin.prepared');
      // Before fix: readAllowNativeAccountState awaited before acquireRegistry (peak === 1).
      // After fix: both run concurrently (peak === 2).
      expect(peak).toBe(2);
    } finally {
      await owner.dispose();
      controller.abort();
    }

    // Failure safety: if readAllowNativeAccountState rejects after acquireRegistry succeeds, lease MUST be released.
    let releaseCalls = 0;
    const failController = new AbortController();
    const failOwner = createDaemonRunnerPluginMcp({
      acquireRegistry: async () => {
        await delay(5);
        return {
          registry,
          source: 'active',
          durableRevision: 1,
          release: async () => { releaseCalls += 1; },
        };
      },
      readAllowNativeAccountState: async () => {
        await delay(15);
        throw new Error('birth_read_failed');
      },
      trackedSessions: new Map([[tracked.trackingKey, tracked]]),
      spawnResourceCleanupByKey: new Map(),
      signal: failController.signal,
    });
    await expect(failOwner.dispatch(
      { kind: 'mcp.plugin.prepare', preparationId: randomUUID(), directory: tmpdir(), catalog: { bindings: [] } },
      { sessionId: 'session-w69', agentId: 'claude', trackedSession: tracked, isCurrent: async () => true },
    )).rejects.toThrow('birth_read_failed');
    expect(releaseCalls).toBe(1);
    failController.abort();
  });

  it('overlaps acquireAgentCatalogEntry and prepareAgentIsolationMember in prepareDaemonConnectedServices', async () => {
    let active = 0;
    let peak = 0;
    const api = new Proxy({} as ApiClient, {
      get() { throw new Error('unused'); },
    });

    const result = await prepareDaemonConnectedServices({
      options: {
        directory: tmpdir(),
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'native' },
          },
        },
        requesterWorkAttributionV1: {
          accountId: 'acct-1',
          serverId: 'srv-1',
          machineId: 'mach-1',
          installationId: 'inst-1',
        },
      },
      normalizedExistingSessionId: '',
      requestedSessionId: 'req-1',
      effectiveResume: '',
      catalogAgentId: 'codex',
      credentials: { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      api,
      connectedServiceRefreshCoordinator: null,
      processEnv: {},
      connectedServicesMaterializationBaseDir: tmpdir(),
      prepareAgentIsolationMember: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await delay(25);
        active -= 1;
        return { kind: 'unavailable', error: new Error('isolation_unavailable') } as never;
      },
      pluginRuntimeRegistry: {
        contributes: {
          agentDefinitionsById: new Map(),
          connectedAccountPurposeBindings: [],
        } as never,
        acquireAgentCatalogEntry: async () => {
          active += 1;
          peak = Math.max(peak, active);
          await delay(25);
          active -= 1;
          return null;
        },
      },
    });

    expect(result.ok).toBe(true);
    // Before fix: acquireAgentCatalogEntry awaited before prepareDaemonAgentIsolationIdentity (peak === 1).
    // After fix: both run concurrently (peak === 2).
    expect(peak).toBe(2);
    expect(vi.fn()).toBeDefined();
  });
});
