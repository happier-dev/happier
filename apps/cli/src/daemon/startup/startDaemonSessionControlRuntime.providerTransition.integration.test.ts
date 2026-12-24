import { access, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS_V1, FeaturesResponseSchema, ProviderConnectionIdSchema, ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { resolveProviderModelCompatibility } from '@/providers/catalog/compatibility';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import { authorizeCurrentAgentRuntimeDaemonModelTransition, dispatchCurrentRunnerDaemonPluginService } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { RunnerDaemonProviderTransitionPreparationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { adoptTrackedSessionRunnerIdentity } from '@/daemon/sessions/sessionReportCorrelation';
import { createAttachedManagedRunFixture, createAttachedManagedRunControlTransport } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';

const connectionId = ProviderConnectionIdSchema.parse('requester-provider');
const missingSecretConnectionId = ProviderConnectionIdSchema.parse('missing-key-provider');
const modelId = 'selected-model';
const replacementModelId = 'replacement-model';
const providerKey = 'synthetic-requester-provider-key';

/** An isolated requester Account (not the Machine's custodian) with its own Provider connection and key. */
async function createRequesterProviderFixture(options: Readonly<{ materializeInNativeHome?: true }> = {}) {
  const endpointUrl = 'https://1.1.1.1/v1';
  const requesterAccountId = 'session-requester';
  const resourceId = 'requester-provider-key';
  const ref = formatSharedSavedSecretRefV1(resourceId);
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId, ...options,
    materializationFiles: [{ relativePath: 'selected.json', utf8: '{}' }],
    requesterSavedSecrets: SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
      entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Requester key', kind: 'apiKey',
        ownerAccountId: requesterAccountId, revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: 'Requester key', kind: 'apiKey', value: providerKey } }),
    }] }),
    browserStartup: {
      getApiMachineForSessions: () => null,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: { providers: { enabled: true } } }) }),
    },
    providerConnectionsCatalog: ({ agentId, agentTargetKey, machineId, contributes, lease }) => {
      const connectionIds = [connectionId, missingSecretConnectionId];
      const base = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: connectionIds.map(id => ({ v: 1, id, role: 'named', revision: 1, createdAt: 1, updatedAt: 1,
          displayName: 'Requester Provider', displayNameMode: 'custom', source: { kind: 'custom', template: {
            v: 1, name: 'Requester Provider', endpointTemplates: [{ id: 'api', protocol: 'openai-responses', baseUrl: endpointUrl,
              capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
            credential: { kind: 'apiKey', transports: [{ id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
              destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } }] },
            catalog: { source: 'manual', manualModelPolicy: 'allowed' },
          } } })),
        manualModelsByConnectionId: Object.fromEntries(connectionIds.map(id => [id, [modelId, replacementModelId].map(model => ({ id: model, addedAt: 1 }))])),
        secretBindingsByConnectionId: {
          [connectionId]: { account: { apiKey: ref }, byMachineId: {} },
          [missingSecretConnectionId]: { account: { apiKey: formatSharedSavedSecretRefV1('absent-provider-key') }, byMachineId: {} },
        },
      });
      const adapter = readLeasedAgentProviderBindingAdapter({ agentId, lease });
      if (!adapter) throw new Error('Expected leased Agent');
      const records = connectionIds.map(connectionId => {
        const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: base,
          registry: contributes, dnsEvidenceByEndpointUrl: new Map([[endpointUrl, ['1.1.1.1']]]) });
        if (resolved.status !== 'resolved') throw new Error('Expected requester Provider');
        return { connectionId, record: resolved.record };
      });
      const settings = ProviderSettingsV1Schema.parse({ ...base,
        accountGrants: records.map(({ connectionId, record }) => ({ v: 1, connectionId,
          connectionSecurityFingerprint: record.connectionSecurityFingerprint, confirmedAt: 1 })),
        // The computer belongs to someone else, so the requester turned their Provider on for it too.
        machineGrants: records.map(({ connectionId, record }) => ({ v: 1, machineId, connectionId,
          endpointSetFingerprint: record.endpointSetFingerprint,
          connectionSecurityFingerprint: record.connectionSecurityFingerprint, confirmedAt: 1 })),
        experimentalBindingConfirmations: records.flatMap(({ connectionId, record }) => [modelId, replacementModelId].flatMap((id, index) => {
          const compatibility = resolveProviderModelCompatibility({ record, providerSettings: base,
            agentTargetKey, model: { id, name: id }, support: adapter.support, adapterVersion: adapter.adapter.adapterVersion });
          if (compatibility.result.status !== 'experimental') return [];
          const connectionWide = compatibility.result.confirmationScope.kind === 'connection';
          return connectionWide && index > 0 ? [] : [{ v: 1, connectionId, agentTargetKey, modelId: connectionWide ? null : id,
            compatibilityFingerprint: compatibility.compatibilityFingerprint, confirmedAt: 1 }];
        })),
      });
      return { status: 'ready', revision: 2, catalog: splitProviderSettingsV1(settings).catalog };
    },
  });
  adoptTrackedSessionRunnerIdentity(fixture.tracked, fixture.context.runner);
  const transport = await createAttachedManagedRunControlTransport(fixture);
  const send = (operation: Parameters<typeof dispatchCurrentRunnerDaemonPluginService>[0]['operation']) =>
    dispatchCurrentRunnerDaemonPluginService({ authority: transport.authority, operation });
  return { fixture, transport, send };
}

