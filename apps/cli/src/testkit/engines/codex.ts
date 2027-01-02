import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AgentExecutionRunConversationRuntimeV1, AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1,
  AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { WebSocket } from 'ws';
import { vi } from 'vitest';

import { withCodexNativeAttachFixture } from '../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support';
import { createCodexAgentRuntime } from '../../../../../packages/plugins/codex/src/agent/runtime/engine';
import { buildCodexCloudAuthFile } from '../../../../../packages/plugins/codex/src/agent/auth/services/openai/cloud/authFile';
import { fillRecording } from './recordings/fill';
import { createUnreadEventReport } from './recordings/unreadEvents';
import type { SimulatedEngine, VendorPrompt, WithSimulatedEngine } from './types';

// The native fixture owns TMPDIR. Keep its OS-user startup lock there.
vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: process.env.TMPDIR || actual.userInfo().homedir }) };
});

const MODEL = 'gpt-6.2-sol';
const DEFAULT_EFFORT = 'medium';
const CONNECTED_ACCOUNT_ID = 'fixture-codex-account';
const connectedAccountEnvironment = {
  // The flat child selection from serializeConnectedServiceChildSelections.
  HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
    kind: 'profile', serviceId: 'happier.agent.codex/openai-codex', profileId: 'fixture-profile',
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
  }]),
};
const readText = (input: unknown) => (Array.isArray(input) ? input : [])
  .flatMap((item: { type?: string; text?: string }) => item.type === 'text' ? [item.text ?? ''] : []).join('');

type CodexToolRequest = Parameters<SimulatedEngine['vendor']['askForTool']>[0] & { turnId?: string };

type CodexEngine = SimulatedEngine & {
  vendor: {
    holdInterruptResponse(release: Promise<void>): void;
    holdNextTurnStarted(release: Promise<void>): void;
    holdInterruptTerminal(): void;
    finishInterruptedTurn(): void;
    deferNextSteerEcho(response?: Promise<void>): Promise<void>;
    holdSteerBeforeHandling(release: Promise<void>): Promise<void>;
    askForTool(
      request: CodexToolRequest,
      runAllowedTool?: Parameters<SimulatedEngine['vendor']['askForTool']>[1],
    ): ReturnType<SimulatedEngine['vendor']['askForTool']>;
    permissionRequests(method: string): readonly Record<string, unknown>[];
    requestCommandApproval(params: Record<string, unknown>): Promise<unknown>;
    requestUserInput(questions: unknown[]): Promise<unknown>;
    setGoal(goal: Record<string, unknown>): Promise<unknown>;
    endConnection(): void;
    finishWithoutTerminal(): void;
    openChildModelRequest(threadId: string, turnId: string, interruptible: boolean): { aborted(): boolean; receivedInterrupt(): boolean; settle(): void };
    emitStdout(line: string): void;
    startGoalTurn(owner?: string): Promise<Readonly<{ settings: Record<string, unknown>; turnId: string; finish(): Promise<void> }>>;
    failTurn(message: string): void;
  };
};

