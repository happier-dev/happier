import { describe, expect, it } from 'vitest';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import type { DisposableCodexAppServerClient } from '../../../plugins/codex/src/agent/runtime/appServer/client';
import { createCodexNativeEventFixture } from '../../../plugins/codex/src/agent/runtime/appServer/client.test-support';
import { createCodexNativeAppServerSessionRuntime } from '../../../plugins/codex/src/agent/runtime/appServer/native';
import { createCodexAppServerRuntime, startCodexAppServerRuntime } from '../../../plugins/codex/src/agent/runtime/appServer/runtime';
import { createReducer, reducer } from '../../../session-core/src/reducer/reducer';
import { normalizeRawMessage } from '../../../session-core/src/raw/normalize';
import { createSubagentToolPresenter } from '../../../session-core/src/tools/subagentToolPresentation';
import { projectRuntimeTranscriptEvent, type RuntimeTranscriptProjectionSession } from '../../../../apps/cli/src/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';

const PARENT_MODEL = 'gpt-6.3-astra';
const childTitle = createSubagentToolPresenter({
  getAgentCore: () => null, resolveSessionAgentId: () => 'codex', formatAgentLikeIdForDisplay: () => 'Codex',
  resolveExecutionRunBackendLabel: () => null, resolveExecutionRunTitle: () => '',
  describeEffectiveModelMode: () => ({ appliedModelId: PARENT_MODEL }),
  resolveSessionModelLabel: (_id, _metadata, modelId) => modelId,
  t: (_key, values) => `${values?.label ?? ''} Agent`,
});

// Only the Codex JSON-RPC transport and the transcript store are replaced. Event shapes: the v2 schema
// that Codex CLI 0.177.3 generates (`Thread.model`, `subAgentActivity`, `collabAgentToolCall`).
async function openSession() {
  const handlers = new Map<string, (params: unknown) => void | Promise<void>>();
  const nativeEvents = createCodexNativeEventFixture();
  const client: DisposableCodexAppServerClient = {
    onNativeEvent: nativeEvents.onNativeEvent,
    launchFeatures: { realtimeConversationAdvertised: false },
    async request(method) {
      if (method === 'thread/start') return { thread: { id: 'parent', model: PARENT_MODEL }, model: PARENT_MODEL };
      return method === 'turn/start' ? { turn: { id: 'parent-turn' } } : {};
    },
    notify: async () => {},
    registerNotificationHandler(method, handler) { handlers.set(method, handler); return () => handlers.delete(method); },
    registerRequestHandler: () => () => {}, onExit: () => () => {}, dispose: async () => {},
  };
  const runtime = createCodexAppServerRuntime({ happierSessionId: 'session', directory: '/workspace',
    host: { baseProcessEnv: {}, logger: { debug: () => {}, warn: () => {} }, createClient: async () => client } });
  const stored = new Map<string, { createdAt: number; raw: unknown }>();
  const live = createReducer();
  const normalize = (localId: string, row: { createdAt: number; raw: unknown }) => {
    const message = normalizeRawMessage(localId, localId, row.createdAt, row.raw);
    return message ? [message] : [];
  };
  const session: RuntimeTranscriptProjectionSession = {
    sessionId: 'session',
    enqueueAgentMessageCommitted: async (_provider, body, options) => {
      const row = { createdAt: options.createdAt ?? 1, raw: { role: 'agent', content: { type: 'acp', provider: 'codex', data: body }, meta: options.meta } };
      // A stored row that is written again reaches an open App as `message-updated`.
      const corrected = stored.has(options.localId) ? { isAuthoritativeUpdate: true as const } : {};
      stored.set(options.localId, row);
      reducer(live, normalize(options.localId, row).map((message) => ({ ...message, ...corrected })));
      return { persisted: true, delivered: true };
    },
  };
  let sequence = 0;
  let pending = Promise.resolve<unknown>(undefined);
  createCodexNativeAppServerSessionRuntime(runtime, 'session').watch((event) => {
    if (event.kind !== 'tool-call' && event.kind !== 'tool-result') return;
    const parsed = AgentSessionRuntimeEventSchema.parse({ ...event, sessionId: 'session', sequence: sequence++, emittedAtMs: 1_000 + sequence });
    pending = pending.then(() => projectRuntimeTranscriptEvent({ session, provider: 'codex', event: parsed }));
  });
  await startCodexAppServerRuntime(runtime);
  await runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
  const titles = (state: ReturnType<typeof createReducer>) => Object.fromEntries([...state.messages.values()].flatMap((message) => {
    const tool = message.tool;
    const threadId = tool?.name === 'SubAgent' ? (tool.input as { threadId?: string }).threadId : undefined;
    return tool && threadId ? [[threadId, childTitle({ tool: { ...tool, id: tool.id ?? undefined }, metadata: null }).title]] : [];
  }));
  return {
    notify: async (method: string, params: unknown) => {
      nativeEvents.publish(method, params);
      await handlers.get(method)?.(params);
    },
    async readTitles() {
      await pending;
      const reopened = createReducer();
      reducer(reopened, [...stored].flatMap(([localId, row]) => normalize(localId, row)));
      return { live: titles(live), reopened: titles(reopened) };
    },
    dispose: () => runtime.dispose(),
  };
}

