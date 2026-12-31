import { createOpenCodeAgentRuntime } from '../../../../../packages/plugins/opencode/src/agent/runtime/nativeRuntime';
import { resolveOpenCodeExternalSessionsManagedService } from '../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/external/managedServer';
import { OPEN_CODE_SYSTEM_TOOL_ID } from '../../../../../packages/plugins/opencode/src/agent/systemTool';
import { createContextFixture, managedServiceHandle, unsetAccountSettings } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit';
import type { ExecService, PluginProcessHandle, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { AgentExternalSessionsManagedEndpointRead } from '@happier-dev/plugin-sdk/sessions/external';
import type { ManagedServiceHandle, ManagedServiceRequest, ManagedServiceSpec } from '@happier-dev/plugin-sdk/managed-services';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { associateSupervisedPluginProcessHandleForHost } from '@/plugins/runtime/exec/processSupervisor';
import { createUnavailableManagedServices } from '@/plugins/runtime/invocation/services/managedServicesAdapter';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { withTempDir } from '@/testkit/fs/tempDir';
import { fillRecording } from './recordings/fill';
import { createUnreadEventReport } from './recordings/unreadEvents';
import type { SimulatedEngine, SimulatedVendor, VendorPrompt } from './types';

type Row = Record<string, unknown>;
type Message = { info: Row & { id: string }; parts: Row[] };
type PromptBody = Readonly<{ id?: string; agent?: string; model?: { providerID: string; modelID: string }; variant?: string; parts: readonly (Row & { type: string; text?: string })[] }>;
type V2Model = { id: string; providerID: string; variant?: string };
type V1SessionPermission = { permission: string; pattern: string; action: string };
type V2SessionUpdate = { permissions?: readonly { action: string; resource: string; effect: 'allow' | 'deny' | 'ask' }[] };
type PermissionAnswer = { request: Row; reply(decision: string, message?: string): void };
type Server = { emit(type: string, properties: Row): void; created: Set<string>; disconnectEvents(): void; stop(): void; stopped: Promise<never> };
type Turn = { server: Server; sessionID: string; user: Message; assistant: Message; model: Row; waiting: ((message: Message) => void)[]; steered: Message[] };
type OpenCodeExitOrder = 'connection first' | 'process first';

const MODEL = { providerID: 'anthropic', modelID: 'claude-opus-5-5' };
const CATALOG = { all: [{ id: MODEL.providerID, models: Object.fromEntries(['claude-sonnet-5-5', MODEL.modelID].map(id => [id, { id, name: id,
  capabilities: { reasoning: true, input: { text: true, image: true } },
  variants: Object.fromEntries(['low', 'medium', 'high'].map(effort => [effort, { reasoningEffort: effort }])) }])) }], connected: [MODEL.providerID] };
const V2_VERSION = '2.6.7';
const V2_DEFAULT_MODEL = { providerID: MODEL.providerID, modelID: 'claude-sonnet-5-5' };
const EMPTY_TOKENS = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };

const v2Model = (model: Row) => ({ id: model.modelID, providerID: model.providerID, ...(model.variant ? { variant: model.variant } : {}) });
const v2History = ({ info, parts }: Message) => {
  const { id, time, role, model, outcome, tokens, finish, error } = info;
  const entry = { id, time, type: role };
  if (role === 'model-switched') return { ...entry, model };
  if (role === 'idle') return { ...entry, outcome };
  if (role === 'synthetic') return { ...entry, text: parts.map(part => part.text).join(''), metadata: info.metadata,
    ...(info.description === undefined ? {} : { description: info.description }) };
  if (role === 'user') return { ...entry, text: parts.map(part => part.text).join(''), metadata: info.metadata };
  return {
    ...entry, agent: 'build', model: v2Model(info), finish, rawFinish: finish, tokens: tokens ?? EMPTY_TOKENS, cost: 0,
    ...(error ? { error } : {}),
    content: parts.map(part => {
      if (part.type === 'text') return { type: 'text', text: part.text };
      const { output, error, ...state } = part.state as Row;
      return { type: 'tool', id: part.callID, name: part.tool, executed: false, state: { ...state,
        ...(output ? { content: [{ type: 'text', text: output }] } : {}),
        ...(error ? { error: { type: 'permission.rejected', message: error } } : {}),
      } };
    }),
  };
};

const LIMIT = { type: 'retry', attempt: 1, message: '5 hour usage limit reached. It will reset in 2 hours.', action: { reason: 'account_rate_limit' } };
type OpenCodeMcpConfig = Readonly<{
  command: readonly [string, ...string[]];
  environment?: Record<string, string>;
}>;

const answer = (value: unknown, status = 200) => ({ ok: status < 400, status, statusText: '', headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify(value)).body });
// OpenCode 1 recording: oc1-stop-then-next-aborted.jsonl.
const V1_ABORT_ERROR = { name: 'MessageAbortedError', data: { message: 'Aborted' } };
const apiError = (message: string, statusCode: number) => ({ name: 'APIError', data: { message, statusCode, isRetryable: false, responseBody: JSON.stringify({ error: { message } }) } });

export type OpenCodeVendor = SimulatedVendor & {
  readonly inventoryRequests: readonly string[];
  readonly syntheticPosts: readonly (Readonly<{ id: string; text: string; resume: boolean }>)[];
  readonly modelNotices: readonly string[];
  launchBackgroundShell(command: string): string;
  finishBackgroundShell(callId: string, result: Readonly<{
    state: 'completed' | 'error' | 'cancelled'; exit?: number; signal?: string; output?: string;
  }>, delivery?: 'history-only' | 'wake'): void;
  /** Hold back what the event stream still reports about a stopped turn; it is a connection of its own. */
  holdStopEvents(untilNextAssistant: Promise<void>): void;
  holdV2CancellationReportRequests(): ReadonlySet<string>;
  abortV1Answer(): void;
  openV2ChildModelRequest(sessionId: string, parentId?: string, interruptible?: boolean,
    options?: Readonly<{ discovery?: 'inventory' | 'held'; interruption?: 'unconfirmed' | 'refused' }>): {
    signal: AbortSignal;
    receivedInterrupt(): boolean;
    revealInInventory(): void;
    announceCreation(): void;
    publishLaunch(callId: string): void;
    askForShell(input: Readonly<{ command: string; description: string }>, runAllowedTool: () => Promise<void>): Promise<string>;
    finish(outcome: 'succeeded' | 'failed', delivery?: 'after-disconnect' | 'after-removal'): void;
    exitProcess(order: OpenCodeExitOrder): Promise<void>;
  };
  holdNextCommandCatalog(until: () => Promise<void>): void;
  holdNextMcpRegistration(): { requested: Promise<void>; release(): void };
  enableV2McpRegistration(): ReadonlyMap<string, OpenCodeMcpConfig>;
  holdNextHistoryRead(): { requested: Promise<void>; release(): void };
  finishTurnAndDrainEvents(): Promise<void>;
  startNativePromptAfterTurn(text: string, waitForHostTurn?: () => Promise<unknown>): Promise<void>;
  finishV2AtOutputLimit(): void;
  failV2Execution(error: Readonly<{ type: string; message: string; status: number }>): void;
  readHistory: AgentExternalSessionsManagedEndpointRead;
  startManagedBrowse(): Promise<ReturnType<ManagedServiceHandle['snapshot']>>;
  dropNextPromptResponse(): void;
  failNextPromptWithServerError(): void;
  freeze(): { stopRequested: Promise<void>; release(): void };
  exitDuringAnswer(order: OpenCodeExitOrder): Promise<void>;
  /** The model provider refuses the key; OpenCode answers the message before its event stream tells of the end. */
  refuseKey(): void;
  /** The model provider turns every request down as wrong, for example for a model it doesn't have. */
  rejectRequests(reason: string): void;
  releaseStopEvents(): Promise<void>;
  /** Refuse every message that brings a file: the server itself, or the model after the server has taken it. */
  refuseFiles(by: 'server' | 'model'): void;
  readonly refusedFiles: number;
  retryV2Answer(error: { type: string; message: string; status: number }, attempt: number): void;
  askForm(fields: readonly OpenCodeFormField[]): Promise<Record<string, unknown>>;
  /** The model asks the person; resolves with the labels OpenCode was given, or null for a dismissal. */
  askQuestions(questions: readonly OpenCodeQuestion[]): Promise<readonly (readonly string[])[] | null>;
};
type OpenCodeFormField = Readonly<{
  key: string;
  type: 'string' | 'multiselect';
  title: string;
  options: readonly Readonly<{ label: string; value: string }>[];
  custom?: boolean;
}>;
export type OpenCodeQuestion = Readonly<{ header: string; question: string; multiple?: boolean; options: readonly Readonly<{ label: string; description: string }>[] }>;

