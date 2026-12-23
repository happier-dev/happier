import { mkdirSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';

import { createGeminiAgentRuntime } from '../../../../../packages/plugins/gemini/src/agent/runtime/factory';
import { createKiloAgentRuntime } from '../../../../../packages/plugins/kilo/src/agent/runtime/factory';
import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createStableRunnerPluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { withTempDir } from '@/testkit/fs/tempDir';
import type { VendorPrompt, WithSimulatedEngine } from './types';

type Message = Readonly<{ id?: number | string; method?: string; params?: any; result?: any }>;

/** An Agent that speaks ACP over its own stdio process. The process only relays its bytes to this test. */
const acpEngine = (agentId: string, pluginId: string, createRuntime: AgentRuntimeFactory): WithSimulatedEngine => run =>
  withTempDir(`happier-engine-${agentId}-`, async cwd => {
    const prompts: VendorPrompt[] = [];
    let stops = 0;
    let calls = 0;
    let refusal: string | null = null;
    let answerLost = false;
    let conversations = 0;
    let live: { socket: Socket; sessionId: string; promptId: Message['id'] } | null = null;
    const answers = new Map<unknown, (result: any) => void>();
    const write = (socket: Socket, message: object) => { socket.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
    const readLive = () => { if (!live) throw new Error('The vendor has no running turn'); return live; };
    const update = (value: object) => { const { socket, sessionId } = readLive(); write(socket, { method: 'session/update', params: { sessionId, update: value } }); };
    const endTurn = (reply: object) => { const { socket, promptId } = readLive(); live = null; write(socket, { id: promptId, ...reply }); };
    const sockets = new Set<Socket>();
    const server = createServer(socket => {
      sockets.add(socket);
      let resumed: string | null = null;
      const choices: Record<string, string> = { model: 'default-model', effort: 'medium' };
      const describe = () => ({ configOptions: [
        { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: choices.model,
          options: ['default-model', 'chosen-model'].map(value => ({ value, name: value })) },
        { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: choices.effort,
          options: ['low', 'medium', 'high'].map(value => ({ value, name: value })) },
      ] });
      let buffered = '';
      socket.setEncoding('utf8').on('error', () => undefined).on('data', chunk => {
        const lines = (buffered += chunk).split('\n');
        buffered = lines.pop()!;
        for (const { id, method, params, result } of lines.filter(line => line.trim()).map(line => JSON.parse(line) as Message)) {
          if (!method) { answers.get(id)?.(result); answers.delete(id); continue; }
          if (method === 'initialize') write(socket, { id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
          else if (method === 'session/new' && refusal !== null) write(socket, { id, error: { code: -32000, message: refusal } });
          else if (method === 'session/new') write(socket, { id, result: { sessionId: `native-${++conversations}`, ...describe() } });
          else if (method === 'session/load' || method === 'session/resume') { resumed = params.sessionId; write(socket, { id, result: describe() }); }
          else if (method === 'session/set_config_option') { choices[params.configId] = params.value; write(socket, { id, result: describe() }); }
          else if (method === 'session/set_model') { choices.model = params.modelId; write(socket, { id, result: {} }); }
          else if (method === 'session/prompt') {
            live = { socket, sessionId: params.sessionId, promptId: id };
            prompts.push({ text: params.prompt.flatMap((block: { type: string; text?: string }) => block.type === 'text' ? [block.text] : []).join(''),
              model: choices.model!, effort: choices.effort!, conversation: params.sessionId, resumed });
            if (answerLost) { answerLost = false; live = null; socket.destroy(); return; }
          } else if (method === 'session/cancel') { stops += 1; if (live) endTurn({ result: { stopReason: 'cancelled' } }); }
          else if (id !== undefined) write(socket, { id, result: {} });
        }
      });
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address() as { port: number };
    const relay = writeAcpTestAgentScript({ dir: cwd, fileName: 'relay.cjs', source: `
      if (process.argv.includes('--help')) { console.log('--acp'); process.exit(0); }
      if (process.argv.includes('--version')) { console.log('99.0.0'); process.exit(0); }
      const socket = require('node:net').connect(${port}, '127.0.0.1');
      process.stdin.pipe(socket); socket.pipe(process.stdout);
      socket.on('close', () => process.exit(0)); socket.on('error', () => process.exit(1));` });
    const signal = new AbortController().signal;
    const home = join(cwd, 'home');
    mkdirSync(home);
    const exec = createStableRunnerPluginExecService({
      inheritedEnvironment: { HOME: home, USERPROFILE: home },
      agentCli: {} as never, signal, isOccurrenceCurrent: () => true,
      resolveSystemTool: async ({ toolId }: { toolId: string }) => ({ resolutionId: 'relay',
        result: { executable: { kind: 'systemTool', id: toolId }, executablePath: process.execPath },
        launch: { command: process.execPath, args: [relay] } }),
      authorizeLaunch: async () => { throw new Error('Only the relay is launched'); },
      authorizeResolvedAgentNativeLaunch: async (launch: object) => ({ ...launch, release: async () => undefined }),
    } as never);
    try {
      const runtime = await createRuntime({ plugin: { id: pluginId, version: '0.0.0' }, agent: { id: agentId }, signal });
      await run({ agentId, cwd, runtime, env: { HOME: home },
        ...(agentId === 'gemini' ? { launchSecret: { name: 'GEMINI_API_KEY', value: 'gemini-fixture-key' } } : {}), services: { exec, logger: { debug() {}, info() {}, warn() {}, error() {} } },
        model: 'chosen-model', effort: 'low', effortOption: 'effort', refusalEndsTurn: true, vendor: {
          prompts, steers: [], get stops() { return stops; },
          async say(text) { update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }); },
          async finishTurn() { endTurn({ result: { stopReason: 'end_turn' } }); },
          async askForTool({ name, input }) {
            const { socket, sessionId } = readLive();
            const id = `permission-${++calls}`;
            const toolCallId = `tool-${calls}`;
            const answered = new Promise<any>(resolve => answers.set(id, resolve));
            write(socket, { id, method: 'session/request_permission', params: { sessionId,
              toolCall: { toolCallId, title: name, kind: 'execute', rawInput: input }, options: [
                { optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'always', name: 'Allow always', kind: 'allow_always' },
                { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] } });
            const { outcome } = await answered;
            return outcome?.optionId === 'always' ? 'allowed from now on' : outcome?.optionId === 'once' ? 'allowed' : 'refused';
          },
          refuseStart(reason) { refusal = reason; },
          loseNextAnswer() { answerLost = true; },
          async hitUsageLimit() { endTurn({ error: { code: -32000, message: 'You have reached your usage limit.', data: { statusCode: 429 } } }); },
        } });
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    }
  });

export const withGeminiEngine = acpEngine('gemini', 'happier.agent.gemini', createGeminiAgentRuntime);
export const withKiloEngine = acpEngine('kilo', 'happier.agent.kilo', createKiloAgentRuntime);