const spawned = (id: string, model: string | null, agentNickname: string | null = null) =>
  ['thread/started', { thread: { id, parentThreadId: 'parent', model, agentNickname } }] as const;
const started = (id: string) => ['turn/started', { threadId: id, turn: { id: `${id}-turn` } }] as const;
const completed = (id: string) => ['turn/completed', { threadId: id, turn: { id: `${id}-turn`, status: 'completed' } }] as const;
const activity = (id: string, model: string | null, kind = 'started') => ['item/completed', { threadId: 'parent', turnId: 'parent-turn', item: {
  type: 'subAgentActivity', id: `${id}-${kind}`, kind, agentThreadId: id, agentPath: `/root/${id}`, model, reasoningEffort: 'high' } }] as const;
const spawnCall = (id: string, model: string) => ['item/completed', { threadId: 'parent', turnId: 'parent-turn', item: {
  type: 'collabAgentToolCall', id: `${id}-spawn`, tool: 'spawnAgent', status: 'completed', senderThreadId: 'parent',
  receiverThreadIds: [id], prompt: null, model, reasoningEffort: 'high', agentsStates: {} } }] as const;

describe('the model on a Codex child card', () => {
  it.each([
    { order: 'model with the thread', events: [spawned('a', 'gpt-6.2-sol'), spawned('b', 'gpt-6-luna'), started('b'), started('a')] },
    { order: 'model before start', events: [activity('a', 'gpt-6.2-sol'), activity('b', 'gpt-6-luna'), spawned('a', null), spawned('b', null), started('a'), started('b')] },
    { order: 'start before model', events: [spawned('a', null), started('a'), spawned('b', null), started('b'), activity('a', 'gpt-6.2-sol'), activity('b', 'gpt-6-luna')] },
    { order: 'second model first', events: [spawned('a', null), spawned('b', null), started('a'), started('b'), activity('b', 'gpt-6-luna'), activity('a', 'gpt-6.2-sol')] },
    { order: 'model on the completed spawn', events: [spawnCall('b', 'gpt-6-luna'), started('b'), spawnCall('a', 'gpt-6.2-sol'), started('a')] },
  ])('is the child\'s own, live and after reopening ($order)', async ({ events }) => {
    const session = await openSession();
    try {
      for (const [method, params] of [...events, activity('a', null, 'interacted'), completed('b'), completed('a')]) await session.notify(method, params);
      const expected = { a: 'gpt-6.2-sol Agent', b: 'gpt-6-luna Agent' };
      expect(await session.readTitles()).toEqual({ live: expected, reopened: expected });
    } finally { await session.dispose(); }
  });

  it('is the neutral Codex name when the child reports none, and a late model keeps the nickname', async () => {
    const session = await openSession();
    try {
      for (const [method, params] of [spawned('a', null), started('a'), spawned('b', null, 'Kepler'), started('b'), activity('b', 'gpt-6-luna')]) {
        await session.notify(method, params);
      }
      const expected = { a: 'Codex Agent', b: 'gpt-6-luna Kepler Agent' };
      expect(await session.readTitles()).toEqual({ live: expected, reopened: expected });
    } finally { await session.dispose(); }
  });
});
