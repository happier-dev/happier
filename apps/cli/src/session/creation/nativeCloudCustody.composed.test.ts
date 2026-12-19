import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { expect, it, onTestFinished } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connectedServiceBindings';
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
  // The receiving CLI uses both fetch and the installed Axios HTTP transport.
  const unexpectedHomeRequests: string[] = [];
  const home = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://fixture').pathname;
    const json = (body: unknown) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(body));
    };
    switch (path) {
      case '/v1/account/profile': return json({ id: custodianAccountId });
      case '/v1/account/encryption/currentness': return json({
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      });
      case '/v1/account/encryption': return json({ mode: 'plain', updatedAt: 1 });
      case '/v1/home/governance/get': return json({ homeDefaults: null });
      case '/v2/sessions/lookup-by-tags': return json({ sessions: [] });
      default:
        unexpectedHomeRequests.push(`${request.method} ${path}`);
        response.statusCode = 404;
        return json({ error: 'unexpected_fixture_request' });
    }
  });
  await new Promise<void>((resolve, reject) => {
    home.once('error', reject);
    home.listen(0, '127.0.0.1', resolve);
  });
  onTestFinished(async () => {
    home.closeAllConnections();
    await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
  });
  const address = home.address();
  assert(address && typeof address !== 'string');
  const serverHttpBaseUrl = `http://127.0.0.1:${address.port}`;
  const machineId = 'enrolled-managed-controller';
  const executionTarget = { serverId, machineId };
  const settings = accountSettingsParse({ memoryUpkeepInNewBots: false });
  const kiloCloudServiceKey = buildQualifiedPluginContributionKey({ pluginId: 'happier.agent.kilo', localId: 'kilo-cloud' });
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } };
  const exactTeamModel = { v: 2 as const, updatedAt: 1, ref: {
    source: 'team_resource' as const, agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId: 'team-model',
    teamId: 'team', resourceId: 'model-resource', expectedResourceRevision: 3, deliveryMode: 'brokered' as const,
  } };
  const run = async (actorAccountId: string, options: {
    useManagedTarget?: boolean;
    explicitProfileId?: string;
    savedProfileId?: string;
    local?: boolean;
    useExactTeamModel?: boolean;
    cloudCliNeedsUpdate?: boolean;
  } = {}) => {
    const { useManagedTarget, explicitProfileId, savedProfileId, local, useExactTeamModel, cloudCliNeedsUpdate } = options;
    const savedCloudProfile = savedProfileId ?? (local ? 'saved-cloud-key' : undefined);
    const expectedCloudProfile = local ? undefined : explicitProfileId ?? savedProfileId;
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
              value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: savedCloudProfile ? [{
                purpose: { consumer: { pluginId: 'happier.agent.kilo', localId: 'kilo' }, purpose: 'kilo-cloud' },
                target: { kind: 'account', account: { service: { pluginId: 'happier.agent.kilo', localId: 'kilo-cloud' },
                  accountId: savedCloudProfile } },
              }] : [] }) },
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
            if (local) {
              expect(request.runtimeDescriptorV1?.agent.source).not.toBe('cloud');
              const bindings = ConnectedServiceBindingsV2Schema.safeParse(request.connectedServices);
              if (bindings.success) expect(bindings.data.bindingsByServiceId[kiloCloudServiceKey]).toBeUndefined();
            } else {
              expect(request.runtimeDescriptorV1?.agent).toMatchObject({ source: 'cloud', ...environment });
            }
            if (useExactTeamModel) expect(request.modelSelection).toEqual(exactTeamModel);
            if (expectedCloudProfile) {
              expect(ConnectedServiceBindingsV2Schema.parse(request.connectedServices).bindingsByServiceId[kiloCloudServiceKey]).toEqual({
                source: 'connected', selection: 'profile', profileId: expectedCloudProfile,
              });
            }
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
      agentTarget,
      ...(useExactTeamModel ? { modelSelection: exactTeamModel } : {}),
      ...(!local ? { connectedServices: { v: 2, bindingsByServiceId: explicitProfileId ? {
        [kiloCloudServiceKey]: { source: 'connected', selection: 'profile', profileId: explicitProfileId },
      } : {} } } : {}),
      sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'none' } },
      ...(useManagedTarget ? { managedTargetPlacement: { managedId: 'managed-target', workspaceRoot: '/fixture/observer' } } : {}),
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
        ...(!local ? { providerEnvironment: { selection: environment } } : {}) },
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

  await withConfiguredDaemonTestHome({
    prefix: 'native-cloud-custody-',
    env: { HAPPIER_SERVER_URL: serverHttpBaseUrl, HAPPIER_LOCAL_SERVER_URL: '', HAPPIER_ACTIVE_SERVER_ID: serverId },
  }, async ({ homeDir }) => {
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: homeDir,
      runtimeOptions: { pluginIds: [`happier.agent.${agentId}`] } });
    try {
      const denied = await run('requester');
      assert.deepEqual(denied, { result: { type: 'error', code: 'permission_denied', retryable: false },
        effects: { preparation: 0, readiness: 0, vendorStarts: 0 } });
      if (agentId === 'codex') {
        const managed = await run(custodianAccountId, { useManagedTarget: true });
        assert.deepEqual(managed.effects, { preparation: 1, readiness: 1, vendorStarts: 1 }, JSON.stringify(managed));
      }
      if (agentId === 'kilo') {
        // This requester supplies its own Cloud key reference. The registered CLI
        // is still needed on the shared Machine even though its login cannot pay.
        const teamWithoutRequesterKey = await run('requester', { useExactTeamModel: true });
        assert.deepEqual(teamWithoutRequesterKey, denied);
        const teamWithRequesterKey = await run('requester', {
          useExactTeamModel: true, savedProfileId: 'requester-kilo-cloud',
        });
        assert.deepEqual(teamWithRequesterKey.effects, { preparation: 1, readiness: 1, vendorStarts: 1 }, JSON.stringify(teamWithRequesterKey));
        const selected = await run('requester', { explicitProfileId: 'requester-kilo-cloud' });
        assert.deepEqual(selected.effects, { preparation: 1, readiness: 1, vendorStarts: 1 }, JSON.stringify(selected));
        const local = await run(custodianAccountId, { local: true });
        assert.deepEqual(local.effects, { preparation: 1, readiness: 1, vendorStarts: 1 }, JSON.stringify(local));
      }
      const owned = await run(custodianAccountId);
      assert.deepEqual(owned.effects, { preparation: 1, readiness: 1, vendorStarts: 1 }, JSON.stringify(owned));
      if (agentId === 'codex') {
        const outdated = await run(custodianAccountId, { cloudCliNeedsUpdate: true });
        expect(outdated.result).toMatchObject({ type: 'error', code: 'agent_cli_not_ready',
          failureCause: { errorCode: 'agent_cli_update_required' } });
        expect(outdated.effects.vendorStarts).toBe(0);
      }
      expect(unexpectedHomeRequests).toEqual([]);
    } finally {
      await runtime.dispose();
    }
  });
});
