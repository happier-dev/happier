import { expect, it } from 'vitest';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createGrokAgentRuntime } from '../../../../../../../packages/plugins/grok/src/agent/runtime/factory';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/grok/src/manifest';
import { createPublicAcpSession } from './createPublicAcpSession';

/** Grok 1.0.77: a loaded conversation keeps its model, or takes Grok's built-in one when that model is gone. */
function writeGrok(dir: string, saved: string, own: string): string {
  return writeAcpTestAgentScript({ dir, fileName: 'grok.mjs', source: String.raw`
    import { createInterface } from 'node:readline';
    const offered = ['grok-builtin', 'grok-other', 'first'];
    let model = ${JSON.stringify(own)};
    const models = () => ({ currentModelId: model, availableModels: offered.map(modelId => ({ modelId, name: modelId })) });
    const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [{ id: 'xai.api_key', name: 'API key' }],
          _meta: { modelState: models() } } });
      } else if (method === 'authenticate') {
        send({ id, result: {} });
      } else if (method === 'session/load') {
        const saved = ${JSON.stringify(saved)};
        model = offered.includes(saved) ? saved : 'grok-builtin';
        if (model !== saved) send({ method: '_x.ai/session_notification', params: { sessionId: params.sessionId,
          update: { sessionUpdate: 'model_auto_switched', previous_model_id: saved, new_model_id: model, reason: 'gone' } } });
        send({ id, result: { models: models() } });
      } else if (method === 'session/set_model') {
        model = params.modelId;
        send({ id, result: { _meta: { model: { Ok: model } } } });
      } else if (method === 'session/prompt') {
        send({ method: 'session/update', params: { sessionId: params.sessionId, update: {
          sessionUpdate: 'agent_message_chunk', messageId: 'msg_1', content: { type: 'text', text: 'said by ' + model } } } });
        send({ id, result: { stopReason: 'end_turn' } });
      } else send({ id, error: { code: -32601, message: method } });
    }
  ` });
}

async function openSaved(dir: string, saved: string, modelId: string | null, own: string) {
  const script = writeGrok(dir, saved, own);
  const plugin = PLUGIN_MANIFEST;
  const agent = PluginAgentContributionV2Schema.parse(plugin.contributes.agents?.find(value => value.id === 'grok'));
  const signal = new AbortController().signal;
  const factory = await createGrokAgentRuntime({ plugin, agent, signal });
  const exec = createStablePluginExecService({ signal, isOccurrenceCurrent: () => true, inheritedEnvironment: {},
    resolveExecutable: async () => ({ command: process.execPath, args: [script] }),
    resolveManagedExecutable: async () => ({ command: process.execPath, args: [script] }),
    resolvePath: async () => dir });
  const services = { ...createUnavailablePluginServices(), exec };
  const host = createAcpSessionRuntimeContextFixture({
    agent, pluginId: plugin.id, pluginVersion: plugin.version, sessionId: 'session', directory: dir, signal, services,
    protocols: { acp: {
      open: (request, options) => createPublicAcpSession(request, options, {
        pluginId: plugin.id, agentId: agent.id, signal, isCurrent: () => true, exec,
        systemTools: { resolve: async () => ({ toolId: 'grok-cli', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
        interactions: host.context.session.services.interactions, media: host.context.session.services.media,
        models: host.context.session.services.models, modes: host.context.session.services.modes,
      }),
      async openExecutionRunConversationV1() { throw new Error('Unexpected finite Run'); },
    } },
  });
  const runtime = await factory.sessions!.open({ kind: 'resume', sessionId: 'session', providerSessionId: 'ses_saved', cwd: dir,
    launchEnvironment: { values: { XAI_API_KEY: 'own-key' }, unset: [] },
    configuration: { mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {},
      model: { value: modelId, updatedAtMs: 0, ...(modelId ? { selectionSource: 'explicit' as const } : {}) } } }, host.context)
    .catch(async (error: unknown) => { await host.dispose(); throw error; });
  return {
    async ask() {
      const ended = Promise.withResolvers<string>();
      let text = '';
      const watch = runtime.watch(event => {
        if (event.kind === 'message-delta') text += event.text;
        if (event.kind === 'turn-complete') ended.resolve(text);
        if (event.kind === 'turn-failed' || event.kind === 'runtime-ended') ended.resolve(event.kind);
      });
      await runtime.send({ inputIds: ['turn'], input: { text: 'Go on' }, delivery: { kind: 'newTurn', turnId: 'turn' } });
      try { return await ended.promise; } finally { watch.dispose(); }
    },
    async dispose() { try { await runtime.dispose(); } finally { await host.dispose(); } },
  };
}

it.each([
  { name: "answers with the person's own default after a Provider's model", saved: 'second', modelId: null, answer: 'said by first' },
  { name: 'answers with it when the person goes back to the own default', saved: 'second', modelId: 'default', answer: 'said by first' },
  { name: 'answers with the model the person chooses', saved: 'second', modelId: 'grok-other', answer: 'said by grok-other' },
  { name: 'keeps a model of the conversation that Grok still has', saved: 'grok-other', modelId: null, answer: 'said by grok-other' },
  { name: "stays on Grok's built-in model when the person set no default", saved: 'second', modelId: null, own: 'grok-builtin', answer: 'said by grok-builtin' },
])('$name', async ({ saved, modelId, own = 'first', answer }) => {
  await withTempDir('happier-grok-own-model-', async dir => {
    const session = await openSaved(dir, saved, modelId, own);
    try {
      expect(await session.ask()).toBe(answer);
    } finally { await session.dispose(); }
  });
});