/** Codex's app server, its default route, over its own JSON-RPC socket. */
export const withCodexEngine = (async (run: (engine: CodexEngine) => Promise<void>, observeThreadStart?: (params: Record<string, unknown>) => void,
  stdioMaxFrameBytes?: number, connectedAccount = false,
  fixtureOptions?: Pick<NonNullable<Parameters<typeof withCodexNativeAttachFixture>[1]>,
    'nativeVersion' | 'configRequirements' | 'initializeConfigWarning' | 'threadSettingsUpdateFailure' | 'dropSuccessfulThreadSettingsUpdateResponse' | 'beforeThreadSettingsUpdateResponse' | 'nativeProcessResult' | 'threadStartFailure' | 'reviewerUpdateFailure' | 'observer'
    | 'threadStartModel' | 'threadResumeModel' | 'configuredModel' | 'collaborationModeListResponse' | 'collaborationModeListFailure'
    | 'reportResumedCollaborationMode' | 'threadOpenFailure' | 'beforeConfigReadResponse' | 'onBackgroundTerminalsClean' | 'turnStartFailure' | 'goalRead' | 'goalSetEcho' | 'beforeGoalSetResponse'>
    & Readonly<{
      personalMcp?: boolean;
      sessionBridge?: boolean;
      observeSessionEvent?: (event: AgentSessionRuntimeEvent) => void;
    }>) => {
  let native: { socket: WebSocket; threadId: string; turnId: string } | null = null;
  let readThreadConfig: () => Record<string, unknown> | undefined = () => undefined;
  let calls = 0;
  let refusal: string | null = null;
  let answerLost = false;
  let activityBeforeRefusalAt = -1;
  let readTurnStarts: () => readonly Record<string, unknown>[] = () => [];
  let publishBeforeRefusal: () => void = () => {};
  let running = 0;
  let recordedApproval: { reply?: unknown } | undefined;
  const unreadEvents = createUnreadEventReport('Codex');
  let recordedStop: (() => void) | undefined;
  let completedBeforeInterrupt = false;
  let interruptResponse: Promise<void> | undefined;
  let nextTurnStarted: Promise<void> | undefined;
  let holdInterruptTerminal = false;
  let heldSteer: { release: Promise<void>; received(): void } | undefined;
  let deferredSteer: { response?: Promise<void>; sent(): void } | undefined;
  const recordedThreads = new Set<string>();
  const childModelRequests = new Map<string, { turnId: string; abort: AbortController; interruptible: boolean }>();
  await withCodexNativeAttachFixture(async ({ exec, launchEnvironment, directory, requests, emitNotification, startGoalTurn }) => {
    if (fixtureOptions?.personalMcp) {
      await writeFile(join(directory, 'config.toml'), '[mcp_servers.happier]\nurl = "http://127.0.0.1:49152/mcp"\n');
    }
    const codex = await createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '0.0.0' },
      agent: { id: 'codex' }, signal: new AbortController().signal });
    const authBytes = Buffer.from(JSON.stringify(buildCodexCloudAuthFile({
      accessToken: 'synthetic-engine-account', idToken: null, accountId: CONNECTED_ACCOUNT_ID,
      lastRefreshIso: '2026-10-22T00:00:00.000Z',
    })));
    const nativeHome = { root: directory, readFiles: async () => ({ 'auth.json': authBytes }) };
    const auth = { services: { refreshRuntimeAuth: async () => { throw new Error('Unexpected refresh'); } } };
    // The test Home supplies materialized credentials at the host's native auth ports.
    function open(request: AgentExecutionRunOpenRequest, host: AgentExecutionRunRuntimeContextV1): Promise<AgentExecutionRunConversationRuntimeV1>;
    function open(request: AgentSessionOpenRequest, host: AgentSessionRuntimeContext): Promise<AgentSessionRuntime>;
    function open(request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest, host: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1) {
      if (fixtureOptions?.sessionBridge) {
        request = {
          ...request,
          mcpServers: { happier: { command: process.execPath, args: ['fixture-bridge.cjs'] }, ...request.mcpServers },
        };
        if ('runId' in request) {
          // The Run host owns its launch environment independently of the Session test host.
          request = { ...request, launchEnvironment: { values: { ...request.launchEnvironment?.values, CODEX_HOME: directory },
            unset: request.launchEnvironment?.unset?.filter(key => key !== 'CODEX_HOME') ?? [] } };
        } else if (request.kind === 'create') {
          request = { ...request, startupInstructions: { v: 1, id: 'happier.coding_session_plan', revision: 1,
            instructions: 'Use mcp__happier__session_compact to compact the Session and mcp__happier__change_title to rename it.' } };
        }
      }
      if ('runId' in request && 'executionRun' in host && !connectedAccount) return codex.sessions.open(request, host);
      if ('sessionId' in request && host.session && !connectedAccount) {
        const opened = codex.sessions.open(request, host);
        const observe = fixtureOptions?.observeSessionEvent;
        return observe ? opened.then(session => ({
          ...session,
          watch: (listener: Parameters<AgentSessionRuntime['watch']>[0]) => session.watch(event => {
            observe(event);
            listener(event);
          }),
        })) : opened;
      }
      if (request.providerBinding) throw new Error('Expected native sign-in without a Provider binding');
      if ('runId' in request && 'executionRun' in host) {
        return codex.sessions.open({ ...request, launchEnvironment: {
          // Preserve the Run's account selection from the daemon. The fixture supplies the native home.
          values: { ...launchEnvironment.values, ...request.launchEnvironment?.values, CODEX_HOME: directory },
          unset: request.launchEnvironment?.unset?.filter(key => !Object.hasOwn(launchEnvironment.values, key)) ?? [],
        } }, { ...host, executionRun: { ...host.executionRun, services: { ...host.executionRun.services, nativeHome, auth } } });
      }
      if ('sessionId' in request && host.session) {
        return codex.sessions.open(request, { ...host, session: { ...host.session, services: { ...host.session.services, nativeHome, auth } } });
      }
      throw new Error('Unexpected Codex conversation scope');
    }
    const runtime = connectedAccount || fixtureOptions?.sessionBridge || fixtureOptions?.observeSessionEvent
      ? { ...codex, sessions: { ...codex.sessions, open } }
      : codex;
    const sent = (method: string) => requests.filter(request => request.method === method).map(request => request.params);
    readThreadConfig = () => sent('thread/start').at(-1)?.config as Record<string, unknown> | undefined;
    readTurnStarts = () => sent('turn/start');
    publishBeforeRefusal = () => emitNotification('turn/completed', {
      threadId: readTurnStarts().at(-1)?.threadId, turn: { id: 'unacknowledged-turn', status: 'completed' },
    });
    const readNative = () => { if (!native) throw new Error('Codex has not started a turn'); return native; };
    const requestNative = (method: string, params: Record<string, unknown>): Promise<unknown> => {
      const { socket } = readNative();
      const id = `request-${++calls}`;
      return new Promise(resolve => {
        const listen = (payload: unknown) => {
          const reply = JSON.parse(String(payload)) as { id?: unknown; result?: unknown };
          if (reply.id !== id) return;
          socket.off('message', listen);
          resolve(reply.result);
        };
        socket.on('message', listen);
        socket.send(JSON.stringify({ id, method, params }));
      });
    };
    const requestApproval = async (method: string, params: Record<string, unknown>) => {
      const result = await requestNative(method, params) as { decision?: unknown } | undefined;
      return result?.decision;
    };
    const endTurn = (turn: object) => {
      const [threadStart] = sent('thread/start');
      if (threadStart) observeThreadStart?.(threadStart);
      const { threadId, turnId } = readNative();
      emitNotification('turn/completed', { threadId, turn: { id: turnId, ...turn } });
    };
    const follow = <Start extends (...input: never[]) => Promise<{ wait(): Promise<unknown> }>>(start: Start) => (async (...input) => {
      const process = await start(...input);
      running += 1;
      void process.wait().then(() => { running -= 1; });
      return process;
    }) as Start;
    const processes: typeof exec = { ...exec, spawn: follow(exec.spawn), clients: { ...exec.clients, spawn: follow(exec.clients.spawn) } };
    await run({ agentId: 'codex', cwd: directory, runtime, env: launchEnvironment.values, model: MODEL, effort: 'high', effortOption: 'reasoning_effort',
      // Codex commands offer no lasting answer; a file change does.
      grantableTool: { name: 'Patch', input: { path: '/work/a.txt' } },
      services: { exec: processes, logger: {
        debug(message: string, fields?: Readonly<Record<string, unknown>>) {
          if (message === 'Unread Codex app-server event') unreadEvents.observe(fields?.type);
        },
        info() {}, warn() {}, error() {},
      } }, vendor: {
        permissionRequests: sent,
        endConnection() { readNative().socket.terminate(); },
        emitStdout(line) { readNative().socket.send(line); },
        async startGoalTurn(owner) {
          const { threadId } = readNative();
          if (owner !== undefined) emitNotification('thread/goal/updated', { threadId, goal: {
            threadId, objective: `Goal set by ${owner}`, status: 'active',
            tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1,
          } });
          const { settings, turnId } = startGoalTurn(threadId);
          return {
            settings,
            turnId,
            finish: async () => emitNotification('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } }),
          };
        },
        get prompts() {
          if (connectedAccount && readTurnStarts().length > 0 && !sent('account/login/start').some(params =>
            params.type === 'chatgptAuthTokens' && params.chatgptAccountId === CONNECTED_ACCOUNT_ID)) {
            throw new Error('Expected native Codex sign-in with the fixture Connected Account');
          }
          let resumed: string | null = null;
          return requests.flatMap(({ method, params }): VendorPrompt[] => {
            if (method === 'thread/resume') resumed = String(params.threadId);
            return method !== 'turn/start' ? [] : [{ text: readText(params.input), model: params.model as string ?? null,
              effort: params.effort as string ?? (connectedAccount ? null : DEFAULT_EFFORT), conversation: String(params.threadId), resumed,
              mode: (params.collaborationMode as { mode?: string } | undefined)?.mode,
              readOnlyWorkspace: params.permissions === ':read-only'
                || (params.sandboxPolicy as { type?: string } | undefined)?.type === 'readOnly' }];
          });
        },
        get steers() { return sent('turn/steer').map(params => readText(params.input)); },
        get stops() { return sent('turn/interrupt').length; }, get running() { return running; },
        holdInterruptResponse(release) { interruptResponse = release; },
        holdNextTurnStarted(release) { nextTurnStarted = release; },
        holdInterruptTerminal() { holdInterruptTerminal = true; },
        finishInterruptedTurn() { endTurn({ status: 'interrupted' }); },
        holdSteerBeforeHandling(release) {
          const received = Promise.withResolvers<void>();
          heldSteer = { release, received: received.resolve };
          return received.promise;
        },
        deferNextSteerEcho(response) {
          const sent = Promise.withResolvers<void>();
          deferredSteer = { ...(response ? { response } : {}), sent: sent.resolve };
          return sent.promise;
        },
        finishWithoutTerminal() { completedBeforeInterrupt = true; },
        openChildModelRequest(threadId, turnId, interruptible) {
          const abort = new AbortController();
          childModelRequests.set(threadId, { turnId, abort, interruptible });
          return {
            aborted: () => abort.signal.aborted,
            settle: () => emitNotification('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } }),
            receivedInterrupt: () => sent('turn/interrupt').some(params => params.threadId === threadId && params.turnId === turnId),
          };
        },
        async say(text, use) {
          const { threadId, turnId } = readNative();
          const item = { id: `message-${++calls}`, type: 'agentMessage', text };
          emitNotification('item/started', { threadId, turnId, item: { ...item, text: '' } });
          emitNotification('item/agentMessage/delta', { threadId, turnId, itemId: item.id, delta: text });
          emitNotification('item/completed', { threadId, turnId, item });
          if (!use) return;
          const usage = { inputTokens: use.input, cachedInputTokens: 0, outputTokens: use.output, reasoningOutputTokens: 0, totalTokens: use.input + use.output };
          const responseId = `response-${calls}`;
          if (!sent('thread/start').at(-1)?.ephemeral) {
            const rollout = join(directory, 'sessions');
            await mkdir(rollout, { recursive: true });
            const counters = { input_tokens: use.input, cached_input_tokens: 0, output_tokens: use.output,
              reasoning_output_tokens: 0, total_tokens: use.input + use.output };
            const records = [
              ...(!recordedThreads.has(threadId) ? [{ type: 'session_meta', payload: { id: threadId, cwd: directory } }] : []),
              { type: 'turn_context', payload: { turn_id: turnId, model: MODEL } },
              use.cumulativeOnly
                ? { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: counters } } }
                : { type: 'token_usage_record', payload: { thread_id: threadId, turn_id: turnId, response_id: responseId, usage: counters } },
            ];
            await appendFile(join(rollout, `rollout-${threadId}.jsonl`),
              records.map(record => JSON.stringify({ ...record, timestamp: new Date().toISOString() }) + '\n').join(''));
            recordedThreads.add(threadId);
          }
          if (!use.cumulativeOnly) emitNotification('rawResponse/completed', { threadId, turnId, responseId, usage });
          emitNotification('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total: usage, last: usage, modelContextWindow: 200_000 } });
        },
        async finishTurn() { endTurn({ status: 'completed' }); },
        failTurn(message) { endTurn({ status: 'failed', error: { message } }); },
        async askForTool({ name, input, turnId: requestTurnId }: CodexToolRequest, runAllowedTool) {
          const { threadId, turnId } = readNative();
          const approvalTurnId = requestTurnId ?? turnId;
          const itemId = `${name === 'Patch' ? 'change' : 'command'}-${calls + 1}`;
          if (name === 'Patch') {
            emitNotification('item/started', { threadId, turnId: approvalTurnId, item: { id: itemId, type: 'fileChange', status: 'inProgress',
              changes: [{ path: input.path, kind: { type: 'update' }, diff: itemId }] } });
          }
          const decision = await (name === 'Patch'
            ? requestApproval('item/fileChange/requestApproval', { threadId, turnId: approvalTurnId, itemId })
            : requestApproval('item/commandExecution/requestApproval', { threadId, turnId: approvalTurnId, itemId,
              command: input.command, cwd: directory,
              // What Codex 0.180.0 lists for a command; it takes `decline` all the same.
              availableDecisions: ['accept', 'cancel'] }));
          // `decline` leaves the turn running; `cancel` interrupts it.
          if (decision === 'cancel') endTurn({ status: 'interrupted' });
          if (decision === 'accept' || decision === 'acceptForSession') await runAllowedTool?.();
          return decision === 'acceptForSession' ? 'allowed from now on' : decision === 'accept' ? 'allowed' : 'refused';
        },
        requestCommandApproval(params) {
          const { threadId, turnId } = readNative();
          const [filled] = fillRecording<Record<string, unknown>>([params], {
            conversation: threadId, turn: turnId, workspace: directory,
          });
          return requestApproval('item/commandExecution/requestApproval', filled!);
        },
        requestUserInput(questions) {
          const { threadId, turnId } = readNative();
          return requestNative('item/tool/requestUserInput', { threadId, turnId, itemId: 'native-question', questions });
        },
        setGoal(goal) {
          const { threadId } = readNative();
          return requestNative('thread/goal/set', { threadId, ...goal });
        },
        refuseStart(reason) { refusal = reason || null; },
        loseNextAnswer(activityBeforeRefusal) {
          if (activityBeforeRefusal) activityBeforeRefusalAt = readTurnStarts().length + 1;
          else answerLost = true;
        },
        async replay(frames, onStop) {
          unreadEvents.start();
          if (recordedApproval) {
            const approval = recordedApproval;
            await vi.waitFor(() => { if (approval.reply !== 'accept') throw new Error('The recorded command was not approved'); });
            recordedApproval = undefined;
          }
          const { socket, threadId, turnId } = readNative();
          const recorded = fillRecording<{ id?: number | string; method: string; params: Record<string, unknown> }>(
            frames, { conversation: threadId, turn: turnId, workspace: directory },
          );
          if (onStop) {
            recordedStop = () => {
              for (const { method, params } of recorded) emitNotification(method, params);
            };
            return;
          }
          for (const frame of recorded) {
            if (frame.id === undefined) {
              emitNotification(frame.method, frame.params);
              continue;
            }
            const approval: { reply?: unknown } = {};
            recordedApproval = approval;
            const listen = (payload: unknown) => {
              const reply = JSON.parse(String(payload)) as { id?: unknown; result?: { decision?: unknown } };
              if (reply.id !== frame.id) return;
              socket.off('message', listen);
              approval.reply = reply.result?.decision;
            };
            socket.on('message', listen);
            socket.send(JSON.stringify(frame));
          }
        },
        reportUnreadEvents: unreadEvents.report,
        async hitUsageLimit() {
          endTurn({ status: 'failed', error: { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' } });
        },
      } });
  }, {
    ...(stdioMaxFrameBytes === undefined ? {} : { stdioMaxFrameBytes }),
    ...(connectedAccount ? { processEnv: connectedAccountEnvironment,
      accountRead: () => ({ account: { type: 'chatgpt', planType: 'plus' } }) } : {}),
    threadStartModel: MODEL, threadResumeModel: MODEL,
    modelListResponse: { data: [{ id: MODEL, model: MODEL, displayName: 'GPT-6.2 Sol', isDefault: true, defaultReasoningEffort: DEFAULT_EFFORT,
      supportedReasoningEfforts: ['low', 'medium', 'high'].map(reasoningEffort => ({ reasoningEffort, description: '' })) }], nextCursor: null },
    // Codex 0.180.0 with a loopback model provider and no signed-in Account.
    collaborationModeListResponse: { data: [
      { name: 'Plan', mode: 'plan', model: null, reasoning_effort: 'medium' },
      { name: 'Default', mode: 'default', model: null, reasoning_effort: null },
    ] },
    ...fixtureOptions,
    get dropSuccessfulThreadSettingsUpdateResponse() { return fixtureOptions?.dropSuccessfulThreadSettingsUpdateResponse; },
    get threadSettingsUpdateFailure() { return fixtureOptions?.threadSettingsUpdateFailure; },
    get collaborationModeListFailure() { return fixtureOptions?.collaborationModeListFailure; },
    get threadStartFailure() {
      if (fixtureOptions?.personalMcp && readThreadConfig()?.['mcp_servers.happier.command']) {
        // Codex 0.177.3 merges thread config with the user's TOML before validating transport.
        return { code: -32600, message: 'failed to load configuration: url is not supported for stdio in mcp_servers.happier' };
      }
      return fixtureOptions?.threadStartFailure ?? (refusal === null ? undefined : { code: -32000, message: refusal });
    },
    get disconnectBeforeTurnStartResponse() { const lost = answerLost; answerLost = false; return lost; },
    async beforeTurnStartResponse() {
      if (readTurnStarts().length === activityBeforeRefusalAt) publishBeforeRefusal();
    },
    beforeTurnInterruptResponse: () => interruptResponse ?? Promise.resolve(),
    get turnStartFailure() {
      // The pre-ack frame and RPC error pair from runtime.temporaryRecoverable.test.ts.
      if (readTurnStarts().length === activityBeforeRefusalAt) {
        return { code: -32000, message: "model 'gpt-6.1-sol' is not enabled in rustponsesapi" };
      }
      return undefined;
    },
    async beforeTurnSteerRequest() {
      const held = heldSteer;
      heldSteer = undefined;
      if (!held) return;
      held.received();
      await held.release;
    },
    // The app server confirms a steer with the message it added to the turn.
    async beforeTurnSteerResponse({ socket, params }) {
      if (deferredSteer) { await deferredSteer.response; return; }
      socket.send(JSON.stringify({ method: 'item/completed', params: {
        threadId: params.threadId, turnId: params.expectedTurnId, item: { id: `steer-${++calls}`, type: 'userMessage',
          clientId: params.clientUserMessageId, content: params.input },
      } }));
    },
    onTurnSteerResponse() {
      deferredSteer?.sent();
      deferredSteer = undefined;
    },
    turnStartsOnNotification: true,
    async onTurnStart({ socket, params, turnId, emitNotification }) {
      const threadId = String(params.threadId);
      native = { socket, threadId, turnId };
      const held = nextTurnStarted;
      nextTurnStarted = undefined;
      if (held) await held;
      if (socket.readyState === socket.OPEN) {
        emitNotification('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } });
      }
    },
    turnCompletedBeforeInterrupt: () => {
      const completed = completedBeforeInterrupt;
      completedBeforeInterrupt = false;
      return completed;
    },
    onChildTurnInterrupt: ({ threadId, turnId }) => {
      const child = typeof threadId === 'string' ? childModelRequests.get(threadId) : undefined;
      if (!child) return undefined;
      if (child.turnId !== turnId || !child.interruptible) {
        return { error: { code: -32600, message: 'no active turn to interrupt' } };
      }
      child.abort.abort();
      return {};
    },
    onTurnInterrupt: ({ threadId }) => {
      if (typeof threadId === 'string' && childModelRequests.has(threadId)) return true;
      if (threadId !== native?.threadId) return false;
      const replay = recordedStop;
      recordedStop = undefined;
      replay?.();
      return holdInterruptTerminal || replay !== undefined;
    },
  });
}) satisfies (run: Parameters<WithSimulatedEngine>[0], observeThreadStart?: (params: Record<string, unknown>) => void) => Promise<void>;

export const withConnectedCodexEngine: WithSimulatedEngine = run => withCodexEngine(run, undefined, undefined, true);
