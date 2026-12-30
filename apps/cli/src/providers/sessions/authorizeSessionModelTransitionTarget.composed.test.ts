import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionModelTransitionRpc } from '@/agent/runtime/session/loop/createSessionModelTransitionRpc';
import { projectAgentSessionProviderBindingV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { mergeProviderCatalogV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonProviderModelProjectionRequestV1Schema } from '@happier-dev/protocol/rpc/providers';

import {
  buildBackendTargetKeyV2,
  AccountSettingsSchema,
  DEFAULT_PROVIDER_SETTINGS_V1,
  ProviderConnectionIdSchema,
  ProviderSettingsV1Schema,
  splitProviderSettingsV1,
  type ProviderBoundModelRef,
  type ProviderModelDescriptorV1,
} from '@happier-dev/protocol';

import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { createRuntimeProviderSpawnAuthorizationAttempt } from '@/providers/spawn/authorize';
import { projectProviderRuntimeBindingBasis } from '@/providers/spawn/runtimeBindingBasis';
import { prepareProviderLaunch } from '@/providers/lifecycle/prepareLaunch';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { setProviderConnectionGrant } from '@/providers/connections/service/grants';
import { createProviderProbeHttpClient } from '@/providers/probe/client';
import * as persistence from '@/persistence';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';

import { authorizeSessionModelTransitionProviderTargetWithLease, createSessionModelTransitionAuthorizer, resolveSessionModelTransitionAuthorizationRoute } from './authorizeSessionModelTransitionTarget';
import {
  resolveProviderAuthorizationApplyPolicyForActiveBinding,
  sameProviderAuthorizationRuntimeBindingDimensions,
} from './providerAuthorizationApplyPolicy';
import {
  createSessionModelTransitionCoordinator, type AuthorizedSessionModelTransitionTarget,
} from './sessionModelTransitionCoordinator';

const contributionKey = 'happier.provider.cliproxyapi/cliproxyapi';
const connectionId =
  ProviderConnectionIdSchema.parse('pc_cliproxyapi_claude_transition');
const machineId = 'machine-g4-composed';
const dnsEvidenceByEndpointUrl = new Map([
  ['https://gateway.example/v1', ['1.1.1.1']],
  ['https://gateway.example/', ['1.1.1.1']],
]);
const haiku: ProviderModelDescriptorV1 = {
  id: 'claude-haiku-through-cliproxyapi',
  name: 'Claude Haiku through CLIProxyAPI',
  capabilities: {
    toolRoundTrips: 'supported',
    reasoningControls: 'supported',
  },
};
const sonnet: ProviderModelDescriptorV1 = {
  id: 'claude-sonnet-through-cliproxyapi',
  name: 'Claude Sonnet through CLIProxyAPI',
  capabilities: {
    toolRoundTrips: 'supported',
    reasoningControls: 'supported',
  },
};

const transport = vi.hoisted(() => ({ call: vi.fn<typeof callExactMachineRpc>() }));
vi.mock('@/session/transport/rpc/machineRpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(),
  callExactMachineRpc: transport.call,
}));

vi.mock('node:dns/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:dns/promises')>(),
  lookup: async () => [{ address: '1.1.1.1', family: 4 }],
}));

