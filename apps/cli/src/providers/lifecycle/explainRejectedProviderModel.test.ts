import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { createProviderObservationAuthorizationFingerprintV1 } from '@happier-dev/protocol/providers/securityFingerprintsV1';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { expect, it } from 'vitest';

import { createRuntimeFailureTranscriptProjector } from '@/agent/runtime/session/transcripts/runtimeFailureTranscript';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createProviderCatalogService } from '../probe/catalog';
import { createProviderProbeHttpClient } from '../probe/client';
import { createProviderRuntimeStateStore } from '../runtimeState';
import { explainRejectedProviderModel } from './explainRejectedProviderModel';

const machineId = 'machine-a';
const connectionId = ProviderConnectionIdSchema.parse('pc_router');
const originalUrl = 'https://models.example/v1';
const bindingFor = (id: string, normalizedUrl = originalUrl) => ({
  ...SessionProviderBindingMetadataV1Schema.parse({ v: 1, connectionId, contributionKey: null, connectionRevision: 1,
  model: { id, name: id }, protocol: 'openai-chat', materialization: 'spawnEnv', compatibilityFingerprint: 'compatibility', bindingSecurityFingerprint: 'binding',
  displaySnapshot: { providerName: 'Router', connectionName: 'My Router', connectionRole: 'named', connectionDisplayNameMode: 'custom' } }),
  upstream: { normalizedUrl },
});
const rejected = { phase: 'turn' as const, failureReason: 'unclassified_provider_error' as const, httpStatus: 400, providerErrorMessage: 'nope/nope-model is not a valid model ID' };

const withLoadedList = (models: readonly { id: string; name: string }[] | null, run: (happyHomeDir: string) => Promise<void>) =>
  withTempDir('happier-model-list-', async happyHomeDir => {
    if (models) {
      const service = createProviderCatalogService({
        client: createProviderProbeHttpClient({
          resolveAddresses: async () => ['93.184.216.34'],
          transport: async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ data: models })) }),
        }),
        authorization: {
          authorize: async () => ({ ok: true, ticket: {}, credentialRef: null,
            observationAuthorizationFingerprint: createProviderObservationAuthorizationFingerprintV1({
              selectedSecretBindingId: null, selectedSecretRecordFingerprint: null, credential: null,
            }) }),
          revalidate: async () => ({ ok: true }),
          authorizeDestination: async () => ({ ok: true }),
          resolveCredential: async () => { throw new Error('Unexpected credential request'); },
        },
        runtimeStore: createProviderRuntimeStateStore({ happyHomeDir, machineId }),
        createObservationId: () => 'observation-a',
      });
      expect(await service.refresh({ connectionId, machineId,
        endpoints: [{ endpointTemplateId: 'chat', protocol: 'openai-chat', normalizedUrl: originalUrl, publicHeaders: {} }],
        probes: [{ endpointTemplateId: 'chat', path: '/models', parser: 'openai-models' }],
      })).toMatchObject({ status: 'success' });
    }
    await run(happyHomeDir);
  });

it('says after the Provider\'s own reason that its loaded list lacks the chosen model, and where its models are', () =>
  withLoadedList([{ id: 'real/model', name: 'Real' }], async happyHomeDir => {
    const explain = (cause: Parameters<typeof explainRejectedProviderModel>[0], modelId = 'nope/nope-model') =>
      explainRejectedProviderModel(cause, { happyHomeDir, machineId, binding: bindingFor(modelId) });
    expect((await explain(rejected))?.providerErrorMessage).toMatch(
      /^nope\/nope-model is not a valid model ID\. The Provider "My Router" has no model "nope\/nope-model" in its model list\..*pc_router/u);
    // Other failures say nothing about the model, and a listed model isn't missing.
    expect(await explain({ ...rejected, httpStatus: 429 })).toEqual({ ...rejected, httpStatus: 429 });
    expect(await explain(rejected, 'real/model')).toEqual(rejected);
    // Contributed catalog formats can also report aliases.
    await createProviderRuntimeStateStore({ happyHomeDir, machineId }).update(state => ({
      ...state,
      catalogs: state.catalogs.map(row => {
        if (!row.state.snapshot) return row;
        return { ...row, state: { ...row.state, snapshot: { ...row.state.snapshot,
          models: [{ id: 'real/model', name: 'Real', aliases: ['real/alias'] }],
        } } };
      }),
    }));
    expect(await explain(rejected, 'real/alias')).toEqual(rejected);
  }));

it.each([['was never loaded', null], ['is empty', []]] as const)('claims nothing about the model when the list %s', (_case, models) =>
  withLoadedList(models, async happyHomeDir => {
    expect(await explainRejectedProviderModel(rejected, { happyHomeDir, machineId, binding: bindingFor('nope/nope-model') })).toEqual(rejected);
  }));

it.each([400, 404])('preserves the Provider refusal (%i) after the connection address changes', httpStatus =>
  withLoadedList([{ id: 'real/model', name: 'Real' }], async happyHomeDir => {
    const cause = { ...rejected, httpStatus };
    const binding = bindingFor('nope/nope-model', 'https://models.example/other/v1');
    expect(await explainRejectedProviderModel(cause, { happyHomeDir, machineId, binding })).toEqual(cause);
  }));

it('publishes the model refusal in the failed turn while preserving the original transcript words', () =>
  withLoadedList([{ id: 'real/model', name: 'Real' }], async happyHomeDir => {
    const sessionId = 'session-model';
    const rows: Array<{ body: unknown; meta: unknown }> = [];
    const project = createRuntimeFailureTranscriptProjector({
      provider: 'opencode', providerName: 'OpenCode',
      explainCause: cause => explainRejectedProviderModel(cause, { happyHomeDir, machineId, binding: bindingFor('nope/nope-model') }),
      session: {
        sessionId,
        enqueueAgentMessageCommitted: async (_provider, body, options) => {
          rows.push({ body, meta: options.meta });
          return { persisted: true, delivered: true, committedSequence: rows.length };
        },
      },
    });
    await project({ kind: 'turn-failed', sessionId, turnId: 'refused', sequence: 1, emittedAtMs: 1,
      diagnostic: { code: 'opencode_provider_session_error', severity: 'error', details: { failureCause: rejected } } });

    expect(rows[0]).toMatchObject({
      body: { type: 'message', message: expect.stringMatching(/^OpenCode turn failed: nope\/nope-model is not a valid model ID\. The Provider "My Router" has no model/u) },
      meta: { runtimeIssueHasNativeReason: true, runtimeIssueV1: {
        failureCause: { phase: 'turn', failureReason: 'model_selection_invalid', httpStatus: 400 },
      } },
    });
    expect(JSON.stringify(rows.map(row => row.meta))).not.toContain('nope/nope-model');
  }));
