import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, AccountEncryptionCurrentnessResponseSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderConnectionIdSchema, ProviderContributionV1Schema, ProviderSettingsV1Schema, V2SessionRecordSchema } from '@happier-dev/protocol';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { join } from 'node:path';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { resolveAgentSpawnPurposeDeclarations } from '@/daemon/connectedServices/requestAuth/agentPurposeDeclarations';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { inspectSessionContinuation } from '@/session/agentTransition/sessionContinuationInspection';
import { createSessionTransportResolverFixture } from '@/testkit/backends/sessionFixtures';
import { commitActiveConnectedAccountCatalog, getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { resolveAgentNativeSpawnDefinitiveRejection, resolveCurrentProviderSpawnDefinitiveRejection } from './currentDefinitiveRejection';

describe('resolveCurrentProviderSpawnDefinitiveRejection', () => {
  it('retains the exact Team source in continuation preflight', async () => {
    const ref = { source: 'team_resource' as const, agentTargetKey: 'agent:happier.agent.codex/codex',
      modelId: 'meta/muse-spark-1.3-contributor', teamId: 'team', resourceId: 'resource',
      expectedResourceRevision: 3, deliveryMode: 'brokered' as const };
    expect(await resolveCurrentProviderSpawnDefinitiveRejection({ agentTargetKey: ref.agentTargetKey,
      agentId: 'codex', selection: { modelSelection: ref } })).toEqual({ ok: true, ref });
  });

  it('keeps continuation available and preserves the authored Connected Account model', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'continuation-purpose-model-' }, async ({ homeDir }) => {
      const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
        controller: pluginReloadController, physicalGateway: true, includeBundledDeclarations: true,
        connectedAccountModels: [{ id: 'example', name: 'Example' }] });
      try {
        const purposeBindings = fixture.gateway!.purposeBindings;
        const modelSelection = { source: 'connected_account' as const, purpose: purposeBindings.bindings[0]!.purpose,
          endpointTemplateId: 'api', agentTargetKey: fixture.agentTargetKey, modelId: 'example' };
        const snapshot = { ...fixture.snapshot, connectedPurposeCatalog: { status: 'ready' as const, revision: 1,
          record: { key: 'purposes' as const, value: purposeBindings } } };
        setActiveAccountSettingsSnapshot(snapshot);
        if (!snapshot.scopeKey) throw new Error('Expected the fixture Account settings scope');
        const purposePublication = { scopeKey: snapshot.scopeKey,
          lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), key: 'purposes' as const };
        const deps = { getActiveAccountSettingsSnapshot,
          tryAcquireAuthoritativePluginRuntimeRegistryLease: () => fixture.gateway!.controller.tryAcquireRuntimeRegistry() };
        const target = { agentId: fixture.agentId, agentTargetKey: fixture.agentTargetKey, deps };
        const rawSession = V2SessionRecordSchema.parse({ id: 'source-session', machineId: fixture.machineId, encryptionMode: 'plain',
          metadata: JSON.stringify({ flavor: 'codex', path: homeDir, machineId: fixture.machineId }),
          metadataVersion: 1, metadataLayoutVersion: 0, agentState: null, agentStateVersion: 1,
          active: false, seq: 1, createdAt: 1, updatedAt: 1, activeAt: 1, dataEncryptionKey: null });
        const accountEncryptionCurrentness = AccountEncryptionCurrentnessResponseSchema.parse({
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
        await expect(inspectSessionContinuation({ credentials: { token: 'token', encryption: null },
          request: { v: 1, sourceSessionId: 'source-session', selection: { v: 1, agentId: fixture.agentId } },
          // Network transport is the boundary; catalog publication, identity,
          // metadata reader and definitive Provider inspection remain real.
          deps: { resolveSessionTransportContext: createSessionTransportResolverFixture(async () => ({
            ok: true, sessionId: 'source-session', rawSession, accountEncryptionCurrentness, ctx: null, mode: 'plain',
          })) },
        })).resolves.toEqual({ type: 'available', protocolVersion: 1, sameSessionTransition: true });
        await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target, selection: {} }))
          .resolves.toEqual({ ok: true, ref: null });
        await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target, selection: { modelSelection } }))
          .resolves.toEqual({ ok: true, ref: modelSelection });
        expect(commitActiveConnectedAccountCatalog({ ...purposePublication,
          catalog: { status: 'unavailable', reason: 'unreachable' } })).toBe(true);
        await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target, selection: {} }))
          .resolves.toEqual({ ok: true, ref: null });
        expect(commitActiveConnectedAccountCatalog({ ...purposePublication,
          catalog: { ...snapshot.connectedPurposeCatalog,
            record: { key: 'purposes', value: { v: 1, bindings: [] } } } })).toBe(true);
        await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target, selection: {} }))
          .resolves.toEqual({ ok: true, ref: null });
        // Pi's native OpenAI purpose has its own startupModel. A managed-only
        // model requirement must not override that Agent-owned native default.
        const native = resolveAgentSpawnPurposeDeclarations({ agentId: 'pi', contributions: fixture.contributes })
          ?.declarations.find(row => row.purpose === 'openai-api-key');
        if (!native || typeof native.service === 'string') throw new Error('Expected Pi native OpenAI declaration');
        expect(commitActiveConnectedAccountCatalog({ ...purposePublication, catalog: { ...snapshot.connectedPurposeCatalog,
          record: { key: 'purposes', value: { v: 1, bindings: [{
            purpose: { consumer: { pluginId: 'happier.agent.pi', localId: 'pi' }, purpose: native.purpose },
            target: { kind: 'account', account: { service: native.service, accountId: 'native-account' } },
          }] } } } })).toBe(true);
        await expect(resolveCurrentProviderSpawnDefinitiveRejection({ agentId: 'pi', agentTargetKey: 'agent:happier.agent.pi/pi',
          selection: {}, deps })).resolves.toEqual({ ok: true, ref: null });
      } finally { resetActiveAccountSettingsSnapshotForTests(); await fixture.cleanup(); }
    });
  });
  it('leaves Provider-owned model validation to launch while still rejecting unoffered native models', async () => {
    const target = { agentId: 'gemini', agentTargetKey: 'agent:happier.agent.gemini/gemini' } as const;
    const modelId = 'publisher/account-model';
    const modelSelection = { source: 'connected_account' as const, agentTargetKey: target.agentTargetKey,
      purpose: { consumer: { pluginId: 'acme.provider', localId: 'gateway' }, purpose: 'inference' },
      endpointTemplateId: 'gemini', modelId };
    await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target, selection: { modelId } }))
      .resolves.toEqual({ ok: false });
    await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target, selection: { modelSelection } }))
      .resolves.toEqual({ ok: true, ref: modelSelection });
    await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target,
      selection: { modelSelection, sessionConfigOptionOverrides: { v: 0 } } }))
      .resolves.toEqual({ ok: false });
  });

  const modeless = { agentId: 'pi', agentTargetKey: 'agent:happier.agent.pi/pi' } as const;
  const connectedAccountModel = {
    source: 'connected_account' as const,
    agentTargetKey: modeless.agentTargetKey,
    purpose: { consumer: { pluginId: 'acme.provider', localId: 'gateway' }, purpose: 'inference' },
    endpointTemplateId: 'openai',
    modelId: 'offered-model',
  };
  it.each([
    { source: 'native', modelSelection: undefined },
    { source: 'connected account', modelSelection: connectedAccountModel },
  ])('accepts the default mode and refuses a named one for an Agent without modes on a $source model', async ({ modelSelection }) => {
    await expect(resolveCurrentProviderSpawnDefinitiveRejection({
      ...modeless, selection: { modelSelection, acpSessionModeId: 'default' },
    })).resolves.toEqual({ ok: true, ref: modelSelection ?? null });
    await expect(resolveCurrentProviderSpawnDefinitiveRejection({
      ...modeless, selection: { modelSelection, acpSessionModeId: 'plan' },
    })).resolves.toEqual({ ok: false });
  });

  it('refuses a named mode for an Agent without modes on a Provider connection', () => {
    expect(resolveAgentNativeSpawnDefinitiveRejection({
      agentId: modeless.agentId,
      selection: { providerConnectionId: 'pc_gateway', modelId: 'offered-model', acpSessionModeId: 'plan' },
    })).toMatchObject({ ok: false, launchError: { failureCause: { providerErrorCode: 'session_mode_not_selectable' } } });
  });

  it('uses an offered Provider model instead of a static native model catalog while retaining mode and syntax checks', () => {
    const input = { agentId: 'qwen', selection: { modelId: 'team-only-model', providerConnectionId: null },
      sourceModel: { id: 'team-only-model', name: 'Team model' } };
    const native = { ...input, sourceModel: undefined };
    const differentSourceModel = { ...input, sourceModel: { id: 'a-different-model', name: 'Different model' } };
    expect(resolveAgentNativeSpawnDefinitiveRejection(input)).toEqual({ ok: true });
    // Qwen's connected-key route accepts explicit IDs through its declared freeform policy.
    expect(resolveAgentNativeSpawnDefinitiveRejection(native)).toEqual({ ok: true });
    expect(resolveAgentNativeSpawnDefinitiveRejection(differentSourceModel)).toMatchObject({ ok: false });
    expect(resolveAgentNativeSpawnDefinitiveRejection({ ...input, selection: { ...input.selection,
      sessionConfigOptionOverrides: { v: 0 } } })).toMatchObject({ ok: false });
    expect(resolveAgentNativeSpawnDefinitiveRejection({ ...input, agentId: 'auggie',
      selection: { ...input.selection, acpSessionModeId: 'plan' } })).toMatchObject({ ok: false });
  });

  it('rejects a missing admitted connection without rejecting a valid route or an unavailable catalog', async () => {
    const provider = ProviderContributionV1Schema.parse({ v: 1, id: 'gateway', name: 'Gateway', kind: 'cloud',
      endpointTemplates: [{ id: 'responses', protocol: 'openai-responses', baseUrl: 'https://gateway.example/v1',
        capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported' } }],
      credential: { kind: 'apiKey', required: true, transports: [{ id: 'bearer', protocols: ['openai-responses'],
        uses: ['probe', 'runtime'], destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] },
      catalog: { source: 'static', manualModelPolicy: 'allowed', staticModels: [{ id: 'model', name: 'Model' }] },
    });
    const pluginId = 'example.spawn-provider';
    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
      runtimeOptions: { pluginIds: [pluginId, 'happier.agent.codex'] },
      plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { providers: [provider] } }),
        files: { 'daemon.mjs': 'export function activate() {}' },
      }],
    });
    try {
      resetActiveAccountSettingsSnapshotForTests();
      const providerSettings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{ v: 1, id: 'pc_gateway',
        source: { kind: 'contribution', contributionKey: 'example.spawn-provider/gateway' }, role: 'default',
        displayName: 'Gateway', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1 }] });
      const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'spawn-provider-account',
        providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog: splitProviderSettingsV1(providerSettings).catalog } };
      setActiveAccountSettingsSnapshot(snapshot);
      // Select the real controller for this private physical plugin fixture;
      // Account publication, catalog admission and cold decisions stay real.
      const deps = { getActiveAccountSettingsSnapshot,
        tryAcquireAuthoritativePluginRuntimeRegistryLease: () => runtime.controller.tryAcquireRuntimeRegistry() };
      const target = { agentId: 'codex' as const, agentTargetKey: 'backend:codex', deps };
      await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target,
        selection: { providerConnectionId: 'pc_missing', modelId: 'model' } })).resolves.toEqual({ ok: false });
      await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target,
        selection: { providerConnectionId: 'pc_gateway', modelId: 'model' } })).resolves.toMatchObject({ ok: true,
          ref: { providerConnectionId: 'pc_gateway', modelId: 'model' } });
      const credentials = { token: 'guest-token', encryption: null };
      const guestCatalog = splitProviderSettingsV1(ProviderSettingsV1Schema.parse({
        ...providerSettings, connections: providerSettings.connections.map(row => ({ ...row, id: 'pc_guest' })),
      })).catalog;
      const base = 'https://guest-continuation-provider.invalid';
      const providerReads = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        expect(config?.headers?.Authorization).toBe('Bearer guest-token');
        if (url === `${base}/v1/account/encryption/currentness`) return { status: 200, data: {
          mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        expect(url).toBe(`${base}/v1/account/entity-rows/provider-connections`);
        return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: guestCatalog } } };
      });
      const operationContext = runWithServerHttpBaseUrl(base, () => createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl: base, isCurrent: async () => true,
        machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner' },
        snapshot: { ...snapshot, scopeKey: resolveAccountSettingsScopeKey(credentials),
          providerConnectionsCatalog: { status: 'loading' } },
      }));
      const agentTargetKey = 'agent:happier.agent.codex/codex';
      const providerLease = runtime.controller.tryAcquireRuntimeRegistry();
      if (!providerLease) throw new Error('Expected Provider fixture registry');
      const agentCatalog = providerLease.registry.contributes;
      await providerLease.release();
      for (const [providerConnectionId, available] of [['pc_guest', true], ['pc_gateway', false]] as const) {
        const selection = { v: 1 as const, agentId: 'codex', modelSelection: { agentTargetKey, providerConnectionId: ProviderConnectionIdSchema.parse(providerConnectionId), modelId: 'model' } };
        const rawSession = V2SessionRecordSchema.parse({ id: 'guest-session', machineId: 'shared-machine', encryptionMode: 'plain',
          metadata: JSON.stringify({ flavor: 'codex', path: '/repo', machineId: 'shared-machine' }),
          metadataVersion: 1, metadataLayoutVersion: 0, agentState: null, agentStateVersion: 1,
          active: false, seq: 1, createdAt: 1, updatedAt: 1, activeAt: 1, dataEncryptionKey: null });
        const accountEncryptionCurrentness = AccountEncryptionCurrentnessResponseSchema.parse({
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
        const observed = await inspectSessionContinuation({ credentials, operationContext,
          request: { v: 1, sourceSessionId: 'guest-session', selection },
          deps: { resolveSessionTransportContext: createSessionTransportResolverFixture(async () => ({
            ok: true, sessionId: 'guest-session', rawSession, accountEncryptionCurrentness, ctx: null, mode: 'plain',
          })),
            readAgentCatalogSnapshot: () => agentCatalog,
            resolveCurrentProviderSpawnDefinitiveRejection: input => resolveCurrentProviderSpawnDefinitiveRejection({ ...input, deps }) },
        });
        expect.soft(observed, providerConnectionId).toEqual(available
          ? { type: 'available', protocolVersion: 1, sameSessionTransition: false }
          : { type: 'unavailable', reason: 'target_unavailable' });
      }
      expect(providerReads.mock.calls.filter(([url]) => url.endsWith('/v1/account/entity-rows/provider-connections'))).toHaveLength(1);
      setActiveAccountSettingsSnapshot({ ...snapshot, settingsVersion: 2, providerConnectionsCatalog: { status: 'loading' } });
      await expect(resolveCurrentProviderSpawnDefinitiveRejection({ ...target,
        selection: { providerConnectionId: 'pc_missing', modelId: 'model' } })).resolves.toMatchObject({ ok: true });
    } finally {
      vi.restoreAllMocks();
      resetActiveAccountSettingsSnapshotForTests();
      await runtime.dispose();
    }
  });
  it.each([
    ['an empty native model selection', 'qwen', { modelId: '' }],
    ['a mode for an Agent with no mode surface', 'auggie', { acpSessionModeId: 'plan' }],
    ['a malformed config-option override shape', 'codex', { sessionConfigOptionOverrides: { v: 0 } }],
  ] as const)('rejects %s without reading the Account or acquiring a plugin lease', async (_label, agentId, selection) => {
    const getActiveAccountSettingsSnapshot = vi.fn(() => null);
    const tryAcquireAuthoritativePluginRuntimeRegistryLease = vi.fn(() => {
      throw new Error('a deterministic native rejection must not acquire a runtime lease');
    });

    await expect(resolveCurrentProviderSpawnDefinitiveRejection({
      agentTargetKey: `backend:${agentId}`,
      agentId,
      selection,
      deps: {
        getActiveAccountSettingsSnapshot: getActiveAccountSettingsSnapshot as never,
        tryAcquireAuthoritativePluginRuntimeRegistryLease:
          tryAcquireAuthoritativePluginRuntimeRegistryLease as never,
      },
    })).resolves.toEqual({ ok: false });

    expect(getActiveAccountSettingsSnapshot).not.toHaveBeenCalled();
    expect(tryAcquireAuthoritativePluginRuntimeRegistryLease).not.toHaveBeenCalled();
  });

  it.each([
    ['the native default model', 'qwen', { modelId: 'default' }],
    ['a dynamic native model that cannot be known locally', 'codex', { modelId: 'future-model' }],
  ] as const)('keeps %s eligible without requiring Provider catalog or settings work', async (_label, agentId, selection) => {
    const getActiveAccountSettingsSnapshot = vi.fn(() => null);
    const tryAcquireAuthoritativePluginRuntimeRegistryLease = vi.fn(() => null);
    const result = await resolveCurrentProviderSpawnDefinitiveRejection({
      agentTargetKey: `backend:${agentId}`,
      agentId,
      selection,
      deps: { getActiveAccountSettingsSnapshot, tryAcquireAuthoritativePluginRuntimeRegistryLease },
    });

    expect(result).toMatchObject({ ok: true, ref: { modelId: selection.modelId } });
    expect(getActiveAccountSettingsSnapshot).not.toHaveBeenCalled();
    expect(tryAcquireAuthoritativePluginRuntimeRegistryLease).not.toHaveBeenCalled();
  });
});