describe('real Claude registry Provider transition authorization composition', () => {
  const fixtures: Array<
    Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>
  > = [];

  afterEach(async () => {
    await Promise.all(fixtures.splice(0).map(async (fixture) => {
      await fixture.dispose();
    }));
    vi.restoreAllMocks();
    transport.call.mockReset();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('classifies current-source CLIProxyAPI Haiku to Sonnet as live through the exact real Claude binding', async () => {
    const fixture = await createAdmittedPluginRuntimeFixture({
      runtimeOptions: {
        pluginIds: [
          'happier.agent.claude',
          'happier.provider.cliproxyapi',
        ],
      },
    });
    fixtures.push(fixture);
    const { registry, lease } = fixture;
    const claude = registry.contributes.agentDefinitionsById.get('claude');
    expect(claude?.identity).toEqual({
      pluginId: 'happier.agent.claude',
      localId: 'claude',
    });
    const providerRegistry = {
      providersByContributionKey:
        registry.contributes.providersByContributionKey ?? new Map(),
    };
    expect(providerRegistry.providersByContributionKey.get(contributionKey))
      .toMatchObject({
        provenance: 'first_party',
        identity: {
          pluginId: 'happier.provider.cliproxyapi',
          localId: 'cliproxyapi',
        },
      });

    const initialSettings = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1,
        id: connectionId,
        source: { kind: 'contribution', contributionKey },
        role: 'default',
        displayName: 'External CLIProxyAPI',
        displayNameMode: 'custom',
        endpointOverrides: [
          {
            endpointTemplateId: 'cliproxyapi-openai-responses',
            baseUrl: 'https://gateway.example/v1',
          },
          {
            endpointTemplateId: 'cliproxyapi-openai-chat',
            baseUrl: 'https://gateway.example/v1',
          },
          {
            endpointTemplateId: 'cliproxyapi-anthropic',
            baseUrl: 'https://gateway.example',
          },
        ],
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      }],
    });
    const connection = resolveProviderConnectionForMachine({
      connectionId,
      machineId,
      providerSettings: initialSettings,
      registry: providerRegistry,
      dnsEvidenceByEndpointUrl,
    });
    if (connection.status !== 'resolved') {
      throw new Error(`Expected resolved CLIProxyAPI connection, received ${connection.status}`);
    }
    const settings = ProviderSettingsV1Schema.parse({
      ...initialSettings,
      accountGrants: [{
        v: 1,
        connectionId,
        connectionSecurityFingerprint:
          connection.record.connectionSecurityFingerprint,
        confirmedAt: 2,
      }],
    });
    const agentTargetKey = buildBackendTargetKeyV2({
      kind: 'backend',
      backendId: 'claude',
      sourceKind: 'built_in',
    });
    const createAuthorizationAttempt = async (
      selection: Readonly<{
        v: 1;
        updatedAt: number;
        ref: ProviderBoundModelRef;
      }>,
      model: ProviderModelDescriptorV1,
      targetKey: string,
    ) => {
      return await createRuntimeProviderSpawnAuthorizationAttempt({
        selection,
        runtimeModelDescriptor: model,
        machineId,
        agentTargetKey: targetKey,
        agentId: 'claude',
        lease,
        getAccountSettingsSnapshot: () => {
          const { catalog, defaults } = splitProviderSettingsV1(settings);
          return {
            source: 'network',
            settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: defaults }),
            providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            scopeKey: 'account-g4-composed',
          };
        },
        resolveAddresses: async () => ['1.1.1.1'],
        materializationBaseDir: '/unused',
        sessionId: `session-${model.id}`,
      });
    };
    const authorize = async (
      targetKey: string,
      model: ProviderModelDescriptorV1,
    ) => {
      const selection: ProviderBoundModelRef = {
        agentTargetKey: targetKey,
        providerConnectionId: connectionId,
        modelId: model.id,
      };
      const result = await createAuthorizationAttempt(
        { v: 1, updatedAt: 2, ref: selection },
        model,
        targetKey,
      );
      if (!result.ok) {
        throw new Error(result.error.code);
      }
      try {
        return {
          selection,
          authorization: result.attempt.authorization,
        };
      } finally {
        result.attempt.cleanupOnFailure();
      }
    };

    const authorizedSelections: ProviderBoundModelRef[] = [];
    const preparedActiveHaiku = await prepareProviderLaunch({
      selection: {
        v: 1,
        updatedAt: 2,
        ref: {
          agentTargetKey: 'agent:claude',
          providerConnectionId: connectionId,
          modelId: haiku.id,
        },
      },
      backendTarget: {
        kind: 'backend',
        backendId: 'claude',
        sourceKind: 'built_in',
      },
      machineId,
      agentId: 'claude',
      previousBinding: null,
      connectedServices: null,
      featureEnabled: true,
      resolvePrerequisites: async () => ({ ok: true }),
      createAuthorizationAttempt: async (context) => {
        authorizedSelections.push(context.selection.ref);
        return await createAuthorizationAttempt(
          context.selection,
          haiku,
          context.agentTargetKey,
        );
      },
    });
    if (!preparedActiveHaiku.ok || preparedActiveHaiku.kind !== 'provider') {
      throw new Error(
        preparedActiveHaiku.ok
          ? `Expected Provider launch, received ${preparedActiveHaiku.kind}`
          : preparedActiveHaiku.error.code,
      );
    }
    const authorizedPredecessorSelection = authorizedSelections[0];
    if (!authorizedPredecessorSelection) {
      preparedActiveHaiku.attempt.cleanupOnFailure();
      throw new Error('Expected the predecessor selection to reach authorization');
    }
    try {
      const activeHaiku = {
        selection: authorizedPredecessorSelection,
        authorization: preparedActiveHaiku.attempt.authorization,
      };
    expect(registry.activatedPluginIds.has('happier.agent.claude')).toBe(true);
    expect(registry.pluginDiagnosticsByPluginId['happier.agent.claude'] ?? [])
      .toEqual([]);
    const nextSonnet = await authorize(agentTargetKey, sonnet);
    const activeTarget: AuthorizedSessionModelTransitionTarget = {
      selection: activeHaiku.selection,
      policy: 'live',
      providerBinding: projectAgentSessionProviderBindingV1({
        metadata: activeHaiku.authorization.sessionBindingMetadata, materialization: { v: 1, kind: 'spawnEnv' },
      }),
      sessionBindingMetadata:
        activeHaiku.authorization.sessionBindingMetadata,
      runtimeBindingBasis:
        projectProviderRuntimeBindingBasis(activeHaiku.authorization),
      revalidateBeforeEffect: async () => true,
    };

    expect({
      activeAgentTargetKey: activeHaiku.selection.agentTargetKey,
      activeRuntimeBindingBasisAgentTargetKey:
        activeHaiku.authorization.sessionBindingMetadata
          .runtimeBindingBasis?.agentTargetKey,
      nextAgentTargetKey:
        nextSonnet.authorization.binding.agentTargetKey,
      activeConnectionId:
        activeHaiku.authorization.binding.selection.connectionId,
      nextConnectionId:
        nextSonnet.authorization.binding.selection.connectionId,
      nextApplyPolicy: nextSonnet.authorization.support.applyPolicy,
      authorizationRoute: resolveSessionModelTransitionAuthorizationRoute(
        activeTarget,
        nextSonnet.selection,
      ).kind,
      runtimeBindingBasisEqual:
        sameProviderAuthorizationRuntimeBindingDimensions(
          activeHaiku.authorization,
          nextSonnet.authorization,
        ),
      resultingPolicy: resolveProviderAuthorizationApplyPolicyForActiveBinding({
        activeSelection: activeHaiku.selection,
        activeSessionBindingMetadata:
          activeHaiku.authorization.sessionBindingMetadata,
        next: nextSonnet.authorization,
      }),
    }).toMatchObject({
      activeAgentTargetKey: agentTargetKey,
      activeRuntimeBindingBasisAgentTargetKey: agentTargetKey,
      nextAgentTargetKey: agentTargetKey,
      activeConnectionId: connectionId,
      nextConnectionId: connectionId,
      nextApplyPolicy: 'live',
      authorizationRoute: 'authorize_same_binding',
      runtimeBindingBasisEqual: true,
      resultingPolicy: 'live',
    });
    // Exercise the actual transition entry with an Account-owned model row;
    // unlike the lower authorization fixture, this entry owns its subscription
    // and releases that authorization before returning the admitted target.
    const catalogSettings = ProviderSettingsV1Schema.parse({ ...settings,
      manualModelsByConnectionId: { ...settings.manualModelsByConnectionId,
        [connectionId]: [{ id: sonnet.id, name: sonnet.name, addedAt: 1 }] },
    });
    const publishedModel = mergeProviderCatalogV1({ staticModels: [],
      manualModels: catalogSettings.manualModelsByConnectionId[connectionId]!,
      probeState: { snapshot: null, staleProbeModels: [] } }).rows[0]!.descriptor;
    const { catalog, defaults } = splitProviderSettingsV1(catalogSettings);
    const accountId = 'g4-requester';
    const credentials = {
      token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`,
      encryption: null,
    };
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    setActiveAccountSettingsSnapshot({ source: 'network',
      settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: defaults }),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
    });
    const models = createRuntimeProviderModelManagementServices({
      machineId, happyHomeDir: fixture.happyHomeDir, registry: providerRegistry,
      getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
      featureGate: { isEnabled: () => true },
      acquireRuntimeLease: async () => {
        const sourceLease = fixture.controller.tryAcquireRuntimeRegistry();
        if (!sourceLease) throw new Error('Expected the published source registry');
        return sourceLease;
      },
      modelSettingsMutation: async () => { throw new Error('Transition must not mutate Model Settings'); },
    });
    let custodianAccountId = accountId;
    let commandProjectionCount: number | undefined;
    // Replace the authenticated transport. The selected Machine still uses its real source catalog owner.
    transport.call.mockImplementation(async (call) => {
      expect(call).toMatchObject({ machineId, method: RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, credentials });
      if (!call.signal) throw new Error('Expected the transition admission lifetime');
      if (commandProjectionCount !== undefined && ++commandProjectionCount > 1) {
        throw new Error('The saved model projection was already admitted');
      }
      return models.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(call.request), call.signal, {
        signal: call.signal,
        machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId,
          installationId: 'g4-installation', role: accountId === custodianAccountId ? 'manage' : 'use',
          encryptionMode: 'plain' },
      });
    });
    const entrySelection = { agentTargetKey, providerConnectionId: connectionId, modelId: sonnet.id };
    const authorizeEntry = () => authorizeSessionModelTransitionProviderTargetWithLease({
      sessionId: 'session-active-haiku', machineId, agentId: 'claude', agentTargetKey, lease,
      input: { selection: entrySelection, activeSelection: activeHaiku.selection,
        activeSessionBindingMetadata: activeHaiku.authorization.sessionBindingMetadata },
    });
    const entryTarget = await authorizeEntry();
    expect(entryTarget).toMatchObject({ selection: entrySelection, policy: 'live',
      model: { id: sonnet.id }, sessionBindingMetadata: { connectionId },
      runtimeBindingBasis: { connectionId, agentTargetKey } });
    const lifetime = new AbortController();
    const transitionAuthorizer = createSessionModelTransitionAuthorizer({
      signal: lifetime.signal, sessionId: 'session-active-haiku', machineId, agentId: 'claude',
      agentTargetKey, nativeModelApplyPolicy: 'live', readActiveTarget: () => activeTarget,
      authorizeProviderTarget: (input, signal) => authorizeSessionModelTransitionProviderTargetWithLease({
        sessionId: 'session-active-haiku', machineId, agentId: 'claude', agentTargetKey, lease, input, signal,
      }),
    });
    const applyRuntime = vi.fn(async () => ({ status: 'applied' as const }));
    const publishActive = vi.fn(async (_target: AuthorizedSessionModelTransitionTarget) => {});
    const coordinator = createSessionModelTransitionCoordinator({
      runId: 'claude-run', agentTargetKey, initialActiveTarget: activeTarget, initialActiveTargetConfirmed: true,
      readModelSelectionIntent: () => null, isCurrentRun: () => true, checkCurrentPublisherAuthority: async () => true,
      authorize: transitionAuthorizer, applyRuntime, publishActive, publishIntent: async () => ({ accepted: true, updatedAt: 1 }),
      revokeActiveSelectionProof: async () => {}, fencePromptAdmission: async () => {}, clearPromptAdmission: async () => {},
      transferPromptAdmission: async () => { throw new Error('The immediate command has no prompt'); },
    });
    const rpc = createSessionModelTransitionRpc({
      signal: lifetime.signal, readAuthorityPreparation: async () => ({ status: 'claimed' }),
    });
    rpc.settle(coordinator);
    commandProjectionCount = 0;
    try {
      const result = await rpc.handler({ v: 1, selection: entrySelection, applyTiming: 'immediate' });
      expect.soft(commandProjectionCount).toBe(1);
      expect(result).toMatchObject({ ok: true, status: 'applied', activeSelection: entrySelection });
      expect(applyRuntime).toHaveBeenCalledOnce();
      expect(publishActive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ selection: entrySelection }));
    } finally {
      commandProjectionCount = undefined;
      await coordinator.dispose();
    }
    custodianAccountId = 'another-account';
    await expect(authorizeEntry()).rejects.toMatchObject({ code: 'provider_authorization_changed' });
    } finally {
      preparedActiveHaiku.attempt.cleanupOnFailure();
    }
  });
});

it.each([
  { provider: 'a Provider without a key', refusesSignIn: false },
  { provider: 'a Provider that now refuses the sign-in', refusesSignIn: true },
])('keeps the running model of $provider authorized on its own Machine', async ({ refusesSignIn }) => {
  const fixture = await createManagedRunLaunchFixture({
    externalProvider: true, credentiallessProvider: true, probeCatalog: true,
  });
  const { machineId, agentId, agentTargetKey, record, lease } = fixture;
  try {
    const { catalog, defaults } = splitProviderSettingsV1(setProviderConnectionGrant({
      settings: fixture.providerSettings, connectionId: record.connectionId, machineId, scope: 'account', enabled: true,
      connectionSecurityFingerprint: record.connectionSecurityFingerprint,
      endpointSetFingerprint: record.endpointSetFingerprint, now: 1,
    }));
    const credentials = {
      token: `fixture.${Buffer.from(JSON.stringify({ sub: 'own-machine' })).toString('base64url')}.fixture`,
      encryption: null,
    };
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    setActiveAccountSettingsSnapshot({ source: 'network',
      settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: defaults }),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
    });
    const resolveAddresses = async () => ['1.1.1.1'];
    let signInRefused = false;
    const models = createRuntimeProviderModelManagementServices({
      machineId, happyHomeDir: fixture.happyHomeDir, registry: fixture.contributes,
      getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
      featureGate: { isEnabled: () => true },
      acquireRuntimeLease: async () => ({ ...lease, release: async () => undefined }),
      modelSettingsMutation: async () => { throw new Error('Transition must not mutate Model Settings'); },
      resolveAddresses,
      client: createProviderProbeHttpClient({ resolveAddresses, transport: async () => ({
        status: signInRefused ? 401 : 200, headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(signInRefused ? { error: { message: 'invalid key' } } : { object: 'list',
          data: [{ id: 'local-model', object: 'model', created: 1, owned_by: 'fixture' }] })),
      }) }),
    });
    expect(await models.probe({ machineId, connectionId: record.connectionId })).toMatchObject({ status: 'success' });
    // The Machine RPC reaches this same Machine's real projector.
    transport.call.mockImplementation(async call => models.projectModels(
      DaemonProviderModelProjectionRequestV1Schema.parse(call.request), call.signal));
    const ref = { agentTargetKey, providerConnectionId: record.connectionId, modelId: 'local-model' };
    const launched = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: { v: 1, updatedAt: 1, ref }, machineId, agentTargetKey, agentId, lease,
      getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
      runtimeModelDescriptor: { id: ref.modelId, name: ref.modelId },
      materializationBaseDir: fixture.happyHomeDir,
    });
    if (!launched.ok) throw new Error(launched.error.code);
    const { sessionBindingMetadata } = launched.attempt.authorization;
    launched.attempt.cleanupOnFailure();
    if (refusesSignIn) {
      signInRefused = true;
      expect(await models.probe({ machineId, connectionId: record.connectionId })).toMatchObject({ status: 'error' });
    }
    await expect(authorizeSessionModelTransitionProviderTargetWithLease({
      sessionId: 'session-own-machine', machineId, agentId, agentTargetKey, lease,
      input: { selection: ref, activeSelection: ref, activeSessionBindingMetadata: sessionBindingMetadata },
    })).resolves.toMatchObject({ selection: ref,
      sessionBindingMetadata: { bindingSecurityFingerprint: sessionBindingMetadata.bindingSecurityFingerprint } });
  } finally { await fixture.cleanup(); }
});
