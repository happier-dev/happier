import { expect, it } from 'vitest';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { AgentSessionProviderBindingV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { ProviderCatalogFingerprintV1Schema, ProviderObservationAuthorizationFingerprintV1Schema } from '@happier-dev/protocol/providers/fingerprints';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import { withTempDir } from '@/testkit/fs/tempDir';
import { prepareExecutionRunRuntimeProviderLaunch } from './providerPreparation';

// A Session's process holds the connections only after something in it asked for them.
it.each([
    ['with its name', { providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: { connections: [{ id: 'pc_router', displayName: 'My Router' }] } } }, 'The Provider "My Router"'],
    ['before the connections are loaded', {}, 'This Provider'],
] as const)('says that the loaded list lacks a refused model when the daemon prepared a Session\'s Run, %s', (_case, facts, provider) => withTempDir('happier-run-explain-', async happyHomeDir => {
    const connectionId = ProviderConnectionIdSchema.parse('pc_router');
    await createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine' }).update(state => ({ ...state, catalogs: [{
        key: { machineId: 'machine', connectionId, catalogFingerprint: ProviderCatalogFingerprintV1Schema.parse('catalog:v1:a'),
        observationAuthorizationFingerprint: ProviderObservationAuthorizationFingerprintV1Schema.parse('observation-authorization:v1:a') },
        state: { catalogObservationId: 'a', snapshot: { models: [{ id: 'real/model', name: 'Real' }], observedAt: 10, stale: false }, staleProbeModels: [] },
        lastAccessedAt: 11 }] }));
    // The daemon's answer as it crosses into the Session's process: facts only, no functions.
    const providerBinding = AgentSessionProviderBindingV1Schema.parse({ connectionId, model: { id: 'nope/nope-model', name: 'nope' },
        upstream: { protocol: 'openai-chat', normalizedUrl: null, credential: 'apiKey' }, materialization: { v: 1, kind: 'spawnEnv' } });
    const prepared = await prepareExecutionRunRuntimeProviderLaunch({ scope: 'session_owned', happyHomeDir, machineId: 'machine',
        selection: { agentTargetKey: 'backend:opencode', providerConnectionId: connectionId, modelId: 'nope/nope-model' },
        backendTarget: { kind: 'backend', backendId: 'opencode' }, agentId: 'opencode', runId: 'run',
        resolveAccountSettingsSnapshot: async () => ({ scopeKey: 'account', ...facts }) as unknown as ActiveAccountSettingsSnapshot,
        providerLaunch: { prepareLaunch: async () => ({ environment: {}, unsetEnvKeys: [], providerBinding, additionalRedactionValues: [],
            sanitizeDiagnosticText: value => value, revalidateBeforeCommit: async () => ({ ok: true }), cleanupOnExit: null }) },
    });
    expect(await prepared.explainFailure?.({ phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 400,
        providerErrorMessage: 'nope/nope-model is not a valid model ID' })).toMatchObject({ providerErrorMessage:
        expect.stringContaining(`nope/nope-model is not a valid model ID. ${provider} has no model "nope/nope-model" in its model list.`) });
}));
