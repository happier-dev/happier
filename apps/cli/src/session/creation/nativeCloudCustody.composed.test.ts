import assert from 'node:assert/strict';
import axios from 'axios';
import { expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';

const cases = [
  { agentId: 'codex', environment: { savedEnvironmentId: 'fixture-environment' }, caller: { kind: 'host' } },
  { agentId: 'kilo', environment: { repository: { repo: 'fixture/repo', branch: 'main' } },
    caller: { kind: 'session', sessionId: 'parent-session', starterDepth: 0, turnDepth: 0 } },
] as const;

it.each(cases)('requires the native Cloud payer to launch $agentId on an enrolled managed Machine controller', async ({ agentId, environment, caller }) => {
  const custodianAccountId = 'installed-owner';
  const serverId = 'srv_native_cloud_fixture';
  const serverHttpBaseUrl = 'https://native-cloud.fixture.test';
  const machineId = 'enrolled-managed-controller';
  const executionTarget = { serverId, machineId };
  const settings = accountSettingsParse({ memoryUpkeepInNewBots: false });
  const run = async (actorAccountId: string, useManagedTarget = false, cloudCliNeedsUpdate = false) => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: actorAccountId })).toString('base64url')}.fixture`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const effects = { preparation: 0, readiness: 0, vendorStarts: 0 };
    const deps = createCliActionDeps({ token, credentials, serverId, serverIdentityId: serverId,
      serverHttpBaseUrl, sessionId: '', mode: 'plain', ctx: null,
      machineAdmissionTransport: async () => { throw new Error('The fixture stops at native launch'); },
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
      savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
        isCurrent: async () => true,
        snapshot: { settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
          scopeKey: resolveAccountSettingsScopeKeyForToken(token), connectedPurposeCatalog: {
            status: 'ready', revision: 1, record: { key: 'purposes',
              value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [] }) },
          } } }),
      sessionSpawnDirectTargetTransport: {
        machineId, readMachineMetadataSnapshot: () => ({
          status: 'ready', metadataVersion: 1,
          metadata: { isolationV1: { environment: 'managed-guest', provisionerId: buildQualifiedPluginContributionKey({
            pluginId: 'fixture.machine', localId: 'managed',
          }) } },
        }),
        prepare: async () => {
          effects.preparation++;
          return { ok: true, directory: '/fixture/observer', directoryKind: 'managed', directoryCreationRequired: false, checkout: null };
        },
        spawnedSession: {
          // Substitute the target's native process boundary. The admission owner, receiving
          // catalog and Cloud descriptor resolution run with the actual Agent.
          spawn: async request => {
            expect(request.runtimeDescriptorV1?.agent).toMatchObject({ source: 'cloud', ...environment });
            if (useManagedTarget) expect(request.managedTargetPlacement).toEqual({
              managedId: 'managed-target', workspaceRoot: '/fixture/observer', projectFiles: { kind: 'none' },
            });
            effects.vendorStarts++;
            return { type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'Synthetic vendor launch reached' };
          },
          resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
        },
      },
    });
    const creationKey = `fresh-${agentId}-${actorAccountId}`;
    const input = SessionSpawnNewInputV2Schema.parse({ creationKey,
      executionTarget, directory: { kind: 'managed' }, memoryEnabled: false,
      initialInput: { text: 'Start only with the admitted native subscription.' },
      agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } },
      connectedServices: { v: 2, bindingsByServiceId: {} },
      sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'none' } },
      ...(useManagedTarget ? { managedTargetPlacement: { managedId: 'managed-target', workspaceRoot: '/fixture/observer' } } : {}),
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
        providerEnvironment: { selection: environment } },
    });
    const callerSurface = caller.kind === 'session' ? 'agent' : 'cli';
    const context: ActionExecutorContext = {
      surface: callerSurface, authority: caller.kind === 'session' ? 'account_automation' : 'present_user',
      actionCaller: caller, serverId,
      machineAdmission: { actorAccountId, custodianAccountId, machineId,
        installationId: 'shared-installation', role: 'use', encryptionMode: 'plain' },
    };
    const result = await deps.sessionSpawnNew({ ...input, creationKey, context, actionCaller: caller, callerSurface,
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
      invokeAgentReadinessAction: async (_action, inventory) => {
        effects.readiness++;
        const cloud = typeof inventory === 'object' && inventory !== null
          && 'sessionSource' in inventory && inventory.sessionSource === 'cloud';
        return { ok: true, result: { items: [{
          agentId, title: agentId, installed: true, version: null, latestVersion: null,
          update: { supported: false, command: null },
          signIn: { status: 'signedIn', loginSupport: 'status_only' }, platform: { supported: true },
          install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [],
          ...(cloud
            ? { cloudSupport: cloudCliNeedsUpdate ? 'agent_cli_update_required' : 'supported' }
            : {}),
        }] } };
      },
    });
    return { result, effects };
  };

  await withConfiguredDaemonTestHome({ prefix: 'native-cloud-custody-' }, async ({ homeDir }) => {
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: homeDir,
      runtimeOptions: { pluginIds: [`happier.agent.${agentId}`] } });
    const originalAdapter = axios.defaults.adapter;
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        if (path === '/v1/account/profile') {
          return Response.json({ id: custodianAccountId });
        }
        throw new Error(`Unexpected Home fetch ${init?.method ?? 'GET'} ${path}`);
      };
      // Fixture Home reads support launch defaults, Account mode and birth lookup.
      axios.defaults.adapter = async config => {
        const json = (data: unknown) => ({ status: 200, statusText: 'OK', headers: {}, config, data });
        switch (new URL(config.url ?? '', serverHttpBaseUrl).pathname) {
          case '/v1/account/encryption/currentness': return json({ mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
          case '/v1/account/encryption': return json({ mode: 'plain', updatedAt: 1 });
          case '/v1/home/governance/get': return json({ homeDefaults: null });
          case '/v2/sessions/lookup-by-tags': return json({ sessions: [] });
          default: throw new Error(`Unexpected Home request ${config.method} ${config.url}`);
        }
      };
      const denied = await run('requester');
      assert.deepEqual(denied, { result: { type: 'error', code: 'permission_denied', retryable: false },
        effects: { preparation: 0, readiness: 0, vendorStarts: 0 } });
      if (agentId === 'codex') {
        const managed = await run(custodianAccountId, true);
        assert.deepEqual(managed.effects, { preparation: 1, readiness: 1, vendorStarts: 1 }, JSON.stringify(managed));
      }
      const owned = await run(custodianAccountId);
      assert.deepEqual(owned.effects, { preparation: 1, readiness: 1, vendorStarts: 1 }, JSON.stringify(owned));
      if (agentId === 'codex') {
        const outdated = await run(custodianAccountId, false, true);
        expect(outdated.result).toMatchObject({ type: 'error', code: 'agent_cli_not_ready',
          failureCause: { errorCode: 'agent_cli_update_required' } });
        expect(outdated.effects.vendorStarts).toBe(0);
      }
    } finally {
      axios.defaults.adapter = originalAdapter;
      globalThis.fetch = originalFetch;
      await runtime.dispose();
    }
  });
});
