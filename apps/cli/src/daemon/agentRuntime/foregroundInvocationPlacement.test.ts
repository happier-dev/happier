import fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { buildBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import {
  OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_CONNECTED_ACCOUNT_SERVICE,
} from '@happier-dev/plugin-sdk/connected-accounts';

import { resolveConfiguredAcpAgentSelection } from '@/agent/acp/catalog/configured/resolveBackend';
import { ApiClient } from '@/api/api';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { projectResolvedAgentBackendTarget } from '@/session/creation/resolveSessionCreationAgentTarget';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { createForegroundInvocation } from './foregroundPreparation';
import type { ForegroundAgentRuntimeAdmissionRequestV1 } from './foregroundAdmissionContract';

const openCodeTarget = readBackendTargetRefV2({ kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' });

const controller = new AbortController();
const home = fastify();
let happyHomeDir: string | undefined;
let facts: Omit<Parameters<typeof createForegroundInvocation>[0], 'service'>;

beforeAll(async () => {
  const availabilityPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
  home.post(availabilityPath, async request =>
    absentAccountPluginAvailabilityHttpResponse(new URL(availabilityPath, 'http://home.test').href, request.body)?.data);
  const serverBaseUrl = await home.listen({ host: '127.0.0.1', port: 0 });
  happyHomeDir = await createTempDir('foreground-invocation-placement-');
  const credentials = { token: 'test-token', encryption: null };
  setActiveAccountSettingsSnapshot({
    source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, settingsSecretsReadKeys: [],
    loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey(credentials),
  });
  facts = {
    credentials, api: await ApiClient.create(credentials), processEnv: {},
    signal: controller.signal, features: undefined, machineId: 'test-machine',
    accountId: 'test-account', happyHomeDir, serverBaseUrl, serverId: 'test-home',
    metadata: { host: 'test-host', platform: process.platform, happyCliVersion: '0.3.0', homeDir: happyHomeDir, happyHomeDir },
    metadataVersion: 1,
  };
});

afterAll(async () => {
  controller.abort();
  resetActiveAccountSettingsSnapshotForTests();
  try {
    await pluginReloadController.shutdown();
  } finally {
    await home.close();
    if (happyHomeDir) await removeTempDir(happyHomeDir);
  }
});

async function usesTerminalAdmission(
  request: Omit<ForegroundAgentRuntimeAdmissionRequestV1, 'v' | 'attemptId' | 'sessionId' | 'foregroundPid' | 'directory'>,
): Promise<boolean> {
  const ready = Promise.withResolvers<void>();
  const invocation = await createForegroundInvocation({
    ...facts,
    service: { ready: ready.promise, starting: Promise.resolve(true), start() {}, onAgentOpened() {} },
  }, {
    ...request, v: 1, attemptId: 'attempt', sessionId: 'session', foregroundPid: process.pid, directory: facts.happyHomeDir,
  });
  try {
    const registry = pluginReloadController.getState().activeRegistry;
    expect(await registry?.acquireAgentCatalogEntry?.(request.agentId)).toBeTruthy();
    return invocation !== null;
  } finally {
    await invocation?.dispose();
  }
}

it('keeps a configured ACP definition with the service before terminal admission', async () => {
  const configured = resolveConfiguredAcpAgentSelection('test-acp');
  await expect(usesTerminalAdmission({
    agentId: configured.runtimeAuthorityAgentId,
    agentTarget: configured.agentTarget,
    backendTarget: projectResolvedAgentBackendTarget(configured.agentTarget, configured.runtimeAuthorityAgentId),
    runtimeDescriptorV1: configured.runtimeDescriptorV1,
    connectedServices: undefined,
  })).resolves.toBe(false);
});

it.each([
  { service: OPENAI_CONNECTED_ACCOUNT_SERVICE, usesTerminal: true },
  { service: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE, usesTerminal: false },
])('places an authored native OpenCode model based on its selected $service.localId binding', async ({ service, usesTerminal }) => {
  await expect(usesTerminalAdmission({
    agentId: 'opencode',
    backendTarget: openCodeTarget,
    selection: { v: 2, updatedAt: 1, ref: {
      source: 'native', agentTargetKey: buildBackendTargetKeyV2(openCodeTarget), modelId: 'openai/gpt-5.2',
    } },
    connectedServices: { v: 2, bindingsByServiceId: {
      [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'profile', profileId: 'work' },
    } },
  })).resolves.toBe(usesTerminal);
});
