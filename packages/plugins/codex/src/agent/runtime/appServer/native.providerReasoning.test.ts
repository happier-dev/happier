import { expect, it, vi } from 'vitest';
import { applyAcpConfigOptionIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { AgentSessionModelsSource, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { ProviderModelDescriptorV1Schema } from '@happier-dev/protocol/models/descriptor';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { projectAgentSessionConfigurationFromMetadataSnapshot } from '@/agent/runtime/sessionConfigOptionOverrideSync';

import { DEEPSEEK_PROVIDER_CONTRIBUTION } from '../../../../../deepseek/src/provider/contribution.js';
import { parseDeepSeekModels } from '../../../../../deepseek/src/provider/models.js';
import { CODEX_PROVIDER_BINDING_ADAPTER_V1 } from '../../providerBinding/adapter.js';
import { withCodexNativeAttachFixture } from './runtime.nativeAttach.test-support.js';

async function openedOnDeepSeek(model: ReturnType<typeof ProviderModelDescriptorV1Schema.parse>) {
  const configurationFor = (metadata: Record<string, unknown>) => projectAgentSessionConfigurationFromMetadataSnapshot({
    metadata,
    mode: { value: null, updatedAtMs: 1 },
    model: { value: model.id, updatedAtMs: 1 },
    permissionIntent: { value: 'read-only', updatedAtMs: 1 },
    providerModelOptions: model.modelOptions,
  });
  const endpoint = DEEPSEEK_PROVIDER_CONTRIBUTION.endpointTemplates.find(
    ({ protocol }) => protocol === 'openai-responses',
  );
  const transport = DEEPSEEK_PROVIDER_CONTRIBUTION.credential.transports.find(
    ({ id }) => id === 'deepseek-openai-bearer',
  );
  if (!endpoint || !transport) throw new Error('Expected the contributed DeepSeek Responses endpoint and transport');
  const connectionId = ProviderConnectionIdSchema.parse('pc_deepseek_work');
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const prepared = CODEX_PROVIDER_BINDING_ADAPTER_V1.prepare({ v: 1, agentTargetKey, connectionId });
  const nativeBinding = await CODEX_PROVIDER_BINDING_ADAPTER_V1.materialize({
    v: 1, prepared,
    binding: {
      v: 1, agentTargetKey,
      selection: { connectionId, model },
      contributionKey: 'happier.provider.deepseek/deepseek',
      endpoint: {
        endpointTemplateId: endpoint.id, protocol: endpoint.protocol, normalizedUrl: endpoint.baseUrl,
        publicHeaders: {},
      },
      runtimeCredentialTransport: transport,
      compatibilityFingerprint: 'pcf1:deepseek-fixture',
    },
    credential: { kind: 'apiKey', transport, value: 'fixture-key' },
  });
  if (nativeBinding.kind !== 'engineConfig') throw new Error('Expected Codex engine config');
  let readModels: AgentSessionModelsSource['read'] | undefined;
  const fixture = {
    threadStartModel: model.id,
    turnStartModel: model.id,
    models: { bind(source: AgentSessionModelsSource) { readModels = source.read; return { dispose() {} }; } },
    configuration: configurationFor({}),
    providerBinding: {
      connectionId, model,
      upstream: { protocol: endpoint.protocol, normalizedUrl: endpoint.baseUrl, credential: 'apiKey' },
      materialization: { v: 1, kind: 'engineConfig', engineConfig: nativeBinding.engineConfig },
    },
  } satisfies NonNullable<Parameters<typeof withCodexNativeAttachFixture>[1]>;
  return { fixture, configurationFor, connectionId, readModels: () => readModels?.() };
}

it('sends the chosen effort for a model whose Provider lists no efforts', async () => {
  const model = ProviderModelDescriptorV1Schema.parse({ id: 'unlisted-model', name: 'unlisted-model' });
  const { fixture, configurationFor } = await openedOnDeepSeek(model);
  await withCodexNativeAttachFixture(async ({ openConfiguredSession, requests }) => {
    const session = await openConfiguredSession();
    try {
      await session.updateConfiguration?.(configurationFor(applyAcpConfigOptionIntentSessionMetadata({}, {
        v: 1, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: 'high', updatedAt: 2,
      })));
      await expect(session.send({
        inputIds: ['one'], input: { text: 'Reply OK.' }, delivery: { kind: 'newTurn', turnId: 'one' },
      })).resolves.toMatchObject({ status: 'admitted' });
      expect(requests.find(({ method }) => method === 'turn/start')?.params).toMatchObject({ model: model.id, effort: 'high' });
    } finally {
      await session.dispose();
    }
  }, fixture);
});

it('refuses an effort outside the list of the model in a running Session', async () => {
  const { models } = parseDeepSeekModels({ object: 'list', data: [{
    id: 'deepseek-flash', object: 'model', owned_by: 'deepseek', name: 'DeepSeek V4.1 Flash',
    effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
  }] });
  const model = ProviderModelDescriptorV1Schema.parse(models[0]);
  const { fixture, configurationFor } = await openedOnDeepSeek(model);
  const chosen = (value: string, updatedAt: number) => configurationFor(applyAcpConfigOptionIntentSessionMetadata({}, {
    v: 1, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value, updatedAt,
  }));
  await withCodexNativeAttachFixture(async ({ openConfiguredSession }) => {
    const session = await openConfiguredSession();
    try {
      const refusal = { status: 'unsupported', diagnostic: { code: 'provider_model_config_option_unsupported' } };
      await expect(session.updateConfiguration?.(chosen('medium', 2))).resolves.toMatchObject(refusal);
      await expect(session.updateConfiguration?.(chosen('medium', 3))).resolves.toMatchObject(refusal);
      await expect(session.updateConfiguration?.(chosen('low', 4))).resolves.toMatchObject({ status: 'applied' });
    } finally {
      await session.dispose();
    }
  }, fixture);
});

it('retains the DeepSeek Off choice in the Codex Responses turn after reopening', async () => {
  const { models } = parseDeepSeekModels({ object: 'list', data: [{
    id: 'deepseek-flash', object: 'model', owned_by: 'deepseek', name: 'DeepSeek V4.1 Flash',
    effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
  }] });
  const model = ProviderModelDescriptorV1Schema.parse(models[0]);
  const { fixture, configurationFor, connectionId, readModels } = await openedOnDeepSeek(model);

  await withCodexNativeAttachFixture(async ({ openConfiguredSession, requests, emitNotification }) => {
    const session = await openConfiguredSession();
    const saved = applyAcpConfigOptionIntentSessionMetadata({}, {
      v: 1, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: 'none', updatedAt: 2,
    });
    const send = async (target: typeof session, id: string, nativeTurnId: string) => {
      const events: AgentSessionRuntimeEvent[] = [];
      const watch = target.watch(event => events.push(event));
      const firstNewRequest = requests.length;
      try {
        await expect(target.send({
          inputIds: [id], input: { text: 'Reply OK.' }, delivery: { kind: 'newTurn', turnId: id },
        })).resolves.toMatchObject({ status: 'admitted' });
        expect(requests.slice(firstNewRequest).find(({ method }) => method === 'turn/start')?.params)
          .toMatchObject({ model: model.id, effort: 'none' });
        emitNotification('turn/completed', {
          threadId: 'fresh-thread',
          turn: { id: nativeTurnId, status: 'completed' },
        });
        await vi.waitFor(() => expect(events).toContainEqual(
          expect.objectContaining({ kind: 'turn-complete', turnId: id }),
        ));
        expect(readModels()).toMatchObject({
          currentModelId: model.id,
          currentReasoningEffort: { providerConnectionId: connectionId, modelId: model.id, value: 'none' },
        });
      } finally {
        watch.dispose();
      }
    };

    try {
      await session.updateConfiguration?.(configurationFor(saved));
      await send(session, 'before-reopen', 'provider-turn-1');
    } finally {
      await session.dispose();
    }

    fixture.configuration = configurationFor(JSON.parse(JSON.stringify(saved)));
    const reopened = await openConfiguredSession('fresh-thread');
    expect(requests.findLast(({ method }) => method === 'thread/resume')?.params)
      .toMatchObject({ threadId: 'fresh-thread' });
    await send(reopened, 'after-reopen', 'provider-turn-2');
  }, fixture);
});