it('prepares an external Provider for an admitted native Session using its requester Account and retires it on close', { timeout: 60_000 }, async () => {
  const { fixture, transport, send } = await createRequesterProviderFixture();
  const prepare = { kind: 'plugin_services.prepare_v1' as const, requestId: 'prepare', invocationId: 'successor' };
  const selection = { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId };
  const launch = fixture.tracked.spawnOptions;
  const authorize = (requestId: string, requested: typeof selection) =>
    authorizeCurrentAgentRuntimeDaemonModelTransition({ authority: transport.authority, requestId, selection: requested });
  try {
    await expect(send({ ...prepare, invocationId: 'native-control' })).resolves.toHaveProperty('availability');
    await send({ kind: 'plugin_services.close_v1', requestId: 'close-control', invocationId: 'native-control' });

    await expect(send({ ...prepare, requestId: 'missing-key', invocationId: 'missing-key',
      providerTransition: { ...selection, providerConnectionId: missingSecretConnectionId },
    })).rejects.toMatchObject({ code: 'provider_secret_missing', details: { providerError: {
      code: 'provider_secret_missing', connectionId: missingSecretConnectionId, machineId: fixture.fixture.machineId,
      savedSecretReason: 'reference_forbidden', action: 'add_secret',
    } } });

    const transition = send({ ...prepare, providerTransition: selection });
    await expect(transition).resolves.toMatchObject({ providerTransition: { handoff: {
      sessionBindingMetadata: { connectionId, model: { id: modelId } },
      materialization: { kind: 'configFile', relativePaths: ['selected.json'] },
    }, environmentOverlay: expect.arrayContaining([{ name: 'RUN_PROVIDER_TOKEN', value: providerKey, source: 'provider' }]),
      additionalRedactionValues: expect.arrayContaining([providerKey]) } });
    const response = await transition;
    if (!response || typeof response !== 'object') throw new TypeError('Expected Provider transition response');
    const { handoff: { materialization, sessionBindingMetadata } } = RunnerDaemonProviderTransitionPreparationV1Schema.parse(
      Reflect.get(response, 'providerTransition'),
    );
    if (materialization.kind !== 'configFile') throw new TypeError('Expected Provider configuration file');
    const configPath = join(materialization.rootPath, 'selected.json');
    await expect(access(configPath)).resolves.toBeUndefined();
    if (!sessionBindingMetadata) throw new TypeError('Expected prepared Provider binding');
    // The runner now runs on this binding: the daemon checks its later model requests against it.
    await expect(authorize('running-model', selection)).resolves.toMatchObject({ selection, sessionBindingMetadata: {
      connectionId, model: { id: modelId }, bindingSecurityFingerprint: sessionBindingMetadata.bindingSecurityFingerprint } });
    const replacement = { ...selection, modelId: replacementModelId };
    await expect(authorize('other-model', replacement)).resolves.toMatchObject({ selection: replacement });

    // The next replacement is prepared before the one it replaces is closed.
    await expect(send({ ...prepare, requestId: 'change-model', invocationId: 'change-model', providerTransition: replacement }))
      .resolves.toMatchObject({ providerTransition: { handoff: { sessionBindingMetadata: { connectionId, model: { id: replacementModelId } } } } });
    await send({ kind: 'plugin_services.close_v1', requestId: 'close-successor', invocationId: 'successor' });
    await expect(access(configPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(authorize('replaced-model', replacement)).resolves.toMatchObject({ selection: replacement });

    // Closed without a successor: the Session is back on the launch it was started with.
    await send({ kind: 'plugin_services.close_v1', requestId: 'close-model', invocationId: 'change-model' });
    await expect(authorize('closed-model', replacement)).rejects.toMatchObject({ kind: 'authority_unavailable_before_effect' });
    expect(fixture.tracked.spawnOptions?.modelSelection).toEqual(launch?.modelSelection);
    expect(fixture.tracked.spawnOptions?.providerBindingMetadataV1).toEqual(launch?.providerBindingMetadataV1);

    await expect(send({ ...prepare, requestId: 'foreign-connection', invocationId: 'foreign-connection',
      providerTransition: { ...selection, providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'example' },
    })).rejects.toMatchObject({ code: 'provider_connection_not_found' });
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it('prepares an external Provider for a Session that runs on a Connected Account', { timeout: 60_000 }, async () => {
  const { fixture, transport, send } = await createRequesterProviderFixture();
  // A Connected Account launch hands its gateway to the Agent without a Provider connection's binding record.
  const context = fixture.tracked.runnerAgentInvocationContext;
  if (!context) throw new TypeError('Expected runner invocation context');
  fixture.tracked.runnerAgentInvocationContext = { ...context, providerBindingActive: true };
  const selection = { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId };
  try {
    await expect(send({ kind: 'plugin_services.prepare_v1', requestId: 'leave-account', invocationId: 'leave-account',
      providerTransition: selection,
    })).resolves.toMatchObject({ providerTransition: { handoff: { sessionBindingMetadata: { connectionId, model: { id: modelId } } } } });
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it('refuses native-home Provider staging for an isolated requester without an admitted native source', { timeout: 60_000 }, async () => {
  const { fixture, transport, send } = await createRequesterProviderFixture({ materializeInNativeHome: true });
  const requester = fixture.requester;
  if (!requester) throw new TypeError('Expected issued requester');
  // The Connected Account owner selected this Session's native home at Start;
  // its materialization identity alone does not name that directory.
  requester.connectedServiceRuntimeRegistry.registerTarget({ pid: process.pid, agentId: fixture.fixture.agentId,
    sessionId: fixture.tracked.happySessionId ?? null, requesterWorkAttributionV1: requester.bootstrap.attribution,
    connectedServiceMaterializationIdentityV1: { v: 1, id: 'requester-native-home', createdAt: 1 } });
  const stagingRoot = join(requester.activeServerDir, 'providers', 'materialized');
  const staged = async () => await readdir(stagingRoot).catch(() => []);
  try {
    const before = await staged();
    await expect(send({ kind: 'plugin_services.prepare_v1', requestId: 'native-home', invocationId: 'native-home',
      providerTransition: { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId },
    })).rejects.toMatchObject({ code: 'provider_switch_unsupported' });
    expect(await staged()).toEqual(before);
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});
