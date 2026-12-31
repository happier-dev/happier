import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPiAgentRuntime } from '../../../../../packages/plugins/pi/src/agent/runtime/engine';
import { hostBoundaries } from '../../../../../packages/plugins/pi/src/agent/runtime/nativeProcess.test-support';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { fillRecording } from './recordings/fill';
import extensionRecording from './recordings/pi-extension.conversation.json';
import { createUnreadEventReport } from './recordings/unreadEvents';
import { withTempDir } from '@/testkit/fs/tempDir';
import { PI_ASSISTANT_USAGE_RECORD_TYPE } from '../../../../../packages/plugins/pi/src/agent/tools/extensionSource';
import { spawnEngineJsonStreamPeer } from './stdioPeer';
import type { SimulatedEngine, SimulatedVendor, VendorPrompt, VendorUse } from './types';

type PiVendor = SimulatedVendor & {
  extensionUiResponses: readonly JsonValue[];
  modelToolLists: readonly (readonly string[])[];
  /** The turn ends with the model provider's error, as Pi passes it on. */
  failTurn(errorMessage: string): Promise<void>;
  emitStdout(line: string): void;
  exitStdout(): void;
};

type Command = Readonly<{ id?: string; type: string; message?: string; streamingBehavior?: string;
  provider?: string; modelId?: string; level?: string; confirmed?: boolean }>;
const CATALOG = ['claude-sonnet-5-5', 'claude-opus-5-5'].map(id => ({ provider: 'anthropic', id }));
type Native = ReturnType<typeof hostBoundaries>;
type LiveProcess = Pick<Native, 'emit' | 'finish'> & { emitStdout?(line: string): void };

const exited = (observed: { kind: 'exit'; exitCode: number } | { kind: 'signal'; signal: string }, stderr = '') => ({
  termination: { observed, requestedBy: { kind: 'none' } }, stdout: new Uint8Array(), stderr: new TextEncoder().encode(stderr),
  stdoutTruncated: false, stderrTruncated: false,
}) as Parameters<Native['finish']>[0];

