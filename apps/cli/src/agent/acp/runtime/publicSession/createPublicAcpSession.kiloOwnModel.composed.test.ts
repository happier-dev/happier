import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createKiloAgentRuntime } from '../../../../../../../packages/plugins/kilo/src/agent/runtime/factory';
import { KILO_PLUGIN } from '../../../../../../../packages/plugins/kilo/src/manifest';
import { createPublicAcpSession } from './createPublicAcpSession';

const providerModel = `happier_${'ab'.repeat(16)}/second`;

/** Kilo 7.11.3: a loaded conversation keeps its model, a new one gets Kilo's default (`unknown/unknown` without any). */
function writeKilo(dir: string, saved: string, offered: readonly string[], inPlan: boolean): string {
  return writeAcpTestAgentScript({ dir, fileName: 'kilo.mjs', source: String.raw`
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const offered = ${JSON.stringify(offered)};
    const models = { ses_saved: ${JSON.stringify(saved)} };
    const modes = ${JSON.stringify(inPlan ? { ses_saved: 'plan', ses_new: 'code' } : {})};
    const configOptions = id => [{ id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: models[id],
      options: offered.map(value => ({ value, name: value })) }, ...(modes[id] ? [{ id: 'mode', name: 'Mode', type: 'select', category: 'mode',
      currentValue: modes[id], options: ['ask', 'code', 'plan'].map(value => ({ value, name: value })) }] : [])];
    const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentInfo: { name: 'Kilo', version: '7.11.3' },
          agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } } } });
      } else if (method === 'session/new') {
        models.ses_new = offered[0] ?? 'unknown/unknown';
        send({ id, result: { sessionId: 'ses_new', configOptions: configOptions('ses_new') } });
      } else if (method === 'session/load') {
        send({ id, result: { configOptions: configOptions(params.sessionId) } });
      } else if (method === 'session/set_config_option') {
        if (params.configId === 'mode') modes[params.sessionId] = params.value;
        else if (!offered.includes(params.value)) { send({ id, error: { code: -32602, message: 'Invalid params: model not found: ' + params.value } }); continue; }
        if (params.configId !== 'mode') models[params.sessionId] = params.value;
        send({ id, result: { configOptions: configOptions(params.sessionId) } });
      } else if (method === 'session/close') {
        appendFileSync(${JSON.stringify(join(dir, 'closed'))}, params.sessionId);
        send({ id, result: {} });
      } else if (method === 'session/prompt') {
        const model = models[params.sessionId];
        if (!offered.includes(model)) { send({ id, error: { code: -32603, message: 'Internal error: OpenCode service failure' } }); continue; }
        send({ method: 'session/update', params: { sessionId: params.sessionId, update: {
          sessionUpdate: 'agent_message_chunk', messageId: 'msg_1', content: { type: 'text', text: 'said by ' + model + (modes[params.sessionId] ? ' in ' + modes[params.sessionId] : '') } } } });
        send({ id, result: { stopReason: 'end_turn' } });
      } else send({ id, error: { code: -32601, message: method } });
    }
  ` });
}

async function openSaved(dir: string, saved: string, offered: readonly string[], modelId: string | null = null, leavesPlan = false) {
  const script = writeKilo(dir, saved, offered, leavesPlan);
  const plugin = KILO_PLUGIN.manifest;
  const agent = PluginAgentContributionV2Schema.parse(plugin.contributes.agents?.find(value => value.id === 'kilo'));
  const signal = new AbortController().signal;
  const factory = await createKiloAgentRuntime({ plugin, agent, signal });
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
        systemTools: { resolve: async () => ({ toolId: 'kilo-cli', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
        interactions: host.context.session.services.interactions, media: host.context.session.services.media,
        models: host.context.session.services.models, modes: host.context.session.services.modes,
      }),
      async openExecutionRunConversationV1() { throw new Error('Unexpected finite Run'); },
    } },
  });
  const runtime = await factory.sessions!.open({ kind: 'resume', sessionId: 'session', providerSessionId: 'ses_saved', cwd: dir,
    configuration: { mode: { value: null, updatedAtMs: leavesPlan ? 1 : 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {},
      model: { value: modelId, updatedAtMs: 0, ...(modelId ? { selectionSource: 'explicit' as const } : {}) } } }, host.context)
    .catch(async (error: unknown) => { await host.dispose(); throw error; });
  return {
    choose: async (value: string) => await runtime.updateConfiguration({ mode: { value: null, updatedAtMs: 0 },
      permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {}, model: { value, updatedAtMs: 1, selectionSource: 'explicit' } }),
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
  { name: "answers with Kilo's own default after a Provider's model", saved: providerModel, modelId: null, answer: 'said by kilo/auto', asked: true },
  { name: "answers with Kilo's own default when a person goes back to it", saved: providerModel, modelId: 'default', answer: 'said by kilo/auto', asked: true },
  { name: "answers with the model a person chooses after a Provider's", saved: providerModel, modelId: 'mine/first', answer: 'said by mine/first', asked: false },
  { name: "keeps the person's own model of the conversation", saved: 'mine/first', modelId: null, answer: 'said by mine/first', asked: false },
])('$name', async ({ saved, modelId, answer, asked }) => {
  await withTempDir('happier-kilo-own-model-', async dir => {
    const session = await openSaved(dir, saved, ['kilo/auto', 'mine/first'], modelId);
    try {
      expect(await session.ask()).toBe(answer);
      if (asked) expect(readFileSync(join(dir, 'closed'), 'utf8')).toBe('ses_new');
      else expect(() => readFileSync(join(dir, 'closed'))).toThrow();
    } finally { await session.dispose(); }
  });
});

it('asks for the mode and the model Kilo starts with in one conversation', async () => {
  await withTempDir('happier-kilo-own-model-', async dir => {
    const session = await openSaved(dir, providerModel, ['kilo/auto', 'mine/first'], null, true);
    try {
      expect(await session.ask()).toBe('said by kilo/auto in code');
      expect(readFileSync(join(dir, 'closed'), 'utf8')).toBe('ses_new');
    } finally { await session.dispose(); }
  });
});

it("goes on with Kilo's own default when the message names that choice again", async () => {
  await withTempDir('happier-kilo-own-model-', async dir => {
    const session = await openSaved(dir, providerModel, ['kilo/auto', 'mine/first'], 'default');
    try {
      expect(await session.choose('default')).toMatchObject({ status: 'applied' });
      expect(await session.ask()).toBe('said by kilo/auto');
    } finally { await session.dispose(); }
  });
});

it.each([null, 'default'])('says that Kilo has no model of its own (choice: %s)', async modelId => {
  await withTempDir('happier-kilo-own-model-', async dir => {
    await expect(openSaved(dir, providerModel, [], modelId)).rejects.toMatchObject({
      code: 'agent_own_model_unavailable', message: 'The Agent has no model it can use without a sign-in or a Provider.',
      diagnostic: { code: 'agent_own_model_unavailable' },
    });
  });
});
