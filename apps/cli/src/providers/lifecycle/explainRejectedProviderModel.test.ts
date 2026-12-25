import { ProviderCatalogFingerprintV1Schema, ProviderObservationAuthorizationFingerprintV1Schema } from '@happier-dev/protocol/providers/fingerprints';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { createProviderRuntimeStateStore } from '../runtimeState';
import { explainRejectedProviderModel } from './explainRejectedProviderModel';

const machineId = 'machine-a';
const connectionId = ProviderConnectionIdSchema.parse('pc_router');
const bindingFor = (id: string) => SessionProviderBindingMetadataV1Schema.parse({ v: 1, connectionId, contributionKey: null, connectionRevision: 1,
  model: { id, name: id }, protocol: 'openai-chat', materialization: 'spawnEnv', compatibilityFingerprint: 'compatibility', bindingSecurityFingerprint: 'binding',
  displaySnapshot: { providerName: 'Router', connectionName: 'My Router', connectionRole: 'named', connectionDisplayNameMode: 'custom' } });
const rejected = { phase: 'turn' as const, failureReason: 'unclassified_provider_error' as const, httpStatus: 400, providerErrorMessage: 'nope/nope-model is not a valid model ID' };

const withLoadedList = (models: readonly { id: string; name: string; aliases?: string[] }[] | null, run: (happyHomeDir: string) => Promise<void>) =>
  withTempDir('happier-model-list-', async happyHomeDir => {
    if (models) await createProviderRuntimeStateStore({ happyHomeDir, machineId }).update(state => ({ ...state, catalogs: [{
      key: { machineId, connectionId, catalogFingerprint: ProviderCatalogFingerprintV1Schema.parse('catalog:v1:a'),
        observationAuthorizationFingerprint: ProviderObservationAuthorizationFingerprintV1Schema.parse('observation-authorization:v1:a') },
      state: { catalogObservationId: 'observation-a', snapshot: { models: [...models], observedAt: 10, stale: false }, staleProbeModels: [] }, lastAccessedAt: 11,
    }] }));
    await run(happyHomeDir);
  });

it('says after the Provider\'s own reason that its loaded list lacks the chosen model, and where its models are', () =>
  withLoadedList([{ id: 'real/model', name: 'Real', aliases: ['real/alias'] }], async happyHomeDir => {
    const explain = (cause: Parameters<typeof explainRejectedProviderModel>[0], modelId = 'nope/nope-model') =>
      explainRejectedProviderModel(cause, { happyHomeDir, machineId, binding: bindingFor(modelId) });
    expect((await explain(rejected))?.providerErrorMessage).toMatch(
      /^nope\/nope-model is not a valid model ID\. The Provider "My Router" has no model "nope\/nope-model" in its model list\..*pc_router/u);
    // Other failures say nothing about the model, and a listed model isn't missing.
    expect(await explain({ ...rejected, httpStatus: 429 })).toEqual({ ...rejected, httpStatus: 429 });
    expect(await explain(rejected, 'real/model')).toEqual(rejected);
    expect(await explain(rejected, 'real/alias')).toEqual(rejected);
  }));

it.each([['was never loaded', null], ['is empty', []]] as const)('claims nothing about the model when the list %s', (_case, models) =>
  withLoadedList(models, async happyHomeDir => {
    expect(await explainRejectedProviderModel(rejected, { happyHomeDir, machineId, binding: bindingFor('nope/nope-model') })).toEqual(rejected);
  }));