/** Pi's RPC mode: one JSON record per line over its own process. */
export const withPiEngine = (
  run: (engine: SimulatedEngine & { vendor: PiVendor }) => Promise<void>,
  rawStdout = false,
  startup?: Readonly<{ records: readonly JsonValue[]; emitted(): void }>,
  observeNativeTools = false,
  nativeCommand?: Readonly<{ name: string; version: string; runsStartHook: boolean }>,
) => withTempDir('happier-engine-pi-', async cwd => {
  const prompts: VendorPrompt[] = [];
  const steers: string[] = [];
  const queued: string[] = [];
  const answers = new Map<string, (confirmed: boolean) => void>();
  const extensionUiResponses: JsonValue[] = [];
  let live: LiveProcess | null = null;
  let conversationProcess: LiveProcess | null = null;
  let answer = '';
  const replies: { text: string; use: VendorUse }[] = [];
  const recordedSessions = new Set<string>();
  const savedToolLists = new Map<string, {
    active: string[];
    delta: { type: 'message'; message: {
      role: 'system'; toolsAdded: { name: string }[]; toolsRemoved: { name: string }[];
    } } | undefined;
  }>();
  const modelToolLists: string[][] = [];
  let liveSessionId = '';
  let stops = 0;
  let running = 0;
  let calls = 0;
  let conversations = 0;
  let refusal: string | null = null;
  let messageRefusal: string | null = null;
  let answerLost = false;
  let recordedStop: (() => Promise<void>) | undefined;
  let replyToExtensionPrompt: (() => Promise<void>) | undefined;
  const readLive = () => { if (!live) throw new Error('Pi has no running turn'); return live; };
  const say = async (text: string, use?: VendorUse) => {
    answer += text;
    if (use) replies.push({ text, use });
    await readLive().emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } });
  };
  const endTurn = async (message: Readonly<Record<string, string>>) => {
    const native = readLive();
    live = null;
    const assistant = { role: 'assistant', content: answer ? [{ type: 'text', text: answer }] : [], ...message };
    await native.emit({ type: 'message_end', message: assistant });
    await native.emit({ type: 'turn_end', message: assistant });
    // Happier's own extension inside Pi reports each saved answer's use before Pi announces the end.
    for (const { text, use } of replies.splice(0)) {
      const id = `entry-${++calls}`;
      const timestamp = Date.now();
      const model = 'claude-opus-5-5';
      const usage = { input: use.input, output: use.output, cacheRead: 0, cacheWrite: 0, totalTokens: use.input + use.output };
      const sessions = join(cwd, 'sessions');
      await mkdir(sessions, { recursive: true });
      const records = [
        ...(!recordedSessions.has(liveSessionId) ? [{ type: 'session', version: 3, id: liveSessionId, cwd }] : []),
        { type: 'message', id, message: { role: 'assistant', content: [{ type: 'text', text }], usage, model, stopReason: 'stop', timestamp } },
      ];
      await appendFile(join(sessions, `${liveSessionId}.jsonl`), records.map(record => JSON.stringify(record) + '\n').join(''));
      recordedSessions.add(liveSessionId);
      await native.emit({ type: PI_ASSISTANT_USAGE_RECORD_TYPE, nativeSessionId: liveSessionId, inferenceId: id,
        usage, model, stopReason: 'stop', timestamp });
    }
    await native.emit({ type: 'agent_end', willRetry: false });
  };
  const spawn = async (spec: Parameters<Native['spawn']>[0]) => {
    const fixture = hostBoundaries();
    let native: LiveProcess = fixture;
    const args = spec.launch.args ?? [];
    const toolsConfigIndex = args.indexOf('--happier-tools-config');
    const config = toolsConfigIndex < 0 ? null
      : JSON.parse(await readFile(args[toolsConfigIndex + 1]!, 'utf8')) as { nativeTools: string[] | null };
    const readOnlyWorkspace = config?.nativeTools?.join(',') === 'read,grep,find,ls';
    const resumed = args.includes('--session') ? args[args.indexOf('--session') + 1]! : null;
    const sessionId = resumed ?? `pi-native-${++conversations}`;
    const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    let activeTools = savedToolLists.get(sessionId)?.active ?? ['read', 'bash', 'edit', 'write'];
    const extensionContext = {
      getSystemPrompt: () => '',
      sessionManager: { getLeafEntry: () => savedToolLists.get(sessionId)?.delta },
    };
    if (observeNativeTools && config) {
      const path = args.find(arg => arg.endsWith('happier-pi-tools-bridge.mjs'))!;
      const extension = await import(pathToFileURL(path).href);
      extension.default({
        registerFlag() {}, registerCommand() {}, registerTool() {},
        getFlag: () => args[toolsConfigIndex + 1],
        getActiveTools: () => activeTools,
        setActiveTools(names: string[]) { activeTools = names; },
        getSettings: () => ({}),
        getAllTools: () => ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls']
          .map(name => ({ name, sourceInfo: { source: 'builtin' } })),
        on(name: string, handler: (event: unknown, ctx: unknown) => unknown) { handlers.set(name, handler); },
      });
      await handlers.get('session_start')?.({}, extensionContext);
    }
    let model = CATALOG[0]!;
    let effort = 'medium';
    let catalogSent = !args.some(arg => arg.endsWith('model-discovery.mjs'))
      || startup?.records.some(record => typeof record === 'object' && record !== null && 'type' in record
        && record.type === 'happier-pi-model-catalog');
    const write = async (record: JsonValue) => {
      const command = record as Command;
      const reply = (data: Readonly<Record<string, JsonValue>> = {}) =>
        native.emit({ type: 'response', id: command.id!, command: command.type, success: true, data });
      if (command.type === 'extension_ui_response') {
        extensionUiResponses.push(record);
        answers.get(command.id!)?.(command.confirmed === true);
        return;
      }
      if (command.type === 'get_state') {
        if (!catalogSent) await native.emit({ type: 'happier-pi-model-catalog', models: CATALOG.map(({ provider, id }) => ({ provider, id, name: id, reasoning: true })) });
        catalogSent = true;
        return reply({ sessionId, isStreaming: live === native, isCompacting: false, messageCount: resumed ? 2 : 0, model, thinkingLevel: effort });
      }
      if (command.type === 'get_commands') return reply({ commands: nativeCommand
        ? [{ name: nativeCommand.name, source: 'extension' }] : [] });
      if (command.type === 'set_model') { model = { provider: command.provider!, id: command.modelId! }; return reply(); }
      if (command.type === 'set_thinking_level') { effort = command.level!; return reply(); }
      if (command.type === 'prompt' && command.streamingBehavior === 'steer') {
        steers.push(command.message!);
        queued.push(command.message!);
        return reply({ disposition: 'queued' });
      }
      if (command.type === 'prompt' && messageRefusal !== null) {
        const error = messageRefusal;
        messageRefusal = null;
        return native.emit({ type: 'response', id: command.id!, command: command.type, success: false, error });
      }
      if (command.type === 'prompt') {
        if (observeNativeTools) {
          const invokesNativeCommand = nativeCommand && command.message?.split(' ')[0] === `/${nativeCommand.name}`;
          if (!invokesNativeCommand || nativeCommand.runsStartHook) {
            await handlers.get('before_agent_start')?.({ systemPrompt: '' }, extensionContext);
          }
          const recorded = savedToolLists.get(sessionId);
          const toolsAdded = activeTools.filter(name => !recorded?.active.includes(name)).map(name => ({ name }));
          const toolsRemoved = recorded?.active.filter(name => !activeTools.includes(name)).map(name => ({ name })) ?? [];
          savedToolLists.set(sessionId, {
            active: [...activeTools],
            delta: toolsAdded.length || toolsRemoved.length
              ? { type: 'message', message: { role: 'system', toolsAdded, toolsRemoved } } : recorded?.delta,
          });
          modelToolLists.push([...activeTools]);
        }
        const prompt = { text: command.message!, model: `${model.provider}/${model.id}`, effort, conversation: sessionId, resumed, readOnlyWorkspace };
        if (answerLost) { answerLost = false; prompts.push(prompt); native.finish(exited({ kind: 'signal', signal: 'SIGKILL' })); return; }
        live = native;
        conversationProcess = native;
        liveSessionId = sessionId;
        answer = '';
        if (prompt.text === extensionRecording.input) {
          // A handled extension command emits its note without starting a model turn.
          replyToExtensionPrompt = () => reply({ disposition: 'handled' });
          prompts.push(prompt);
          return;
        }
        await reply();
        await native.emit({ type: 'agent_start' });
        prompts.push(prompt);
        return;
      }
      if (command.type === 'clear_queue') return reply({ steering: queued.splice(0), followUp: [] });
      if (command.type === 'abort') {
        stops += 1;
        if (recordedStop) {
          const emit = recordedStop;
          recordedStop = undefined;
          await reply();
          await emit();
          return;
        }
        if (live === native) await endTurn({ stopReason: 'aborted' });
      }
      return reply();
    };
    const peer = rawStdout ? await spawnEngineJsonStreamPeer(cwd, spec, write) : undefined;
    if (peer) {
      native = {
        async emit(record) { peer.emitLine(JSON.stringify(record)); },
        emitStdout: peer.emitLine,
        finish: peer.finish,
      };
    } else {
      fixture.write.mockImplementation(write);
    }
    if (refusal !== null) native.finish(exited({ kind: 'exit', exitCode: 1 }, refusal));
    const client = peer?.handle ?? await fixture.spawn(spec);
    if (startup) {
      // The next I/O turn may deliver records as soon as the host acquires the handle.
      setImmediate(async () => {
        for (const record of startup.records) await native.emit(record);
        startup.emitted();
      });
    }
    running += 1;
    void client.wait().then(() => {
      running -= 1;
      if (live === native) live = null;
      if (conversationProcess === native) conversationProcess = null;
    });
    return client;
  };
  const unreadEvents = createUnreadEventReport('Pi');
  const { services } = hostBoundaries().context;
  const exec = nativeCommand ? {
    ...services.exec,
    async run(...args: Parameters<typeof services.exec.run>) {
      return { ...(await services.exec.run(...args)), stdout: new TextEncoder().encode(nativeCommand.version) };
    },
  } : services.exec;
  const logger: typeof services.logger = {
    ...services.logger,
    debug(message, fields) {
      if (message === 'Unread Pi RPC event') unreadEvents.observe(fields?.type);
    },
  };
  await run({ agentId: 'pi', cwd, runtime: await createPiAgentRuntime({ plugin: { id: 'happier.agent.pi', version: '0.0.0' },
    agent: { id: 'pi' }, signal: new AbortController().signal }), services: { ...services, logger, exec: { ...exec, clients: { ...exec.clients, spawn: spawn as never } } },
    model: 'anthropic/claude-opus-5-5', effort: 'high', effortOption: 'reasoning_effort', vendor: {
      prompts, steers, extensionUiResponses, modelToolLists, get stops() { return stops; }, get running() { return running; },
      say,
      emitStdout(line) {
        const emit = readLive().emitStdout;
        if (!emit) throw new Error('Pi fixture was opened without raw stdout');
        emit(line);
      },
      exitStdout() {
        if (!conversationProcess) throw new Error('Pi has no running conversation process');
        conversationProcess.finish(exited({ kind: 'exit', exitCode: 0 }));
      },
      reportUnreadEvents: unreadEvents.report,
      async replay(frames, onStop) {
        unreadEvents.start();
        const native = readLive();
        const recorded = fillRecording<Readonly<Record<string, JsonValue>>>(frames, { conversation: liveSessionId, workspace: cwd });
        const emit = async () => {
          for (const frame of recorded) {
            if (frame.type === 'agent_end') live = null;
            await native.emit(frame);
          }
          if (replyToExtensionPrompt) {
            const reply = replyToExtensionPrompt;
            replyToExtensionPrompt = undefined;
            live = null;
            await reply();
          }
        };
        if (onStop) recordedStop = emit;
        else await emit();
      },
      async finishTurn() {
        // Pi reads steered messages before its next answer.
        for (const text of queued.splice(0)) await readLive().emit({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text }] } });
        await endTurn({ stopReason: 'stop' });
      },
      // Pi runs its own tools without asking; only the tools of a connected MCP server wait for the person.
      async askForTool({ name, input }) {
        const native = readLive();
        const toolCallId = `call-${++calls}`;
        const id = `dialog-${calls}`;
        const toolName = `mcp__workspace__${name}`;
        const confirmed = new Promise<boolean>(resolve => answers.set(id, resolve));
        await native.emit({ type: 'tool_execution_start', toolCallId, toolName, args: { ...input } as Record<string, string> });
        await native.emit({ type: 'extension_ui_request', id, method: 'confirm', title: `happier:mcp-approval:${toolCallId}`, message: '' });
        const allowed = await confirmed;
        await native.emit({ type: 'tool_execution_end', toolCallId, toolName, isError: !allowed,
          result: { content: [{ type: 'text', text: allowed ? 'ok' : 'MCP tool call denied' }] } });
        return allowed ? 'allowed' : 'refused';
      },
      refuseStart(reason) { refusal = reason; },
      loseNextAnswer() { answerLost = true; },
      refuseNextMessage(reason) { messageRefusal = reason; },
      failTurn: errorMessage => endTurn({ stopReason: 'error', errorMessage }),
      hitUsageLimit: () => endTurn({ stopReason: 'error',
        errorMessage: '429 {"type":"error","error":{"type":"rate_limit_error","message":"You have reached your usage limit."}}' }),
    } });
});
