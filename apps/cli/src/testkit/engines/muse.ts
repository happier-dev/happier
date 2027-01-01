import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';

import { createMuseAgentRuntime } from '../../../../../packages/plugins/muse/src/agent/runtime';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { withTempDir } from '@/testkit/fs/tempDir';
import type { SimulatedEngine, VendorAnswer, VendorPrompt } from './types';

const PROVIDER = 'meta';
const DEFAULT_MODEL = 'muse-wonder-1.0';
const DEFAULT_EFFORT = 'max';
const ALLOW_ONCE = { choiceId: 'allow_once', label: 'Allow once', scope: 'once', decision: 'approved' };
const CHOICES = {
  shell: [ALLOW_ONCE, { choiceId: 'abort', label: 'Reject', scope: 'once', decision: 'abort', acceptsFeedback: true }],
  network: [ALLOW_ONCE, { choiceId: 'allow_session', label: 'Allow for this session', scope: 'session', decision: 'approvedForSession', rulePreview: 'example.test:443 (https)' }],
};
const ANSWERS: Readonly<Record<string, VendorAnswer>> = { allow_once: 'allowed', allow_session: 'allowed from now on', abort: 'refused' };

type Message = Readonly<{ id?: number | string; method?: string; params?: any }>;

type TaskOptions = Readonly<{
  executionMode: 'foreground' | 'background';
  kept?: true;
  unlisted?: true;
  refusalCode?: number;
}>;

