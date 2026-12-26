import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { accountSettingsParse } from '@happier-dev/protocol';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';

const boundary = vi.hoisted(() => ({ input: null as unknown }));
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async (input: unknown) => {
    boundary.input = input;
    return { port: 44124, stop: async () => {} };
  },
}));

const env = createEnvKeyScope(['HAPPIER_HOME_DIR']);

afterEach(() => {
  vi.restoreAllMocks();
  resetActiveAccountSettingsSnapshotForTests();
  env.restore();
  reloadConfiguration();
  boundary.input = null;
});

describe('daemon own_conversation where Agents run as a separate user', () => {
  it.each([
    ['refuses a guest', 'guest', false, true, false, 'own_conversation_unavailable'],
    ['refuses a guest whose start the Home signed', 'guest', true, true, false, 'own_conversation_unavailable'],
    ['refuses a guest still running that way after the setting was switched off', 'guest', false, false, true, 'own_conversation_unavailable'],
    ['reads for the owner', 'owner', false, true, true, undefined],
    ['reads for a guest where Agents run as the owner', 'guest', false, false, false, undefined],
  ] as const)('%s', async (_case, requesterAccountId, scoped, isolated, startedSeparately, refusal) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-own-conversation-'));
    env.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();

    const credentials = {
      token: 'test-token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
    };
    const scopeKey = resolveAccountSettingsScopeKey(credentials);
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: accountSettingsParse({}),
      rawSettings: {},
      settingsSecretsReadKeys: [],
      settingsVersion: 1,
      loadedAtMs: Date.now(),
      scopeKey,
    });

    const sessionId = 'own-conversation-1';
    const attribution = { accountId: requesterAccountId, machineId: 'm1', serverId: configuration.activeServerId, installationId: 'inst-1' };
    const requesterRuntime = {
      credentials,
      bootstrap: {
        attribution,
        serverHttpBaseUrl: configuration.apiServerUrl,
        refreshAccountSettings: async () => true,
      },
      isCurrent: async () => true,
      readAccountSettingsSnapshot: () => ({
        source: 'network' as const,
        settings: accountSettingsParse({}),
        rawSettings: {},
        settingsSecretsReadKeys: [],
        settingsVersion: 1,
        loadedAtMs: Date.now(),
        scopeKey,
      }),
    };
    const trackedSession = { trackingKey: legacyPidSessionTrackingKey(process.pid), startedBy: 'daemon' as const, happySessionId: sessionId, pid: process.pid, ...(scoped ? { scopedSessionRequester: { attribution, homeServerIdentityId: 'home' } }
      : { requesterWorkAttributionV1: attribution }) };
    const trackedSessionsByKey = new Map([
      [trackedSession.trackingKey, trackedSession],
    ]);
    const retainedAgent = createAgentSessionRunnerFactoryBinding({
      v: 1,
      pluginId: 'acme.agent',
      pluginVersion: '1.0.0',
      agentId: 'codex',
      localAgentId: 'codex',
      sourceCustody: {
        kind: 'managed',
        immutableGenerationId: `sha256:${'2'.repeat(64)}`,
        installSource: 'npm',
      },
      locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
      normalizedModulePath: '/immutable/runtime.mjs',
      loadMode: 'immutable-js',
    });

    const daemon = await startDaemonSessionControlRuntime({
      machineId: 'm1',
      serverId: configuration.activeServerId,
      serverBaseUrl: configuration.apiServerUrl,
      daemonSessionMutationCustody: createDaemonSessionMutationCustody({ credentials }),
      credentials,
      api: {} as never,
      externalActionAccountId: 'owner',
      agentIsolation: { read: () => ({ enabled: isolated, workspaceRoots: [], ...(isolated ? { memberProvisioning: 'linuxUsersV1' as const } : {}),
        status: isolated ? { kind: 'effective', platform: 'linux', agentUser: 'happier-agent', workspaceRoots: [] } : { kind: 'disabled' } }) },
      connectedServicesMaterializationBaseDir: join(home, 'connected-services'),
      getConnectedServiceRefreshCoordinator: () => null,
      getConnectedServiceQuotasCoordinator: () => null,
      trackedSessionsByKey,
      spawnAwaiterByKey: new Map(),
      spawnResultResolverByKey: new Map(),
      spawnWebhookTimeoutByKey: new Map(),
      getApiMachineForSessions: () => null,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      connectedServicesRestartRequestedSessions: new Set(),
      beforeShutdown: async () => {},
      onHappySessionWebhook: async () => {},
      requestShutdown: () => {},
      resolveRequesterSessionRuntimeContext: async () => requesterRuntime as never,
      releaseRequesterSessionRuntimeContext: async () => {},
      processEnv: {},
    });

    try {
      const control = boundary.input as Parameters<typeof startDaemonControlServer>[0];
      const answer = await control.agentRuntimeDaemonServices!.dispatch(
        { v: 1, context: { token: 'runner-token', sessionId }, operation: { kind: 'own_conversation.page',
          ...(startedSeparately ? { agentRunsAsAnotherUser: true as const } : {}),
          request: { machineId: 'm1', agentId: 'codex', remoteSessionId: 'conversation-1',
            source: { kind: 'codexHome', home: 'user', homePath: join(home, 'codex') }, direction: 'older' } } },
        {
          sessionId,
          trackedSession: trackedSession as never,
          runner: { runnerId: 'runner-1', pid: process.pid, generationId: 'gen-1' } as never,
          retainedAgent,
          invocationContext: { cwd: home, environment: {}, providerBindingActive: false },
          isCurrent: async () => true,
        },
      );
      // Past the refusal the reader answers for itself: no conversation lies in this folder.
      expect(answer.ok ? undefined : answer.error.code).toBe(refusal);
    } finally {
      await daemon.stopControlServer();
      await rm(home, { recursive: true, force: true });
    }
  });
});