/** OpenCode's own server: requests over HTTP, and one event stream for everything that happens. */
export const withOpenCodeEngine = (
  run: (engine: SimulatedEngine & { vendor: OpenCodeVendor }) => Promise<void>,
  serverMode?: 'attached' | 'managed' | 'attached-healthy' | 'managed-v2' | 'attached-v2' | 'attached-stable',
  startup?: Readonly<{
    executable: 'opencode' | 'opencode2';
    shape: 'release' | 'preview' | 'v1';
    exec?: Pick<ExecService, 'systemTools' | 'run'>;
  }>,
  attachedResponse?: 401 | 403 | 'connection-refused',
) => withTempDir('happier-engine-opencode-', async cwd => {
  const v2 = serverMode === 'managed-v2' || serverMode === 'attached-v2';
  const v1Mode = v2 ? undefined : serverMode;
  const version = startup?.shape === 'release' ? '2.6.0' : V2_VERSION;
  const baseUrl = 'http://127.0.0.1:4096';
  const prompts: VendorPrompt[] = [];
  const inventoryRequests: string[] = [];
  const steers: string[] = [];
  const syntheticPosts: { id: string; text: string; resume: boolean }[] = [];
  const modelNotices: string[] = [];
  const notices = new Map<string, Readonly<{ id: string; sessionID: string; type: 'synthetic'; payload: Row; time: Row; delivery: string }>>();
  const backgroundShells = new Map<string, Readonly<{ server: Server; sessionID: string; callId: string; command: string }>>();
  const conversations = new Map<string, Message[]>();
  const managedExits = new WeakMap<Server, (order: OpenCodeExitOrder) => Promise<void>>();
  const childModelRequests = new Map<string, { parentId: string; abort: AbortController; interruption?: 'rejected' | 'unconfirmed' | 'refused'; receivedInterrupt: boolean; settlement?: Promise<void> }>();
  const heldCancellationReports = new Set<string>();
  let holdCancellationReports = false;
  const v1Permissions = new Map<string, readonly V1SessionPermission[]>();
  const v2Permissions = new Map<string, NonNullable<V2SessionUpdate['permissions']>>();
  const answers = new Map<string, PermissionAnswer>();
  const formReplies = new Map<string, (answer: Record<string, unknown>) => void>();
  const questionAnswers = new Map<string, (labels: string[][] | null) => void>();
  let turn: Turn | null = null;
  let status: Row = { type: 'idle' };
  let stops = 0;
  let running = 0;
  let ids = 0;
  let refusal: string | null = null;
  let answerLost = false;
  let holdCommandCatalog: (() => Promise<void>) | undefined;
  let holdMcpRegistration: (() => Promise<void>) | undefined;
  let mcpRegistrations: Map<string, OpenCodeMcpConfig> | undefined;
  let holdHistoryRead: (() => Promise<void>) | undefined;
  let onTodoRead: (() => void) | undefined;
  let dropPromptResponse = false;
  let failPromptWithServerError = false;
  let keyRefused = false;
  let rejection: string | null = null;
  let filesRefusedBy: 'server' | 'model' | null = null;
  let refusedFiles = 0;
  let heldStop: { turn: Turn; report?: () => void } | undefined;
  let holdNextAssistant: Promise<void> | undefined;
  const drainEvents = async ({ server, sessionID }: Turn) => {
    // The Event stream handles the preceding frames before it fetches these todos.
    const read = new Promise<void>(resolve => { onTodoRead = resolve; });
    server.emit('todo.updated', { sessionID });
    await read;
    onTodoRead = undefined;
  };
  let recordedApproval: Promise<string> | undefined;
  let recordedStop: (() => void) | undefined;
  let frozen: { server: Server; onStopRequested(): void } | undefined;
  const nextId = (kind: string) => `${kind}_${String(++ids).padStart(6, '0')}`;
  const readTurn = () => { if (!turn) throw new Error('OpenCode has no running turn'); return turn; };

  const setStatus = ({ server, sessionID }: Turn, next: Row) => {
    status = next;
    if (!v2) {
      server.emit('session.status', { sessionID, status });
      if (status.type === 'idle') server.emit('session.idle', { sessionID });
    }
  };
  const store = (server: Server, sessionID: string, info: Row, parts: readonly Row[], id = nextId('msg')): Message => {
    const message = { info: { id, sessionID, time: { created: Date.now() }, ...info }, parts: parts.map(part => ({ id: nextId('prt'), sessionID, messageID: id, ...part })) };
    conversations.get(sessionID)!.push(message);
    if (!v2) {
      server.emit('message.updated', { info: message.info });
      for (const part of message.parts) server.emit('message.part.updated', { part });
    }
    return message;
  };
  const beginAnswer = (server: Server, sessionID: string, user: Message, model: Row) => {
    const assistant = store(server, sessionID, { role: 'assistant', parentID: user.info.id, mode: 'build', ...model }, []);
    if (v2) server.emit('session.step.started', { sessionID, assistantMessageID: assistant.info.id, agent: 'build', model: v2Model(model), started: Date.now() });
    return assistant;
  };
  const putPart = ({ server, sessionID, assistant }: Turn, part: Row) => {
    const known = assistant.parts.find(({ id }) => id === part.id);
    const next = known ? Object.assign(known, part) : { id: nextId('prt'), sessionID, messageID: assistant.info.id, ...part };
    if (!known) assistant.parts.push(next);
    if (!v2) server.emit('message.part.updated', { part: next });
    return next;
  };
  const say = async (text: string, use?: { input: number; output: number }) => {
    const running = readTurn();
    if (use) {
      if (running.assistant.info.tokens) {
        closeAnswer(running, { finish: 'stop' });
        running.assistant = beginAnswer(running.server, running.sessionID, running.user, running.model);
      }
      running.assistant.info.tokens = { input: use.input, output: use.output, reasoning: 0,
        cache: { read: 0, write: 0 }, total: use.input + use.output };
    }
    const previous = running.assistant.parts.find(({ type }) => type === 'text');
    const part = previous ?? putPart(running, { type: 'text', text: '' });
    part.text = `${part.text}${text}`;
    if (v2) {
      const cursor = { sessionID: running.sessionID, assistantMessageID: running.assistant.info.id, ordinal: 0 };
      if (!previous) running.server.emit('session.text.started', cursor);
      running.server.emit('session.text.delta', { ...cursor, delta: text });
    } else {
      running.server.emit('message.part.delta', { sessionID: running.sessionID, messageID: running.assistant.info.id, partID: part.id, field: 'text', delta: text });
    }
  };
  const closeAnswer = ({ server, assistant }: Pick<Turn, 'server' | 'assistant'>, end: Row) => {
    Object.assign(assistant.info, end, { time: { ...assistant.info.time as Row, completed: Date.now() } });
    if (v2) {
      const cursor = { sessionID: assistant.info.sessionID, assistantMessageID: assistant.info.id };
      const text = assistant.parts.find(part => part.type === 'text')?.text;
      if (text !== undefined) server.emit('session.text.ended', { ...cursor, ordinal: 0, text });
      if (end.error) server.emit('session.step.failed', { ...cursor, error: end.error });
      else server.emit('session.step.ended', { ...cursor, finish: end.finish, rawFinish: end.finish, tokens: assistant.info.tokens ?? EMPTY_TOKENS, cost: 0 });
    } else server.emit('message.updated', { info: assistant.info });
  };
  const settleV2 = ({ server, sessionID }: Turn, outcome: string, details: Row = {}) => {
    store(server, sessionID, { role: 'idle', outcome }, []);
    server.emit(`session.execution.${outcome}`, { sessionID, ...details });
  };
  /** Every message that waits in this turn gets the turn's last answer. */
  const endTurn = (end: Row, executionError = end.error) => {
    const running = readTurn();
    turn = null;
    closeAnswer(running, end);
    if (v2) settleV2(running, executionError ? 'failed' : 'succeeded', executionError ? { error: executionError } : {});
    else if (end.error) running.server.emit('session.error', { sessionID: running.sessionID, error: end.error });
    setStatus(running, { type: 'idle' });
    for (const settle of running.waiting) settle(running.assistant);
  };

  const prompt = async (server: Server, sessionID: string, body: PromptBody) => {
    if (dropPromptResponse) {
      dropPromptResponse = false;
      throw new Error('The prompt connection was closed');
    }
    if (failPromptWithServerError) {
      failPromptWithServerError = false;
      return answer({ name: 'InternalServerError', data: { message: 'OpenCode failed to complete the request.' } }, 500);
    }
    const text = body.parts.map(part => part.text ?? '').join('');
    const fileRefusedBy = body.parts.some(({ type }) => type === 'file') ? filesRefusedBy : null;
    if (fileRefusedBy) refusedFiles += 1;
    if (fileRefusedBy === 'server') return answer({ name: 'BadRequest', data: { message: 'The attached file is not supported.' } }, 400);
    const choice = body.model ?? MODEL;
    const model = { ...choice, ...(body.variant ? { variant: body.variant } : {}) };
    const effort = v2 && body.variant === 'default' ? null : body.variant ?? null;
    if (keyRefused) {
      const late: (() => void)[] = [];
      const behind: Server = { ...server, emit: (type, properties) => { late.push(() => server.emit(type, properties)); } };
      const user = store(behind, sessionID, { role: 'user', agent: 'build', model }, body.parts);
      const assistant = beginAnswer(behind, sessionID, user, model);
      const error = apiError('Incorrect API key provided.', 401);
      closeAnswer({ server: behind, assistant }, { error });
      behind.emit('session.error', { sessionID, error });
      for (const type of ['session.status', 'session.idle']) behind.emit(type, { sessionID, status: { type: 'idle' } });
      setTimeout(() => { for (const emit of late) emit(); }, 10);
      return answer(assistant);
    }
    const user = store(server, sessionID, { role: 'user', agent: 'build', model }, body.parts, body.id);
    const inbox = { type: 'user', payload: { text }, delivery: 'steer' };
    if (v2) server.emit('session.inbox.enqueued', { sessionID, inboxID: user.info.id, item: inbox });
    if (heldCancellationReports.has(sessionID)) {
      return answer({ data: { id: user.info.id, sessionID, time: user.info.time, ...inbox } });
    }
    const settled = new Promise<Message>(resolve => {
      if (turn) {
        turn.waiting.push(resolve);
        turn.steered.push(user);
        steers.push(text);
        return;
      }
      if (!answerLost) {
        const begin = () => {
          if (v2) {
            for (const [id, item] of notices) {
              if (item.sessionID !== sessionID) continue;
              notices.delete(id);
              modelNotices.push(String(item.payload.text));
              store(server, sessionID, { role: 'synthetic', metadata: item.payload.metadata }, [{ type: 'text', text: item.payload.text }], id);
            }
            server.emit('session.execution.started', { sessionID });
            server.emit('session.inbox.delivered', { sessionID, inboxID: user.info.id });
          }
          turn = { server, sessionID, user, assistant: beginAnswer(server, sessionID, user, model), model, waiting: [resolve], steered: [] };
          setStatus(turn, { type: 'busy' });
        };
        const beforeAssistant = holdNextAssistant;
        holdNextAssistant = undefined;
        if (beforeAssistant) void beforeAssistant.then(begin);
        else begin();
      }
      const permissions = v1Permissions.get(sessionID);
      prompts.push({ text, model: `${choice.providerID}/${choice.modelID}`, effort, conversation: sessionID,
        resumed: server.created.has(sessionID) ? null : sessionID, mode: body.agent,
        ...(permissions ? { readOnlyWorkspace: permissions.findLast(rule => rule.permission === 'edit' || rule.permission === '*')?.action === 'deny' } : {}) });
    });
    if (answerLost) { answerLost = false; server.stop(); }
    if (refusal !== null) endTurn({ error: apiError(refusal, 403) });
    else if (fileRefusedBy) endTurn({ error: apiError('The attached file is not supported.', 400) });
    else if (rejection !== null) endTurn({ error: apiError(rejection, 400) });
    if (v2) return answer({ data: { id: user.info.id, sessionID, time: user.info.time, ...inbox } });
    return answer(await Promise.race([settled, server.stopped]));
  };
  const abort = (sessionID?: string) => {
    stops += 1;
    if (sessionID) heldCancellationReports.delete(sessionID);
    const stopped = !sessionID || turn?.sessionID === sessionID ? turn : null;
    const result = () => answer(v2 ? { interrupted: Boolean(stopped) } : true);
    if (!stopped) return result();
    if (recordedStop) {
      const emit = recordedStop;
      recordedStop = undefined;
      emit();
      return result();
    }
    turn = null;
    status = { type: 'idle' };
    if (v2) {
      closeAnswer(stopped, { error: { type: 'aborted', message: 'Step interrupted' } });
      settleV2(stopped, 'interrupted', { reason: 'user' });
    } else if (heldStop?.turn === stopped) {
      const { server, sessionID, assistant } = stopped;
      // The first HTTP prompt already returned its abort, before the next prompt and the delayed SSE report.
      closeAnswer({ server: { ...server, emit() {} }, assistant }, { error: V1_ABORT_ERROR });
      heldStop.report = () => {
        server.emit('session.error', { sessionID, error: V1_ABORT_ERROR });
        server.emit('session.status', { sessionID, status: { type: 'idle' } });
        server.emit('session.idle', { sessionID });
        for (const part of assistant.parts) server.emit('message.part.updated', { sessionID, part });
        server.emit('message.updated', { sessionID, info: assistant.info });
      };
    } else {
      const error = V1_ABORT_ERROR;
      closeAnswer(stopped, { error });
      stopped.server.emit('session.error', { sessionID: stopped.sessionID, error });
      for (const type of ['session.status', 'session.idle']) stopped.server.emit(type, { sessionID: stopped.sessionID, status: { type: 'idle' } });
    }
    for (const settle of stopped.waiting) settle(stopped.assistant);
    return result();
  };

  const startVendor = async (spec: ManagedServiceSpec): Promise<ManagedServiceHandle & { server: Server }> => {
    const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
    let alive = true;
    let explicitlyStopped = false;
    running += 1;
    let reject: (reason: Error) => void;
    const stopped = new Promise<never>((_, fail) => { reject = fail; });
    void stopped.catch(() => undefined);
    const write = (stream: ReadableStreamDefaultController<Uint8Array>, event: Row) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    const location = { directory: cwd };
    const envelope = (type: string, data: Row) => v2
      ? { id: nextId('evt'), ...(type === 'server.connected' ? {} : { created: Date.now() }), type, data }
      : { type, properties: data };
    const server: Server = { created: new Set(), stopped,
      emit(type, properties) {
        const event = envelope(type, properties);
        for (const stream of streams) write(stream, event);
      },
      disconnectEvents() {
        for (const stream of streams) stream.close();
        streams.clear();
      },
      stop() {
        if (!alive) return;
        alive = false;
        running -= 1;
        if (turn?.server === server) { turn = null; status = { type: 'idle' }; }
        reject(new Error('The connection was closed'));
        server.disconnectEvents();
      } };
    const request = async ({ pathAndQuery, method = 'GET', body, signal }: ManagedServiceRequest) => {
      if (!alive) throw new Error('The connection was refused');
      const path = pathAndQuery.split('?')[0]!;
      if (spec.mode.kind === 'attach' && attachedResponse) {
        if (attachedResponse === 'connection-refused') {
          throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
        }
        return answer(null, attachedResponse);
      }
      if (v1Mode && path === '/global/health') {
        if (v1Mode === 'attached' && spec.mode.kind === 'attach') throw new DOMException('The operation timed out', 'TimeoutError');
        return answer({ healthy: true, version: '1.19.6' });
      }
      if (v1Mode && path === '/api/health') return answer({ healthy: true });
      if (v1Mode && path.startsWith('/api/')) {
        // Prefix of the OpenCode 1.19.6 web fallback captured from an unknown route.
        return { ...answer(null), headers: { 'content-type': 'text/html' }, body: new Response('<!doctype html>\n<html lang="en">').body };
      }
      const read = <T>() => JSON.parse(new TextDecoder().decode(body)) as T;
      const [, area, id, action] = path.split('/');
      if (frozen?.server === server) {
        if (area === 'session' && action === 'abort') frozen.onStopRequested();
        if (!signal) return await stopped;
        signal.throwIfAborted();
        let onAbort: () => void;
        const aborted = new Promise<never>((_, reject) => {
          onAbort = () => reject(signal.reason);
          signal.addEventListener('abort', onAbort, { once: true });
        });
        try {
          return await Promise.race([stopped, aborted]);
        } finally {
          signal.removeEventListener('abort', onAbort!);
        }
      }
      if (path === (v2 ? '/api/event' : '/event')) {
        return { ...answer(null), headers: { 'content-type': 'text/event-stream' }, body: new ReadableStream<Uint8Array>({ start(stream) {
          streams.add(stream);
          signal?.addEventListener('abort', () => { if (streams.delete(stream)) stream.close(); }, { once: true });
          write(stream, envelope('server.connected', v2 ? { stream: nextId('evt') } : {}));
        } }) };
      }
      if (path === (v2 ? '/api/session' : '/session') && method === 'POST') {
        const sessionID = nextId('ses');
        conversations.set(sessionID, []);
        server.created.add(sessionID);
        if (!v2) {
          const { permission } = read<{ permission?: readonly V1SessionPermission[] }>();
          if (permission) v1Permissions.set(sessionID, permission);
          return answer({ id: sessionID, directory: cwd, permission });
        }
        const { permissions } = read<V2SessionUpdate>();
        if (permissions !== undefined) v2Permissions.set(sessionID, permissions);
        return answer({ data: { id: sessionID, location, permissions } });
      }
      if (v2) {
        const noContent = () => ({ ...answer(null, 204), body: null });
        if (mcpRegistrations) {
          if (path === '/api/mcp' && method === 'GET') {
            return answer({ location, data: [...mcpRegistrations.keys()].map(name => ({ name, status: { status: 'connected' } })) });
          }
          const registeredName = path.startsWith('/api/experimental/mcp/') && decodeURIComponent(path.slice('/api/experimental/mcp/'.length));
          if (registeredName && method === 'PUT') {
            mcpRegistrations.set(registeredName, read<{ config: OpenCodeMcpConfig }>().config);
            return noContent();
          }
          if (registeredName && method === 'DELETE') {
            mcpRegistrations.delete(registeredName);
            return noContent();
          }
        }
        if (path === '/api/health' && startup?.shape === 'preview') return answer({ healthy: true });
        if (path === '/api/info' && startup?.shape !== 'preview') {
          return answer({ version, pid: process.pid, urls: [baseUrl], paths: { config: cwd } });
        }
        if (path.startsWith('/api/shell/')) {
          const shellID = path.split('/').at(-1)!;
          const shell = backgroundShells.get(shellID);
          return shell?.server === server ? answer({ location, data: { id: shellID, status: 'running' } })
            : answer({ _tag: 'ShellNotFoundError', id: shellID, message: `Shell command not found: ${shellID}` }, 404);
        }
        if (path === '/api/session/active') return answer({ data: Object.fromEntries([
          ...(turn ? [turn.sessionID] : []),
          ...[...childModelRequests].filter(([, child]) => !child.abort.signal.aborted).map(([id]) => id),
        ].map(id => [id, { type: 'running' }])) });
        if (path === '/api/session') return answer({ data: Array.from(conversations.keys(), id => ({
          id, location, parentID: childModelRequests.get(id)?.parentId,
        })) });
        if (path === '/api/plugin') return answer({ location, data: [{ id: 'models-dev' }] });
        if (path === '/api/provider') return answer({ location, data: CATALOG.all.map(({ id }) => ({ id })) });
        if (path === '/api/model/default') return answer({ location, data: v2Model(V2_DEFAULT_MODEL) });
        if (path === '/api/model') return answer({ location, data: CATALOG.all.flatMap(provider =>
          Object.values(provider.models).map(model => ({ ...model, providerID: provider.id, variants: Object.keys(model.variants).map(id => ({ id })) }))) });
        if (path === '/api/agent') return answer({ location, data: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }] });
        if (path === '/api/permission/request') return answer({ location, data: Array.from(answers.values(), ({ request }) => request) });
        if (path === '/api/form' || path === '/api/command' || path === '/api/skill') return answer({ location, data: [] });
        const interruptChild = (childId: string) => {
          const child = childModelRequests.get(childId);
          if (!child) return answer({ error: 'Not Found' }, 404);
          child.receivedInterrupt = true;
          if (child.interruption === 'rejected') return answer({ interrupted: false }, 409);
          if (child.interruption === 'refused') return answer({ interrupted: false });
          if (child.interruption === 'unconfirmed') return answer({ interrupted: true });
          heldCancellationReports.delete(childId);
          child.abort.abort();
          const settle = () => {
            store(server, childId, { role: 'idle', outcome: 'interrupted' }, []);
            server.emit('session.execution.interrupted', { sessionID: childId, reason: 'user' });
          };
          if (holdCancellationReports) {
            // The interrupt response can arrive before settling sends a report to the parent.
            // Hold the resulting parent model request unless another interrupt silences its wake.
            child.settlement = new Promise<void>(resolve => setImmediate(() => {
              settle();
              heldCancellationReports.add(child.parentId);
              resolve();
            }));
          } else {
            settle();
          }
          return answer({ interrupted: true });
        };
        const waitSession = /^\/api\/experimental\/session\/([^/]+)\/wait$/u.exec(path)?.[1];
        if (waitSession && method === 'POST' && conversations.has(waitSession)) {
          await childModelRequests.get(waitSession)?.settlement;
          return noContent();
        }
        const [, , resource, sessionID, operation, requestID, suboperation] = path.split('/');
        const instructions = /^\/api\/experimental\/session\/([^/]+)\/instructions\/entries\/happier$/u.exec(path);
        if (instructions && conversations.has(instructions[1]!) && (method === 'PUT' || method === 'DELETE')) return noContent();
        const messages = sessionID && conversations.get(sessionID);
        if (resource !== 'session' || !sessionID) return answer({ error: 'Not Found' }, 404);
        if (!operation && method === 'PATCH') {
          if (!messages) return answer({ _tag: 'SessionNotFoundError', sessionID, message: `Session not found: ${sessionID}` }, 404);
          const { permissions } = read<V2SessionUpdate>();
          if (permissions !== undefined) v2Permissions.set(sessionID, permissions);
          return noContent();
        }
        if (!messages) return answer({ error: 'Not Found' }, 404);
        const model = messages.findLast(({ info }) => info.role === 'model-switched')?.info.model as V2Model | undefined;
        if (!operation && method === 'GET') return answer({ data: { id: sessionID, location, agent: 'build', model, permissions: v2Permissions.get(sessionID) } });
        if (operation === 'model' && method === 'POST') {
          const selected = read<{ model: V2Model }>().model;
          store(server, sessionID, { role: 'model-switched', model: selected }, []);
          server.emit('session.model.selected', { sessionID, model: selected });
          return noContent();
        }
        if (operation === 'agent' && method === 'POST') return noContent();
        if (operation === 'prompt' && method === 'POST') {
          const { id, text } = read<{ id?: string; text: string }>();
          return prompt(server, sessionID, { id, parts: [{ type: 'text', text }],
            model: model ? { modelID: model.id, providerID: model.providerID } : V2_DEFAULT_MODEL,
            variant: model?.variant });
        }
        if (operation === 'inbox' && method === 'GET') {
          return answer({ data: Array.from(notices.values()).filter(item => item.sessionID === sessionID) });
        }
        if (operation === 'synthetic' && method === 'POST') {
          const { id, text, resume, description, metadata } = read<{ id: string; text: string; resume: boolean; description?: string; metadata?: Row }>();
          syntheticPosts.push({ id, text, resume });
          if (resume !== false) throw new Error('A restart notification must wait for the next turn');
          const found = notices.get(id);
          if (found) return answer({ data: found });
          const item = { id, sessionID, type: 'synthetic' as const, payload: { text, description, metadata }, time: { created: Date.now() }, delivery: 'steer' };
          notices.set(id, item);
          return answer({ data: item });
        }
        if (operation === 'message' && method === 'GET') {
          if (!requestID) return answer({ data: messages.map(v2History) });
          const message = messages.find(({ info }) => info.id === requestID);
          return message ? answer({ data: v2History(message) }) : answer({ error: 'Not Found' }, 404);
        }
        if (operation === 'interrupt' && method === 'POST') {
          return childModelRequests.has(sessionID) ? interruptChild(sessionID) : abort(sessionID);
        }
        if (operation === 'form' && suboperation === 'reply' && method === 'POST' && requestID) {
          const settle = formReplies.get(requestID);
          if (!settle) return answer({ error: 'Not Found' }, 404);
          formReplies.delete(requestID);
          settle(read<{ answer: Record<string, unknown> }>().answer);
          return noContent();
        }
        if (operation === 'permission' && suboperation === 'reply' && method === 'POST') {
          const pending = requestID && answers.get(requestID);
          if (!pending || pending.request.sessionID !== sessionID) return answer({ error: 'Not Found' }, 404);
          const { decision, message } = read<{ decision: string; message?: string }>();
          server.emit('permission.replied', { sessionID, requestID, reply: decision });
          pending.reply(decision, message);
          return noContent();
        }
        return answer({ error: 'Not Found' }, 404);
      }
      if (path === '/mcp' && method === 'POST' && holdMcpRegistration) {
        const { name } = read<{ name: string }>();
        await holdMcpRegistration();
        return answer({ [name]: { status: 'failed', error: 'MCP connection timed out' } });
      }
      if (path === '/session/status') return answer(turn && status.type !== 'idle' ? { [turn.sessionID]: status } : {});
      if (area === 'session' && action === 'message') {
        if (method === 'POST') return prompt(server, id!, read<PromptBody>());
        if (turn?.sessionID === id && holdHistoryRead) {
          await holdHistoryRead();
        }
        return answer(conversations.get(id!));
      }
      if (path === '/command') {
        const hold = holdCommandCatalog;
        holdCommandCatalog = undefined;
        await hold?.();
        return answer([{ name: 'review', description: 'Review changes' }]);
      }
      if (area === 'session' && action === 'command') return prompt(server, id!, { parts: [{ type: 'text', text: read<{ arguments: string }>().arguments }] });
      if (area === 'session' && action === 'summarize' && method === 'POST' && id) {
        const { providerID, modelID, auto } = read<{ providerID: string; modelID: string; auto: boolean }>();
        if (providerID !== MODEL.providerID || modelID !== MODEL.modelID || auto !== false) return answer(null, 400);
        const info = { id: nextId('msg'), sessionID: id, role: 'assistant', summary: true, time: { created: Date.now() } };
        server.emit('message.updated', { info });
        const error = rejection === null ? null : apiError(rejection, 400);
        if (error) server.emit('session.error', { sessionID: id, error });
        server.emit('message.updated', { info: { ...info, time: { ...info.time, completed: Date.now() }, ...(error ? { error } : {}) } });
        if (!error) server.emit('session.compacted', { sessionID: id });
        return answer(true);
      }
      if (area === 'session' && action === 'abort') return abort();
      if (area === 'session' && action === 'todo') {
        onTodoRead?.();
        return answer([]);
      }
      if (area === 'session' && !action && id) {
        let permission = v1Permissions.get(id);
        if (method === 'PATCH') {
          const update = read<{ permission?: readonly V1SessionPermission[] }>().permission;
          if (update) {
            permission = [...(permission ?? []), ...update];
            v1Permissions.set(id, permission);
          }
        }
        return answer({ id, directory: cwd, permission });
      }
      if (area === 'permission' && action === 'reply') {
        // OpenCode 1 selects the instance before looking up its pending request.
        const directory = new URL(pathAndQuery, baseUrl).searchParams.get('directory');
        const pending = directory === cwd ? answers.get(id!) : undefined;
        if (!pending) {
          return answer({ _tag: 'PermissionNotFoundError', requestID: id, message: `Permission request not found: ${id}` }, 404);
        }
        const { reply, message } = read<{ reply: string; message?: string }>();
        pending.reply(reply, message);
        return answer(true);
      }
      if (area === 'question' && action) {
        const pending = new URL(pathAndQuery, baseUrl).searchParams.get('directory') === cwd ? questionAnswers.get(id!) : undefined;
        if (!pending) return answer({ _tag: 'QuestionNotFoundError', requestID: id, message: `Question request not found: ${id}` }, 404);
        pending(action === 'reply' ? read<{ answers: string[][] }>().answers : null);
        return answer(true);
      }
      if (path === '/provider' || path === '/config/providers') {
        inventoryRequests.push(path);
        if (path === '/provider') return answer(CATALOG);
        const providers = CATALOG.all.filter(row => CATALOG.connected.includes(row.id));
        return answer({ providers, default: { [MODEL.providerID]: MODEL.modelID } });
      }
      if (path === '/agent') return answer([{ name: 'build', mode: 'primary' }, { name: 'plan', mode: 'primary' }]);
      if (path === '/global/config') return answer({});
      return answer([]);
    };
    const handle = managedServiceHandle({ baseUrl, startedAtMs: Date.now(), state: () => alive ? 'healthy' : explicitlyStopped ? 'stopped' : 'failed', onDispose: () => server.stop(), request });
    return { ...handle, server, async stop() { explicitlyStopped = true; server.stop(); return { status: 'stopped' }; } };
  };

  const unreadEvents = createUnreadEventReport('OpenCode');
  const { exec, logger: fixtureLogger, storage } = createContextFixture({
    managedServerBaseUrl: baseUrl,
    ...(startup ? { systemToolExecutablePath: `/usr/local/bin/${startup.executable}` } : {}),
  });
  const systemTools: ExecService['systemTools'] = startup?.exec?.systemTools ?? {
    async resolve(request) {
      return { ...await exec.systemTools.resolve(request), executable: { kind: 'systemTool', id: OPEN_CODE_SYSTEM_TOOL_ID } };
    },
  };
  const engineExec: Pick<typeof exec, 'systemTools' | 'run'> = startup?.exec ?? (serverMode ? {
    systemTools,
    async run(spec) {
      if (spec.args?.join(' ') !== '--version') throw new Error('Expected the OpenCode version command');
      return {
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode(v2 ? `${version}\n` : '1.19.6\n'),
        stderr: new Uint8Array(),
        stdoutTruncated: false,
        stderrTruncated: false,
      };
    },
  } : exec);
  const hostExec: ExecService = { ...createUnavailablePluginServices().exec, ...engineExec, systemTools };
  const supervise = async (spec: ManagedServiceSpec): Promise<ManagedServiceHandle> => {
    const vendor = await startVendor(spec);
    if (!startup && !attachedResponse) return vendor;
    const processExit: PluginProcessResult = {
      termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
      stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
    };
    const exited = Promise.withResolvers<PluginProcessResult>();
    const child: PluginProcessHandle = {
      write: async () => {},
      closeStdin: async () => {},
      wait: () => exited.promise,
      async waitForExit() { return (await exited.promise).termination; },
      onOutput: () => ({ dispose() {} }),
      async dispose() {
        await vendor.dispose();
        exited.resolve(processExit);
      },
    };
    associateSupervisedPluginProcessHandleForHost(child, { pid: 24_001 });
    const spawnExec: ExecService = { ...hostExec, async spawn(request) {
      // The recording replaces the vendor server. Resolve and run the installed
      // fixture at this process boundary before it can stand in for that server.
      if (startup?.exec) await startup.exec.run({ executable: request.executable, args: ['--version'] });
      return child;
    } };
    const fetchVendor: typeof fetch = async input => {
      const url = new URL(String(input));
      const response = await vendor.request({ pathAndQuery: url.pathname + url.search });
      return new Response(response.body as ReadableStream<Uint8Array> | null, { status: response.status, headers: response.headers });
    };
    const owner = createManagedServicesOwner({
      dependencies: createUnavailableManagedServices().dependencies,
      resolveScope: scope => scope,
      registerRawForRedaction: () => {},
      resolveDeclaredSecret: async () => ({ value: null, revision: 'unset', isCurrent: async () => true }),
      fetch: fetchVendor,
      processSupervisorHost: createManagedServiceProcessSupervisorHost({
        reservePort: async host => ({ host, port: 4096, release: async () => {} }),
        fetch: fetchVendor,
      }),
    });
    try {
      const handle = await owner.bindScope({
        occurrenceId: 'engine-opencode',
        pluginId: 'happier.agent.opencode',
        contributionQualifiedId: 'happier.agent.opencode/agents/opencode',
        operationId: 'engine-startup',
        isOccurrenceCurrent: () => true,
      }, spawnExec).supervise({
        ...spec,
        // All health responses are immediate. Keep the negative fixture short.
        startupTimeoutMs: 300,
      });
      managedExits.set(vendor.server, async order => {
        const observed = Promise.withResolvers<void>();
        const observation = handle.observe(snapshot => {
          if (snapshot.state === 'unhealthy') observed.resolve();
        });
        try {
          if (order === 'connection first') await vendor.dispose();
          exited.resolve({ ...processExit, termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } } });
          await observed.promise;
          if (order === 'process first') await vendor.dispose();
        } finally {
          observation.dispose();
        }
      });
      return {
        ...vendor,
        ...(attachedResponse ? { request: (request: ManagedServiceRequest) => handle.request(request) } : {}),
        snapshot: () => handle.snapshot(),
        observe: listener => handle.observe(listener),
        waitUntilHealthy: options => handle.waitUntilHealthy(options),
        async dispose() {
          await owner.dispose();
          await child.dispose();
        },
      };
    } catch (error) {
      await owner.dispose();
      await child.dispose();
      throw error;
    }
  };
  const logger = { ...fixtureLogger, debug(message: string, fields?: Readonly<Record<string, unknown>>) {
    if (message === 'Unread OpenCode server event') unreadEvents.observe(fields?.type);
  } };
  const connectedAccounts = { getBinding: async () => null, watch(_purpose: string, listener: (event: Row) => void) {
    listener({ kind: 'resync', authorityChanged: false });
    return { dispose: () => undefined };
  } };
  await run({ agentId: 'opencode', cwd, runtime: await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
    agent: { id: 'opencode' }, signal: new AbortController().signal }), services: { exec: engineExec, logger, settings: unsetAccountSettings, storage, connectedAccounts, managedServices: { supervise } },
    configOptions: {
      ...(startup?.exec || serverMode === 'attached-v2' ? { opencodeCliGeneration: 'v2' } : {}),
      ...(serverMode === 'attached-stable' ? { opencodeCliGeneration: 'stable' } : {}),
      ...(serverMode?.startsWith('attached') ? { opencodeServerBaseUrl: baseUrl } : {}),
    },
    model: `${MODEL.providerID}/${MODEL.modelID}`, effort: 'high', effortOption: 'reasoning_effort', vendor: {
      prompts, steers, inventoryRequests, syntheticPosts, modelNotices, get stops() { return stops; }, get running() { return running; },
      async exitDuringAnswer(order) {
        const exit = managedExits.get(readTurn().server);
        if (!exit) throw new Error('Expected a supervised OpenCode server');
        await exit(order);
      },
      launchBackgroundShell(command) {
        const running = readTurn();
        const { sessionID, server } = running;
        const callID = nextId('call');
        const shellID = nextId('sh');
        const call = { sessionID, assistantMessageID: running.assistant.info.id, id: callID };
        const input = { command, background: true };
        const output = `Command moved to the background (shell ID: ${shellID}).`;
        const metadata = { status: 'running', shellID };
        backgroundShells.set(shellID, { server, sessionID, callId: callID, command });
        putPart(running, { type: 'tool', callID, tool: 'shell', state: { status: 'completed', input, output, metadata } });
        server.emit('session.tool.input.started', { ...call, name: 'shell' });
        server.emit('session.tool.called', { ...call, input, executed: false });
        server.emit('session.tool.success', { ...call, content: [{ type: 'text', text: output }], metadata, executed: false });
        return callID;
      },
      finishBackgroundShell(callId, { state, exit, signal, output }, delivery) {
        const entry = [...backgroundShells].find(([, shell]) => shell.callId === callId);
        if (!entry) throw new Error(`No OpenCode shell for ${callId}`);
        const [shellID, { server, sessionID, command }] = entry;
        // Match OpenCode 2.7.0's background job notification and inbox payload.
        const stdout = output ?? (exit === 0 ? '(no output, exit code 0)' : '(no output)');
        const exitNotice = signal === 'SIGTERM' && exit === undefined ? 'Exit code: 143 (SIGTERM)'
          : exit !== undefined && exit !== 0 ? `Exit code: ${exit}` : undefined;
        const body = state === 'cancelled' ? 'Cancelled'
          : state === 'error' ? 'Command failed' : [stdout, exitNotice].filter(Boolean).join('\n\n');
        const text = `<background-result kind="shell" id="${shellID}" state="${state}" command="${command}">\n${body}\n</background-result>`;
        const id = nextId('msg');
        const metadata = { source: 'shell', shellID, jobID: shellID, state,
          ...(state === 'completed' ? {
            ...(exit === undefined ? {} : { exit }), ...(signal === undefined ? {} : { signal }),
            truncated: false, outputLength: stdout.length,
          } : {}) };
        const user = store(server, sessionID, { role: 'synthetic', description: command, metadata }, [{ type: 'text', text }], id);
        if (delivery !== 'history-only') {
          server.emit('session.inbox.enqueued', { sessionID, inboxID: id,
            item: { type: 'synthetic', payload: { text, description: command, metadata }, delivery: 'steer' } });
        }
        backgroundShells.delete(shellID);
        if (delivery === 'wake') {
          server.emit('session.execution.started', { sessionID });
          server.emit('session.inbox.delivered', { sessionID, inboxID: id });
          turn = { server, sessionID, user, assistant: beginAnswer(server, sessionID, user, MODEL),
            model: MODEL, waiting: [], steered: [] };
        }
      },
      freeze() {
        const { server } = readTurn();
        let onStopRequested!: () => void;
        const stopRequested = new Promise<void>(resolve => { onStopRequested = resolve; });
        frozen = { server, onStopRequested };
        return { stopRequested, release: () => server.stop() };
      },
      say,
      async startManagedBrowse() {
        const spec = await resolveOpenCodeExternalSessionsManagedService({
          source: { kind: 'opencodeServer', managedEndpoint: true, directory: cwd },
          signal: new AbortController().signal,
          exec: hostExec,
        });
        if (!spec) throw new Error('Expected a Browse-owned OpenCode service');
        const service = await supervise(spec);
        try {
          await service.waitUntilHealthy();
          return service.snapshot();
        } finally {
          await service.dispose();
        }
      },
      holdNextMcpRegistration() {
        const requested = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        holdMcpRegistration = () => { requested.resolve(); return held.promise; };
        return { requested: requested.promise, release: held.resolve };
      },
      enableV2McpRegistration() {
        return mcpRegistrations ??= new Map();
      },
      holdNextHistoryRead() {
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const requested = new Promise<void>(resolve => {
          holdHistoryRead = () => { resolve(); return held; };
        });
        return { requested, release() { holdHistoryRead = undefined; release(); } };
      },
      reportUnreadEvents: unreadEvents.report,
      async replay(frames, onStop) {
        unreadEvents.start();
        if (recordedApproval) {
          const reply = await recordedApproval;
          recordedApproval = undefined;
          if (reply !== 'once') throw new Error(`OpenCode replied to the recorded permission with ${reply}`);
        }
        const running = readTurn();
        const recorded = fillRecording<{ type: string; properties: Row; data?: Row }>(frames, {
          conversation: running.sessionID, workspace: cwd, user: running.user.info.id, assistant: running.assistant.info.id,
          textPart: String(running.assistant.parts.find(part => part.type === 'text')?.id ?? ''),
          userPart: String(running.user.parts[0]?.id ?? ''), prompt: String(running.user.parts[0]?.text ?? ''),
        });
        const emit = () => {
          for (const { type, properties, data } of recorded) {
            const payload = v2 && data ? data : properties;
            if (type === 'permission.asked') {
              recordedApproval = new Promise(resolve => answers.set(payload.id as string, { request: payload, reply: resolve }));
            }
            if (v2 && data) {
              running.server.emit(type, data);
              continue;
            }
            if (type === 'message.updated') {
              const info = properties.info as Message['info'];
              const sessionID = info.sessionID as string;
              const messages = conversations.get(sessionID) ?? [];
              conversations.set(sessionID, messages);
              let message = messages.find(item => item.info.id === info.id);
              if (message) message.info = info;
              else {
                message = { info, parts: [] };
                messages.push(message);
              }
              if (sessionID === running.sessionID && info.role === 'assistant') running.assistant = message;
            } else if (type === 'message.part.updated') {
              const part = properties.part as Row;
              const message = conversations.get(part.sessionID as string)?.find(item => item.info.id === part.messageID);
              if (message) {
                const index = message.parts.findIndex(item => item.id === part.id);
                if (index < 0) message.parts.push(part);
                else message.parts[index] = part;
              }
            } else if (properties.sessionID === running.sessionID) {
              if (type === 'session.error') running.assistant.info.error = properties.error;
              if (type === 'session.status') status = properties.status as Row;
              if (type === 'session.idle') {
                status = { type: 'idle' };
                turn = null;
                for (const settle of running.waiting) settle(running.assistant);
              }
            }
            running.server.emit(type, properties);
          }
        };
        if (onStop) recordedStop = emit;
        else emit();
      },
      finishV2AtOutputLimit() {
        // Recorded in oc2-run-output-limit.wire.jsonl: the step ends with length before the execution fails.
        endTurn({ finish: 'length' }, { type: 'output-limit', message: 'Response still truncated after two output token limit continuations' });
      },
      failV2Execution(error) { endTurn({ finish: 'error', error }); },
      async readHistory({ pathAndQuery }) {
        const path = new URL(pathAndQuery, 'http://127.0.0.1:4096').pathname;
        if (path === '/api/info') return answer(null, 404);
        if (path === '/global/health') return answer({ healthy: true, version: '1.2.20' });
        const sessionInfo = (id: string, messages: Message[]) => ({ id, directory: cwd,
          time: { created: 1, updated: Math.max(1, ...messages.map(message => Number((message.info.time as Row).completed ?? 1))) } });
        if (path === '/experimental/session' || path === '/session') {
          return answer([...conversations].map(([id, messages]) => sessionInfo(id, messages)));
        }
        const [, area, id, action] = path.split('/');
        const messages = id && area === 'session' ? conversations.get(id) : undefined;
        if (!id || !messages) return answer(null, 404);
        return action === 'message' ? answer(messages)
          : action === undefined ? answer(sessionInfo(id, messages)) : answer(null, 404);
      },
      async finishTurn(steeredAnswer) {
        const running = readTurn();
        // A steered message is read after the current answer and gets one of its own.
        for (const user of running.steered.splice(0)) {
          closeAnswer(running, { finish: 'stop' });
          if (v2) running.server.emit('session.inbox.delivered', { sessionID: running.sessionID, inboxID: user.info.id });
          running.assistant = beginAnswer(running.server, running.sessionID, user, running.model);
          if (steeredAnswer !== undefined) await say(steeredAnswer);
        }
        endTurn({ finish: 'stop' });
      },
      async finishTurnAndDrainEvents() {
        const running = readTurn();
        await this.finishTurn();
        await drainEvents(running);
      },
      async startNativePromptAfterTurn(text, waitForHostTurn) {
        const running = readTurn();
        await this.finishTurn();
        if (waitForHostTurn) await waitForHostTurn();
        else await drainEvents(running);
        void prompt(running.server, running.sessionID, { parts: [{ type: 'text', text }] });
      },
      async askForTool({ name, input }, runAllowedTool) {
        const running = readTurn();
        const tool = v2 && name === 'Bash' ? 'shell' : name.toLowerCase();
        // OpenCode asks for every tool that changes files under one name.
        const permission = ['write', 'patch'].includes(tool) ? 'edit' : tool;
        const id = nextId('per');
        const callID = nextId('call');
        const helper = tool === (v2 ? 'subagent' : 'task');
        const { sessionID, server } = running;
        const messageID = running.assistant.info.id;
        const description = input.description;
        const resources = helper ? [v2 ? input.agent : input.subagent_type]
          : permission === 'edit' && 'filePath' in input ? [input.filePath] : Object.values(input);
        // OpenCode 1 asks with the call still pending; the next part update carries its arguments.
        const part = putPart(running, { type: 'tool', callID, tool,
          state: helper && !v2 ? { status: 'pending', input: {}, raw: '' } : { status: 'running', input } });
        const call = { sessionID, assistantMessageID: messageID, id: callID };
        if (v2) {
          server.emit('session.tool.input.started', { ...call, name: tool });
          if (helper) server.emit('session.tool.input.ended', call);
          server.emit('session.tool.called', { ...call, input, executed: false });
        }
        const request = v2
          ? { id, sessionID, action: permission, resources, save: helper ? resources : ['*'], source: { type: 'tool', messageID, id: callID } }
          : { id, sessionID, permission, patterns: resources, metadata: helper ? { description, subagent_type: input.subagent_type } : {},
            always: helper ? resources : ['*'], tool: { messageID, callID } };
        const [reply, message] = await new Promise<[string, string?]>(resolve => {
          answers.set(id, { request, reply: (...given) => resolve(given) });
          server.emit('permission.asked', request);
          if (helper && !v2) putPart(running, { id: part.id, state: { status: 'running', input } });
        });
        answers.delete(id);
        const allowed = reply !== 'reject';
        if (allowed) await runAllowedTool?.();
        // The helper identity is first known after the vendor receives Allow.
        const childId = helper && allowed ? nextId('ses') : undefined;
        const metadata = childId === undefined ? undefined : v2 ? { sessionID: childId } : { sessionId: childId };
        if (metadata) {
          if (v2) server.emit('session.tool.progress', { ...call, metadata });
          else putPart(running, { id: part.id, state: { status: 'running', input, metadata } });
        }
        const error = message ?? 'The user rejected permission to use this specific tool call.';
        putPart(running, { id: part.id, state: { input, ...(metadata ? { metadata } : {}),
          ...(allowed ? { status: 'completed', output: 'ok' } : { status: 'error', error }) } });
        if (v2) {
          if (allowed) server.emit('session.tool.success', { ...call, content: [{ type: 'text', text: 'ok' }], executed: false, ...(metadata ? { metadata } : {}) });
          else server.emit('session.tool.failed', { ...call, error: { type: 'permission.rejected', message: error }, executed: false });
        }
        // A plain refusal ends the turn; one with a reason lets the model go on.
        if (!allowed && message === undefined) endTurn({ finish: 'tool-calls' });
        else {
          closeAnswer(running, { finish: 'tool-calls' });
          running.assistant = beginAnswer(running.server, running.sessionID, running.user, running.model);
        }
        return reply === 'always' ? 'allowed from now on' : allowed ? 'allowed' : 'refused';
      },
      async askForm(fields) {
        const { server, sessionID } = readTurn();
        const id = nextId('frm');
        return await new Promise(resolve => {
          formReplies.set(id, resolve);
          server.emit('form.created', { form: { id, sessionID, fields } });
        });
      },
      async askQuestions(questions) {
        const running = readTurn();
        const id = nextId('que');
        const callID = nextId('call');
        // The call is there before its arguments are.
        const part = putPart(running, { type: 'tool', callID, tool: 'question', state: { status: 'pending', input: {}, raw: '' } });
        putPart(running, { id: part.id, state: { status: 'running', input: { questions } } });
        const labels = await new Promise<string[][] | null>(resolve => {
          questionAnswers.set(id, resolve);
          running.server.emit('question.asked', { id, sessionID: running.sessionID, questions, tool: { messageID: running.assistant.info.id, callID } });
        });
        putPart(running, { id: part.id, state: { input: { questions }, ...(labels
          ? { status: 'completed', title: `Asked ${questions.length} question`, metadata: { answers: labels },
            output: `User has answered your questions: ${questions.map(({ question }, index) => `"${question}"="${labels[index]!.join(', ')}"`).join(', ')}.` }
          : { status: 'error', error: 'The user dismissed this question' }) } });
        closeAnswer(running, { finish: 'tool-calls' });
        running.assistant = beginAnswer(running.server, running.sessionID, running.user, running.model);
        return labels;
      },
      refuseStart(reason) { refusal = reason; },
      holdNextCommandCatalog(until) { holdCommandCatalog = until; },
      loseNextAnswer() { answerLost = true; },
      dropNextPromptResponse() { dropPromptResponse = true; },
      failNextPromptWithServerError() { failPromptWithServerError = true; },
      refuseKey() { keyRefused = true; },
      retryV2Answer(error, attempt) {
        const running = readTurn();
        closeAnswer(running, { finish: 'error', error });
        running.server.emit('session.retry.scheduled', {
          sessionID: running.sessionID, assistantMessageID: running.assistant.info.id,
          attempt, at: Date.now(), error,
        });
        running.assistant = beginAnswer(running.server, running.sessionID, running.user, running.model);
      },
      rejectRequests(reason) { rejection = reason; },
      // OpenCode keeps such a turn open and tries again once the limit has passed.
      async hitUsageLimit() { setStatus(readTurn(), { ...LIMIT, next: Date.now() + 7_200_000 }); },
      holdStopEvents(untilNextAssistant) {
        heldStop = { turn: readTurn() };
        holdNextAssistant = untilNextAssistant;
      },
      async releaseStopEvents() {
        const stopped = heldStop;
        if (!stopped?.report) throw new Error('No OpenCode stop report to release');
        heldStop = undefined;
        stopped.report();
        await drainEvents(stopped.turn);
      },
      abortV1Answer() { endTurn({ error: V1_ABORT_ERROR }); },
      holdV2CancellationReportRequests() { holdCancellationReports = true; return heldCancellationReports; },
      openV2ChildModelRequest(sessionId, parentId = readTurn().sessionID, interruptible = true, options) {
        const { server } = readTurn();
        const abort = new AbortController();
        const child = { parentId, abort, interruption: interruptible ? options?.interruption : 'rejected' as const, receivedInterrupt: false };
        childModelRequests.set(sessionId, child);
        const revealInInventory = () => {
          if (!conversations.has(sessionId)) conversations.set(sessionId, []);
        };
        const announceCreation = () => {
          revealInInventory();
          server.emit('session.created', { sessionID: sessionId, parentID: parentId, agent: 'general', title: 'Helper' });
        };
        if (options?.discovery === 'inventory') revealInInventory();
        else if (options?.discovery !== 'held') announceCreation();
        server.emit('session.execution.started', { sessionID: sessionId });
        return {
          signal: abort.signal,
          receivedInterrupt: () => child.receivedInterrupt,
          revealInInventory,
          announceCreation,
          publishLaunch(callId) {
            const running = readTurn();
            const call = { sessionID: parentId, assistantMessageID: running.assistant.info.id, id: callId };
            const input = { description: 'Make a file', prompt: 'Write the file', agent: 'general' };
            const output = 'The subagent is working in the background.';
            const metadata = { sessionID: sessionId, status: 'running', truncated: false };
            server.emit('session.tool.input.started', { ...call, name: 'subagent' });
            server.emit('session.tool.called', { ...call, input, executed: false });
            server.emit('session.tool.progress', { ...call, metadata: { sessionID: sessionId, status: 'running' } });
            putPart(running, { type: 'tool', callID: callId, tool: 'subagent',
              state: { status: 'completed', input, output, metadata } });
            server.emit('session.tool.success', { ...call, content: [{ type: 'text', text: output }], metadata, executed: false });
            closeAnswer(running, { finish: 'tool-calls' });
            running.assistant = beginAnswer(server, running.sessionID, running.user, running.model);
          },
          async askForShell(input, runAllowedTool) {
            const user = store(server, sessionId, { role: 'user' }, []);
            const assistant = beginAnswer(server, sessionId, user, MODEL);
            const callId = nextId('toolu');
            const call = { sessionID: sessionId, assistantMessageID: assistant.info.id, id: callId };
            server.emit('session.tool.input.started', { ...call, name: 'shell' });
            server.emit('session.tool.input.ended', { ...call, text: JSON.stringify(input) });
            server.emit('session.tool.called', { ...call, input, executed: false });
            const id = nextId('per');
            const request = {
              id, sessionID: sessionId, action: 'shell', resources: [input.command], save: ['echo *'],
              source: { type: 'tool', messageID: assistant.info.id, id: callId },
            };
            const decision = await new Promise<string>(resolve => {
              answers.set(id, { request, reply: resolve });
              server.emit('permission.asked', request);
            });
            answers.delete(id);
            if (decision === 'once' || decision === 'always') await runAllowedTool();
            return decision;
          },
          finish(outcome, delivery) {
            if (delivery) server.disconnectEvents();
            abort.abort();
            if (delivery === 'after-removal') {
              conversations.delete(sessionId);
              return;
            }
            store(server, sessionId, { role: 'idle', outcome }, []);
            server.emit(`session.execution.${outcome}`, { sessionID: sessionId });
          },
          async exitProcess(order) {
            const exit = managedExits.get(server);
            if (!exit) throw new Error('Expected a supervised OpenCode server');
            abort.abort();
            await exit(order);
          },
        };
      },
      refuseFiles(by) { filesRefusedBy = by; }, get refusedFiles() { return refusedFiles; },
    } });
});