/** Muse's `serve` process, which speaks MSP (JSON-RPC lines on stdio). The process only relays its bytes to this test. */
export const withMuseEngine = (run: (engine: SimulatedEngine & {
  vendor: SimulatedEngine['vendor'] & {
    finishAcrossGap(text: string): void;
    emitStdout(line: string): void;
    startTask(tool: 'bash' | 'monitor', options: TaskOptions): string;
    holdTaskList(until: Promise<void>): void;
    readRunningTasks(): string[];
    readPermissionProfile(): string | undefined;
    taskRequests: readonly { method: string; taskId?: string }[];
  };
}) => Promise<void>) => withTempDir('happier-engine-muse-', async cwd => {
  const prompts: VendorPrompt[] = [];
  const steers: string[] = [];
  const conversations = new Map<string, { model: string; effort: string }>();
  const approvals = new Map<string, (choiceId: string) => void>();
  const recoveredHistory = new Map<string, { item: object; terminal: object }>();
  const tasks = new Map<string, { item: object; row: object; sessionId: string; options: TaskOptions }>();
  const taskRequests: { method: string; taskId?: string }[] = [];
  let taskListHold = Promise.resolve();
  const sockets = new Set<Socket>();
  let stops = 0;
  let calls = 0;
  let refusal: string | null = null;
  let permissionProfile: string | undefined;
  let answerLost = false;
  let live: { socket: Socket; sessionId: string; turnId: string } | null = null;
  const write = (socket: Socket, message: object) => { socket.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
  const readLive = () => { if (!live) throw new Error('Muse has no running turn'); return live; };
  const notify = (method: string, params: object) => { const { socket, sessionId } = readLive(); write(socket, { method, params: { sessionId, ...params } }); };
  const endTurn = (end: object) => {
    const { turnId } = readLive();
    notify('session/statusChanged', { status: 'idle' });
    notify('turn/completed', { turnId, ...end });
    live = null;
  };
  const readText = (input: readonly { type: string; text?: string }[]) => input.flatMap(part => part.type === 'text' ? [part.text] : []).join('');
  const describe = (sessionId: string) => ({ sessionId, status: 'idle', providerId: PROVIDER, modelId: conversations.get(sessionId)!.model,
    approvalMode: { mode: 'promptUnmatched' }, permissionState: { profileId: ':ask-me' } });

  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => { sockets.delete(socket); if (live?.socket === socket) live = null; });
    let resumed: string | null = null;
    const receive = ({ id, method, params }: Message) => {
      if (!method || id === undefined) return;
      const { commandId, sessionId } = params ?? {};
      const accept = (result: object = {}) => write(socket, { id, result: { commandId, status: 'accepted', ...result } });
      if (method === 'initialize') write(socket, { id, result: { schema: { version: 1 }, experimentalApi: true, grantedCapabilities: [] } });
      else if (method === 'model/list') write(socket, { id, result: { providerId: PROVIDER, models: [DEFAULT_MODEL, 'muse-spark-1.3'].map(modelId => ({
        providerId: PROVIDER, modelId, displayLabel: modelId, isDefault: modelId === DEFAULT_MODEL, isActive: false,
        defaultReasoningEffort: DEFAULT_EFFORT, variants: ['low', 'medium', 'high', 'max'] })) } });
      else if (method === 'session/start' && refusal !== null) write(socket, { id, error: { code: -32030, message: refusal, data: { kind: 'commandRejected', commandId, retryable: false } } });
      else if (method === 'session/start') {
        permissionProfile = params.permissionProfile;
        const started = `native-${conversations.size + 1}`;
        conversations.set(started, { model: params.modelId ?? DEFAULT_MODEL, effort: DEFAULT_EFFORT });
        write(socket, { method: 'session/started', params: { session: describe(started) } });
        write(socket, { id, result: { session: describe(started) } });
      } else if (method === 'session/resume') write(socket, { id, result: { session: describe(resumed = sessionId), history: { mode: 'inline', items: [], snapshot: null } } });
      else if (method === 'approval/listPending') write(socket, { id, result: { approvals: [], userInputs: [] } });
      else if (method === 'session/read') {
        const history = recoveredHistory.get(sessionId);
        write(socket, { id, result: { session: describe(sessionId),
          history: { mode: 'inline', items: history ? [history.item] : [], snapshot: null },
          pendingRequests: [], viewCursor: 'after-gap' } });
      } else if (method === 'view/page') {
        const history = recoveredHistory.get(sessionId);
        write(socket, { id, result: { nextCursor: null, events: history ? [
          { method: 'turn/completed', params: history.terminal },
        ] : [] } });
      }
      else if (method === 'session/setModel') { conversations.get(sessionId)!.model = params.model.modelId; accept(); }
      else if (method === 'session/setReasoningEffort') { conversations.get(sessionId)!.effort = params.reasoningEffort; accept(); }
      else if (method === 'session/setPermissionProfile') {
        permissionProfile = params.profileId;
        accept({ applyOutcome: 'completed', permissionState: { profileId: permissionProfile } });
      }
      else if (method === 'session/setApprovalMode') accept({ applyOutcome: 'completed', effectiveMode: { mode: params.mode } });
      else if (method === 'turn/start') {
        const { model, effort } = conversations.get(sessionId)!;
        prompts.push({ text: readText(params.input), model: `${PROVIDER}/${model}`, effort, conversation: sessionId, resumed });
        if (answerLost) { answerLost = false; socket.destroy(); return; }
        live = { socket, sessionId, turnId: commandId };
        accept({ turnId: commandId, disposition: 'started', startedNewTurn: true });
        notify('session/statusChanged', { status: 'running' });
        notify('turn/started', { commandId, turnId: commandId });
      } else if (method === 'turn/steer') { steers.push(readText(params.input)); accept({ turnId: params.expectedTurnId }); }
      else if (method === 'turn/interrupt') { accept({ turnId: params.turnId }); if (live) { stops += 1; endTurn({ terminal: 'cancelled' }); } }
      // These item, task/list and task/stop shapes come from Muse 1.5.5's generated MSP schema, not a recording.
      else if (method.startsWith('task/')) {
        const { taskId } = params;
        taskRequests.push({ method, ...(taskId === undefined ? {} : { taskId }) });
        if (method === 'task/list') {
          void taskListHold.then(() => {
            const rows = [...tasks.values()].filter(task => task.sessionId === sessionId && !task.options.unlisted);
            write(socket, { id, result: { tasks: rows.map(task => task.row) } });
          });
        } else {
          const task = tasks.get(taskId);
          if (method !== 'task/stop' || !task || task.sessionId !== sessionId || task.options.refusalCode !== undefined) {
            write(socket, { id, error: { code: task?.options.refusalCode ?? -32602, message: 'Task stop refused' } });
          } else {
            accept({ taskId });
            tasks.delete(taskId);
            write(socket, { method: 'item/completed', params: { sessionId,
              item: { ...task.item, revision: 2, status: 'cancelled' } } });
          }
        }
      }
      else if (method === 'approval/decide') {
        accept({ approvalId: params.approvalId, terminal: true });
        approvals.get(params.approvalId)?.(params.choiceId);
      } else write(socket, { id, result: {} });
    };
    let buffered = '';
    socket.setEncoding('utf8').on('error', () => undefined).on('data', chunk => {
      const lines = (buffered += chunk).split('\n');
      buffered = lines.pop()!;
      for (const line of lines) if (line.trim()) receive(JSON.parse(line) as Message);
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as { port: number };
  const relay = `const socket = require('node:net').connect(${port}, '127.0.0.1');
    process.stdin.pipe(socket); socket.pipe(process.stdout);
    socket.on('close', () => process.exit(0)); socket.on('error', () => process.exit(1));`;
  const lifetime = new AbortController();
  const env = { HOME: cwd, USERPROFILE: cwd, XDG_DATA_HOME: join(cwd, 'data') };
  const processes = createStablePluginExecService({ environment: env, signal: lifetime.signal, isOccurrenceCurrent: () => true,
    resolveExecutable: async () => ({ command: process.execPath, args: ['-e', relay, '--'] }), resolvePath: async () => cwd });
  // The host's admission of a native launch has its own tests; here only the relay is started.
  const exec: typeof processes = { ...processes, clients: { ...processes.clients, spawn: (spec, options) => processes.clients.spawn(spec, { signal: options?.signal }) } };
  try {
    await run({ agentId: 'muse', cwd, env, runtime: createMuseAgentRuntime(), model: `${PROVIDER}/muse-spark-1.3`, effort: 'low', effortOption: 'reasoning_effort',
      grantableTool: { name: 'network', input: { command: 'curl https://example.test' } },
      services: { exec, logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} } }, vendor: {
        prompts, steers, get stops() { return stops; }, get running() { return sockets.size; },
        taskRequests, readPermissionProfile: () => permissionProfile,
        holdTaskList(until) { taskListHold = until; },
        readRunningTasks: () => [...tasks.keys()],
        startTask(tool, options) {
          const { sessionId, turnId } = readLive();
          const taskId = `task-${++calls}`;
          const background = options.executionMode === 'background';
          const backgroundInitiator = options.kept ? { backgroundInitiator: 'user' } : {};
          const item = { itemId: taskId, callId: `call-${calls}`, kind: 'toolCall', turnId, tool, revision: 1,
            status: 'inProgress', background, ...backgroundInitiator };
          const row = { taskId, kind: `tool.${tool}`, status: 'inProgress', tool, executionMode: options.executionMode, ...backgroundInitiator };
          tasks.set(taskId, { item, row, sessionId, options });
          notify('item/started', { item });
          if (tool === 'monitor') notify('item/started', { item: { kind: 'monitorFeed', itemId: `feed-${calls}`, revision: 1,
            turnId: null, monitorId: taskId, status: 'inProgress' } });
          return taskId;
        },
        emitStdout(line) { readLive().socket.write(line + '\n'); },
        async say(text) {
          const item = { itemId: `message-${++calls}`, kind: 'agentMessage', turnId: readLive().turnId };
          notify('item/started', { item: { ...item, revision: 1, status: 'inProgress', text: '' } });
          notify('item/delta', { itemId: item.itemId, field: 'text', delta: text });
          notify('item/completed', { item: { ...item, revision: 2, status: 'completed', text } });
        },
        async finishTurn() { endTurn({ terminal: 'completed' }); },
        async replay(frames) {
          for (const frame of frames as readonly { method: string; params: { item?: object; terminal?: string } }[]) {
            if (frame.method === 'turn/completed') endTurn(frame.params);
            else notify(frame.method, { item: { ...frame.params.item, turnId: readLive().turnId } });
          }
        },
        finishAcrossGap(text) {
          const { sessionId, turnId } = readLive();
          recoveredHistory.set(sessionId, {
            item: { itemId: `message-${++calls}`, revision: 2, kind: 'agentMessage', turnId, status: 'completed', text },
            terminal: { sessionId, turnId, terminal: 'completed', viewCursor: 'after-gap' },
          });
          notify('view/gap', { after: 'before-gap', next: 'after-gap' });
          live = null;
        },
        askForTool({ name, input }) {
          const { socket, sessionId, turnId } = readLive();
          const approvalId = `approval-${++calls}`;
          const network = name === 'network';
          const params = { sessionId, turnId, approvalId, itemId: approvalId, toolCallId: `call-${calls}`, toolName: network ? name : 'bash',
            currentRequirementId: { approvalId, sourceIndex: 0 }, rawArgs: JSON.stringify(input), availableChoices: CHOICES[network ? 'network' : 'shell'],
            subject: network ? { kind: 'network' } : { kind: 'shell', command: input.command, stages: [], workspaceRoot: cwd } };
          return new Promise(resolve => {
            approvals.set(approvalId, choiceId => {
              const { decision } = params.availableChoices.find(choice => choice.choiceId === choiceId)!;
              notify('approval/resolved', { turnId, approvalId, itemId: approvalId, decision, resolvedBy: 'user' });
              resolve(ANSWERS[choiceId]!);
            });
            write(socket, { id: approvalId, method: 'approval/request', params });
            notify('approval/requested', params);
          });
        },
        async hitUsageLimit() {
          endTurn({ terminal: 'failed', error: { kind: 'modelError', message: 'Your subscription quota is exhausted.', retryable: false,
            quota: { limitKind: 'tierLimit', resetsAtMs: Date.now() + 3_600_000 } } });
        },
        refuseStart(reason) { refusal = reason; },
        loseNextAnswer() { answerLost = true; },
      } });
  } finally {
    lifetime.abort();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }
});
