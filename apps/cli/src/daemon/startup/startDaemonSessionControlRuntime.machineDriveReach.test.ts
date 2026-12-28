import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { accountSettingsParse } from '@happier-dev/protocol';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { CALLER_MACHINE_DRIVE_REACH_PATH_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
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

describe('daemon agent_start.policy.read Machine drive reach fail-closed', () => {
  it('fails closed with requester_agent_start_policy_unavailable when the reach read fails or is malformed, and returns the rule when valid', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-daemon-reach-'));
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

    const sessionId = 'reach-session-1';
    const attribution = { accountId: 'acct-1', machineId: 'm1', serverId: configuration.activeServerId, installationId: 'inst-1' };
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
    const trackedSession = { trackingKey: legacyPidSessionTrackingKey(process.pid), startedBy: 'daemon' as const, happySessionId: sessionId, pid: process.pid, requesterWorkAttributionV1: attribution };
    const trackedSessionsByKey = new Map([
      [trackedSession.trackingKey, trackedSession],
    ]);
    const retainedAgent = createAgentSessionRunnerFactoryBinding({
      v: 1,
      pluginId: 'acme.agent',
      pluginVersion: '1.0.0',
      agentId: 'reach-agent',
      localAgentId: 'reach-agent',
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
      const dispatchPolicyRead = () =>
        control.agentRuntimeDaemonServices!.dispatch(
          { v: 1, context: { token: 'runner-token', sessionId }, operation: { kind: 'agent_start.policy.read' } },
          {
            sessionId,
            trackedSession,
            runner: { runnerId: 'runner-1', pid: process.pid, generationId: 'gen-1' } as never,
            retainedAgent,
            invocationContext: { cwd: home, environment: {}, providerBindingActive: false },
            isCurrent: async () => true,
          },
        );

      const getSpy = vi.spyOn(axios, 'get');

      // 1. Network / HTTP failure must fail closed — never admit as "any" ({}).
      getSpy.mockImplementationOnce(async (url) => {
        expect(String(url)).toContain(CALLER_MACHINE_DRIVE_REACH_PATH_V1);
        throw new Error('ECONNREFUSED');
      });
      await expect(dispatchPolicyRead()).resolves.toMatchObject({
        ok: false,
        error: { code: 'requester_agent_start_policy_unavailable' },
      });

      // 2. Malformed payload (invalid rule schema) must fail closed.
      getSpy.mockImplementationOnce(async () => ({ status: 200, data: { rule: { kind: 'bogus' } } }));
      await expect(dispatchPolicyRead()).resolves.toMatchObject({
        ok: false,
        error: { code: 'requester_agent_start_policy_unavailable' },
      });

      // 3. Missing rule field must fail closed.
      getSpy.mockImplementationOnce(async () => ({ status: 200, data: {} }));
      await expect(dispatchPolicyRead()).resolves.toMatchObject({
        ok: false,
        error: { code: 'requester_agent_start_policy_unavailable' },
      });

      // 4. Valid reach rule succeeds and returns machineDriveReach.
      getSpy.mockImplementationOnce(async () => ({ status: 200, data: { rule: { kind: 'own_machine' } } }));
      await expect(dispatchPolicyRead()).resolves.toMatchObject({
        ok: true,
        result: {
          kind: 'agent_start.policy',
          policy: { machineDriveReach: { kind: 'own_machine' } },
        },
      });
    } finally {
      await daemon.stopControlServer();
      await rm(home, { recursive: true, force: true });
    }
  });
});
