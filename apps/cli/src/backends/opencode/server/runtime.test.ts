import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MessageBuffer } from '@/ui/ink/messageBuffer';
import {
  ProviderPromptSubmissionRejectedBeforeEffectError,
  ProviderPromptSubmissionUnconfirmedError,
  type ProviderPromptWithMeta,
} from '@/agent/runtime/providerPromptSubmission';
import { buildChangeTitleInstruction } from '@/agent/runtime/changeTitleInstruction';
import { logger } from '@/ui/logger';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import {
  CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS,
  resetConnectedServiceRuntimeAuthFailureReportDedupeForTests,
} from '@/daemon/connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import { configuration, reloadConfiguration } from '@/configuration';
import { createDeferred } from '@/testkit/async/deferred';

import {
  buildOpenCodeRetryStatusError,
  createOpenCodeServerRuntime as createOpenCodeServerRuntimeProduction,
  OPENCODE_CONNECTED_AUTH_NOT_MATERIALIZED_CODE,
} from './runtime';
import { normalizeOpenCodeV2Event } from './openCodeV2EventAdapter';
import { projectOpenCodeSessionMcpServers } from './openCodeMcpToolNames';
import { isTerminalOpenCodeToolPartStatus } from './runtime/createOpenCodeForegroundToolTracker';
import { OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE } from './runtime/createOpenCodeManagedServerTurnInterruptionSupervisor';
import {
  OPENCODE_CONNECTED_SERVICE_SELECTION_IDENTITY_ENV,
  resolveOpenCodeManagedServerLaunchFingerprint,
} from './openCodeManagedServerEnv';
import {
  OPEN_CODE_BROKER_SELECTIONS_ENV,
  OPEN_CODE_BROKER_STATE_PATH_ENV,
  OPEN_CODE_BROKER_LOAD_NONCE_ENV,
  ensureOpenCodeBrokerPluginAssets,
  serializeOpenCodeBrokerSelections,
} from '../brokerPlugin';
import type { OpenCodeManagedServerIdentity, OpenCodeManagedServerIdentityChange } from './openCodeManagedServerIdentity';
import {
  createOpenCodeServerRuntimeClient,
  type OpenCodeGlobalEventDelivery,
  type OpenCodeMcpStatus,
  type OpenCodeServerRuntimeClient,
} from './client';
import {
  resolveSharedManagedOpenCodeServerBaseUrl,
  type SharedManagedOpenCodeServerState,
} from './sharedManagedServer';
import type { OpenCodeGlobalEvent } from './types';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/ProviderEnforcedPermissionHandler';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import type { AgentState } from '@/api/types';

const mockNotifyDaemonConnectedServiceRuntimeAuthFailure = vi.hoisted(() => vi.fn(async () => ({})));
const mockQueryDaemonOpenCodeBrokerLoadHandshake = vi.hoisted(() => vi.fn());
vi.mock('@/daemon/controlClient', () => ({
  notifyDaemonConnectedServiceRuntimeAuthFailure: mockNotifyDaemonConnectedServiceRuntimeAuthFailure,
  queryDaemonOpenCodeBrokerLoadHandshake: mockQueryDaemonOpenCodeBrokerLoadHandshake,
}));

function createScheduledRuntimeAuthRecoveryReport(input: Readonly<{ includeTranscriptEvent?: boolean }> = {}) {
  const diagnostic = {
    code: 'recovery_retry_scheduled',
    failurePhase: 'runtime_auth_recovery',
    source: 'runtime_auth_recovery',
    serviceId: 'openai',
    profileId: 'primary',
    groupId: 'team-pool',
    retryable: true,
    suggestedActions: [],
    diagnostics: { runtimeFailureKind: 'usage_limit' },
  };
  const transcriptEvent = {
    type: 'connected-service-runtime-auth-recovery',
    status: 'retry_scheduled',
    serviceId: 'openai',
    profileId: 'primary',
    groupId: 'team-pool',
    nextRetryAtMs: 1_700_000_100_000,
    terminal: false,
    diagnostic,
  };
  return {
    ok: true,
    result: {
      status: 'recovery_retry_scheduled',
      recovery: {
        status: 'scheduled',
        retryable: true,
        nextRetryAtMs: 1_700_000_100_000,
      },
      uxDiagnostic: diagnostic,
      ...(input.includeTranscriptEvent === false ? {} : { transcriptEvent }),
    },
  };
}

function createFakePermissionHandler() {
  return {
    handleToolCall: vi.fn(async () => ({ decision: 'approved' as const })),
  } satisfies Pick<ProviderEnforcedPermissionHandler, 'handleToolCall'>;
}

function createOpenCodeServerRuntime(
  params: Omit<Parameters<typeof createOpenCodeServerRuntimeProduction>[0], 'happierMcpAdmission'>
    & Partial<Pick<Parameters<typeof createOpenCodeServerRuntimeProduction>[0], 'happierMcpAdmission'>>,
  deps?: Parameters<typeof createOpenCodeServerRuntimeProduction>[1],
): ReturnType<typeof createOpenCodeServerRuntimeProduction> {
  const happierMcpAdmission = params.happierMcpAdmission ?? { kind: 'required' as const };
  const mcpServers = params.happierMcpAdmission === undefined && Object.keys(params.mcpServers).length === 0
    ? createReadyMcpServers()
    : params.mcpServers;
  return createOpenCodeServerRuntimeProduction({
    ...params,
    mcpServers,
    happierMcpAdmission,
  }, deps);
}

type OpenCodeRuntimePromptHarness = Readonly<{
  sendPromptWithMeta(params: ProviderPromptWithMeta): Promise<void>;
}>;

function sessionMcpName(sessionId: string, serverName: string): string {
  const projection = projectOpenCodeSessionMcpServers(sessionId, { [serverName]: { command: process.execPath } });
  return projection.registrations[0]!.projectedName;
}

function createReadyMcpServers() {
  return {
    happier: {
      command: process.execPath,
      args: ['--version'],
    },
  };
}

type OpenCodePromptAsyncCall = Parameters<OpenCodeServerRuntimeClient['sessionPromptAsync']>[0];

type FakeManagedServerIdentity = {
  baseUrl: string;
  pid: number;
  startedAtMs: number;
  generationKey: string;
};

function createFakeClient(opts: Readonly<{
  emitServerConnectedOnSubscribe?: boolean;
}> = {}) {
  let onEvent: ((evt: OpenCodeGlobalEvent, delivery: OpenCodeGlobalEventDelivery) => void) | null = null;
  let directoryOverride: string | null = null;
  let statusType: string = 'idle';
  let managedServerIdentity: FakeManagedServerIdentity | null = {
    baseUrl: 'http://127.0.0.1:7777',
    pid: 4242,
    startedAtMs: 1,
    generationKey: 'gen-initial',
  };
  const clientBase = {
    supportsInFlightSteer: vi.fn(() => true),
    getApiGeneration: vi.fn<OpenCodeServerRuntimeClient['getApiGeneration']>(async () => 'v2'),
    sessionList: vi.fn(async () => ([] as unknown[])),
    sessionCreate: vi.fn<OpenCodeServerRuntimeClient['sessionCreate']>(async () => ({ id: 'ses_1' })),
    sessionGet: vi.fn(async ({ sessionId }: { sessionId: string }) => ({ id: sessionId })),
    sessionUpdate: vi.fn(async ({ sessionId }: { sessionId: string }) => ({ id: sessionId })),
    sessionSetModel: vi.fn<OpenCodeServerRuntimeClient['sessionSetModel']>(async () => {}),
    sessionSetAgent: vi.fn<OpenCodeServerRuntimeClient['sessionSetAgent']>(async () => {}),
    sessionMessageGet: vi.fn<OpenCodeServerRuntimeClient['sessionMessageGet']>(async () => null),
    sessionMessagesList: vi.fn(async (_params: { sessionId: string }) => ([] as unknown[])),
    sessionDiff: vi.fn(async () => ([] as unknown[])),
    sessionPromptAsync: vi.fn<OpenCodeServerRuntimeClient['sessionPromptAsync']>(async (opts) => {
      opts?.beforePostCheck?.();
      opts?.onBeforePost?.();
    }),
    sessionCommand: vi.fn<OpenCodeServerRuntimeClient['sessionCommand']>(async (opts) => {
      opts?.beforePostCheck?.();
    }),
    sessionSummarize: vi.fn(async (_input?: unknown) => {}),
    sessionAbort: vi.fn(async (_input?: unknown) => {}),
    sessionFork: vi.fn(async () => ({ id: 'ses_fork' })),
    sessionTodo: vi.fn(async () => ([] as unknown[])),
    sessionStatusList: vi.fn(async () => ({ ses_1: { type: statusType } })),
    setDirectoryOverride: vi.fn((next: string) => {
      const changed = directoryOverride !== null && directoryOverride !== next;
      directoryOverride = next;
      return changed;
    }),
    globalConfigGet: vi.fn(async () => ({ model: 'openai/gpt-5.2' })),
    agentsList: vi.fn(async () => ([{ name: 'build', description: 'Build agent' }])),
    appSkills: vi.fn(async () => ([] as unknown[])),
    appCommands: vi.fn(async () => ([] as unknown[])),
    providersList: vi.fn(async () => ([
      {
        id: 'openai',
        env: ['OPENAI_API_KEY'],
        models: ({
          'gpt-5.2': {
            id: 'gpt-5.2',
            name: 'GPT-5.2',
            status: 'active',
            capabilities: { toolcall: true, reasoning: true, input: { text: true, contextWindow: 400000 } },
            variants: {
              low: { reasoningEffort: 'low' },
              medium: { reasoningEffort: 'medium' },
              high: { reasoningEffort: 'high' },
            },
          },
        }) as Record<string, unknown>,
      },
    ])),
    mcpAdd: vi.fn(async (_input?: unknown): Promise<OpenCodeMcpStatus> => ({ status: 'connected' })),
    mcpDisconnect: vi.fn(async (_input?: unknown) => {}),
    questionReply: vi.fn(async () => true),
    questionReject: vi.fn(async () => true),
    questionList: vi.fn(async () => ([] as unknown[])),
    permissionReply: vi.fn(async () => true),
    permissionList: vi.fn(async () => ([] as unknown[])),
    subscribeGlobalEvents: vi.fn(async ({ onEvent: cb }: {
      sessionId?: string | null;
      signal: AbortSignal;
      onEvent: (evt: OpenCodeGlobalEvent, delivery: OpenCodeGlobalEventDelivery) => void;
    }) => {
      onEvent = cb;
      if (opts.emitServerConnectedOnSubscribe !== false) {
        cb({
          directory: '/tmp',
          payload: { type: 'server.connected', properties: {} },
        }, { provenance: 'connection-boundary', connectionGeneration: 1 });
      }
    }),
    getManagedServerIdentity: () => managedServerIdentity as any,
    dispose: vi.fn(async (_input?: unknown) => {}),
    // Real OpenCode SSE subscribers do not await the callback return value.
    __emit: async (evt: OpenCodeGlobalEvent, delivery: OpenCodeGlobalEventDelivery = { provenance: 'accepted-live', connectionGeneration: 1 }) => {
      onEvent?.(evt, delivery);
    },
    // Released V2 serves every durable and ephemeral frame on one authoritative stream.
    __emitLive: async (evt: OpenCodeGlobalEvent) => {
      onEvent?.(evt, { provenance: 'accepted-live', connectionGeneration: 1 });
    },
    __setStatusType: (next: string) => {
      statusType = next;
    },
    __getDirectoryOverride: () => directoryOverride,
    __setManagedServerIdentity: (next: FakeManagedServerIdentity | null) => {
      managedServerIdentity = next;
    },
  };
  const client = Object.assign(clientBase, {
    sessionMessagesListRaw: vi.fn(async (params: { sessionId: string }) => await clientBase.sessionMessagesList(params)),
  }) satisfies OpenCodeServerRuntimeClient & {
    __emit: (evt: OpenCodeGlobalEvent, delivery?: OpenCodeGlobalEventDelivery) => Promise<void>;
    __emitLive: (evt: OpenCodeGlobalEvent) => Promise<void>;
    __setStatusType: (next: string) => void;
    __getDirectoryOverride: () => string | null;
    __setManagedServerIdentity: (next: FakeManagedServerIdentity | null) => void;
  };

  return client;
}

function readOpenCodePromptAsyncCall(
  client: ReturnType<typeof createFakeClient>,
  index: number,
): OpenCodePromptAsyncCall {
  const call = client.sessionPromptAsync.mock.calls[index];
  if (!call) {
    throw new Error(`Expected sessionPromptAsync call ${index}`);
  }
  return call[0];
}

function useCompletedProviderErrorInventory(
  client: ReturnType<typeof createFakeClient>,
  error: unknown,
  messageId = 'msg_completed_provider_error',
): void {
  const promptMessageId = readOpenCodePromptAsyncCall(client, 0).messageId;
  if (!promptMessageId) throw new Error('Expected prompt_async to include the current user message id');
  client.sessionMessagesList = vi.fn(async () => [
    {
      info: { id: promptMessageId, role: 'user', sessionID: 'ses_1', time: { created: 10 } },
      parts: [{ id: `part_${promptMessageId}`, type: 'text', text: 'hello' }],
    },
    {
      info: {
        id: messageId,
        role: 'assistant',
        sessionID: 'ses_1',
        parentID: promptMessageId,
        time: { created: 11, completed: 12 },
        error,
      },
      parts: [],
    },
  ]);
}

type ExactParentAssistantInventoryEntry = Readonly<{
  id: string;
  createdAtMs: number;
  completedAtMs: number;
  finish?: string;
  error?: unknown;
  text?: string;
}>;

function buildExactParentAssistantInventory(input: Readonly<{
  promptMessageId: string;
  assistants: ReadonlyArray<ExactParentAssistantInventoryEntry>;
}>): unknown[] {
  return [
    {
      info: { id: input.promptMessageId, role: 'user', sessionID: 'ses_1', time: { created: 10 } },
      parts: [{ id: `part_${input.promptMessageId}`, type: 'text', text: 'hello' }],
    },
    ...input.assistants.map((assistant) => ({
      info: {
        id: assistant.id,
        role: 'assistant',
        sessionID: 'ses_1',
        parentID: input.promptMessageId,
        time: { created: assistant.createdAtMs, completed: assistant.completedAtMs },
        ...(assistant.finish ? { finish: assistant.finish } : {}),
        ...(assistant.error === undefined ? {} : { error: assistant.error }),
      },
      parts: assistant.text
        ? [{
            id: `part_${assistant.id}`,
            type: 'text',
            sessionID: 'ses_1',
            messageID: assistant.id,
            text: assistant.text,
          }]
        : [],
    })),
  ];
}

function createFakeSession(sessionId = 'happy_sess_opencode') {
  const meta: Record<string, unknown> = {};
  let lastSeq = 0;
  return {
    sessionId,
    keepAlive: vi.fn(),
    sendAgentMessage: vi.fn(),
    sendSessionEvent: vi.fn(),
    sessionTurnLifecycle: {
      observeProviderTurnEvent: vi.fn(),
      beginTurn: vi.fn(async () => ({ turnId: 'session-turn-1' })),
      attachProviderTurnId: vi.fn(async (_input?: unknown) => {}),
      appendTranscriptAnchors: vi.fn(async (_input?: unknown) => {}),
      completeTurn: vi.fn(async (_input?: unknown) => {}),
      failTurn: vi.fn(async (_input?: unknown) => {}),
      cancelTurn: vi.fn(async (_input?: unknown) => {}),
      endSession: vi.fn(async (_input?: unknown) => {}),
      markRollbackEligible: vi.fn(async (_input?: unknown) => {}),
      markRolledBack: vi.fn(async (_input?: unknown) => {}),
    },
    sendUserTextMessageCommitted: vi.fn(async (_input?: unknown) => {}),
    sendAgentMessageCommitted: vi.fn(async (_input?: unknown) => {}),
    fetchCommittedTranscriptIdentitySnapshot: vi.fn(async (): Promise<import('@/api/session/transcriptQueries').CommittedTranscriptIdentitySnapshot> => ({
      complete: true,
      rows: [],
    })),
    ensureMetadataSnapshot: vi.fn(async () => ({ ok: true })),
    setRuntimeWorkingDirectory: vi.fn(),
    getMetadataSnapshot: () => meta,
    updateMetadata: vi.fn(async (updater: (prev: any) => any) => {
      const next = updater(meta);
      if (next === meta) return;
      Object.keys(meta).forEach((k) => delete meta[k]);
      Object.assign(meta, next);
    }),
    getLastObservedMessageSeq: () => lastSeq,
    __setLastObservedMessageSeq: (value: number) => {
      lastSeq = value;
    },
    __getMetadata: () => meta,
  } as any;
}

type CommittedTranscriptBody = Readonly<Record<string, unknown> & {
  type?: 'message' | 'thinking';
  message?: string;
  text?: string;
  sidechainId?: string | null;
}>;

type CommittedTranscriptMeta = Readonly<Record<string, unknown> & {
  happierStreamKey?: string;
  happierStreamSegmentV1?: Record<string, unknown>;
  importedFrom?: string;
  remoteSessionId?: string;
}>;

type CommittedTranscriptRow = Readonly<{
  provider: unknown;
  body: CommittedTranscriptBody;
  localId: string | undefined;
  meta: CommittedTranscriptMeta;
  callOrder: number | undefined;
}>;

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function readOptionalRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function getCommittedTranscriptRows(
  session: ReturnType<typeof createFakeSession>,
  opts?: { type?: 'message' | 'thinking'; sidechainId?: string | null },
): CommittedTranscriptRow[] {
  const rows = (session.sendAgentMessageCommitted as any).mock.calls
    .map((call: any[], index: number) => ({
      provider: call?.[0],
      body: (call?.[1] ?? {}) as CommittedTranscriptBody,
      localId: readOptionalString(call?.[2]?.localId),
      meta: (call?.[2]?.meta ?? {}) as CommittedTranscriptMeta,
      callOrder: (session.sendAgentMessageCommitted as any).mock.invocationCallOrder?.[index],
    })) as CommittedTranscriptRow[];
  return rows
    .filter((row) => (opts?.type ? row.body.type === opts.type : true))
    .filter((row) => (opts?.sidechainId !== undefined ? (row.body.sidechainId ?? null) === opts.sidechainId : true));
}

async function flushTranscriptCommitMicrotasks(): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
}

function withEnvForTest(values: Record<string, string | undefined>): () => void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  return () => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

function observePromiseSettlement<T>(promise: Promise<T>) {
  const state: { status: 'pending' | 'resolved' | 'rejected'; error?: unknown } = { status: 'pending' };
  void promise.then(
    () => {
      state.status = 'resolved';
    },
    (error: unknown) => {
      state.status = 'rejected';
      state.error = error;
    },
  );
  return state;
}

async function advanceTimersAndFlush(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flushTranscriptCommitMicrotasks();
}

function sentAgentMessagesOfType(session: ReturnType<typeof createFakeSession>, type: string): unknown[] {
  return session.sendAgentMessage.mock.calls
    .filter((call: unknown[]) => call?.[0] === 'opencode' && (call?.[1] as { type?: unknown } | undefined)?.type === type)
    .map((call: unknown[]) => call[1]);
}

async function emitAssistantMessageUpdated(
  client: ReturnType<typeof createFakeClient>,
  opts: {
    sessionId?: string;
    messageId: string;
    finish?: string;
    completed?: number | null;
    role?: string;
    extraInfo?: Record<string, unknown>;
  },
): Promise<void> {
  const completed = opts.completed === undefined ? 1 : opts.completed;
  await client.__emit({
    directory: '/tmp',
    payload: {
      type: 'message.updated',
      properties: {
        info: {
          id: opts.messageId,
          role: opts.role ?? 'assistant',
          sessionID: opts.sessionId ?? 'ses_1',
          ...(opts.finish === undefined ? {} : { finish: opts.finish }),
          ...(completed === null ? {} : { time: { completed } }),
          ...(opts.extraInfo ?? {}),
        },
      },
    },
  });
}

async function emitTerminalAssistantAndIdle(
  client: ReturnType<typeof createFakeClient>,
  opts: {
    sessionId?: string;
    messageId: string;
    finish?: string;
    completed?: number | null;
  },
): Promise<void> {
  await emitAssistantMessageUpdated(client, {
    sessionId: opts.sessionId,
    messageId: opts.messageId,
    finish: opts.finish ?? 'stop',
    completed: opts.completed,
  });
  await flushTranscriptCommitMicrotasks();
  if (vi.isFakeTimers()) {
    await vi.advanceTimersByTimeAsync(1);
    await flushTranscriptCommitMicrotasks();
  } else {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    await flushTranscriptCommitMicrotasks();
  }
  await client.__emit({
    directory: '/tmp',
    payload: { type: 'session.idle', properties: { sessionID: opts.sessionId ?? 'ses_1' } },
  });
  await flushTranscriptCommitMicrotasks();
  if (vi.isFakeTimers()) {
    await vi.advanceTimersByTimeAsync(0);
    await flushTranscriptCommitMicrotasks();
  }
}

function mirrorLifecycleMarkersForTest(session: ReturnType<typeof createFakeSession>): ReturnType<typeof createFakeSession> {
  session.sendAgentMessage = vi.fn((provider: unknown, body: { type?: string; id?: string }) => {
    if (provider !== 'opencode') return;
    if (body.type === 'task_started') {
      void session.sessionTurnLifecycle.beginTurn({ provider: 'opencode', providerTurnId: body.id });
    }
    if (body.type === 'task_complete') {
      void session.sessionTurnLifecycle.completeTurn({ provider: 'opencode', providerTurnId: body.id });
    }
  });
  return session;
}

async function beginOpenCodePromptForTest(opts?: {
  client?: ReturnType<typeof createFakeClient>;
  session?: ReturnType<typeof createFakeSession>;
  permissionHandler?: Pick<ProviderEnforcedPermissionHandler, 'handleToolCall'>;
  localId?: string;
  env?: NodeJS.ProcessEnv;
  getPermissionMode?: () => 'default' | 'read-only' | 'plan' | 'yolo' | 'acceptEdits' | 'bypassPermissions';
}) {
  const client = opts?.client ?? createFakeClient();
  const session = opts?.session ?? createFakeSession();
  const onThinkingChange = vi.fn();
  const runtime = createOpenCodeServerRuntime({
    directory: '/tmp',
    env: opts?.env,
    session,
    messageBuffer: new MessageBuffer(),
    mcpServers: {},
    permissionHandler: (opts?.permissionHandler ?? createFakePermissionHandler()) as unknown as ProviderEnforcedPermissionHandler,
    onThinkingChange,
    getPermissionMode: opts?.getPermissionMode,
  }, {
    createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
  });

  await runtime.startOrLoad({});
  runtime.beginTurn();
  const promptPromise = (runtime as unknown as {
    sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
  }).sendPromptWithMeta({ text: 'hello', localId: opts?.localId ?? 'local-red-runtime' });
  void promptPromise.catch(() => undefined);
  await flushTranscriptCommitMicrotasks();
  expect(client.sessionPromptAsync.mock.calls.length).toBe(1);
  return { client, session, runtime, promptPromise, onThinkingChange };
}

describe('createOpenCodeServerRuntime', () => {
  const OPENCODE_CHANGE_TITLE_INSTRUCTION = buildChangeTitleInstruction({ preferredToolName: 'happier_change_title' });

  afterEach(() => {
    // The shared daemon-report path dedupes on stable identity; tests reuse session ids and
    // classifications across cases, so the window must not leak between tests.
    resetConnectedServiceRuntimeAuthFailureReportDedupeForTests();
  });

  it('observes provider receipt while an earlier event handler awaits history', async () => {
    vi.useFakeTimers();
    const notices: unknown[] = [];
    const lifecycle = createSessionTurnLifecycle({
      sessionId: 'happy_sess_opencode', turnStallWarnMs: 1000,
      onTurnStallNotice: (notice) => notices.push(notice),
      enqueueSessionTurn: async () => {},
    });
    const session = Object.assign(createFakeSession(), { sessionTurnLifecycle: lifecycle });
    const started = await beginOpenCodePromptForTest({ session });
    let releaseRead: () => void = () => {};
    const blockedHistory = new Promise<unknown[]>((resolve) => { releaseRead = () => resolve([]); });
    try {
      await lifecycle.beginTurn({ provider: 'opencode' });
      await emitAssistantMessageUpdated(started.client, {
        messageId: 'assistant_live_before_block', completed: null,
        extraInfo: { parentID: readOpenCodePromptAsyncCall(started.client, 0).messageId },
      });
      await flushTranscriptCommitMicrotasks();
      const readsBefore = started.client.sessionMessagesList.mock.calls.length;
      started.client.sessionMessagesList.mockReturnValueOnce(blockedHistory);
      await started.client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await flushTranscriptCommitMicrotasks();
      expect(started.client.sessionMessagesList.mock.calls.length).toBeGreaterThan(readsBefore);
      await advanceTimersAndFlush(600);
      await started.client.__emitLive({ directory: '/tmp', payload: {
        type: 'session.next.step.started', properties: { sessionID: 'ses_1', id: 'step_live' },
      } });
      await advanceTimersAndFlush(600);
      expect(notices).toEqual([]);
    } finally {
      releaseRead();
      await flushTranscriptCommitMicrotasks();
      await lifecycle.endSession();
      await started.runtime.cancel();
      await started.promptPromise.catch(() => {});
      await started.runtime.reset();
      vi.useRealTimers();
    }
  });

  it.each(['session.next.step.started', 'session.next.compaction.delta', 'session.updated'])(
    'resets stall silence only for accepted live provider frames in the selected session (%s)', async (type) => {
    vi.useFakeTimers();
    const notices: unknown[] = [];
    const lifecycle = createSessionTurnLifecycle({
      sessionId: 'happy_sess_opencode',
      turnStallWarnMs: 1000,
      onTurnStallNotice: (notice) => notices.push(notice),
      enqueueSessionTurn: async () => {},
    });
    const session = Object.assign(createFakeSession(), { sessionTurnLifecycle: lifecycle });
    const started = await beginOpenCodePromptForTest({ session });
    try {
      await lifecycle.beginTurn({ provider: 'opencode' });
      await advanceTimersAndFlush(600);
      // A real provider step has no transcript output, but is still backflow.
      await started.client.__emitLive({ directory: '/tmp', payload: {
        type,
        // Native Session.Event.Updated schema: anomalyco/opencode v1.2.17 src/session/index.ts.
        properties: type === 'session.updated' ? { info: {
          id: 'ses_1', slug: 'live-session', projectID: 'project-1', directory: '/tmp',
          title: 'Native session update', version: '1.2.17', time: { created: 0, updated: 600 },
        } } : { sessionID: 'ses_1', id: 'step_live' },
      } });
      await flushTranscriptCommitMicrotasks();
      await advanceTimersAndFlush(600);
      expect(notices).toEqual([]);
      await started.client.__emitLive({ directory: '/tmp', payload: {
        type: 'session.next.step.started', properties: { sessionID: 'foreign', id: 'step_foreign' },
      } });
      await started.client.__emit({ directory: '/tmp', payload: {
        type: 'session.next.step.started', properties: { sessionID: 'ses_1', id: 'replayed-step' },
      } }, { provenance: 'connection-boundary', connectionGeneration: 2 });
      await started.client.__emitLive({ directory: '/tmp', payload: {
        type: 'message.part.updated', properties: { part: {
          id: 'synthetic-part', sessionID: 'ses_1', type: 'text', text: 'internal', synthetic: true,
        } },
      } });
      await started.client.__emitLive({ directory: '/tmp', payload: { type: 'server.heartbeat', properties: { sessionID: 'ses_1' } } });
      await started.client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await advanceTimersAndFlush(400);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ provider: 'opencode', lastEventAgeMs: 1000 });
    } finally {
      await lifecycle.endSession();
      await started.runtime.cancel();
      await started.promptPromise.catch(() => {});
      await started.runtime.reset();
      vi.useRealTimers();
    }
  });

  it('advertises and dispatches in-flight prompt steering through the OpenCode prompt owner', async () => {
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const accepted = vi.fn();

    expect(runtime.supportsInFlightSteer()).toBe(true);
    await runtime.steerPrompt('adjust course', {
      localId: 'local-steer',
      metadata: { happierStructuredInputV1: {
        v: 1,
        skillMentions: [{ name: 'review', path: '/skills/review/SKILL.md' }],
      } },
      onProviderPromptAccepted: accepted,
    });

    expect(readOpenCodePromptAsyncCall(client, 1)).toMatchObject({
      sessionId: 'ses_1',
      messageId: expect.any(String),
      parts: [
        { type: 'text', text: 'adjust course' },
        { type: 'skill', name: 'review', path: '/skills/review/SKILL.md', text: 'Use the review skill for this request.' },
      ],
      delivery: 'steer',
    });
    expect(accepted).toHaveBeenCalledTimes(1);

    await runtime.cancel();
    await promptPromise.catch(() => undefined);
    await runtime.reset();
  });

  it('publishes the native command catalog for an existing OpenCode session', async () => {
    const client = createFakeClient();
    client.appCommands.mockResolvedValue([{ name: 'review', description: 'Review changes' }]);
    const { runtime, session, promptPromise } = await beginOpenCodePromptForTest({ client });
    try {
      await expect.poll(() => session.__getMetadata().slashCommandDetails).toEqual([
        { command: 'review', description: 'Review changes' },
      ]);
      expect(session.__getMetadata().slashCommands).toEqual(['review']);
      expect(await runtime.isProviderNativeCommand('/review args')).toBe(true);
      expect(await runtime.isProviderNativeCommand('/unknown args')).toBe(false);
      client.appCommands.mockResolvedValue([{ name: 'ship', description: 'Ship changes' }]);
      await client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await expect.poll(() => session.__getMetadata().slashCommands).toEqual(['ship']);

    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('publishes commands activated by a real V2 prompt after the cold catalog was empty', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp', session, messageBuffer: new MessageBuffer(), mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, { createClient: async () => client });
    await runtime.startOrLoad({});
    await client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
    expect(session.__getMetadata().slashCommands ?? []).toEqual([]);
    client.sessionPromptAsync.mockImplementationOnce(async () => {
      client.appCommands.mockResolvedValue([{ name: 'review', description: 'Review changes' }]);
    });
    runtime.beginTurn();
    const accepted = vi.fn();
    const prompt = runtime.sendPromptWithMeta({ text: 'hello', onProviderPromptAccepted: accepted });
    void prompt.catch(() => undefined);
    try {
      await expect.poll(() => accepted.mock.calls.length).toBe(1);
      await expect.poll(() => session.__getMetadata().slashCommands).toEqual(['review']);
    } finally {
      await runtime.cancel();
      await prompt.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('dispatches known native commands with preserved arguments and completes callbacks without a parent turn', async () => {
    const client = createFakeClient();
    client.appCommands.mockResolvedValue([{ name: 'review' }]);
    client.supportsInFlightSteer.mockReturnValue(false);
    client.getApiGeneration.mockResolvedValue('v1');
    let completeCommand: (() => void) | undefined;
    client.sessionCommand.mockImplementationOnce(() => new Promise<void>((resolve) => { completeCommand = resolve; }));
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp', session, messageBuffer: new MessageBuffer(), mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, { createClient: async () => client });
    await runtime.startOrLoad({});
    await runtime.setSessionModel('openai/gpt-5.2');
    await runtime.setSessionConfigOption('reasoning_effort', 'high');
    runtime.beginTurn();
    const accepted = vi.fn();
    const promptPromise = runtime.sendPromptWithMeta({
      text: '/review  src/a.ts\nkeep spacing  ', localId: 'local-native-command',
      onProviderPromptAccepted: accepted,
    });
    const commandOutcome = observePromiseSettlement(promptPromise);
    void promptPromise.catch(() => undefined);
    try {
      await expect.poll(() => client.sessionCommand.mock.calls.length).toBe(1);
      expect(client.sessionCommand.mock.calls[0]?.[0]).toEqual({
        sessionId: 'ses_1', command: 'review', arguments: ' src/a.ts\nkeep spacing  ',
        agent: undefined, model: { providerID: 'openai', modelID: 'gpt-5.2' },
        variant: 'high', parts: [],
      });
      expect(client.sessionPromptAsync).not.toHaveBeenCalled();
      await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      await flushTranscriptCommitMicrotasks();
      expect(commandOutcome.status).toBe('pending');
      expect(accepted).not.toHaveBeenCalled();
      completeCommand?.();
      await expect.poll(() => accepted.mock.calls.length).toBe(1);
      await expect(promptPromise).resolves.toBeUndefined();
      expect(runtime.isTurnInFlight()).toBe(false);
      expect(session.sendAgentMessage).toHaveBeenCalledWith('opencode', expect.objectContaining({ type: 'task_complete' }));
      expect(session.__getMetadata().opencodeUserMessageIdMapV1).toBeUndefined();

      // A cancelled callback cannot accept the input later or wedge the next ordinary prompt.
      let completeCancelledCommand: (() => void) | undefined;
      client.sessionCommand.mockImplementationOnce(() => new Promise<void>((resolve) => { completeCancelledCommand = resolve; }));
      runtime.beginTurn();
      const cancelledAccepted = vi.fn();
      const cancelled = runtime.sendPromptWithMeta({ text: '/review', onProviderPromptAccepted: cancelledAccepted });
      void cancelled.catch(() => undefined);
      await expect.poll(() => client.sessionCommand.mock.calls.length).toBe(2);
      await runtime.cancel();
      await expect(cancelled).rejects.toThrow('OpenCode session aborted');
      completeCancelledCommand?.();
      await flushTranscriptCommitMicrotasks();
      expect(cancelledAccepted).not.toHaveBeenCalled();
      runtime.beginTurn();
      const ordinary = runtime.sendPrompt('ordinary follow-up');
      void ordinary.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      await runtime.cancel();
      await ordinary.catch(() => undefined);
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('keeps actual provider work visible after native command callback completion and imports its expanded history', async () => {
    const client = createFakeClient();
    client.appCommands.mockResolvedValue([{ name: 'review' }]);
    const session = createFakeSession();
    const onThinkingChange = vi.fn();
    const ephemeral = vi.fn((_provider: unknown, _body: unknown) => ({ accepted: true, epoch: 1 }));
    session.sendAgentMessageEphemeral = ephemeral;
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp', session, messageBuffer: new MessageBuffer(), mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange,
    }, { createClient: async () => client });
    await runtime.startOrLoad({});
    client.sessionCommand.mockImplementation(async () => {
      await client.__emit({ directory: '/tmp', payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } } });
      await emitAssistantMessageUpdated(client, { messageId: 'msg_command_assistant', completed: null });
      await client.__emit({ directory: '/tmp', payload: { type: 'message.part.delta', properties: {
        sessionID: 'ses_1', messageID: 'msg_command_assistant', partID: 'part_command_assistant', partType: 'text', delta: 'Reviewed',
      } } });
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_command_internal', completed: null, extraInfo: { summary: true },
      });
      await client.__emit({ directory: '/tmp', payload: { type: 'session.next.text.started', properties: {
        sessionID: 'ses_1', assistantMessageID: 'msg_command_internal', textID: 'part_command_internal',
      } } });
      await client.__emit({ directory: '/tmp', payload: { type: 'message.part.delta', properties: {
        sessionID: 'ses_1', messageID: 'msg_command_internal', partID: 'part_command_internal', partType: 'text', delta: 'INTERNAL_SUMMARY',
      } } });
    });
    runtime.beginTurn();
    await runtime.sendPrompt('/review');
    await runtime.flushTurn();
    expect(onThinkingChange.mock.calls.at(-1)?.[0]).toBe(true);
    await expect.poll(() => ephemeral.mock.calls.length).toBeGreaterThan(0);
    expect(ephemeral).toHaveBeenCalledWith('opencode', expect.objectContaining({ type: 'message', message: 'Reviewed' }), expect.anything());
    expect(JSON.stringify(ephemeral.mock.calls)).not.toContain('INTERNAL_SUMMARY');
    expect(runtime.isTurnInFlight()).toBe(true);
    await runtime.steerPrompt('adjust course');
    expect(readOpenCodePromptAsyncCall(client, 0)).toMatchObject({ parts: [{ type: 'text', text: 'adjust course' }], delivery: 'steer' });
    client.sessionMessagesList.mockResolvedValue([
      { info: { id: 'msg_command_user', role: 'user', sessionID: 'ses_1' }, parts: [{ type: 'text', text: 'Expanded review template' }] },
      { info: { id: 'msg_command_assistant', role: 'assistant', parentID: 'msg_command_user', sessionID: 'ses_1' }, parts: [{ type: 'text', text: 'Reviewed' }] },
    ]);
    runtime.beginTurn();
    const queuedPrompt = runtime.sendPromptWithMeta({ text: 'queued follow-up', localId: 'queued-after-command' });
    const queuedOutcome = observePromiseSettlement(queuedPrompt);
    void queuedPrompt.catch(() => undefined);
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.delta', properties: {
      sessionID: 'ses_1', messageID: 'msg_command_assistant', partID: 'part_command_assistant', partType: 'text', delta: ' again',
    } } });
    await expect.poll(() => ephemeral.mock.calls.some((call) => (call[1] as { message?: unknown })?.message === 'Reviewed again')).toBe(true);
    // This assistant belongs to the command, so its terminal frame cannot settle the later caller turn.
    await emitAssistantMessageUpdated(client, { messageId: 'msg_command_assistant', finish: 'stop', extraInfo: { parentID: 'msg_command_user' } });
    await flushTranscriptCommitMicrotasks();
    expect(queuedOutcome.status).toBe('pending');
    await runtime.cancel();
    await queuedPrompt.catch(() => undefined);


    client.sessionMessagesList.mockResolvedValue([
      { info: { id: 'msg_subagent_completion', role: 'synthetic', sessionID: 'ses_1',
          metadata: { source: 'subagent', childID: 'ses_child', state: 'completed' },
          time: { created: 9 } }, parts: [] },
      { info: { id: 'msg_command_user', role: 'user', sessionID: 'ses_1', time: { created: 10 } },
        parts: [{ id: 'part_command_user', type: 'text', text: 'Expanded review template' }] },
      { info: { id: 'msg_command_assistant', role: 'assistant', parentID: 'msg_command_user', sessionID: 'ses_1',
        finish: 'stop', time: { created: 11, completed: 12 } },
        parts: [{ id: 'part_command_assistant', type: 'text', text: 'Reviewed again' }] },
    ]);
    await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
    await expect.poll(() => session.sendUserTextMessageCommitted.mock.calls.length).toBe(1);
    expect(onThinkingChange.mock.calls.at(-1)?.[0]).toBe(false);
    const committed = getCommittedTranscriptRows(session, { type: 'message' });
    expect(committed.filter((row) => row.body.message === 'Reviewed again')).toHaveLength(1);
    expect(JSON.stringify(committed)).not.toContain('INTERNAL_SUMMARY');
    expect(session.sendUserTextMessageCommitted).toHaveBeenCalledTimes(1);

    await runtime.cancel();
    expect(client.sessionAbort).toHaveBeenCalled();
    await runtime.reset();
  });

  it('uses native command steering for known names and ordinary prompts for unknown slash text', async () => {
    const client = createFakeClient();
    client.appCommands.mockResolvedValue([{ name: 'review' }]);
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({ client });
    try {
      const accepted = vi.fn();
      await runtime.steerPrompt('/review exact  arguments', {
        localId: 'local-native-steer', onProviderPromptAccepted: accepted,
        metadata: { happierStructuredInputV1: { v: 1, skillMentions: [{ id: 'review-directory', name: 'review', path: '/skills/review/SKILL.md' }] } },
      });
      expect(client.sessionCommand.mock.calls[0]?.[0]).toMatchObject({
        sessionId: 'ses_1', command: 'review', arguments: 'exact  arguments', delivery: 'steer',
        parts: [{ type: 'skill', id: 'review-directory', name: 'review', path: '/skills/review/SKILL.md', text: 'Use the review skill for this request.' }],
      });
      expect(accepted).toHaveBeenCalledTimes(1);
      await runtime.steerPrompt('/unknown keep this literal');
      expect(readOpenCodePromptAsyncCall(client, 1)).toMatchObject({
        parts: [{ type: 'text', text: '/unknown keep this literal' }], delivery: 'steer',
      });
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('recognizes provider terminal tool statuses', () => {
    expect([
      'completed',
      'error',
      'failed',
      'cancelled',
      'canceled',
      'aborted',
    ].map((status) => [status, isTerminalOpenCodeToolPartStatus(status)])).toEqual([
      ['completed', true],
      ['error', true],
      ['failed', true],
      ['cancelled', true],
      ['canceled', true],
      ['aborted', true],
    ]);
    expect([
      'pending',
      'running',
      'in_progress',
      '',
    ].map((status) => [status, isTerminalOpenCodeToolPartStatus(status)])).toEqual([
      ['pending', false],
      ['running', false],
      ['in_progress', false],
      ['', false],
    ]);
  });

  it('starts a fresh provider session without an OpenCode runtime-activity producer', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await expect(runtime.startOrLoad({})).resolves.toBe('ses_1');
    expect(client.subscribeGlobalEvents).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'ses_1',
    }));
  });

  it('registers local MCP servers via the OpenCode /mcp API for the session directory', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        happier: {
          command: process.execPath,
          args: ['--version'],
          env: { HAPPIER_TEST_MCP: '1' },
        },
      },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});

    expect(client.mcpAdd).toHaveBeenCalledWith({
      directory: '/tmp',
      name: sessionMcpName('happy_sess_opencode', 'happier'),
      config: {
        type: 'local',
        enabled: true,
        command: [process.execPath, '--version'],
        environment: { HAPPIER_TEST_MCP: '1' },
      },
    });
  });

  it('disconnects only the resetting session scoped MCP servers', async () => {
    const directoryMcpStatus = new Map<string, 'connected' | 'disabled'>();
    const firstClient = createFakeClient();
    const secondClient = createFakeClient();
    for (const client of [firstClient, secondClient]) {
      client.mcpAdd.mockImplementation(async (input?: unknown) => {
        directoryMcpStatus.set(String((input as { name?: unknown } | undefined)?.name), 'connected');
        return { status: 'connected' };
      });
      client.mcpDisconnect.mockImplementation(async (input?: unknown) => {
        directoryMcpStatus.set(String((input as { name?: unknown } | undefined)?.name), 'disabled');
      });
    }
    const createRuntime = (client: ReturnType<typeof createFakeClient>, sessionId: string) => createOpenCodeServerRuntime({
      directory: '/tmp',
      session: createFakeSession(sessionId),
      messageBuffer: new MessageBuffer(),
      mcpServers: createReadyMcpServers(),
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });
    const firstRuntime = createRuntime(firstClient, 'happy_sess_first');
    const secondRuntime = createRuntime(secondClient, 'happy_sess_second');

    await firstRuntime.startOrLoad({});
    await secondRuntime.startOrLoad({});
    await firstRuntime.reset();

    expect(directoryMcpStatus.get(sessionMcpName('happy_sess_first', 'happier'))).toBe('disabled');
    expect(directoryMcpStatus.get(sessionMcpName('happy_sess_second', 'happier'))).toBe('connected');
    expect(firstClient.mcpDisconnect).toHaveBeenCalledWith({
      directory: '/tmp',
      name: sessionMcpName('happy_sess_first', 'happier'),
    });

    await secondRuntime.reset();
  });

  it('waits for in-flight registration before disconnecting its successful name-directory pair', async () => {
    const client = createFakeClient();
    let resolveRegistration!: () => void;
    client.mcpAdd.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        resolveRegistration = resolve;
      });
      return { status: 'connected' as const };
    });
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session: createFakeSession('happy_sess_cleanup'),
      messageBuffer: new MessageBuffer(),
      mcpServers: createReadyMcpServers(),
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    const resetPromise = runtime.reset();
    await flushTranscriptCommitMicrotasks();
    expect(client.mcpDisconnect).not.toHaveBeenCalled();

    resolveRegistration();
    await resetPromise;
    expect(client.mcpDisconnect).toHaveBeenCalledWith({
      directory: '/tmp',
      name: sessionMcpName('happy_sess_cleanup', 'happier'),
    });
  });

  it('keeps startup non-blocking but waits for required Happier MCP readiness before the first prompt', async () => {
    const client = createFakeClient();
    let resolveSlowCustomMcp!: () => void;
    client.mcpAdd.mockImplementation(async (input?: unknown) => {
      const name = (input as { name?: unknown } | undefined)?.name;
      if (name === sessionMcpName('happy_sess_opencode', 'slow_custom')) {
        await new Promise<void>((resolve) => {
          resolveSlowCustomMcp = resolve;
        });
      }
      return { status: 'connected' as const };
    });
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        slow_custom: {
          command: process.execPath,
          args: ['--version'],
        },
        happier: {
          command: process.execPath,
          args: ['--help'],
        },
      },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      const startPromise = runtime.startOrLoad({});
      const startOutcome = observePromiseSettlement(startPromise);
      await flushTranscriptCommitMicrotasks();

      expect(startOutcome.status).toBe('resolved');
      expect(client.mcpAdd).toHaveBeenCalledTimes(1);

      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'first prompt requiring Happier tools',
        localId: 'local-required-happier-ready',
      });
      void promptPromise.catch(() => undefined);
      const promptOutcome = observePromiseSettlement(promptPromise);

      await flushTranscriptCommitMicrotasks();

      expect(promptOutcome.status).toBe('pending');
      expect(client.sessionPromptAsync).not.toHaveBeenCalled();

      resolveSlowCustomMcp();

      await expect.poll(() => client.mcpAdd.mock.calls.length).toBe(2);
      expect(client.mcpAdd).toHaveBeenNthCalledWith(2, {
        directory: '/tmp',
        name: sessionMcpName('happy_sess_opencode', 'happier'),
        config: {
          type: 'local',
          enabled: true,
          command: [process.execPath, '--help'],
        },
      });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_required_happier_ready_done' });
      await expect(promptPromise).resolves.toBeUndefined();
      await expect(startPromise).resolves.toBe('ses_1');
    } finally {
      resolveSlowCustomMcp?.();
      await runtime.reset().catch(() => {});
    }
  });

  it('fails the turn before provider acceptance when required Happier MCP registration fails', async () => {
    const client = createFakeClient();
    client.mcpAdd.mockRejectedValueOnce(new Error('required bridge add failed'));
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        happier: {
          command: process.execPath,
          args: ['--version'],
        },
      },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'first prompt with unavailable Happier tools',
        localId: 'local-required-happier-failed',
      });
      void promptPromise.catch(() => undefined);

      await expect(promptPromise).rejects.toThrow(/required Happier MCP registration failed.*required bridge add failed/i);
      expect(client.sessionPromptAsync).not.toHaveBeenCalled();
      expect(session.sendAgentMessage).toHaveBeenCalledWith(
        'opencode',
        expect.objectContaining({
          type: 'turn_failed',
          code: 'opencode_prompt_not_dispatched',
        }),
      );
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('fails the turn before provider acceptance when Happier MCP returns a non-connected status', async () => {
    const client = createFakeClient();
    client.mcpAdd.mockResolvedValueOnce({
      status: 'failed',
      error: 'bridge tools unavailable',
    } as never);
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        happier: {
          command: process.execPath,
          args: ['--version'],
        },
      },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'first prompt after disconnected Happier MCP',
        localId: 'local-required-happier-status-failed',
      });
      void promptPromise.catch(() => undefined);

      await expect(promptPromise).rejects.toThrow(/required Happier MCP registration failed.*bridge tools unavailable/i);
      expect(client.sessionPromptAsync).not.toHaveBeenCalled();
      expect(session.sendAgentMessage).toHaveBeenCalledWith(
        'opencode',
        expect.objectContaining({
          type: 'turn_failed',
          code: 'opencode_prompt_not_dispatched',
        }),
      );
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('fails the turn before provider acceptance when required Happier MCP configuration is missing', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      happierMcpAdmission: { kind: 'required' },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'first prompt without Happier MCP configuration',
        localId: 'local-required-happier-config-missing',
      });
      void promptPromise.catch(() => undefined);

      await expect(promptPromise).rejects.toThrow(/required Happier MCP server configuration is missing/i);
      expect(client.mcpAdd).not.toHaveBeenCalled();
      expect(client.sessionPromptAsync).not.toHaveBeenCalled();
      expect(session.sendAgentMessage).toHaveBeenCalledWith(
        'opencode',
        expect.objectContaining({
          type: 'turn_failed',
          code: 'opencode_prompt_not_dispatched',
        }),
      );
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('allows the explicit execution-run admission mode to prompt without Happier MCP', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      happierMcpAdmission: { kind: 'not_available_for_execution_run' },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'execution run prompt without session MCP bridge',
        localId: 'local-execution-run-without-happier-mcp',
      });
      void promptPromise.catch(() => undefined);

      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_execution_run_done' });
      await expect(promptPromise).resolves.toBeUndefined();
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('waits for required Happier MCP registration to rerun in the resumed session directory', async () => {
    const client = createFakeClient();
    let resolveInitialDirectoryMcp!: () => void;
    client.mcpAdd
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          resolveInitialDirectoryMcp = resolve;
        });
        return { status: 'connected' as const };
      })
      .mockResolvedValueOnce({ status: 'connected' as const });
    client.sessionGet = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
      id: sessionId,
      directory: '/tmp/resumed-opencode',
    }));
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        happier: {
          command: process.execPath,
          args: ['--version'],
        },
      },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({ resumeId: 'ses_remote' });
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'first prompt after resume',
        localId: 'local-required-happier-resume',
      });
      void promptPromise.catch(() => undefined);

      await flushTranscriptCommitMicrotasks();

      expect(client.setDirectoryOverride).toHaveBeenCalledWith('/tmp/resumed-opencode');
      expect(client.mcpAdd).toHaveBeenCalledTimes(1);
      expect(client.sessionPromptAsync).not.toHaveBeenCalled();

      resolveInitialDirectoryMcp();

      await expect.poll(() => client.mcpAdd.mock.calls.length).toBe(2);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      await emitTerminalAssistantAndIdle(client, {
        sessionId: 'ses_remote',
        messageId: 'msg_required_happier_resume_done',
      });
      await expect(promptPromise).resolves.toBeUndefined();
    } finally {
      resolveInitialDirectoryMcp?.();
      await runtime.reset().catch(() => {});
    }
  });

  it('waits for the OpenCode server.connected startup event before dispatching the first prompt', async () => {
    const client = createFakeClient({ emitServerConnectedOnSubscribe: false });
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'first prompt before startup readiness',
        localId: 'local-startup-ready',
      });
      void promptPromise.catch(() => undefined);
      const outcome = observePromiseSettlement(promptPromise);

      await flushTranscriptCommitMicrotasks();

      expect(client.sessionPromptAsync).not.toHaveBeenCalled();
      expect(outcome.status).toBe('pending');

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'server.connected', properties: {} },
      });
      await flushTranscriptCommitMicrotasks();

      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_startup_ready_done' });
      await expect(promptPromise).resolves.toBeUndefined();
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('rejects when the turn resolves before the prompt is dispatched to OpenCode', async () => {
    const client = createFakeClient({ emitServerConnectedOnSubscribe: false });
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'prompt that must not resolve before provider dispatch',
        localId: 'local-pre-dispatch-turn-resolution',
      });
      void promptPromise.catch(() => undefined);
      const outcome = observePromiseSettlement(promptPromise);

      await flushTranscriptCommitMicrotasks();

      expect(client.sessionPromptAsync).not.toHaveBeenCalled();
      expect(outcome.status).toBe('pending');

      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_external_before_prompt_dispatch' });

      await expect(promptPromise).rejects.toThrow(/before provider dispatch/i);
      expect(client.sessionPromptAsync).not.toHaveBeenCalled();
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it.each(['inventory', 'commands'] as const)('does not retain old model capacity when %s discovery settles during reset', async (pendingDiscovery) => {
    const firstClient = createFakeClient();
    const secondClient = createFakeClient();
    secondClient.providersList = vi.fn(async () => [{
      id: 'openai', env: ['OPENAI_API_KEY'],
      models: { 'gpt-5.2': { id: 'gpt-5.2', status: 'active', capabilities: { input: { text: true } } } },
    }]);
    let finishDiscovery!: () => void;
    const discovery = new Promise<void>((resolve) => { finishDiscovery = resolve; });
    if (pendingDiscovery === 'inventory') {
      const inventory = firstClient.providersList;
      firstClient.providersList = vi.fn(async () => { await discovery; return inventory(); });
    } else {
      firstClient.appCommands = vi.fn(async () => { await discovery; return []; });
    }
    // Real disposal waits for tracked requests; let the old response settle while reset waits.
    firstClient.dispose = vi.fn(async () => { await discovery; });
    const clients = [firstClient, secondClient];
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp', session, messageBuffer: new MessageBuffer(), mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => {
        const next = clients.shift();
        if (!next) throw new Error('No fake OpenCode client available');
        return next;
      },
    });
    try {
      await runtime.startOrLoad({});
      await expect.poll(() => firstClient.providersList.mock.calls.length).toBeGreaterThan(0);
      await flushTranscriptCommitMicrotasks();
      const reset = runtime.reset();
      await expect.poll(() => firstClient.dispose.mock.calls.length).toBe(1);
      finishDiscovery();
      await reset;
      await runtime.startOrLoad({});
      await expect.poll(() => session.__getMetadata().sessionModelsV1?.availableModels).toEqual([
        expect.objectContaining({ id: 'openai/gpt-5.2' }),
      ]);
      await secondClient.__emit({ directory: '/tmp', payload: { type: 'message.updated', properties: { info: {
        id: 'usage-after-reset', role: 'assistant', sessionID: 'ses_1',
        providerID: 'openai', modelID: 'gpt-5.2', tokens: { input: 160 },
      } } } });
      await flushTranscriptCommitMicrotasks();
      expect(sentAgentMessagesOfType(session, 'token_count')).toEqual([]);
    } finally {
      finishDiscovery();
      await runtime.reset();
    }
  });

  it('requires server.connected again after runtime reset before dispatching a prompt', async () => {
    const firstClient = createFakeClient();
    const secondClient = createFakeClient({ emitServerConnectedOnSubscribe: false });
    const clients = [firstClient, secondClient];
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => {
        const next = clients.shift();
        if (!next) throw new Error('No fake OpenCode client available');
        return next as unknown as OpenCodeServerRuntimeClient;
      },
    });

    try {
      await runtime.startOrLoad({});
      await runtime.reset();

      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'first prompt after reset',
        localId: 'local-startup-ready-after-reset',
      });
      void promptPromise.catch(() => undefined);
      const outcome = observePromiseSettlement(promptPromise);

      await flushTranscriptCommitMicrotasks();

      expect(secondClient.sessionPromptAsync).not.toHaveBeenCalled();
      expect(outcome.status).toBe('pending');

      await secondClient.__emit({
        directory: '/tmp',
        payload: { type: 'server.connected', properties: {} },
      });
      await flushTranscriptCommitMicrotasks();

      await expect.poll(() => secondClient.sessionPromptAsync.mock.calls.length).toBe(1);

      await emitTerminalAssistantAndIdle(secondClient, { messageId: 'msg_startup_ready_after_reset_done' });
      await expect(promptPromise).resolves.toBeUndefined();
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('rejects a prompt waiting for server.connected when runtime reset replaces the session', async () => {
    const firstClient = createFakeClient({ emitServerConnectedOnSubscribe: false });
    const secondClient = createFakeClient({ emitServerConnectedOnSubscribe: false });
    secondClient.__setManagedServerIdentity({
      baseUrl: 'http://127.0.0.1:8888',
      pid: 5252,
      startedAtMs: 2,
      generationKey: 'gen-after-reset',
    });
    const clients = [firstClient, secondClient];
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => {
        const next = clients.shift();
        if (!next) throw new Error('No fake OpenCode client available');
        return next as unknown as OpenCodeServerRuntimeClient;
      },
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'prompt that must not survive reset',
        localId: 'local-startup-ready-reset-abort',
      });
      void promptPromise.catch(() => undefined);
      const outcome = observePromiseSettlement(promptPromise);

      await flushTranscriptCommitMicrotasks();

      expect(firstClient.sessionPromptAsync).not.toHaveBeenCalled();
      expect(outcome.status).toBe('pending');

      await runtime.reset();
      await runtime.startOrLoad({});
      await secondClient.__emit({
        directory: '/tmp',
        payload: { type: 'server.connected', properties: {} },
      });
      await flushTranscriptCommitMicrotasks();

      await expect.poll(() => outcome.status).toBe('rejected');
      expect(firstClient.sessionPromptAsync).not.toHaveBeenCalled();
      expect(secondClient.sessionPromptAsync).not.toHaveBeenCalled();
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('creates the OpenCode session without waiting for slow MCP registration', async () => {
    const client = createFakeClient();
    let resolveMcpAdd!: () => void;
    client.mcpAdd.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        resolveMcpAdd = resolve;
      });
      return { status: 'connected' as const };
    });
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        slow_happier: {
          command: process.execPath,
          args: ['--version'],
        },
      },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    const startPromise = runtime.startOrLoad({});
    const startState = observePromiseSettlement(startPromise);

    await flushTranscriptCommitMicrotasks();

    expect(client.mcpAdd).toHaveBeenCalledTimes(1);
    expect(client.sessionCreate).toHaveBeenCalledTimes(1);
    expect(startState.status).toBe('resolved');

    resolveMcpAdd();
    await startPromise;
  });

  it('retries MCP registration after OpenCode changes the session directory while registration is in flight', async () => {
    const client = createFakeClient();
    let resolveFirstMcpAdd!: () => void;
    client.mcpAdd
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          resolveFirstMcpAdd = resolve;
        });
        return { status: 'connected' as const };
      })
      .mockResolvedValueOnce({ status: 'connected' as const });
    client.sessionCreate.mockResolvedValueOnce({ id: 'ses_1', directory: '/tmp/opencode-session-dir' });
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        happier: {
          command: process.execPath,
          args: ['--version'],
        },
      },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    expect(client.setDirectoryOverride).toHaveBeenCalledWith('/tmp/opencode-session-dir');
    expect(client.mcpAdd).toHaveBeenCalledTimes(1);

    resolveFirstMcpAdd();

    await expect.poll(() => client.mcpAdd.mock.calls.length).toBe(2);
    expect(client.mcpAdd).toHaveBeenNthCalledWith(2, {
      directory: '/tmp/opencode-session-dir',
      name: sessionMcpName('happy_sess_opencode', 'happier'),
      config: {
        type: 'local',
        enabled: true,
        command: [process.execPath, '--version'],
      },
    });
  });

	  it('continues registering later MCP servers when one MCP returns a non-connected status', async () => {
	    const client = createFakeClient();
	    client.mcpAdd
	      .mockResolvedValueOnce({ status: 'disabled' as const })
	      .mockResolvedValueOnce({ status: 'connected' as const });
	    const session = createFakeSession();
	    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
	    const runtime = createOpenCodeServerRuntime({
	      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        broken_first: {
          command: process.execPath,
          args: ['--version'],
        },
        healthy_second: {
          command: process.execPath,
          args: ['--help'],
        },
      },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});

    expect(client.mcpAdd).toHaveBeenCalledTimes(2);
    expect(client.mcpAdd).toHaveBeenNthCalledWith(1, {
      directory: '/tmp',
      name: sessionMcpName('happy_sess_opencode', 'broken_first'),
      config: {
        type: 'local',
        enabled: true,
        command: [process.execPath, '--version'],
      },
    });
    expect(client.mcpAdd).toHaveBeenNthCalledWith(2, {
      directory: '/tmp',
      name: sessionMcpName('happy_sess_opencode', 'healthy_second'),
      config: {
        type: 'local',
        enabled: true,
        command: [process.execPath, '--help'],
      },
    });
    expect(debugSpy).toHaveBeenCalledWith(
      '[OpenCodeServer] Failed to register MCP server (non-fatal)',
      expect.objectContaining({
        serverName: sessionMcpName('happy_sess_opencode', 'broken_first'),
        error: expect.any(Error),
      }),
    );
    debugSpy.mockRestore();
  });

  it('publishes session mode/model lists into metadata on start (best-effort)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});

    await expect.poll(() => session.updateMetadata.mock.calls.length).toBeGreaterThan(0);
    const metadata = session.__getMetadata();
    expect(metadata).toMatchObject({
      sessionModesV1: expect.objectContaining({
        v: 1,
        provider: 'opencode',
        currentModeId: 'build',
        availableModes: [expect.objectContaining({ id: 'build' })],
      }),
      acpSessionModesV1: expect.objectContaining({
        v: 1,
        provider: 'opencode',
        currentModeId: 'build',
        availableModes: [expect.objectContaining({ id: 'build' })],
      }),
      sessionModelsV1: expect.objectContaining({
        v: 1,
        provider: 'opencode',
        currentModelId: 'openai/gpt-5.2',
        availableModels: [
          expect.objectContaining({
            id: 'openai/gpt-5.2',
            contextWindowTokens: 400000,
            modelOptions: [expect.objectContaining({ id: 'reasoning_effort' })],
          }),
        ],
      }),
      acpSessionModelsV1: expect.objectContaining({
        v: 1,
        provider: 'opencode',
        currentModelId: 'openai/gpt-5.2',
        availableModels: [
          expect.objectContaining({
            id: 'openai/gpt-5.2',
            contextWindowTokens: 400000,
            modelOptions: [expect.objectContaining({ id: 'reasoning_effort' })],
          }),
        ],
      }),
    });
    expect(metadata.sessionModesV1).toEqual(metadata.acpSessionModesV1);
    expect(metadata.sessionModelsV1).toEqual(metadata.acpSessionModelsV1);
  });

  it.each(['empty', 'failure'] as const)('distinguishes %s model discovery when resuming a saved catalog', async (result) => {
    // The injected client is the external OpenCode HTTP boundary; runtime projection stays real.
    const client = createFakeClient();
    client.providersList.mockImplementation(async () => {
      if (result === 'failure') throw new Error('provider inventory unavailable');
      return [];
    });
    const session = createFakeSession();
    const previous = {
      v: 1,
      provider: 'opencode',
      updatedAt: 1,
      currentModelId: 'example/old',
      availableModels: [{ id: 'example/old', name: 'Old' }],
    };
    await session.updateMetadata((metadata: Record<string, unknown>) => ({ ...metadata, sessionModelsV1: previous, acpSessionModelsV1: previous }));
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: () => {},
    }, { createClient: async () => client });
    try {
      await runtime.startOrLoad({ resumeId: 'ses_1' });
      await expect.poll(() => session.__getMetadata().sessionModesV1).toMatchObject({ currentModeId: 'build' });
      const metadata = session.__getMetadata();
      if (result === 'failure') expect(metadata.sessionModelsV1).toEqual(previous);
      else expect(metadata.sessionModelsV1).toMatchObject({ currentModelId: 'openai/gpt-5.2', availableModels: [] });
      expect(metadata.acpSessionModelsV1).toEqual(metadata.sessionModelsV1);
    } finally { await runtime.reset(); }
  });

  it('publishes native OpenCode todos into session work-state metadata on start', async () => {
    const client = createFakeClient();
    client.sessionTodo = vi.fn(async () => ([
      { id: 'todo_1', content: 'Implement send path', status: 'in_progress', priority: 'high' },
      { id: 'todo_2', content: 'Run validation', status: 'pending' },
    ]));
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});

    await expect.poll(() => session.__getMetadata().sessionWorkStateV1).toMatchObject({
      v: 1,
      backendId: 'opencode',
      agentId: 'opencode',
      primaryItemId: expect.stringContaining('todo:'),
      items: [
        expect.objectContaining({
          kind: 'todo',
          status: 'active',
          title: 'Implement send path',
          priority: 'high',
        }),
        expect.objectContaining({
          kind: 'todo',
          status: 'pending',
          title: 'Run validation',
        }),
      ],
    });
  });

  it('lists native OpenCode skills through runtime catalog controls', async () => {
    const client = createFakeClient();
    client.appSkills = vi.fn(async () => ([
      {
        name: 'reviewer',
        description: 'Review code',
        location: '/repo/.agents/skills/reviewer/SKILL.md',
        content: 'private instructions',
      },
    ]));
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/repo',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await expect((runtime as unknown as { listSkills: () => Promise<unknown> }).listSkills()).resolves.toEqual({
      supported: true,
      skills: [
        {
          name: 'reviewer',
          displayName: 'reviewer',
          description: 'Review code',
          path: '/repo/.agents/skills/reviewer/SKILL.md',
          origin: 'opencode_native',
          enabled: true,
        },
      ],
    });
    expect(client.appSkills).toHaveBeenCalledTimes(1);
  });

  it('uses one stable lifecycle id for OpenCode turn start and terminal markers', async () => {
    const started = await beginOpenCodePromptForTest({ localId: 'local-stable-turn-marker' });
    const { client, session, promptPromise } = started;

    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_stable_marker', partID: 'part_stable_marker', delta: 'ok' } },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_stable_marker', finish: 'stop' });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();

    const startedMarkers = sentAgentMessagesOfType(session, 'task_started') as Array<{ id?: unknown }>;
    const completedMarkers = sentAgentMessagesOfType(session, 'task_complete') as Array<{ id?: unknown }>;
    expect(startedMarkers).toHaveLength(1);
    expect(completedMarkers).toHaveLength(1);
    expect(completedMarkers[0]?.id).toBe(startedMarkers[0]?.id);
  });

  it('applies the OpenCode session directory on resume (uses sessionGet.directory)', async () => {
    const client = createFakeClient();
    client.sessionGet = vi.fn(async ({ sessionId }: { sessionId: string }) => ({ id: sessionId, directory: '/correct' }));

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/wrong',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });
    expect(client.setDirectoryOverride).toHaveBeenCalledWith('/correct');
    expect(client.__getDirectoryOverride()).toBe('/correct');
    expect(session.setRuntimeWorkingDirectory).toHaveBeenCalledWith('/correct');
  });

  it('updates resumed OpenCode session permissions before continuing prompts', async () => {
    const client = createFakeClient();
    client.sessionGet = vi.fn(async ({ sessionId }: { sessionId: string }) => ({ id: sessionId }));
    client.sessionUpdate = vi.fn(async ({ sessionId }: { sessionId: string }) => ({ id: sessionId }));

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'read-only',
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });

    expect(runtime.shouldResumeAfterPermissionModeChange()).toBe(true);
    expect(client.sessionUpdate).toHaveBeenCalledWith({
      sessionId: 'ses_remote',
      permission: expect.arrayContaining([
        { permission: '*', pattern: '*', action: 'deny' },
        { permission: 'edit', pattern: '*', action: 'deny' },
        { permission: 'read', pattern: '*', action: 'allow' },
      ]),
    });

    runtime.beginTurn();
    const promptPromise = (runtime as unknown as { sendPromptWithMeta: (opts: { text: string; localId: string }) => Promise<void> })
      .sendPromptWithMeta({ text: 'continue with stricter permissions', localId: 'local-permission-update' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    const updateOrder = client.sessionUpdate.mock.invocationCallOrder[0];
    const promptOrder = client.sessionPromptAsync.mock.invocationCallOrder[0];
    expect(updateOrder).toBeLessThan(promptOrder);

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_permission_resume', type: 'text', sessionID: 'ses_remote' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_remote', messageID: 'msg_permission_resume', partID: 'part_permission_resume', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { sessionId: 'ses_remote', messageId: 'msg_asst_first' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('forwards assistant usage telemetry as token_count context updates', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await expect.poll(() => session.updateMetadata.mock.calls.length).toBeGreaterThan(0);

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'msg_assistant_usage_1',
            role: 'assistant',
            sessionID: 'ses_1',
            providerID: 'openai',
            modelID: 'gpt-5.2',
            cost: 0.25,
            tokens: {
              total: 19_070,
              input: 16_000,
              output: 900,
              reasoning: 120,
              cache: {
                read: 2_000,
                write: 50,
              },
            },
          },
        },
      },
    });

    await expect.poll(() => session.sendAgentMessage.mock.calls.find(
      (call: unknown[]) => call[0] === 'opencode' && readOptionalRecord(call[1])?.type === 'token_count',
    )?.[1]).toMatchObject({
      type: 'token_count',
      key: 'opencode-session:ses_1',
      model: 'openai/gpt-5.2',
      used: 19_070,
      size: 400_000,
      cost: { total: 0.25 },
    });
  });

  it('falls back to provider model limit.context when assistant usage telemetry omits size', async () => {
    const client = createFakeClient();
    client.globalConfigGet = vi.fn(async () => ({ model: 'openai/gpt-5.3-codex' }));
    client.providersList = vi.fn(async () => ([
      {
        id: 'openai',
        env: ['OPENAI_API_KEY'],
        models: ({
          'gpt-5.3-codex': {
            id: 'gpt-5.3-codex',
            name: 'GPT-5.3 Codex',
            status: 'active',
            capabilities: { toolcall: true, reasoning: true, input: { text: true } },
            limit: { context: 400000, input: 272000, output: 128000 },
            variants: {
              medium: { reasoningEffort: 'medium' },
            },
          },
        }) as Record<string, unknown>,
      },
    ]));

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await expect.poll(() => session.updateMetadata.mock.calls.length).toBeGreaterThan(0);

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'msg_assistant_usage_limit_1',
            role: 'assistant',
            sessionID: 'ses_1',
            providerID: 'openai',
            modelID: 'gpt-5.3-codex',
            tokens: {
              input: 160,
            },
          },
        },
      },
    });

    await vi.waitFor(() => expect(session.sendAgentMessage).toHaveBeenCalledWith('opencode', expect.objectContaining({
      type: 'token_count',
      key: 'opencode-session:ses_1',
      model: 'openai/gpt-5.3-codex',
      used: 160,
      size: 400_000,
    })));
  });

  it.each([
    ['ended', true],
    ['failed', true],
    ['ended', false],
    ['failed', false],
  ] as const)('publishes native V2 step %s usage for the matching assistant (start observed: %s)', async (outcome, startObserved) => {
    const client = createFakeClient();
    client.globalConfigGet = vi.fn(async () => ({ model: 'custom/default-model' }));
    client.providersList = vi.fn(async () => ([{
      id: 'custom',
      env: [],
      models: {
        'default-model': { id: 'default-model', name: 'Default model', limit: { context: 400000 } },
        'my-model': { id: 'my-model', name: 'My model', limit: { context: 123456 } },
      },
    }]));
    client.sessionMessageGet.mockImplementation(async ({ messageId }) => ({
      info: {
        id: messageId,
        sessionID: 'ses_1',
        role: 'assistant',
        model: { providerID: 'custom', modelID: 'my-model' },
      },
      parts: [],
    }));
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, { createClient: async () => client as unknown as OpenCodeServerRuntimeClient });
    try {
      await runtime.startOrLoad({});
      await expect.poll(() => session.__getMetadata().sessionModelsV1?.currentModelId).toBe('custom/default-model');
      const emitNative = async (type: string, data: Record<string, unknown>) => {
        const normalized = normalizeOpenCodeV2Event(type, data);
        await client.__emit({ directory: '/tmp', payload: { type: normalized.type, properties: normalized.properties } });
      };
      await emitNative('session.step.started', {
        sessionID: 'ses_1',
        assistantMessageID: startObserved ? 'assistant-usage' : 'assistant-default',
        model: { providerID: 'custom', id: startObserved ? 'my-model' : 'default-model' },
      });
      const tokens = { input: 1000, output: 100, reasoning: 20, cache: { read: 2000, write: 300 } };
      await emitNative('session.step.started', {
        sessionID: 'foreign', assistantMessageID: 'foreign-usage',
        model: { providerID: 'other', id: 'other-model' },
      });
      await emitNative(`session.step.${outcome}`, {
        sessionID: 'foreign', assistantMessageID: 'foreign-usage', cost: 0, tokens,
      });
      await emitNative(`session.step.${outcome}`, {
        sessionID: 'ses_1', assistantMessageID: 'assistant-usage', cost: 0, tokens,
      });
      await expect.poll(() => sentAgentMessagesOfType(session, 'token_count')).toEqual([
        expect.objectContaining({
          key: 'opencode-session:ses_1', model: 'custom/my-model',
          used: 3420, size: 123456, cost: { total: 0 },
        }),
      ]);
      if (startObserved) {
        expect(client.sessionMessageGet).not.toHaveBeenCalled();
        await emitNative('session.step.started', {
          sessionID: 'ses_1', assistantMessageID: 'assistant-default',
          model: { providerID: 'custom', id: 'default-model' },
        });
      } else {
        expect(client.sessionMessageGet.mock.calls).toEqual([[
          expect.objectContaining({ sessionId: 'ses_1', messageId: 'assistant-usage' }),
        ]]);
      }
      await emitNative(`session.step.${outcome}`, {
        sessionID: 'ses_1', assistantMessageID: 'assistant-default', tokens,
      });
      await expect.poll(() => sentAgentMessagesOfType(session, 'token_count')).toEqual([
        expect.objectContaining({ model: 'custom/my-model', size: 123456 }),
        expect.objectContaining({ model: 'custom/default-model', size: 400000 }),
      ]);
      await client.__emit({ directory: '/tmp', payload: {
        type: 'message.updated', properties: { info: {
          id: 'legacy-override', sessionID: 'ses_1', role: 'assistant',
          providerID: 'custom', modelID: 'my-model', tokens,
        } },
      } });
      await expect.poll(() => sentAgentMessagesOfType(session, 'token_count')).toEqual([
        expect.objectContaining({ model: 'custom/my-model', size: 123456 }),
        expect.objectContaining({ model: 'custom/default-model', size: 400000 }),
        expect.objectContaining({ model: 'custom/my-model', size: 123456 }),
      ]);
      expect(session.__getMetadata().sessionModelsV1?.currentModelId).toBe('custom/default-model');
    } finally {
      await runtime.reset();
    }
  });

  it('completes a turn while recovering a missed V2 step and discards superseded usage', async () => {
    const client = createFakeClient();
    const recoveredMessage = createDeferred<unknown>();
    client.sessionMessageGet.mockReturnValueOnce(recoveredMessage.promise);
    const { session, runtime, promptPromise } = await beginOpenCodePromptForTest({ client });
    const emitNative = (type: string, data: Record<string, unknown>) => {
      const event = normalizeOpenCodeV2Event(type, { sessionID: 'ses_1', ...data });
      return client.__emit({ directory: '/tmp', payload: { type: event.type, properties: event.properties } });
    };
    const publishMissedStep = emitNative('session.step.ended', {
      assistantMessageID: 'missed-start', tokens: { input: 50 },
    });
    try {
      await expect.poll(() => client.sessionMessageGet.mock.calls.length).toBe(1);
      void emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });
      await expect.poll(() => sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      await expect(promptPromise).resolves.toBeUndefined();

      await emitNative('session.step.started', {
        assistantMessageID: 'newer-step', model: { providerID: 'openai', id: 'gpt-5.2' },
      });
      await emitNative('session.step.ended', {
        assistantMessageID: 'newer-step', tokens: { input: 100 },
      });
      await expect.poll(() => sentAgentMessagesOfType(session, 'token_count')).toEqual([
        expect.objectContaining({ model: 'openai/gpt-5.2', used: 100 }),
      ]);
      recoveredMessage.resolve({
        info: { id: 'missed-start', role: 'assistant', model: { providerID: 'openai', modelID: 'gpt-5.2' } },
      });
      await publishMissedStep;
      await flushTranscriptCommitMicrotasks();
      expect(sentAgentMessagesOfType(session, 'token_count')).toEqual([
        expect.objectContaining({ model: 'openai/gpt-5.2', used: 100 }),
      ]);
    } finally {
      recoveredMessage.resolve(null);
      await runtime.reset();
    }
  });

  it('keeps live provider model metadata when auth is CLI-managed and provider env vars are absent', async () => {
    const client = createFakeClient();
    client.globalConfigGet = vi.fn(async () => ({}));
    client.providersList = vi.fn(async () => ([
      {
        id: 'openai',
        env: ['OPENAI_API_KEY'],
        models: ({
          'gpt-5.3-codex': {
            id: 'gpt-5.3-codex',
            name: 'GPT-5.3 Codex',
            status: 'active',
            capabilities: { toolcall: true, reasoning: true, input: { text: true } },
            limit: { context: 400000, input: 272000, output: 128000 },
            variants: {
              medium: { reasoningEffort: 'medium' },
            },
          },
        }) as Record<string, unknown>,
      },
    ]));

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
      env: {},
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await expect.poll(() => session.updateMetadata.mock.calls.length).toBeGreaterThan(0);

    expect(session.__getMetadata().sessionModelsV1).toMatchObject({
      currentModelId: 'openai/gpt-5.3-codex',
      availableModels: [
        expect.objectContaining({
          id: 'openai/gpt-5.3-codex',
          contextWindowTokens: 400000,
        }),
      ],
    });

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'msg_assistant_usage_cli_auth_1',
            role: 'assistant',
            sessionID: 'ses_1',
            providerID: 'openai',
            modelID: 'gpt-5.3-codex',
            tokens: {
              input: 160,
            },
          },
        },
      },
    });

    await vi.waitFor(() => expect(session.sendAgentMessage).toHaveBeenCalledWith('opencode', expect.objectContaining({
      type: 'token_count',
      key: 'opencode-session:ses_1',
      model: 'openai/gpt-5.3-codex',
      used: 160,
      size: 400_000,
    })));
  });

  it('omits Anthropic retired models from OpenCode session model metadata even when OpenCode reports active', async () => {
    const client = createFakeClient();
    client.globalConfigGet = vi.fn(async () => ({ model: 'anthropic/claude-3-5-haiku-20241022' }));
    client.providersList = vi.fn(async () => ([
      {
        id: 'anthropic',
        env: ['ANTHROPIC_API_KEY'],
        models: ({
          'claude-3-5-haiku-20241022': {
            id: 'claude-3-5-haiku-20241022',
            name: 'Claude Haiku 3.5',
            status: 'active',
            capabilities: { toolcall: true, input: { text: true } },
          },
          'claude-haiku-4-5-20251001': {
            id: 'claude-haiku-4-5-20251001',
            name: 'Claude Haiku 4.5',
            status: 'active',
            capabilities: { toolcall: true, input: { text: true } },
          },
        }) as Record<string, unknown>,
      },
    ]));

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await expect.poll(() => session.updateMetadata.mock.calls.length).toBeGreaterThan(0);

    expect(session.__getMetadata().sessionModelsV1).toMatchObject({
      currentModelId: 'anthropic/claude-haiku-4-5-20251001',
      availableModels: [
        expect.objectContaining({ id: 'anthropic/claude-haiku-4-5-20251001' }),
      ],
    });
    expect(session.__getMetadata().sessionModelsV1?.availableModels).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'anthropic/claude-3-5-haiku-20241022' })]),
    );
  });

  it('applies the OpenCode session directory after sessionCreate when available', async () => {
    const client = createFakeClient();
    client.sessionCreate = vi.fn(async () => ({ id: 'ses_1', directory: '/created' }));

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/fallback',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    expect(client.setDirectoryOverride).toHaveBeenCalledWith('/created');
    expect(client.__getDirectoryOverride()).toBe('/created');
    expect(session.setRuntimeWorkingDirectory).toHaveBeenCalledWith('/created');
  });

  it('creates a session with the safe-yolo ruleset when permission mode is safe-yolo', async () => {
    const client = createFakeClient();
    client.sessionCreate = vi.fn(async () => ({ id: 'ses_1' }));

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'safe-yolo',
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    expect(runtime.shouldResumeAfterPermissionModeChange()).toBe(true);
    expect(client.sessionCreate).toHaveBeenCalledTimes(1);
    const firstCall = (client.sessionCreate as any).mock.calls[0]?.[0] as any;
    expect(firstCall).toMatchObject({
      permission: expect.arrayContaining([
        { permission: '*', pattern: '*', action: 'ask' },
        { permission: 'edit', pattern: '*', action: 'allow' },
        { permission: 'bash', pattern: '*', action: 'ask' },
        { permission: 'external_directory', pattern: '*', action: 'ask' },
      ]),
    });
  });

  it('creates a session with the read-only ruleset when permission mode is read-only', async () => {
    const client = createFakeClient() as any;
    client.sessionCreate = vi.fn(async () => ({ id: 'ses_1' }));

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'read-only',
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    expect(client.sessionCreate).toHaveBeenCalledTimes(1);
    const firstCall = (client.sessionCreate as any).mock.calls[0]?.[0] as any;
    expect(firstCall).toMatchObject({
      permission: expect.arrayContaining([
        { permission: '*', pattern: '*', action: 'deny' },
        { permission: 'edit', pattern: '*', action: 'deny' },
        { permission: 'bash', pattern: '*', action: 'deny' },
        { permission: 'external_directory', pattern: '*', action: 'deny' },
        { permission: 'read', pattern: '*', action: 'allow' },
      ]),
    });
  });

  it('creates a session with the yolo ruleset when permission mode is yolo', async () => {
    const client = createFakeClient() as any;
    client.sessionCreate = vi.fn(async () => ({ id: 'ses_1' }));

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'yolo',
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    expect(client.sessionCreate).toHaveBeenCalledTimes(1);
    const firstCall = (client.sessionCreate as any).mock.calls[0]?.[0] as any;
    expect(firstCall).toMatchObject({
      permission: expect.arrayContaining([
        { permission: '*', pattern: '*', action: 'allow' },
        { permission: 'edit', pattern: '*', action: 'allow' },
        { permission: 'bash', pattern: '*', action: 'allow' },
        { permission: 'external_directory', pattern: '*', action: 'allow' },
      ]),
    });
  });

  it('dedupes thinking signals for repeated busy/idle events and does not flood keepAlive', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const onThinkingChange = vi.fn();

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange,
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    runtime.beginTurn();
    await client.__emit({ directory: '/tmp', payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
    runtime.flushTurn();

    expect(onThinkingChange.mock.calls).toEqual([[true], [false]]);
    expect(session.keepAlive.mock.calls).toEqual([[true, 'remote'], [false, 'remote']]);
  });

  it('keeps the Happier session active while OpenCode remains busy', async () => {
    vi.useFakeTimers();
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({
        localId: 'local-active-keepalive-heartbeat',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_ACTIVE_KEEPALIVE_INTERVAL_MS: '100',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session, onThinkingChange } = started;
      session.keepAlive.mockClear();
      onThinkingChange.mockClear();

      client.__setStatusType('busy');
      await client.__emit({ directory: '/tmp', payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } } });
      expect(session.keepAlive.mock.calls).not.toContainEqual([false, 'remote']);

      await advanceTimersAndFlush(100);
      await advanceTimersAndFlush(200);
      expect(session.keepAlive.mock.calls).toEqual([
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
      ]);
      expect(onThinkingChange.mock.calls).not.toContainEqual([false]);

      await emitAssistantMessageUpdated(client, { messageId: 'msg_active_keepalive_done', finish: 'stop' });
      await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      await flushTranscriptCommitMicrotasks();
      expect(session.keepAlive.mock.calls).toEqual([
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
        [false, 'remote'],
      ]);
      expect(onThinkingChange.mock.calls).toEqual([[false]]);

      await advanceTimersAndFlush(300);
      expect(session.keepAlive.mock.calls).toEqual([
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
        [false, 'remote'],
      ]);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('keeps the Happier session active when a live OpenCode tool part is running without an active Happier turn', async () => {
    vi.useFakeTimers();
    const client = createFakeClient();
    const session = createFakeSession();
    const onThinkingChange = vi.fn();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      env: {
        ...process.env,
        HAPPIER_OPENCODE_SERVER_ACTIVE_KEEPALIVE_INTERVAL_MS: '100',
      },
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange,
    }, {
      createClient: async () => client as any,
    });

    try {
      await runtime.startOrLoad({});

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_running_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_running_tool',
              callID: 'call_running_tool',
              tool: 'bash',
              state: { status: 'running', input: {} },
            },
          },
        },
      });
      await flushTranscriptCommitMicrotasks();
      expect(session.keepAlive.mock.calls).toEqual([[true, 'remote']]);
      expect(onThinkingChange).not.toHaveBeenCalled();

      await advanceTimersAndFlush(200);
      expect(session.keepAlive.mock.calls).toEqual([
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
      ]);

      await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      await flushTranscriptCommitMicrotasks();
      expect(session.keepAlive.mock.calls).toEqual([
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
      ]);
      expect(onThinkingChange).not.toHaveBeenCalled();

      await advanceTimersAndFlush(200);
      expect(session.keepAlive.mock.calls).toEqual([
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
      ]);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_running_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_running_tool',
              callID: 'call_running_tool',
              tool: 'bash',
              state: { status: 'completed', input: {}, output: 'ok' },
            },
          },
        },
      });
      await flushTranscriptCommitMicrotasks();
      expect(session.keepAlive.mock.calls).toEqual([
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
        [true, 'remote'],
        [false, 'remote'],
      ]);
    } finally {
      await runtime.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('maps OpenCode compaction lifecycle events to structured transcript events', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    (session.sendAgentMessage as any).mockClear();

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.next.compaction.started',
        properties: { sessionID: 'ses_1', messageID: 'compact_1', reason: 'auto' },
      },
    });
    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.next.compaction.delta',
        properties: { sessionID: 'ses_1', messageID: 'compact_1', text: 'private summary text' },
      },
    });
    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.next.compaction.ended',
        properties: { sessionID: 'ses_1', messageID: 'compact_1', reason: 'auto', text: '', recent: '' },
      },
    });

    await expect.poll(() => session.sendAgentMessage.mock.calls
      .map((call: unknown[]) => call[1])
      .filter((body: unknown) => readOptionalRecord(body)?.type === 'context-compaction')).toEqual([
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'started',
        provider: 'opencode',
        source: 'provider-event',
        trigger: 'auto',
        lifecycleId: 'opencode:context-compaction:ses_1:compact_1',
        providerEventId: 'compact_1',
        providerSessionId: 'ses_1',
      }),
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'completed',
        provider: 'opencode',
        source: 'provider-event',
        trigger: 'auto',
        lifecycleId: 'opencode:context-compaction:ses_1:compact_1',
        providerEventId: 'compact_1',
        providerSessionId: 'ses_1',
      }),
    ]);
    expect(JSON.stringify(session.sendAgentMessage.mock.calls)).not.toContain('private summary text');
  });

  it('maps an OpenCode compaction delta to progress when the start event was missed', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    (session.sendAgentMessage as any).mockClear();

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.next.compaction.delta',
        properties: { sessionID: 'ses_1', id: 'compact_1', summary: 'private summary text' },
      },
    });

    await vi.waitFor(() => expect(session.sendAgentMessage).toHaveBeenCalledWith('opencode', expect.objectContaining({
      type: 'context-compaction',
      phase: 'progress',
      provider: 'opencode',
      source: 'provider-event',
      lifecycleId: 'opencode:context-compaction:ses_1:compact_1',
      providerEventId: 'compact_1',
      providerSessionId: 'ses_1',
    })));
    expect(JSON.stringify(session.sendAgentMessage.mock.calls)).not.toContain('private summary text');
  });

  it('maps OpenCode session.compacted events to structured transcript events', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    (session.sendAgentMessage as any).mockClear();

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.compacted',
        properties: { sessionID: 'ses_1' },
      },
    });

    await vi.waitFor(() => expect(session.sendAgentMessage).toHaveBeenCalledWith('opencode', expect.objectContaining({
      type: 'context-compaction',
      phase: 'completed',
      provider: 'opencode',
      source: 'provider-event',
      lifecycleId: 'opencode:context-compaction:ses_1',
      providerSessionId: 'ses_1',
    })));
  });

  it('triggers manual compaction through the V1 summarize endpoint and emits synchronous lifecycle events', async () => {
    const client = createFakeClient();
    // V1 `summarize` is synchronous: the HTTP return is completion, so the runtime fallback
    // stays the completion signal. V2 `compact` is async admission (see the delayed tests below).
    client.supportsInFlightSteer.mockReturnValue(false);
    client.getApiGeneration.mockResolvedValue('v1');
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    (session.sendAgentMessage as any).mockClear();
    await runtime.compactContext('/compact');

    expect(client.sessionSummarize).toHaveBeenCalledWith({
      sessionId: 'ses_1',
      model: { providerID: 'openai', modelID: 'gpt-5.2' },
      auto: false,
    });
    expect(client.sessionPromptAsync).not.toHaveBeenCalled();
    const compactionEvents = session.sendAgentMessage.mock.calls
      .map((call: unknown[]) => call[1])
      .filter((body: any) => body?.type === 'context-compaction');
    expect(compactionEvents).toEqual([
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'started',
        source: 'user-command',
        trigger: 'manual',
        lifecycleId: 'opencode:context-compaction:ses_1:manual:1',
        providerSessionId: 'ses_1',
      }),
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'completed',
        source: 'runtime',
        trigger: 'manual',
        lifecycleId: 'opencode:context-compaction:ses_1:manual:1',
        providerSessionId: 'ses_1',
      }),
    ]);
  });

  it('links OpenCode session.compacted terminal events to the active manual compaction lifecycle', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    client.sessionSummarize.mockImplementationOnce(async () => {
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.compacted',
          properties: { sessionID: 'ses_1' },
        },
      });
    });
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    (session.sendAgentMessage as any).mockClear();
    await runtime.compactContext('/compact');

    await expect.poll(() => session.sendAgentMessage.mock.calls
      .map((call: unknown[]) => call[1])
      .filter((body: unknown) => readOptionalRecord(body)?.type === 'context-compaction')).toEqual([
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'started',
        source: 'user-command',
        trigger: 'manual',
        lifecycleId: 'opencode:context-compaction:ses_1:manual:1',
        providerSessionId: 'ses_1',
      }),
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'completed',
        source: 'provider-event',
        trigger: 'manual',
        lifecycleId: 'opencode:context-compaction:ses_1:manual:1',
        providerSessionId: 'ses_1',
      }),
    ]);
  });

  it('leaves V2 manual compaction open on admission and completes on the delayed ended event', async () => {
    // Released V2 `POST /api/session/:id/compact` admits a `SessionInbox.Compaction` request;
    // the HTTP return is not completion. The delayed `session.compaction.ended` frame (already
    // translated to `session.next.compaction.ended` by the event adapter) settles the manual
    // lifecycle. Emitting completed on admission would falsely complete before the provider runs.
    const client = createFakeClient();
    expect(client.supportsInFlightSteer()).toBe(true);
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    (session.sendAgentMessage as any).mockClear();
    await runtime.compactContext('/compact');

    // Admission alone must not complete: only the user-command start is emitted.
    const admitted = session.sendAgentMessage.mock.calls
      .map((call: unknown[]) => call[1])
      .filter((body: any) => body?.type === 'context-compaction');
    expect(admitted).toEqual([
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'started',
        source: 'user-command',
        trigger: 'manual',
        lifecycleId: 'opencode:context-compaction:ses_1:manual:1',
        providerSessionId: 'ses_1',
      }),
    ]);

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.next.compaction.ended',
        properties: { sessionID: 'ses_1', messageID: 'compact_1', reason: 'manual', text: '', recent: '' },
      },
    });

    await expect.poll(() => session.sendAgentMessage.mock.calls
      .map((call: unknown[]) => call[1])
      .filter((body: unknown) => readOptionalRecord(body)?.type === 'context-compaction')).toEqual([
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'started',
        source: 'user-command',
        trigger: 'manual',
        lifecycleId: 'opencode:context-compaction:ses_1:manual:1',
        providerSessionId: 'ses_1',
      }),
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'completed',
        source: 'provider-event',
        trigger: 'manual',
        lifecycleId: 'opencode:context-compaction:ses_1:manual:1',
        providerSessionId: 'ses_1',
      }),
    ]);
  });

  it('fails the open V2 manual compaction on the delayed error event instead of the admission return', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    (session.sendAgentMessage as any).mockClear();
    await runtime.compactContext('/compact');

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.next.compaction.ended',
        properties: { sessionID: 'ses_1', messageID: 'compact_1', reason: 'manual', error: { message: 'boom' } },
      },
    });

    await expect.poll(() => session.sendAgentMessage.mock.calls
      .map((call: unknown[]) => call[1])
      .filter((body: unknown) => readOptionalRecord(body)?.type === 'context-compaction')).toEqual([
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'started',
        source: 'user-command',
        trigger: 'manual',
        lifecycleId: 'opencode:context-compaction:ses_1:manual:1',
        providerSessionId: 'ses_1',
      }),
      expect.objectContaining({
        type: 'context-compaction',
        phase: 'failed',
        source: 'provider-event',
        trigger: 'manual',
        lifecycleId: 'opencode:context-compaction:ses_1:manual:1',
        providerSessionId: 'ses_1',
      }),
    ]);
  });

  it('publishes keepAlive when a turn starts and ends without status events', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const onThinkingChange = vi.fn();

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange,
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    runtime.beginTurn();
    runtime.flushTurn();

    expect(onThinkingChange.mock.calls).toEqual([[true], [false]]);
    expect(session.keepAlive.mock.calls).toEqual([[true, 'remote'], [false, 'remote']]);
  });

  it('sends prompt_async with a stable OpenCode-style messageID when localId is provided and waits for session.idle', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await runtime.setSessionMode('build');
    await runtime.setSessionModel('openai/gpt-5.2');
    await runtime.setSessionConfigOption('telemetry', true);
    await runtime.setSessionConfigOption('reasoning_effort', 'high');
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: ' local-1\n' });

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    expect(firstCall).toMatchObject({
      sessionId: 'ses_1',
      agent: 'build',
      model: { providerID: 'openai', modelID: 'gpt-5.2' },
      variant: 'high',
      config: { telemetry: true },
      parts: [{ type: 'text', text: 'hello' }],
    });
    expect(firstCall.config).not.toMatchObject({ variant: expect.anything() });
    expect(firstCall.messageId).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(session.__getMetadata()?.opencodeUserMessageIdMapV1?.byLocalId?.[' local-1\n']).toBe(firstCall.messageId);
    expect(session.__getMetadata()?.opencodeUserMessageIdMapV1?.byLocalId?.['local-1']).toBeUndefined();

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'hi' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('notifies provider prompt acceptance after prompt_async resolves before session idle', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const onProviderPromptAccepted = vi.fn();
    const promptPromise = (runtime as any).sendPromptWithMeta({
      text: 'hello',
      localId: 'local-provider-accepted',
      onProviderPromptAccepted,
    });
    const settlement = observePromiseSettlement(promptPromise);

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    await flushTranscriptCommitMicrotasks();

    expect(onProviderPromptAccepted).toHaveBeenCalledTimes(1);
    expect(settlement.status).toBe('pending');

    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_accepted' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('awaits provider prompt submission handoff after prompt_async resolves before session idle', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const onProviderPromptSubmitted = vi.fn(async () => undefined);
    const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
      text: 'hello',
      localId: 'local-provider-submitted',
      onProviderPromptSubmitted,
    });
    const settlement = observePromiseSettlement(promptPromise);

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    await flushTranscriptCommitMicrotasks();

    expect(onProviderPromptSubmitted).toHaveBeenCalledTimes(1);
    expect(settlement.status).toBe('pending');

    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_submitted' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('rejects attempt submission when the turn resolves before prompt_async acknowledgement', async () => {
    const client = createFakeClient();
    let resolvePromptAsync!: () => void;
    const pendingPromptAsync = new Promise<void>((resolve) => {
      resolvePromptAsync = resolve;
    });
    client.sessionPromptAsync = vi.fn(async () => await pendingPromptAsync);
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();

      const onProviderPromptSubmitted = vi.fn(async () => undefined);
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'hello',
        localId: 'local-provider-unconfirmed',
        onProviderPromptSubmitted,
      });
      void promptPromise.catch(() => undefined);

      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_unconfirmed' });

      await expect(promptPromise).rejects.toThrow(/submission.*unconfirmed/i);
      expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);
      expect(onProviderPromptSubmitted).not.toHaveBeenCalled();
    } finally {
      resolvePromptAsync();
      await runtime.reset().catch(() => undefined);
    }
  });

  it('does not pass an explicit Anthropic retired model override to OpenCode prompt_async', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await runtime.setSessionModel('anthropic/claude-3-5-haiku-20241022');
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello' });

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    expect(firstCall).toMatchObject({
      sessionId: 'ses_1',
      parts: [{ type: 'text', text: 'hello' }],
    });
    expect(firstCall.model).toBeUndefined();

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('rejects a qualified model absent from an authoritative provider inventory before prompt_async', async () => {
    const client = createFakeClient();
    client.providersList = vi.fn(async () => ([
      {
        id: 'openai',
        env: ['OPENAI_API_KEY'],
        models: ({
          'gpt-5.6-luna': {
            id: 'gpt-5.6-luna',
            name: 'GPT-5.6 Luna',
            status: 'active',
            capabilities: { input: { text: true } },
          },
        }) as Record<string, unknown>,
      },
    ]));
    client.sessionPromptAsync = vi.fn(async () => {
      throw new Error('prompt_async must not be called for an unavailable qualified model');
    });
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await runtime.setSessionModel('openai-codex/gpt-5.6-luna');
    runtime.beginTurn();

    const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
      text: 'hello',
      localId: 'local-invalid-qualified-model',
    });

    await expect(promptPromise).rejects.toMatchObject({
      name: 'ProviderPromptSubmissionRejectedBeforeEffectError',
      reason: 'provider_rejected_before_acceptance',
    });
    expect(client.sessionPromptAsync).not.toHaveBeenCalled();
    await expect.poll(() => session.sessionTurnLifecycle.failTurn.mock.calls.length).toBe(1);
    expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode',
      issue: expect.objectContaining({
        source: 'provider_session_error',
        providerTurnId: expect.any(String),
      }),
      providerTurnId: expect.any(String),
    }));
    expect(sentAgentMessagesOfType(session, 'turn_failed')).toHaveLength(0);

    await runtime.reset();
  });

  it('dispatches an inventory-backed qualified model with its low variant', async () => {
    const client = createFakeClient();
    client.providersList = vi.fn(async () => ([
      {
        id: 'openai',
        env: ['OPENAI_API_KEY'],
        models: ({
          'gpt-5.6-luna': {
            id: 'gpt-5.6-luna',
            name: 'GPT-5.6 Luna',
            status: 'active',
            capabilities: { input: { text: true } },
            variants: { low: { reasoningEffort: 'low' } },
          },
        }) as Record<string, unknown>,
      },
    ]));
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await runtime.setSessionModel('openai/gpt-5.6-luna');
    await runtime.setSessionConfigOption('reasoning_effort', 'low');
    runtime.beginTurn();

    const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
      text: 'hello',
      localId: 'local-valid-qualified-model',
    });

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    expect(readOpenCodePromptAsyncCall(client, 0)).toMatchObject({
      sessionId: 'ses_1',
      model: { providerID: 'openai', modelID: 'gpt-5.6-luna' },
      variant: 'low',
      parts: [{ type: 'text', text: 'hello' }],
    });

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_luna', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_luna', partID: 'part_luna', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_luna' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('preserves qualified custom-model dispatch when provider inventory is unavailable', async () => {
    const client = createFakeClient();
    client.providersList = vi.fn(async () => {
      throw new Error('provider inventory unavailable');
    });
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await runtime.setSessionModel('custom-provider/custom-model');
    runtime.beginTurn();

    const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
      text: 'hello',
      localId: 'local-custom-model-inventory-unavailable',
    });

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    expect(readOpenCodePromptAsyncCall(client, 0)).toMatchObject({
      sessionId: 'ses_1',
      model: { providerID: 'custom-provider', modelID: 'custom-model' },
      parts: [{ type: 'text', text: 'hello' }],
    });

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_custom', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_custom', partID: 'part_custom', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_custom' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('resolves bare OpenCode model overrides against the active default provider before prompt_async', async () => {
    const client = createFakeClient();
    client.globalConfigGet = vi.fn(async () => ({ model: 'openai/gpt-5.5-pro' }));
    client.providersList = vi.fn(async () => ([
      {
        id: 'openai',
        env: ['OPENAI_API_KEY'],
        models: ({
          'gpt-5.5-pro': { id: 'gpt-5.5-pro', name: 'GPT-5.5 Pro', status: 'active', capabilities: { input: { text: true } } },
          'gpt-5.4-mini': { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini', status: 'active', capabilities: { input: { text: true } } },
        }) as Record<string, unknown>,
      },
    ]));
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await runtime.setSessionModel('gpt-5.4-mini');
    runtime.beginTurn();

    const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({ text: 'hello' });

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = readOpenCodePromptAsyncCall(client, 0);
    expect(firstCall).toMatchObject({
      sessionId: 'ses_1',
      model: { providerID: 'openai', modelID: 'gpt-5.4-mini' },
      parts: [{ type: 'text', text: 'hello' }],
    });

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it.each([
    ['gpt-5.4-mini', false],
    ['openai/gpt-5.4-mini', false],
    ['openai/gpt-5.4-mini', true],
  ] as const)('uses newly discovered per-message model %s without replacing the selected model (older capacity: %s)', async (override, olderCapacity) => {
    const client = createFakeClient();
    client.globalConfigGet = vi.fn(async () => ({ model: 'openai/gpt-5.5-pro' }));
    const models: Record<string, unknown> = {
      'gpt-5.2': { id: 'gpt-5.2', name: 'GPT-5.2', status: 'active', capabilities: { input: { text: true } }, limit: { context: 400000 } },
    };
    client.providersList = vi.fn(async () => ([
      {
        id: 'openai',
        env: ['OPENAI_API_KEY'],
        models,
      },
    ]));
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await runtime.setSessionModel('openai/gpt-5.2');
    await expect.poll(() => session.__getMetadata().sessionModelsV1?.currentModelId).toBe('openai/gpt-5.2');
    models['gpt-5.4-mini'] = { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini', status: 'active', capabilities: { input: { text: true } }, limit: { context: 123456 } };
    let finishCatalogRefresh!: () => void;
    client.appCommands = vi.fn(() => new Promise<never[]>((resolve) => {
      finishCatalogRefresh = () => resolve([]);
    }));
    const currentModels = { ...models };
    let captureOlderInventory = true;
    client.providersList = vi.fn(async () => [{
      id: 'openai', env: ['OPENAI_API_KEY'],
      models: captureOlderInventory ? {
        'gpt-5.2': { id: 'gpt-5.2', status: 'active', capabilities: { input: { text: true } } },
        ...(olderCapacity ? {
          'gpt-5.4-mini': { id: 'gpt-5.4-mini', status: 'active', capabilities: { input: { text: true } }, limit: { context: 64000 } },
        } : {}),
      } : currentModels,
    }]);
    await runtime.setSessionMode('build');
    await expect.poll(() => typeof finishCatalogRefresh).toBe('function');
    const finishOlderCatalogRefresh = finishCatalogRefresh;
    captureOlderInventory = false;
    runtime.beginTurn();

    const firstPrompt = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
      text: 'hello',
      localId: 'local-message-model',
      meta: { model: override },
    });

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    expect(readOpenCodePromptAsyncCall(client, 0)).toMatchObject({
      sessionId: 'ses_1',
      model: { providerID: 'openai', modelID: 'gpt-5.4-mini' },
      parts: [{ type: 'text', text: 'hello' }],
    });

    const modelsBeforeOlderRefresh = session.__getMetadata().sessionModelsV1;
    finishOlderCatalogRefresh();
    await expect.poll(() => session.__getMetadata().sessionModelsV1).not.toBe(modelsBeforeOlderRefresh);
    expect(session.__getMetadata().sessionModelsV1?.availableModels).toEqual([
      expect.objectContaining({ id: 'openai/gpt-5.2', contextWindowTokens: 400000 }),
      ...(olderCapacity ? [expect.objectContaining({ id: 'openai/gpt-5.4-mini', contextWindowTokens: 123456 })] : []),
    ]);
    await client.__emit({ directory: '/tmp', payload: { type: 'message.updated', properties: { info: {
      id: 'usage-new-model', role: 'assistant', sessionID: 'ses_1',
      providerID: 'openai', modelID: 'gpt-5.4-mini', tokens: { input: 160 },
    } } } });
    await expect.poll(() => sentAgentMessagesOfType(session, 'token_count')).toEqual([
      expect.objectContaining({ model: 'openai/gpt-5.4-mini', used: 160, size: 123456 }),
    ]);
    await client.__emit({ directory: '/tmp', payload: { type: 'message.updated', properties: { info: {
      id: 'usage-current-model', role: 'assistant', sessionID: 'ses_1',
      providerID: 'openai', modelID: 'gpt-5.2', tokens: { input: 170 },
    } } } });
    await expect.poll(() => sentAgentMessagesOfType(session, 'token_count')).toEqual([
      expect.objectContaining({ model: 'openai/gpt-5.4-mini', used: 160, size: 123456 }),
      expect.objectContaining({ model: 'openai/gpt-5.2', used: 170, size: 400000 }),
    ]);
    finishCatalogRefresh();

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });
    await expect(firstPrompt).resolves.toBeUndefined();

    runtime.beginTurn();
    const secondPrompt = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
      text: 'again',
      localId: 'local-selected-model',
    });

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);
    expect(readOpenCodePromptAsyncCall(client, 1)).toMatchObject({
      sessionId: 'ses_1',
      model: { providerID: 'openai', modelID: 'gpt-5.2' },
      parts: [{ type: 'text', text: 'again' }],
    });

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_2', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_2', partID: 'part_2', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_2' });
    await expect(secondPrompt).resolves.toBeUndefined();
  });

  it('does not override the selected model even when MCP servers are configured and the OpenCode default model lacks tool-call support', async () => {
    const client = createFakeClient();
    const session = createFakeSession();

    client.globalConfigGet = vi.fn(async () => ({ model: 'openai/gpt-legacy' }));
    client.providersList = vi.fn(async () => ([
      {
        id: 'openai',
        env: ['OPENAI_API_KEY'],
        models: ({
          'gpt-legacy': { id: 'gpt-legacy', name: 'Legacy', status: 'active', capabilities: { toolcall: false, input: { text: true } } },
          'gpt-5.2': { id: 'gpt-5.2', name: 'GPT-5.2', status: 'active', capabilities: { toolcall: true, input: { text: true } } },
        }) as Record<string, unknown>,
      },
    ]));

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        happier: { command: 'node', args: ['-e', 'process.exit(0)'] },
      },
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});

    await expect.poll(() => session.updateMetadata.mock.calls.length).toBeGreaterThan(0);
    const metadata = session.__getMetadata();
    expect(metadata.sessionModelsV1?.currentModelId).toBe('openai/gpt-legacy');
    expect(metadata.sessionModelsV1?.availableModels).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'openai/gpt-legacy' })]),
    );

    runtime.beginTurn();
    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello' });

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    expect(firstCall).toMatchObject({
      sessionId: 'ses_1',
      parts: [{ type: 'text', text: 'hello' }],
    });
    expect(firstCall.model).toBeUndefined();

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });
    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('does not append hidden change-title instructions to OpenCode prompts', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    runtime.beginTurn();
    const firstPromptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    expect(firstCall).toMatchObject({
      sessionId: 'ses_1',
      parts: [{ type: 'text', text: 'hello' }],
    });

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });
    await expect(firstPromptPromise).resolves.toBeUndefined();

    runtime.beginTurn();
    const secondPromptPromise = (runtime as any).sendPromptWithMeta({ text: 'again' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);
    const secondCall = (client.sessionPromptAsync as any).mock.calls[1]?.[0] as any;
    expect(secondCall).toMatchObject({
      sessionId: 'ses_1',
      parts: [{ type: 'text', text: 'again' }],
    });

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_2', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_2', partID: 'part_2', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_2' });
    await expect(secondPromptPromise).resolves.toBeUndefined();
  });

  it('leaves prompts mentioning change-title tools unchanged', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        happier: { command: 'node', args: ['-e', 'process.exit(0)'] },
      },
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    runtime.beginTurn();
    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello (mcp__happier__change_title)' });

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    expect(firstCall).toMatchObject({
      sessionId: 'ses_1',
      parts: [{ type: 'text', text: 'hello (mcp__happier__change_title)' }],
    });

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_sendprompt_non_resume_1' });
    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('does not transcribe change_title tool parts as tool-call/tool-result messages', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    (session.sendAgentMessage as any).mockClear();

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_title_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_1',
            callID: 'call_title_1',
            tool: 'happier_change_title',
            state: {
              status: 'completed',
              input: { title: 'My Title' },
              output: 'ok',
            },
          },
        },
      },
    });

    expect(session.sendAgentMessage).not.toHaveBeenCalled();
  });

  it('canonicalizes custom MCP tool aliases from configured OpenCode servers before sending transcript tool events', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {
        qa_marker_stdio_20260306: {
          type: 'local',
          command: 'node',
          args: ['server.js'],
        } as any,
      },
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    (session.sendAgentMessage as any).mockClear();

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_custom_mcp_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_custom_1',
            callID: 'call_custom_mcp_1',
            tool: `${sessionMcpName('happy_sess_opencode', 'qa_marker_stdio_20260306')}_get_marker`,
            state: {
              status: 'completed',
              input: {},
              output: 'marker-ok',
            },
          },
        },
      },
    });
    await flushTranscriptCommitMicrotasks();

    expect(session.sendAgentMessage).toHaveBeenCalledWith(
      'opencode',
      expect.objectContaining({
        type: 'tool-call',
        callId: 'call_custom_mcp_1',
        name: 'mcp__qa_marker_stdio_20260306__get_marker',
      }),
      expect.any(Object),
    );
  });

  it('does not trigger unhandledRejection when an async event handler path throws during tool processing', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    (session.sendAgentMessage as any).mockImplementation(() => {
      throw new Error('tool send failed');
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});

      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_tool_unhandled_1',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_unhandled_1',
              callID: 'call_unhandled_1',
              tool: 'bash',
              state: {
                status: 'completed',
                input: { command: 'echo hi' },
                output: 'ok',
              },
            },
          },
        },
      });

      await flushTranscriptCommitMicrotasks();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    expect(unhandled).toEqual([]);
  });

  it('omits custom messageID for resumed prompts so OpenCode can keep assigning vendor user ids after resume', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });

    runtime.beginTurn();
    const firstPromptPromise = (runtime as any).sendPromptWithMeta({ text: 'first after resume', localId: 'resume-local-1' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    expect(firstCall).toMatchObject({
      sessionId: 'ses_remote',
      parts: [{ type: 'text', text: 'first after resume' }],
    });
    expect(firstCall.messageId).toBeUndefined();

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_first', type: 'text', sessionID: 'ses_remote' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_remote', messageID: 'msg_asst_first', partID: 'part_first', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { sessionId: 'ses_remote', messageId: 'msg_asst_first' });
    await expect(firstPromptPromise).resolves.toBeUndefined();

    runtime.beginTurn();
    const secondPromptPromise = (runtime as any).sendPromptWithMeta({ text: 'second after resume', localId: 'resume-local-2' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);
    const secondCall = (client.sessionPromptAsync as any).mock.calls[1]?.[0] as any;
    expect(secondCall).toMatchObject({
      sessionId: 'ses_remote',
      parts: [{ type: 'text', text: 'second after resume' }],
    });
    expect(secondCall.messageId).toBeUndefined();

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_second', type: 'text', sessionID: 'ses_remote' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_remote', messageID: 'msg_asst_second', partID: 'part_second', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { sessionId: 'ses_remote', messageId: 'msg_asst_second' });
    await expect(secondPromptPromise).resolves.toBeUndefined();
  });

  it('does not block the first prompt after resume behind a stale busy status snapshot', async () => {
    const prevPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    const prevStatusPoll = process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';
    process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = '1';
    try {
      const resumedSessionId = 'ses_1';
      const client = createFakeClient();
      client.sessionGet = vi.fn(async () => ({ id: resumedSessionId }));
      client.sessionStatusList = vi.fn(async () => ({ ses_1: { type: 'busy' } }));

      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({ resumeId: 'ses_remote' });

      runtime.beginTurn();
      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'first after resume', localId: 'resume-local-stale-busy' });

      await expect.poll(() => client.sessionPromptAsync.mock.calls.length, { timeout: 200 }).toBe(1);

      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.updated', properties: { part: { id: 'part_resume_stale_busy', type: 'text', sessionID: resumedSessionId } } },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: {
            sessionID: resumedSessionId,
            messageID: 'msg_asst_resume_stale_busy',
            partID: 'part_resume_stale_busy',
            delta: 'ok',
          },
        },
      });
      await emitTerminalAssistantAndIdle(client, {
        sessionId: resumedSessionId,
        messageId: 'msg_asst_resume_stale_busy',
      });

      await expect(promptPromise).resolves.toBeUndefined();
    } finally {
      if (prevPollInterval === undefined) delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      else process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = prevPollInterval;
      if (prevStatusPoll === undefined) delete process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
      else process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = prevStatusPoll;
    }
  });

  it('backfills vendor-assigned user messageID for the first prompt after resume', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    session.__getMetadata().opencodeSessionId = 'ses_remote';

    let promptSent = false;
    client.sessionPromptAsync = vi.fn(async () => {
      promptSent = true;
    });
    client.sessionMessagesList = vi.fn(async () => {
      if (!promptSent) {
        return [
          {
            info: { id: 'msg_existing_1', role: 'assistant', time: { created: 1 } },
            parts: [{ type: 'text', text: 'existing' }],
          },
        ];
      }
      return [
        {
          info: { id: 'msg_existing_1', role: 'assistant', time: { created: 1 } },
          parts: [{ type: 'text', text: 'existing' }],
        },
        {
          info: { id: 'msg_vendor_user_1', role: 'user', time: { created: 2 } },
          parts: [{ type: 'text', text: 'first after resume' }],
        },
      ];
    });

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });

    runtime.beginTurn();
    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'first after resume', localId: 'resume-local-1' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    expect(firstCall.messageId).toBeUndefined();

    await expect.poll(
      () => session.__getMetadata()?.opencodeUserMessageIdMapV1?.byLocalId?.['resume-local-1'],
    ).toBe('msg_vendor_user_1');

      await client.__emitLive({
      directory: '/tmp',
      payload: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'msg_asst_first',
            role: 'assistant',
            sessionID: 'ses_remote',
            parentID: 'msg_vendor_user_1',
            time: { created: 3 },
          },
        },
      },
    });
      await client.__emitLive({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_first',
            type: 'text',
            sessionID: 'ses_remote',
            messageID: 'msg_asst_first',
            text: 'resumed turn is visible live',
          },
        },
      },
    });
    await flushTranscriptCommitMicrotasks();
    expect(
      getCommittedTranscriptRows(session, { type: 'message', sidechainId: null })
        .map((row) => row.body.message),
    ).toEqual(['resumed turn is visible live']);

    await emitTerminalAssistantAndIdle(client, { sessionId: 'ses_remote', messageId: 'msg_asst_first' });
    await expect(promptPromise).resolves.toBeUndefined();

    expect(session.__getMetadata()?.opencodeUserMessageIdMapV1?.byLocalId?.['resume-local-1']).toBe('msg_vendor_user_1');
  });

  it('backfills the first resumed sendPrompt call so native diff collection can resolve the resumed user message id', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    session.__getMetadata().opencodeSessionId = 'ses_remote';

    let promptSent = false;
    client.sessionPromptAsync = vi.fn(async () => {
      promptSent = true;
    });
    client.sessionMessagesList = vi.fn(async () => {
      if (!promptSent) {
        return [
          {
            info: { id: 'msg_existing_1', role: 'assistant', time: { created: 1 } },
            parts: [{ type: 'text', text: 'existing' }],
          },
        ];
      }
      return [
        {
          info: { id: 'msg_existing_1', role: 'assistant', time: { created: 1 } },
          parts: [{ type: 'text', text: 'existing' }],
        },
        {
          info: { id: 'msg_vendor_user_1', role: 'user', time: { created: 2 } },
          parts: [{ type: 'text', text: 'first after resume' }],
        },
      ];
    });
    client.sessionDiff.mockResolvedValue([
      {
        path: 'src/resumed.ts',
        diff: 'diff --git a/src/resumed.ts b/src/resumed.ts\n--- a/src/resumed.ts\n+++ b/src/resumed.ts\n@@ -1 +1 @@\n-old\n+new\n',
      },
    ]);

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });
    runtime.beginTurn();

    const promptPromise = runtime.sendPrompt('first after resume');
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    expect(firstCall.messageId).toBeUndefined();

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_resume_1', type: 'text', sessionID: 'ses_remote' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_remote', messageID: 'msg_asst_resume_1', partID: 'part_resume_1', delta: 'hi' } },
    });
    await emitTerminalAssistantAndIdle(client, { sessionId: 'ses_remote', messageId: 'msg_asst_resume_1' });

    await expect(promptPromise).resolves.toBeUndefined();

    expect(client.sessionDiff).toHaveBeenCalledTimes(1);
    expect(client.sessionDiff).toHaveBeenCalledWith({
      sessionId: 'ses_remote',
      messageId: 'msg_vendor_user_1',
    });
    expect(session.sendAgentMessage.mock.calls).toEqual(
      expect.arrayContaining([
        [
          'opencode',
          expect.objectContaining({
            type: 'tool-call',
            name: 'Diff',
            input: expect.objectContaining({
              files: [
                expect.objectContaining({
                  file_path: 'src/resumed.ts',
                  unified_diff: expect.stringContaining('src/resumed.ts'),
                }),
              ],
            }),
          }),
        ],
      ]),
    );
    const persistedLocalIds = Object.keys(session.__getMetadata()?.opencodeUserMessageIdMapV1?.byLocalId ?? {});
    expect(persistedLocalIds).toHaveLength(1);
    expect(session.__getMetadata()?.opencodeUserMessageIdMapV1?.byLocalId?.[persistedLocalIds[0] ?? '']).toBe('msg_vendor_user_1');
  });

  it('keeps non-resume sendPrompt calls without synthetic local identity', async () => {
    const client = createFakeClient() as any;
    const session = createFakeSession();

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = runtime.sendPrompt('hello');
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    expect(firstCall.messageId).toBeUndefined();

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_sendprompt_non_resume_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_sendprompt_non_resume_1', partID: 'part_sendprompt_non_resume_1', delta: 'ok' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_sendprompt_non_resume_1' });

    await expect(promptPromise).resolves.toBeUndefined();

    expect(session.__getMetadata()?.opencodeUserMessageIdMapV1).toBeUndefined();
  });

  it('imports native user history at idle without treating incomplete assistant text as settled', async () => {
    const client = createFakeClient() as any;
    const session = createFakeSession();
    let stage: 'initial' | 'busy' | 'idle' = 'initial';

    client.sessionMessagesList = vi.fn(async () => {
      if (stage === 'initial') return [];
      if (stage === 'busy') {
        return [
          {
            info: { id: 'msg_live_user_1', role: 'user', time: { created: 1 } },
            parts: [{ type: 'text', text: 'hello from the TUI' }],
          },
        ];
      }
      return [
        {
          info: { id: 'msg_live_user_1', role: 'user', time: { created: 1 } },
          parts: [{ type: 'text', text: 'hello from the TUI' }],
        },
        {
          info: { id: 'msg_live_assistant_1', role: 'assistant', time: { created: 2 } },
          parts: [{ type: 'text', text: 'reply from the TUI turn' }],
        },
      ];
    });

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});

    stage = 'busy';
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
    });
    await flushTranscriptCommitMicrotasks();

    expect(client.sessionMessagesList).not.toHaveBeenCalled();
    expect(session.sendUserTextMessageCommitted).not.toHaveBeenCalled();
    expect(session.keepAlive).toHaveBeenCalledWith(true, 'remote');

    stage = 'idle';
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });
    await flushTranscriptCommitMicrotasks();

    expect(client.sessionMessagesList).toHaveBeenCalledWith({ sessionId: 'ses_1' });
    expect(session.sendUserTextMessageCommitted).toHaveBeenCalledWith('hello from the TUI', expect.objectContaining({
      localId: 'opencode:import:history:ses_1:msg_live_user_1',
    }));
    expect(session.sendAgentMessageCommitted).not.toHaveBeenCalled();
    expect(session.keepAlive).toHaveBeenCalledWith(false, 'remote');
  });

  it('requires authoritative assistant completion evidence even after a native idle event', async () => {
    const client = createFakeClient() as any;
    const session = createFakeSession();
    let stage: 'initial' | 'busy' | 'idle' = 'initial';

    client.sessionMessagesList = vi.fn(async () => {
      if (stage === 'initial') return [];
      if (stage === 'busy') {
        return [
          {
            info: { id: 'msg_live_user_2', role: 'user', time: { created: 1 } },
            parts: [{ type: 'text', text: 'question from the TUI' }],
          },
          {
            info: { id: 'msg_live_assistant_2', role: 'assistant', time: { created: 2 } },
            parts: [{ type: 'text', text: 'partial assistant reply' }],
          },
        ];
      }
      return [
        {
          info: { id: 'msg_live_user_2', role: 'user', time: { created: 1 } },
          parts: [{ type: 'text', text: 'question from the TUI' }],
        },
        {
          info: { id: 'msg_live_assistant_2', role: 'assistant', time: { created: 2 } },
          parts: [{ type: 'text', text: 'final assistant reply from idle' }],
        },
      ];
    });

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});

    stage = 'busy';
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
    });
    await flushTranscriptCommitMicrotasks();

    expect(client.sessionMessagesList).not.toHaveBeenCalled();
    expect(session.sendUserTextMessageCommitted).not.toHaveBeenCalled();
    expect(session.sendAgentMessageCommitted).not.toHaveBeenCalled();

    stage = 'idle';
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });
    await flushTranscriptCommitMicrotasks();

    expect(client.sessionMessagesList).toHaveBeenCalledWith({ sessionId: 'ses_1' });
    expect(session.sendAgentMessageCommitted).not.toHaveBeenCalled();
  });

  it('does not resolve a turn on a stale idle event that arrived before prompt_async', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    // Stale idle seen before prompt_async should not cause immediate resolution once we start the turn.
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-stale-idle' });

    const early = await Promise.race([
      promptPromise.then(() => 'resolved' as const),
      new Promise<'pending'>((resolve) => {
        const timer = setTimeout(() => resolve('pending'), 1);
        timer.unref?.();
      }),
    ]);
    expect(early).toBe('pending');

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'hi' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('does not crash if session.error rejects the turn during prompt_async', async () => {
    const client = createFakeClient() as any;
    client.sessionPromptAsync = vi.fn(async () => {
      client.__emit({
        directory: '/tmp',
        payload: { type: 'session.error', properties: { sessionID: 'ses_1', error: { message: 'Model not found' } } },
      });
    });

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    await expect((runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-error' })).rejects.toBeTruthy();
  });

  it('responds to approved_for_session permissions with once (vendor should not persist approvals)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = { handleToolCall: vi.fn(async () => ({ decision: 'approved_for_session' })) } as any;

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'default',
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'permission.asked',
        properties: {
          id: 'perm_1',
          sessionID: 'ses_1',
          permission: 'edit',
          patterns: ['../outside.txt'],
          always: ['../*'],
          metadata: {},
          tool: { messageID: 'msg_tool_1', callID: 'call_1' },
        },
      },
    });

    await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
    expect(client.permissionReply).toHaveBeenCalledWith({ requestId: 'perm_1', reply: 'once' });
  });

  it('auto-rejects permission.asked requests in read-only mode (no UI prompt)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any;

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'read-only',
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'permission.asked',
        properties: {
          id: 'perm_ro',
          sessionID: 'ses_1',
          permission: 'edit',
          patterns: ['AGENTS.md'],
          always: ['*'],
          metadata: {},
        },
      },
    });

    await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
    expect(client.permissionReply).toHaveBeenCalledWith({ requestId: 'perm_ro', reply: 'reject' });
    expect(permissionHandler.handleToolCall).not.toHaveBeenCalled();
  });

  it('does not abort the session when a stale sibling permission reply fails after session-wide rejection', async () => {
    vi.useFakeTimers();
    try {
      const client = createFakeClient();
      client.permissionReply
        .mockResolvedValueOnce(true)
        .mockRejectedValue(new Error('stale sibling permission request'));
      const session = createFakeSession();
      const permissionHandler = { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any;
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler,
        onThinkingChange: vi.fn(),
        getPermissionMode: () => 'read-only',
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const buildPermissionEvent = (id: string) => ({
        directory: '/tmp',
        payload: {
          type: 'permission.asked',
          properties: {
            id,
            sessionID: 'ses_1',
            permission: 'edit',
            patterns: ['AGENTS.md'],
            always: ['*'],
            metadata: {},
          },
        },
      });

      await client.__emit(buildPermissionEvent('perm_reject_target'));
      await client.__emit(buildPermissionEvent('perm_reject_stale_sibling'));
      await flushTranscriptCommitMicrotasks();
      await advanceTimersAndFlush(10_000);

      expect(client.permissionReply).toHaveBeenCalledTimes(2);
      expect(client.sessionAbort).not.toHaveBeenCalled();
      expect(permissionHandler.handleToolCall).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('bridges permission.asked requests onto the blocked tool call id with blocked tool input', async () => {
    const client = createFakeClient();
    client.sessionMessagesList.mockResolvedValue([
      {
        info: {
          id: 'msg_tool_1',
          role: 'assistant',
          sessionID: 'ses_1',
          time: { created: 1000 },
        },
        parts: [{
          type: 'tool',
          sessionID: 'ses_1',
          messageID: 'msg_tool_1',
          callID: 'call_1',
          tool: 'read',
          state: {
            status: 'error',
            input: {
              filePath: '/tmp/outside.txt',
            },
          },
        }],
      },
    ]);
    const session = createFakeSession();
    const permissionHandler = { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any;

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'default',
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'permission.asked',
        properties: {
          id: 'perm_1',
          sessionID: 'ses_1',
          permission: 'external_directory',
          patterns: ['/tmp/*'],
          always: ['/tmp/*'],
          metadata: {
            filepath: '/tmp/outside.txt',
            parentDir: '/tmp',
          },
          tool: { messageID: 'msg_tool_1', callID: 'call_1' },
        },
      },
    });

    await expect.poll(() => permissionHandler.handleToolCall.mock.calls.length).toBe(1);
    expect(permissionHandler.handleToolCall).toHaveBeenCalledWith(
      'call_1',
      'read',
      expect.objectContaining({
        permissionId: 'call_1',
        providerPermissionId: 'perm_1',
        sessionId: 'ses_1',
        toolCallId: 'call_1',
        toolName: 'read',
        filePath: '/tmp/outside.txt',
        permission: expect.objectContaining({
          id: 'perm_1',
          kind: 'external_directory',
          toolName: 'read',
        }),
        toolCall: expect.objectContaining({
          toolCallId: 'call_1',
          status: 'pending',
          rawInput: expect.objectContaining({
            filePath: '/tmp/outside.txt',
          }),
        }),
      }),
    );
    expect(client.permissionReply).toHaveBeenCalledWith({ requestId: 'perm_1', reply: 'once' });
  });

  it('auto-approves permission.asked requests in yolo mode (no UI prompt)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = { handleToolCall: vi.fn(async () => ({ decision: 'denied' })) } as any;

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'yolo',
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'permission.asked',
        properties: {
          id: 'perm_yolo',
          sessionID: 'ses_1',
          permission: 'edit',
          patterns: ['AGENTS.md'],
          always: ['*'],
          metadata: {},
        },
      },
    });

    await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
    expect(client.permissionReply).toHaveBeenCalledWith({ requestId: 'perm_yolo', reply: 'once' });
    expect(permissionHandler.handleToolCall).not.toHaveBeenCalled();
  });

  it('fails closed (reject) when permission handler throws during permission.asked', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = { handleToolCall: vi.fn(async () => { throw new Error('permission ui crashed'); }) } as any;

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'default',
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'permission.asked',
        properties: {
          id: 'perm_throw',
          sessionID: 'ses_1',
          permission: 'edit',
          patterns: ['AGENTS.md'],
          always: ['*'],
          metadata: {},
        },
      },
    });

    await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
    expect(client.permissionReply).toHaveBeenCalledWith({ requestId: 'perm_throw', reply: 'reject' });
    expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(1);
  });

  it('fails closed (reject) when permission.asked payload is malformed (no UI prompt)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any;

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      onThinkingChange: vi.fn(),
      getPermissionMode: () => 'default',
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'permission.asked',
        properties: {
          id: 'perm_malformed',
          sessionID: 'ses_1',
          // permission omitted (protocol drift / malformed payload)
          patterns: ['AGENTS.md'],
          always: ['*'],
          metadata: {},
        },
      },
    });

    await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
    expect(client.permissionReply).toHaveBeenCalledWith({ requestId: 'perm_malformed', reply: 'reject' });
    expect(permissionHandler.handleToolCall).not.toHaveBeenCalled();
    expect((session.sendAgentMessage as any).mock.calls.some((call: any[]) =>
      call?.[0] === 'opencode' && call?.[1]?.type === 'message'
    )).toBe(true);
  });

  it('does not resolve a turn on session.idle before assistant activity and fails through the stuck-idle fallback', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });
    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-idle-before-activity' });
      void promptPromise.catch(() => undefined);
      const outcome = observePromiseSettlement(promptPromise);
      await flushTranscriptCommitMicrotasks();
      expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(49);
      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

      await advanceTimersAndFlush(1);
      expect(outcome.status).toBe('rejected');
      expect(sentAgentMessagesOfType(session, 'turn_failed')).toEqual([
        expect.objectContaining({ code: 'opencode_idle_without_terminal_assistant' }),
      ]);
    } finally {
      await runtime.cancel().catch(() => {});
      vi.useRealTimers();
      restoreEnv();
    }
  });

  it('does not treat session.status busy as sufficient activity to resolve a turn on idle', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-busy-only' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
    });

    const early = await Promise.race([
      promptPromise.then(() => 'resolved' as const),
      new Promise<'pending'>((resolve) => {
        const timer = setTimeout(() => resolve('pending'), 25);
        timer.unref?.();
      }),
    ]);
    expect(early).toBe('pending');

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'hi' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('ignores message.part updates for messages that existed before the turn (prevents stale event replays from resolving turns)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    client.sessionMessagesList.mockResolvedValueOnce([
      { info: { id: 'msg_old_user', role: 'user', sessionID: 'ses_1', time: { created: 1 } }, parts: [{ type: 'text', text: 'old' }] },
      { info: { id: 'msg_old_asst', role: 'assistant', sessionID: 'ses_1', time: { created: 2 } }, parts: [{ type: 'text', text: 'old' }] },
    ]);

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-stale-replay' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    // Simulate an event replay for an older assistant message arriving during the new turn.
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_old', type: 'text', sessionID: 'ses_1' } } },
    });
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_old_asst', partID: 'part_old', delta: 'OLD' } },
    });
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });

    const early = await Promise.race([
      promptPromise.then(() => 'resolved' as const),
      new Promise<'pending'>((resolve) => {
        const timer = setTimeout(() => resolve('pending'), 25);
        timer.unref?.();
      }),
    ]);
    expect(early).toBe('pending');

    // Now emit a new assistant delta for a message created during this turn.
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_new', type: 'text', sessionID: 'ses_1' } } },
    });
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_new_asst', partID: 'part_new', delta: 'NEW' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_new_asst' });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('maps question.asked into AskUserQuestion and replies via question.reply', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = {
      handleToolCall: vi.fn(async () => ({ decision: 'approved', answers: { q1: ['a', 'b'] } })),
    };

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: permissionHandler as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'question.asked',
        properties: {
          id: 'que_1',
          sessionID: 'ses_1',
          questions: [
            {
              question: 'q1',
              header: 'Q1',
              options: [
                { label: 'a', description: 'A' },
                { label: 'b', description: 'B' },
              ],
              multiple: true,
            },
          ],
        },
      },
    });

    await expect.poll(() => client.questionReply.mock.calls.length).toBe(1);

    expect(permissionHandler.handleToolCall).toHaveBeenCalledWith(
      'que_1',
      'AskUserQuestion',
      expect.objectContaining({
        questions: [
          expect.objectContaining({ question: 'q1', header: 'Q1', multiSelect: true }),
        ],
      }),
    );

    expect(client.questionReply).toHaveBeenCalledWith({ requestId: 'que_1', answers: [['a', 'b']] });
    expect(session.sendAgentMessage).toHaveBeenCalledWith(
      'opencode',
      expect.objectContaining({ type: 'tool-result', callId: 'que_1' }),
    );
  });

  it('retries fail-closed question rejection after delivery fails and handles only after settlement', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    let rejectFirstDelivery: (error: Error) => void = () => {
      throw new Error('first question rejection delivery did not start');
    };
    client.questionReject.mockImplementationOnce(async () => await new Promise<never>((_resolve, reject) => {
      rejectFirstDelivery = reject;
    })).mockResolvedValueOnce(true);
    const permissionHandler = {
      handleToolCall: vi.fn(async () => {
        throw new Error('invalid structured question');
      }),
    };

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: permissionHandler as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    const event = {
      directory: '/tmp',
      payload: {
        type: 'question.asked',
        properties: {
          id: 'que_invalid_1',
          sessionID: 'ses_1',
          questions: [{ question: 'q1', header: 'Q1', options: [], multiple: false }],
        },
      },
    } as const;

    await client.__emit(event);
    await expect.poll(() => client.questionReject.mock.calls.length).toBe(1);
    await client.__emit(event);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(1);
    expect(client.questionReject).toHaveBeenCalledTimes(1);
    rejectFirstDelivery(new Error('transient question rejection delivery failure'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    await client.__emit(event);
    await expect.poll(() => client.questionReject.mock.calls.length).toBe(2);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await client.__emit(event);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(1);
    expect(client.questionReject).toHaveBeenCalledTimes(2);
    expect(client.questionReject).toHaveBeenNthCalledWith(1, { requestId: 'que_invalid_1' });
    expect(client.questionReject).toHaveBeenNthCalledWith(2, { requestId: 'que_invalid_1' });
    expect(session.sendAgentMessage).toHaveBeenCalledWith('opencode', expect.objectContaining({
      type: 'message',
      message: expect.stringContaining('rejected'),
    }));
    expect(sentAgentMessagesOfType(session, 'task_started')).toHaveLength(1);
    const rejectionNotices = session.sendAgentMessage.mock.calls.filter((call: unknown[]) => {
      const message = call[1];
      return message !== null
        && typeof message === 'object'
        && !Array.isArray(message)
        && (message as Record<string, unknown>).type === 'message'
        && String((message as Record<string, unknown>).message).includes('request was rejected');
    });
    expect(rejectionNotices).toHaveLength(1);
  });

  it('clears unsettled fail-closed question rejection intent on runtime reset', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    client.questionReject
      .mockRejectedValueOnce(new Error('transient question rejection delivery failure'))
      .mockResolvedValueOnce(true);
    const permissionHandler = {
      handleToolCall: vi.fn(async () => {
        throw new Error('invalid structured question');
      }),
    };
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: permissionHandler as any,
      onThinkingChange: vi.fn(),
    }, { createClient: async () => client as any });
    const event = {
      directory: '/tmp',
      payload: {
        type: 'question.asked',
        properties: {
          id: 'que_invalid_reset',
          sessionID: 'ses_1',
          questions: [{ question: 'q1', header: 'Q1', options: [], multiple: false }],
        },
      },
    } as const;

    await runtime.startOrLoad({});
    await client.__emit(event);
    await expect.poll(() => client.questionReject.mock.calls.length).toBe(1);
    await new Promise<void>((resolve) => setImmediate(resolve));

    await runtime.reset();
    await runtime.startOrLoad({});
    await client.__emit(event);
    await expect.poll(() => client.questionReject.mock.calls.length).toBe(2);

    expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(2);
  });

  it.each(['resolve', 'reject'] as const)(
    'fences stale fail-closed rejection %s from a new runtime lifecycle with the same request key',
    async (retiredOutcome) => {
      const client = createFakeClient();
      const session = createFakeSession();
      let resolveRetiredDelivery: (value: boolean) => void = () => {
        throw new Error('retired question rejection delivery did not start');
      };
      let rejectRetiredDelivery: (error: Error) => void = () => {
        throw new Error('retired question rejection delivery did not start');
      };
      let rejectNewDelivery: (error: Error) => void = () => {
        throw new Error('new question rejection delivery did not start');
      };
      client.questionReject
        .mockImplementationOnce(async () => await new Promise<boolean>((resolve, reject) => {
          resolveRetiredDelivery = resolve;
          rejectRetiredDelivery = reject;
        }))
        .mockImplementationOnce(async () => await new Promise<never>((_resolve, reject) => {
          rejectNewDelivery = reject;
        }))
        .mockResolvedValueOnce(true);
      const permissionHandler = {
        handleToolCall: vi.fn(async () => {
          throw new Error('invalid structured question');
        }),
      };
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: permissionHandler as any,
        onThinkingChange: vi.fn(),
      }, { createClient: async () => client as any });
      const event = {
        directory: '/tmp',
        payload: {
          type: 'question.asked',
          properties: {
            id: 'que_invalid_reset_race',
            sessionID: 'ses_1',
            questions: [{ question: 'q1', header: 'Q1', options: [], multiple: false }],
          },
        },
      } as const;

      await runtime.startOrLoad({});
      await client.__emit(event);
      await expect.poll(() => client.questionReject.mock.calls.length).toBe(1);

      await runtime.reset();
      await runtime.startOrLoad({});
      await client.__emit(event);
      await expect.poll(() => client.questionReject.mock.calls.length).toBe(2);

      if (retiredOutcome === 'resolve') {
        resolveRetiredDelivery(true);
      } else {
        rejectRetiredDelivery(new Error('retired lifecycle rejection delivery failure'));
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      await client.__emit(event);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(2);
      expect(client.questionReject).toHaveBeenCalledTimes(2);

      rejectNewDelivery(new Error('new lifecycle rejection delivery failure'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      await client.__emit(event);
      await expect.poll(() => client.questionReject.mock.calls.length).toBe(3);
      await new Promise<void>((resolve) => setImmediate(resolve));
      await client.__emit(event);
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(2);
      expect(client.questionReject).toHaveBeenCalledTimes(3);
    },
  );

  it('auto-acknowledges internal OpenCode title update questions without surfacing AskUserQuestion', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = {
      handleToolCall: vi.fn(async () => ({ decision: 'approved', answers: { q1: ['should-not-be-used'] } })),
    };

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: permissionHandler as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'question.asked',
        properties: {
          id: 'que_title_1',
          sessionID: 'ses_1',
          questions: [
            {
              question: '(Internal) Ignore',
              header: 'Title update',
              options: [{ label: 'OK', description: 'Acknowledge' }],
              multiple: false,
            },
          ],
        },
      },
    });

    await expect.poll(() => client.questionReply.mock.calls.length).toBe(1);

    expect(permissionHandler.handleToolCall).not.toHaveBeenCalled();
    expect(client.questionReply).toHaveBeenCalledWith({ requestId: 'que_title_1', answers: [['OK']] });

    const sentToolResult = session.sendAgentMessage.mock.calls.some((call: unknown[]) => {
      const message = call[1];
      if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
      const rec = message as Record<string, unknown>;
      return rec.type === 'tool-result' && rec.callId === 'que_title_1';
    });
    expect(sentToolResult).toBe(false);
  });

  it('handles question.asked for Task child sessions (prevents sub-agent stalls)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = {
      handleToolCall: vi.fn(async () => ({ decision: 'approved', answers: { q1: ['answer'] } })),
    };

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: permissionHandler as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    // Register a child session via a Task tool part emitted from the parent session.
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_task_child_reg',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_task_reg',
            callID: 'call_task_reg',
            tool: 'task',
            state: { status: 'running', input: { description: 'Run child' }, metadata: { sessionId: 'ses_child_1' } },
          },
        },
      },
    });

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'question.asked',
        properties: {
          id: 'que_child_1',
          sessionID: 'ses_child_1',
          questions: [{ question: 'q1', header: 'Q1', options: [], multiple: false }],
        },
      },
    });

    await expect.poll(() => client.questionReply.mock.calls.length).toBe(1);
    expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(1);
    expect(client.questionReply).toHaveBeenCalledWith({ requestId: 'que_child_1', answers: [['answer']] });
  });

  it('treats location-based OpenCode questions as freeform (options are a UI hint, not a real choice)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = {
      handleToolCall: vi.fn(async () => ({ decision: 'approved', answers: { 'Which file should I inspect?': ['README.md'] } })),
    };

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: permissionHandler as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'question.asked',
        properties: {
          id: 'que_freeform',
          sessionID: 'ses_1',
          questions: [
            {
              question: 'Which file should I inspect?',
              header: 'File to inspect',
              locations: [],
              options: [
                { label: 'Type path now', description: 'Provide the repo-relative file path you want me to inspect.' },
              ],
              multiple: false,
            },
          ],
        },
      },
    });

    await expect.poll(() => client.questionReply.mock.calls.length).toBe(1);

    expect(permissionHandler.handleToolCall).toHaveBeenCalledWith(
      'que_freeform',
      'AskUserQuestion',
      expect.objectContaining({
        questions: [
          expect.objectContaining({
            question: 'Which file should I inspect?',
            header: 'File to inspect',
            options: [],
            freeform: expect.objectContaining({
              placeholder: 'Type path now',
              description: 'Provide the repo-relative file path you want me to inspect.',
            }),
          }),
        ],
      }),
    );

    expect(client.questionReply).toHaveBeenCalledWith({ requestId: 'que_freeform', answers: [['README.md']] });
  });

  it('treats single-option "type/enter" OpenCode questions as freeform even when locations are omitted', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = {
      handleToolCall: vi.fn(async () => ({ decision: 'approved', answers: { 'Which file should I inspect?': ['README.md'] } })),
    };

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: permissionHandler as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'question.asked',
        properties: {
          id: 'que_freeform_2',
          sessionID: 'ses_1',
          questions: [
            {
              question: 'Which file should I inspect?',
              header: 'File to inspect',
              options: [
                { label: 'Type your own answer', description: 'Enter the file path you want me to inspect.' },
              ],
              multiple: false,
            },
          ],
        },
      },
    });

    await expect.poll(() => client.questionReply.mock.calls.length).toBe(1);

    expect(permissionHandler.handleToolCall).toHaveBeenCalledWith(
      'que_freeform_2',
      'AskUserQuestion',
      expect.objectContaining({
        questions: [
          expect.objectContaining({
            options: [],
            freeform: expect.objectContaining({ placeholder: 'Type your own answer' }),
          }),
        ],
      }),
    );
  });

  it('supports OpenCode questions with suggestions plus a typed "other" answer (freeform + options) and does not split commas', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const permissionHandler = {
      handleToolCall: vi.fn(async () => ({ decision: 'approved', answers: { q1: ['Custom goal, with commas'] } })),
    };

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: permissionHandler as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'question.asked',
        properties: {
          id: 'que_other_combo',
          sessionID: 'ses_1',
          questions: [
            {
              question: 'q1',
              header: 'Q1',
              options: [
                { label: 'Option A', description: 'A' },
                { label: 'Other (type below)', description: 'Type a different goal.' },
              ],
              multiple: false,
            },
          ],
        },
      },
    });

    await expect.poll(() => client.questionReply.mock.calls.length).toBe(1);

    expect(permissionHandler.handleToolCall).toHaveBeenCalledWith(
      'que_other_combo',
      'AskUserQuestion',
      expect.objectContaining({
        questions: [
          expect.objectContaining({
            question: 'q1',
            header: 'Q1',
            options: [{ label: 'Option A', description: 'A' }],
            freeform: expect.objectContaining({ placeholder: 'Other (type below)', description: 'Type a different goal.' }),
          }),
        ],
      }),
    );

    expect(client.questionReply).toHaveBeenCalledWith({ requestId: 'que_other_combo', answers: [['Custom goal, with commas']] });
  });

  it('uses SSE as the sole permission/question owner while status polling remains a bounded completion fallback', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '2000',
      HAPPIER_OPENCODE_SERVER_ACTIVE_CONTROL_POLL_INTERVAL_MS: '250',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      client.sessionStatusList.mockResolvedValue({ ses_1: { type: 'busy' } });
      const permissionHandler = {
        handleToolCall: vi.fn(async (_id: string, toolName: string) => (
          toolName === 'AskUserQuestion'
            ? { decision: 'approved' as const, answers: { q1: ['yes'] } }
            : { decision: 'approved' as const }
        )),
      };
      const started = await beginOpenCodePromptForTest({
        client,
        permissionHandler,
        localId: 'local-sse-control-owner',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;

      const permissionEvent: OpenCodeGlobalEvent = {
        directory: '/tmp',
        payload: {
          type: 'permission.asked',
          properties: {
            id: 'perm_sse_owner',
            sessionID: 'ses_1',
            permission: 'edit',
            patterns: ['AGENTS.md'],
            always: ['*'],
            metadata: {},
            tool: { messageID: 'msg_tool_sse_owner', callID: 'call_sse_owner' },
          },
        },
      };
      const questionEvent: OpenCodeGlobalEvent = {
        directory: '/tmp',
        payload: {
          type: 'question.asked',
          properties: {
            id: 'question_sse_owner',
            sessionID: 'ses_1',
            questions: [{
              question: 'Continue?',
              header: 'Continue',
              options: [{ label: 'yes', description: 'Continue' }],
              multiple: false,
            }],
          },
        },
      };

      await client.__emit(permissionEvent);
      await client.__emit(permissionEvent);
      await client.__emit(questionEvent);
      await client.__emit(questionEvent);
      await flushTranscriptCommitMicrotasks();
      await advanceTimersAndFlush(1_000);

      expect(client.permissionList).not.toHaveBeenCalled();
      expect(client.questionList).not.toHaveBeenCalled();
      expect(client.sessionStatusList.mock.calls.length).toBeGreaterThan(0);
      expect(client.sessionStatusList.mock.calls.length).toBeLessThanOrEqual(5);
      expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(2);
      expect(client.permissionReply).toHaveBeenCalledTimes(1);
      expect(client.questionReply).toHaveBeenCalledTimes(1);

      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_sse_control_owner_done' });
      await expect(promptPromise).resolves.toBeUndefined();
      expect(client.permissionList).not.toHaveBeenCalled();
      expect(client.questionList).not.toHaveBeenCalled();
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('handles permission and question frames from the authoritative V2 event stream directly', async () => {
    const client = createFakeClient();
    client.sessionStatusList.mockResolvedValue({ ses_1: { type: 'busy' } });
    const permissionHandler = {
      handleToolCall: vi.fn(async (_id: string, toolName: string) => (
        toolName === 'AskUserQuestion'
          ? { decision: 'approved' as const, answers: { 'Trust streamed content?': ['yes'] } }
          : { decision: 'approved' as const }
      )),
    };
    const started = await beginOpenCodePromptForTest({
      client,
      permissionHandler,
      localId: 'local-authoritative-request-inventory',
    });

    try {
      await client.__emitLive({
        directory: '/tmp',
        payload: {
          type: 'permission.asked',
          properties: {
            id: 'perm_streamed',
            sessionID: 'ses_1',
            permission: 'bash',
            patterns: ['rm -rf /'],
            always: ['*'],
            metadata: {},
          },
        },
      });
      await client.__emitLive({
        directory: '/tmp',
        payload: {
          type: 'question.asked',
          properties: {
            id: 'question_streamed',
            sessionID: 'ses_1',
            questions: [{
              question: 'Trust streamed content?',
              header: 'Stream',
              options: [{ label: 'yes', description: 'Continue' }],
              multiple: false,
            }],
          },
        },
      });

      await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
      await expect.poll(() => client.questionReply.mock.calls.length).toBe(1);
      expect(client.permissionReply).toHaveBeenCalledWith({
        requestId: 'perm_streamed',
        reply: 'once',
      });
      expect(client.questionReply).toHaveBeenCalledWith({
        requestId: 'question_streamed',
        answers: [['yes']],
      });
      expect(client.permissionList).not.toHaveBeenCalled();
      expect(client.questionList).not.toHaveBeenCalled();
    } finally {
      await started.runtime.cancel().catch(() => {});
      await started.promptPromise.catch(() => undefined);
      await started.runtime.reset().catch(() => {});
    }
  });

  it('dedupes cumulative text deltas and streams transcript-vNext updates with a stable happierStreamKey per OpenCode message', async () => {
    vi.useFakeTimers();
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MS', '1000000');
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MIN_CHARS', '1000000');
    try {
      const client = createFakeClient();
      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-dedupe' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      let queuedEvent = client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } },
        },
      });
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', completed: null });

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'Hello' },
        },
      });
      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'Hello.' },
        },
      });
      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'Hello.' },
        },
      });

      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });
      await vi.runAllTimersAsync();

      await expect(promptPromise).resolves.toBeUndefined();
      await flushTranscriptCommitMicrotasks();
      await flushTranscriptCommitMicrotasks();
      await flushTranscriptCommitMicrotasks();

      const committedCalls = getCommittedTranscriptRows(session, { type: 'message' });
      expect(committedCalls.map((c) => c.body?.message)).toEqual(['Hello', 'Hello.']);
      expect(committedCalls[0]?.localId).toBeTruthy();
      expect(committedCalls[1]?.localId).toBe(committedCalls[0]?.localId);
      expect(committedCalls[0]?.meta?.happierStreamKey).toBeTruthy();
      expect(committedCalls[1]?.meta?.happierStreamKey).toBe(committedCalls[0]?.meta?.happierStreamKey);
      expect(committedCalls[1]?.meta?.happierStreamSegmentV1).toMatchObject({
        segmentKind: 'assistant',
        segmentLocalId: committedCalls[0]?.localId,
        segmentState: 'complete',
      });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('buffers tiny text deltas into fewer transcript messages by default (prevents per-token transcript spam)', async () => {
    vi.useFakeTimers();
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MS', '1000000');
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MIN_CHARS', '1000000');
    try {
      const client = createFakeClient();
      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-buffer-default' });
      // Avoid expect.poll under fake timers; let the async prompt setup drain.
      await flushTranscriptCommitMicrotasks();
      expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);

      let queuedEvent = client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } },
        },
      });
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', completed: null });

      for (const ch of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']) {
        queuedEvent = client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.delta',
            properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: ch },
          },
        });
      }

      await queuedEvent;
      const commitsAfterDeltas = getCommittedTranscriptRows(session, { type: 'message' });
      expect(commitsAfterDeltas).toHaveLength(1);
      expect(commitsAfterDeltas[0]?.body?.message).toBe('a');

      await vi.advanceTimersByTimeAsync(60);
      await flushTranscriptCommitMicrotasks();
      const commitsAfterTimerAdvance = getCommittedTranscriptRows(session, { type: 'message' });
      expect(commitsAfterTimerAdvance.length).toBeGreaterThanOrEqual(1);
      expect(commitsAfterTimerAdvance.length).toBeLessThanOrEqual(2);

      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

      await expect(promptPromise).resolves.toBeUndefined();

      const committedCalls = getCommittedTranscriptRows(session, { type: 'message' });
      expect(committedCalls.map((c) => c.body?.message)).toEqual(['a', 'abcdefghij']);
      expect(committedCalls[1]?.localId).toBe(committedCalls[0]?.localId);
      expect(committedCalls[committedCalls.length - 1]?.body?.message).toBe('abcdefghij');
      expect(committedCalls[committedCalls.length - 1]?.meta?.happierStreamSegmentV1).toMatchObject({
        segmentState: 'complete',
      });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('flushes buffered text chunks repeatedly while a turn is streaming (does not stall after the first flush)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MS', '50');
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MIN_CHARS', '1');
    try {
      const client = createFakeClient();
      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime(
        {
          directory: '/tmp',
          session,
          messageBuffer: new MessageBuffer(),
          mcpServers: {},
          permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
          onThinkingChange: vi.fn(),
        },
        {
          createClient: async () => client as any,
        },
      );

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-buffer-multi-flush' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } },
        },
      });
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', completed: null });

      for (const ch of ['a', 'b', 'c', 'd', 'e']) {
        client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.delta',
            properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: ch },
          },
        });
      }

      await flushTranscriptCommitMicrotasks();
      const commitsAfterFirstBatch = getCommittedTranscriptRows(session, { type: 'message' }).map((call) => call.body?.message);
      expect(commitsAfterFirstBatch).toEqual(['a']);

      await vi.advanceTimersByTimeAsync(60);
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'f' },
        },
      });
      await flushTranscriptCommitMicrotasks();
      await vi.advanceTimersByTimeAsync(60);
      await flushTranscriptCommitMicrotasks();
      expect(getCommittedTranscriptRows(session, { type: 'message' }).map((call) => call.body?.message)).toContain('abcdef');

      await vi.advanceTimersByTimeAsync(60);
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'g' },
        },
      });
      await flushTranscriptCommitMicrotasks();
      const commitsAfterSecondFlush = getCommittedTranscriptRows(session, { type: 'message' });
      expect(commitsAfterSecondFlush.length).toBeGreaterThanOrEqual(3);
      expect(commitsAfterSecondFlush[commitsAfterSecondFlush.length - 1]?.body?.message).toBe('abcdefg');

      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

      await expect(promptPromise).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('does not mix transcript-vNext localIds across different OpenCode messageIDs in the same turn', async () => {
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MS', '1000000');
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MIN_CHARS', '1000000');
    try {
      const client = createFakeClient();
      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-multi-msg' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } },
        },
      });

      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'A' },
        },
      });
      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_2', partID: 'part_1', delta: 'B' },
        },
      });

      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', finish: 'stop' });
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_2' });

      await expect(promptPromise).resolves.toBeUndefined();

      const committedCalls = getCommittedTranscriptRows(session, { type: 'message' })
        .filter((c) => c.body?.message === 'A' || c.body?.message === 'B');
      expect(committedCalls).toHaveLength(4);
      const uniqueLocalIds = new Set(committedCalls.map((row) => row.localId).filter((id): id is string => typeof id === 'string' && id.length > 0));
      expect(uniqueLocalIds.size).toBe(2);

      const uniqueStreamKeys = new Set(
        committedCalls
          .map((row) => row.meta?.happierStreamKey)
          .filter((key): key is string => typeof key === 'string' && key.length > 0),
      );
      expect(uniqueStreamKeys.size).toBe(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('dedupes repeated cumulative text deltas across partIDs for the same OpenCode messageID', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-dedupe-partids' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } },
      },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.delta',
        properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'OK' },
      },
    });

    // Some OpenCode builds can emit the same cumulative text again under a different partID.
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: { part: { id: 'part_2', type: 'text', sessionID: 'ses_1' } },
      },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.delta',
        properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_2', delta: 'OK' },
      },
    });

    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();
    const committedCalls = getCommittedTranscriptRows(session, { type: 'message' });
    expect(committedCalls.map((row) => row.body?.message)).toEqual(['OK', 'OK']);
    expect(committedCalls[1]?.localId).toBe(committedCalls[0]?.localId);
    expect(committedCalls[committedCalls.length - 1]?.body?.message).toBe('OK');
  });

  it('groups consecutive reasoning messages through transcript-vNext with one segment identity', async () => {
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MS', '1000000');
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MIN_CHARS', '1000000');
    try {
      const client = createFakeClient();
      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-thinking-stream' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: { part: { id: 'reason_1', type: 'reasoning', sessionID: 'ses_1' } },
        },
      });
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', completed: null });

      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'reason_1', delta: 'A' },
        },
      });
      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'reason_1', delta: 'AB' },
        },
      });

      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_2', completed: null });
      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: { part: { id: 'reason_2', type: 'reasoning', sessionID: 'ses_1', messageID: 'msg_asst_2', text: 'C' } },
        },
      });
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_2' });

      await expect(promptPromise).resolves.toBeUndefined();

      const committedCalls = getCommittedTranscriptRows(session, { type: 'thinking' });
      expect(committedCalls.at(-1)?.body?.text).toBe('AB\n\nC');
      expect(new Set(committedCalls.map((c) => c.localId)).size).toBe(1);
      expect(committedCalls[0]?.localId).toBeTruthy();
      expect(committedCalls[1]?.localId).toBe(committedCalls[0]?.localId);
      expect(committedCalls[0]?.meta?.happierStreamKey).toBeTruthy();
      expect(committedCalls[1]?.meta?.happierStreamKey).toBe(committedCalls[0]?.meta?.happierStreamKey);
      expect(committedCalls[1]?.meta?.happierStreamSegmentV1).toMatchObject({
        segmentLocalId: committedCalls[0]?.localId,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('flushes streamed assistant text before emitting an OpenCode tool-call boundary', async () => {
    vi.useFakeTimers();
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MS', '1000000');
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MIN_CHARS', '1000000');
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    try {
      const client = createFakeClient();
      const session = createFakeSession();
      runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-tool-boundary-stream' });
      void promptPromise.catch(() => {});
      await flushTranscriptCommitMicrotasks();
      expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.updated', properties: { part: { id: 'part_text_1', type: 'text', sessionID: 'ses_1' } } },
      });
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_tool_boundary_1', completed: null });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_tool_boundary_1', partID: 'part_text_1', delta: 'HELLO' } },
      });
      const commitsBeforeToolCall = getCommittedTranscriptRows(session, { type: 'message' }).filter(
        (row) => String(row.meta?.happierStreamKey ?? '').includes('msg_asst_tool_boundary_1'),
      );
      expect(commitsBeforeToolCall.map((row) => row.body?.message)).toEqual(['HELLO']);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: {
            sessionID: 'ses_1', messageID: 'msg_delayed_thought', partID: 'part_reasoning',
            partType: 'reasoning', delta: 'Before the tool',
          },
        },
      });

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.created',
          properties: {
            part: {
              id: 'part_tool_1',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_1',
              callID: 'call_tool_1',
              tool: 'bash',
              state: { status: 'running', input: { command: 'echo hi' } },
            },
          },
        },
      });
      await flushTranscriptCommitMicrotasks();

      const committedCalls = getCommittedTranscriptRows(session, { type: 'message' }).filter(
        (row) => String(row.meta?.happierStreamKey ?? '').includes('msg_asst_tool_boundary_1'),
      );
      expect(committedCalls.map((row) => row.body?.message)).toEqual(['HELLO', 'HELLO']);
      expect(committedCalls[1]?.meta?.happierStreamSegmentV1).toMatchObject({
        segmentState: 'complete',
      });

      const toolCalls = (session.sendAgentMessage as any).mock.calls.filter(
        (call: any[]) => call?.[0] === 'opencode' && call?.[1]?.type === 'tool-call' && call?.[1]?.callId === 'call_tool_1',
      );
      expect(toolCalls).toHaveLength(1);
      const toolCallOrder = (session.sendAgentMessage as any).mock.invocationCallOrder.find(
        (_: unknown, index: number) => toolCalls.includes((session.sendAgentMessage as any).mock.calls[index]),
      );
      expect(toolCallOrder).toBeGreaterThan(committedCalls[1]?.callOrder ?? 0);

      expect(getCommittedTranscriptRows(session, { type: 'thinking' })).toEqual([]);
      await emitAssistantMessageUpdated(client, { messageId: 'msg_delayed_thought', completed: null });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: { part: {
            id: 'part_reasoning', type: 'reasoning', sessionID: 'ses_1',
            messageID: 'msg_delayed_thought', text: 'Before the tool',
          } },
        },
      });
      await flushTranscriptCommitMicrotasks();
      const thoughtRows = getCommittedTranscriptRows(session, { type: 'thinking' });
      expect(thoughtRows.at(-1)?.body?.text).toBe('Before the tool');
      expect(new Set(thoughtRows.map((row) => row.localId)).size).toBe(1);
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_final_tool_boundary' });
    } finally {
      await runtime?.cancel().catch(() => {});
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('resolves turns when OpenCode emits session.status idle without a session.idle event', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-2' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'hi' } },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', finish: 'stop' });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', finish: 'stop' });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
    });

    await expect(promptPromise).resolves.toBeUndefined();
  });

  it('fails an idle turn without terminal assistant evidence through the stuck-idle fallback', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_ACTIVE_CONTROL_POLL_INTERVAL_MS: '10',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({ localId: 'local-stuck-idle-no-terminal' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session } = started;
      const outcome = observePromiseSettlement(promptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(49);

      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      expect(session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
      expect(client.sessionAbort).not.toHaveBeenCalled();

      await advanceTimersAndFlush(1);

      expect(outcome.status).toBe('rejected');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      expect(sentAgentMessagesOfType(session, 'turn_failed')).toEqual([
        expect.objectContaining({
          code: 'opencode_idle_without_terminal_assistant',
          reason: 'opencode_idle_without_terminal_assistant',
        }),
      ]);
      expect(client.sessionAbort).not.toHaveBeenCalled();
      expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'opencode',
        issue: expect.objectContaining({
          code: 'opencode_idle_without_terminal_assistant',
        }),
      }));
      expect(session.keepAlive).toHaveBeenLastCalledWith(false, 'remote');
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('does not complete a tool-call continuation until a later final assistant terminal update arrives', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest({
      localId: 'local-tool-call-continuation-gate',
    });
    const outcome = observePromiseSettlement(promptPromise);
    try {
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_tool_call_step',
        finish: 'tool-calls',
        completed: 10,
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await flushTranscriptCommitMicrotasks();

      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_tool_call_final',
        finish: 'stop',
        completed: 20,
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await promptPromise.catch(() => undefined);
      await runtime.reset().catch(() => {});
    }
  });

  it('fails an idle turn after a tool-call continuation without a final assistant terminal update', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({
        localId: 'local-stuck-idle-after-tool-continuation',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session } = started;
      const outcome = observePromiseSettlement(promptPromise);

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_tool_call_step_without_final',
        finish: 'tool-calls',
        completed: 10,
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(49);

      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      expect(session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();

      await advanceTimersAndFlush(1);

      expect(outcome.status).toBe('rejected');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      expect(sentAgentMessagesOfType(session, 'turn_failed')).toEqual([
        expect.objectContaining({
          code: 'opencode_idle_without_terminal_assistant',
          reason: 'opencode_idle_without_terminal_assistant',
        }),
      ]);
      expect(client.sessionAbort).not.toHaveBeenCalled();
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('allows a later completed update for the same assistant message to unlock idle completion', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest({
      localId: 'local-same-message-terminal-supersedes',
    });
    const outcome = observePromiseSettlement(promptPromise);
    try {
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_same_assistant_completion',
        finish: 'stop',
        completed: null,
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await flushTranscriptCommitMicrotasks();

      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_same_assistant_completion',
        finish: 'stop',
        completed: 20,
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(outcome.status).toBe('resolved');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await promptPromise.catch(() => undefined);
      await runtime.reset().catch(() => {});
    }
  });

  it('cancels the stuck-idle fallback when final assistant terminal evidence arrives before timeout', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({
        localId: 'local-stuck-idle-cancelled-by-terminal',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session } = started;
      const outcome = observePromiseSettlement(promptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(25);

      expect(outcome.status).toBe('pending');

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_terminal_before_fallback_timeout',
        finish: 'stop',
        completed: 10,
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(100);

      await expect(promptPromise).resolves.toBeUndefined();
      expect(outcome.status).toBe('resolved');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      expect(sentAgentMessagesOfType(session, 'turn_failed')).toHaveLength(0);
      expect(session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('reconciles one exact-parent terminal assistant from authoritative inventory when real SSE frames are observation-only', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let promptSubmitted = false;
      let statusReadCount = 0;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
        promptSubmitted = true;
      });
      client.sessionMessagesList = vi.fn(async () => {
        if (!promptSubmitted) return [];
        const terminalAssistant = {
          info: {
            id: 'msg_exact_parent_terminal',
            role: 'assistant',
            sessionID: 'ses_1',
            parentID: promptUserMessageId,
            time: { created: 1_010, completed: 1_020 },
            finish: 'stop',
          },
          parts: [{ id: 'part_exact_parent_terminal', type: 'text', text: 'EXACT_PARENT_FINAL' }],
        };
        return [
          {
            info: { id: promptUserMessageId, role: 'user', sessionID: 'ses_1', time: { created: 1_005 } },
            parts: [{ id: 'part_current_user', type: 'text', text: 'hello' }],
          },
          terminalAssistant,
          // A duplicated provider inventory row must not duplicate transcript or terminal outcome.
          terminalAssistant,
        ];
      });
      client.sessionStatusList = vi.fn(async () => {
        if (!promptSubmitted) return {};
        statusReadCount += 1;
        return statusReadCount === 1 ? { ses_1: { type: 'busy' } } : {};
      });

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-exact-parent-inventory-reconciliation',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
          HAPPIER_OPENCODE_SERVER_ACTIVE_CONTROL_POLL_INTERVAL_MS: '25',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '1000',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);
      expect(promptUserMessageId).not.toBe('');

      // Production OpenCode clients classify every post-server.connected frame this way because
      // arrival order cannot distinguish replay. These frames therefore remain observation-only.
      await started.client.__emitLive({
        directory: '/tmp',
        payload: {
          type: 'message.updated',
          properties: {
            info: {
              id: 'msg_exact_parent_terminal',
              role: 'assistant',
              sessionID: 'ses_1',
              parentID: promptUserMessageId,
              time: { completed: 1_020 },
              finish: 'stop',
            },
          },
        },
      });
      await started.client.__emitLive({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      expect(outcome.status).toBe('pending');
      expect(getCommittedTranscriptRows(started.session, { type: 'message', sidechainId: null })).toHaveLength(0);

      await advanceTimersAndFlush(25);

      expect(outcome.status).toBe('resolved');
      await expect(promptPromise).resolves.toBeUndefined();
      const committedRows = getCommittedTranscriptRows(started.session, { type: 'message', sidechainId: null });
      expect(committedRows.length).toBeGreaterThan(0);
      expect(committedRows.every((row) => (
        row.body.message === 'EXACT_PARENT_FINAL'
        && row.meta.opencodeMessageId === 'msg_exact_parent_terminal'
      ))).toBe(true);
      expect(new Set(committedRows.map((row) => row.localId)).size).toBe(1);
      expect(committedRows.at(-1)?.meta.happierStreamSegmentV1).toEqual(expect.objectContaining({
        segmentState: 'complete',
      }));
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(1);
      expect(sentAgentMessagesOfType(started.session, 'turn_failed')).toHaveLength(0);
      expect(started.session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('resolves a recovered provider error when a later exact-parent assistant completion is terminal', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let promptSubmitted = false;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
        promptSubmitted = true;
      });
      client.sessionMessagesList = vi.fn(async () => (promptSubmitted
        ? buildExactParentAssistantInventory({
            promptMessageId: promptUserMessageId,
            assistants: [
              {
                id: 'msg_recovered_transport_error',
                createdAtMs: 1_010,
                completedAtMs: 1_020,
                error: { type: 'provider.transport', message: 'Connection lost while reading the response' },
              },
              {
                id: 'msg_recovered_terminal',
                createdAtMs: 1_030,
                completedAtMs: 1_040,
                finish: 'stop',
                text: 'RECOVERED_FINAL',
              },
            ],
          })
        : []));

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-recovered-provider-error',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(60);

      expect(outcome.status).toBe('resolved');
      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(1);
      expect(sentAgentMessagesOfType(started.session, 'turn_failed')).toHaveLength(0);
      expect(started.session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
      expect(JSON.stringify(getCommittedTranscriptRows(started.session, { type: 'message', sidechainId: null })))
        .toContain('RECOVERED_FINAL');
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('resolves multiple recovered provider errors when the last exact-parent assistant completion is terminal', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let promptSubmitted = false;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
        promptSubmitted = true;
      });
      client.sessionMessagesList = vi.fn(async () => (promptSubmitted
        ? buildExactParentAssistantInventory({
            promptMessageId: promptUserMessageId,
            assistants: [
              {
                id: 'msg_recovered_transport_error_first',
                createdAtMs: 1_010,
                completedAtMs: 1_020,
                error: { type: 'provider.transport', message: 'Connection lost while reading the response' },
              },
              {
                id: 'msg_recovered_transport_error_second',
                createdAtMs: 1_030,
                completedAtMs: 1_040,
                error: { type: 'provider.transport', message: 'Connection lost while reading the response' },
              },
              {
                id: 'msg_recovered_terminal_after_two_errors',
                createdAtMs: 1_050,
                completedAtMs: 1_060,
                finish: 'stop',
                text: 'RECOVERED_AFTER_TWO_ERRORS',
              },
            ],
          })
        : []));

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-multiple-recovered-provider-errors',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(60);

      expect(outcome.status).toBe('resolved');
      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(1);
      expect(started.session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('fails closed when an exact-parent provider error is newer than the only terminal completion', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let promptSubmitted = false;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
        promptSubmitted = true;
      });
      client.sessionMessagesList = vi.fn(async () => (promptSubmitted
        ? buildExactParentAssistantInventory({
            promptMessageId: promptUserMessageId,
            // Inventory order is intentionally the reverse of provider chronology: the unfixed
            // error is listed first but is newer, so only the creation-time ordering rejects here.
            assistants: [
              {
                id: 'msg_late_unfixed_provider_error',
                createdAtMs: 1_030,
                completedAtMs: 1_040,
                error: { type: 'provider.transport', message: 'Late transport failure was not recovered' },
              },
              {
                id: 'msg_terminal_before_late_error',
                createdAtMs: 1_010,
                completedAtMs: 1_020,
                finish: 'stop',
                text: 'SHOULD_NOT_BE_A_SUCCESS',
              },
            ],
          })
        : []));

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-late-unfixed-provider-error',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(25);

      expect(outcome.status).toBe('rejected');
      await expect(promptPromise).rejects.toThrow('Late transport failure was not recovered');
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
      expect(JSON.stringify(getCommittedTranscriptRows(started.session, { type: 'message', sidechainId: null })))
        .not.toContain('SHOULD_NOT_BE_A_SUCCESS');
      expect(started.session.sessionTurnLifecycle.failTurn).toHaveBeenCalledTimes(1);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('resolves by provider creation order when a recovered exact-parent error is listed after the terminal', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let promptSubmitted = false;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
        promptSubmitted = true;
      });
      client.sessionMessagesList = vi.fn(async () => (promptSubmitted
        ? buildExactParentAssistantInventory({
            promptMessageId: promptUserMessageId,
            // Inventory order is intentionally the reverse of provider chronology here: the terminal
            // completion is listed first but is newer, so selection must follow creation order.
            assistants: [
              {
                id: 'msg_terminal_listed_before_recovered_error',
                createdAtMs: 1_030,
                completedAtMs: 1_040,
                finish: 'stop',
                text: 'CHRONOLOGICAL_FINAL',
              },
              {
                id: 'msg_recovered_error_listed_after_terminal',
                createdAtMs: 1_010,
                completedAtMs: 1_020,
                error: { type: 'provider.transport', message: 'Connection lost while reading the response' },
              },
            ],
          })
        : []));

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-recovered-error-listed-after-terminal',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(60);

      expect(outcome.status).toBe('resolved');
      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(1);
      expect(started.session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
      expect(JSON.stringify(getCommittedTranscriptRows(started.session, { type: 'message', sidechainId: null })))
        .toContain('CHRONOLOGICAL_FINAL');
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('fails closed when multiple exact-parent provider errors have no terminal completion', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let promptSubmitted = false;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
        promptSubmitted = true;
      });
      client.sessionMessagesList = vi.fn(async () => (promptSubmitted
        ? buildExactParentAssistantInventory({
            promptMessageId: promptUserMessageId,
            assistants: [
              {
                id: 'msg_unrecovered_error_first',
                createdAtMs: 1_010,
                completedAtMs: 1_020,
                error: { type: 'provider.transport', message: 'First unrecovered failure' },
              },
              {
                id: 'msg_unrecovered_error_second',
                createdAtMs: 1_030,
                completedAtMs: 1_040,
                error: { type: 'provider.transport', message: 'Second unrecovered failure' },
              },
            ],
          })
        : []));

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-multiple-unrecovered-provider-errors',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(50);

      expect(outcome.status).toBe('rejected');
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
      expect(sentAgentMessagesOfType(started.session, 'turn_failed')).toEqual([
        expect.objectContaining({ code: 'opencode_idle_without_terminal_assistant' }),
      ]);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('fails closed when two exact-parent terminal completions are ambiguous', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let promptSubmitted = false;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
        promptSubmitted = true;
      });
      client.sessionMessagesList = vi.fn(async () => (promptSubmitted
        ? buildExactParentAssistantInventory({
            promptMessageId: promptUserMessageId,
            assistants: [
              { id: 'msg_ambiguous_terminal_first', createdAtMs: 1_010, completedAtMs: 1_020, finish: 'stop', text: 'FIRST' },
              { id: 'msg_ambiguous_terminal_second', createdAtMs: 1_030, completedAtMs: 1_040, finish: 'stop', text: 'SECOND' },
            ],
          })
        : []));

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-ambiguous-terminal-candidates',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(50);

      expect(outcome.status).toBe('rejected');
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
      expect(sentAgentMessagesOfType(started.session, 'turn_failed')).toEqual([
        expect.objectContaining({ code: 'opencode_idle_without_terminal_assistant' }),
      ]);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('projects accepted live V2 frames while excluding known pre-prompt transcript history', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      client.sessionMessagesList.mockResolvedValue([
        {
          info: {
            id: 'msg_historical_assistant',
            role: 'assistant',
            sessionID: 'ses_1',
            parentID: 'msg_historical_user',
            time: { created: 900, completed: 950 },
            finish: 'stop',
          },
          parts: [{
            id: 'part_historical_text',
            type: 'text',
            sessionID: 'ses_1',
            messageID: 'msg_historical_assistant',
            text: 'REPLAYED_HISTORY_MUST_NOT_PROJECT',
          }],
        },
      ]);
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
      });
      client.sessionStatusList.mockResolvedValue({ ses_1: { type: 'busy' } });

      const started = await beginOpenCodePromptForTest({
        client,
        localId: 'local-replay-safe-live-projection',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
          HAPPIER_OPENCODE_SERVER_ACTIVE_CONTROL_POLL_INTERVAL_MS: '25',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      expect(promptUserMessageId).not.toBe('');

      await client.__emitLive({
        directory: '/tmp',
        payload: {
          type: 'message.updated',
          properties: {
            info: {
              id: 'msg_historical_assistant',
              role: 'assistant',
              sessionID: 'ses_1',
              parentID: 'msg_historical_user',
              time: { created: 900, completed: 950 },
              finish: 'stop',
            },
          },
        },
      });
      await client.__emitLive({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_historical_text',
              type: 'text',
              sessionID: 'ses_1',
              messageID: 'msg_historical_assistant',
              text: 'REPLAYED_HISTORY_MUST_NOT_PROJECT',
            },
          },
        },
      });
      await client.__emitLive({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_uncorrelated_new_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_uncorrelated_new_assistant',
              callID: 'call_uncorrelated_new_tool',
              tool: 'bash',
              state: {
                status: 'completed',
                input: { command: 'echo LIVE_TOOL' },
                output: 'LIVE_TOOL',
              },
            },
          },
        },
      });

      await client.__emitLive({
        directory: '/tmp',
        payload: {
          type: 'message.updated',
          properties: {
            info: {
              id: 'msg_current_assistant',
              role: 'assistant',
              sessionID: 'ses_1',
              parentID: promptUserMessageId,
              time: { created: 1_010 },
            },
          },
        },
      });
      await client.__emitLive({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_current_text',
              type: 'text',
              sessionID: 'ses_1',
              messageID: 'msg_current_assistant',
              text: 'CURRENT_TURN_INTERMEDIATE',
            },
          },
        },
      });
      await flushTranscriptCommitMicrotasks();

      const committedRows = getCommittedTranscriptRows(started.session, { type: 'message', sidechainId: null });
      expect(committedRows.map((row) => row.body.message)).toEqual(['CURRENT_TURN_INTERMEDIATE']);
      expect(
        sentAgentMessagesOfType(started.session, 'tool-call')
          .filter((message) => (
            typeof message === 'object'
            && message !== null
            && 'callId' in message
            && message.callId === 'call_uncorrelated_new_tool'
          )),
      ).toHaveLength(1);
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
      expect(sentAgentMessagesOfType(started.session, 'turn_failed')).toHaveLength(0);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('fails an exact-parent completed assistant carrying a provider error from authoritative inventory', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let promptSubmitted = false;
      let statusReadCount = 0;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
        promptSubmitted = true;
      });
      client.sessionMessagesList = vi.fn(async () => {
        if (!promptSubmitted) return [];
        return [
          {
            info: {
              id: promptUserMessageId,
              role: 'user',
              sessionID: 'ses_1',
              time: { created: 1_005 },
            },
            parts: [{ id: 'part_current_user', type: 'text', text: 'hello' }],
          },
          {
            info: {
              id: 'msg_exact_parent_provider_error',
              role: 'assistant',
              sessionID: 'ses_1',
              parentID: promptUserMessageId,
              time: { created: 1_010, completed: 1_020 },
              error: {
                name: 'UnknownError',
                data: { message: 'happier_broker_bridge_status_401' },
              },
            },
            parts: [],
          },
        ];
      });
      client.sessionStatusList = vi.fn(async () => {
        if (!promptSubmitted) return {};
        statusReadCount += 1;
        return statusReadCount === 1 ? { ses_1: { type: 'busy' } } : {};
      });

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-exact-parent-provider-error',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
          HAPPIER_OPENCODE_SERVER_ACTIVE_CONTROL_POLL_INTERVAL_MS: '25',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '1000',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await advanceTimersAndFlush(25);

      expect(outcome.status).toBe('rejected');
      await expect(promptPromise).rejects.toThrow('happier_broker_bridge_status_401');
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
      expect(started.session.sessionTurnLifecycle.failTurn).toHaveBeenCalledTimes(1);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('defers live session.error adjudication until idle confirms an exact-parent terminal provider error', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '1000',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let terminalInventoryReady = false;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
      });
      client.sessionMessagesList = vi.fn(async () => terminalInventoryReady
        ? [
            {
              info: { id: promptUserMessageId, role: 'user', sessionID: 'ses_1', time: { created: 10 } },
              parts: [{ id: 'part_current_user', type: 'text', text: 'hello' }],
            },
            {
              info: {
                id: 'msg_current_provider_error',
                role: 'assistant',
                sessionID: 'ses_1',
                parentID: promptUserMessageId,
                time: { created: 11, completed: 12 },
                error: {
                  name: 'ProviderModelNotFoundError',
                  data: { message: 'Model not found: openai-codex/gpt-5.6-luna' },
                },
              },
              parts: [],
            },
          ]
        : []);

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-live-provider-error',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      const liveError = {
        directory: '/tmp',
        payload: {
          type: 'session.error',
          properties: {
            sessionID: 'ses_1',
            error: {
              name: 'ProviderModelNotFoundError',
              data: { message: 'Model not found: openai-codex/gpt-5.6-luna' },
            },
          },
        },
      } satisfies OpenCodeGlobalEvent;
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
      });
      await client.__emit(liveError);
      await client.__emit(liveError);
      await flushTranscriptCommitMicrotasks();

      expect(outcome.status).toBe('pending');
      expect(started.session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);

      terminalInventoryReady = true;
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
      });

      await expect(promptPromise).rejects.toThrow('Model not found: openai-codex/gpt-5.6-luna');
      await expect.poll(() => started.session.sessionTurnLifecycle.failTurn.mock.calls.length).toBe(1);
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_late_success_after_error',
        finish: 'stop',
        completed: 20,
      });
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('does not let an uncorrelated live session.error fail a valid current assistant completion', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
      });
      client.sessionMessagesList = vi.fn(async () => [
        {
          info: { id: promptUserMessageId, role: 'user', sessionID: 'ses_1', time: { created: 10 } },
          parts: [{ id: 'part_current_user', type: 'text', text: 'hello' }],
        },
        {
          info: {
            id: 'msg_current_success',
            role: 'assistant',
            sessionID: 'ses_1',
            parentID: promptUserMessageId,
            time: { created: 11, completed: 12 },
            finish: 'stop',
          },
          parts: [{ id: 'part_current_success', type: 'text', text: 'ok' }],
        },
      ]);

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-ignore-uncorrelated-live-error',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.error',
          properties: {
            sessionID: 'ses_1',
            error: { name: 'UnknownError', data: { message: 'failure from another author' } },
          },
        },
      });
      await flushTranscriptCommitMicrotasks();
      expect(outcome.status).toBe('pending');

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_current_success',
        finish: 'stop',
        completed: 12,
        extraInfo: { parentID: promptUserMessageId },
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(1);
      expect(started.session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('rejects stale and wrong-parent terminal inventory instead of satisfying idle completion', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let promptSubmitted = false;
      client.sessionPromptAsync = vi.fn(async (input) => {
        promptUserMessageId = input.messageId ?? '';
        promptSubmitted = true;
      });
      client.sessionMessagesList = vi.fn(async () => {
        const staleAssistant = {
          info: {
            id: 'msg_stale_terminal',
            role: 'assistant',
            sessionID: 'ses_1',
            parentID: 'msg_old_user',
            time: { created: 1, completed: 2 },
            finish: 'stop',
          },
          parts: [{ type: 'text', text: 'STALE_SHOULD_NOT_STREAM' }],
        };
        if (!promptSubmitted) {
          return [
            { info: { id: 'msg_old_user', role: 'user', sessionID: 'ses_1', time: { created: 0 } }, parts: [] },
            staleAssistant,
          ];
        }
        return [
          { info: { id: 'msg_old_user', role: 'user', sessionID: 'ses_1', time: { created: 0 } }, parts: [] },
          staleAssistant,
          {
            info: { id: promptUserMessageId, role: 'user', sessionID: 'ses_1', time: { created: 3 } },
            parts: [{ type: 'text', text: 'hello' }],
          },
          {
            info: {
              id: 'msg_new_wrong_parent_terminal',
              role: 'assistant',
              sessionID: 'ses_1',
              parentID: 'msg_unrelated_user',
              time: { created: 4, completed: 5 },
              finish: 'stop',
            },
            parts: [{ type: 'text', text: 'WRONG_PARENT_SHOULD_NOT_STREAM' }],
          },
        ];
      });
      const started = await beginOpenCodePromptForTest({
        client,
        localId: 'local-no-history-backfill-completion',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(50);

      expect(outcome.status).toBe('rejected');
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
      expect(JSON.stringify(started.session.sendAgentMessageCommitted.mock.calls)).not.toContain('STALE_SHOULD_NOT_STREAM');
      expect(JSON.stringify(started.session.sendAgentMessageCommitted.mock.calls)).not.toContain('WRONG_PARENT_SHOULD_NOT_STREAM');
      // The existing control loop may revisit idle resolution while the failure fallback is pending.
      // Authoritative inventory reconciliation is one boundary read, not a new history poll.
      expect(client.sessionMessagesListRaw).toHaveBeenCalledTimes(2);
      expect(started.session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
        issue: expect.objectContaining({ code: 'opencode_idle_without_terminal_assistant' }),
      }));
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('ignores broad history running tools when live completion evidence is satisfied', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
    });
    vi.useFakeTimers();
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      client.sessionPromptAsync = vi.fn(async () => {
        client.__setStatusType('busy');
      });
      client.sessionStatusList = vi.fn(async () => ({}));
      client.sessionMessagesList
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          {
            info: { id: 'msg_unrelated_history_running', role: 'assistant', sessionID: 'ses_1' },
            parts: [{
              id: 'part_unrelated_history_running',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_unrelated_history_running',
              callID: 'call_unrelated_history_running',
              tool: 'grep',
              state: { status: 'running', input: { pattern: 'old', path: '/tmp/old.log' } },
            }],
          },
        ]);
      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-ignore-broad-history-running',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await emitAssistantMessageUpdated(started.client, {
        messageId: 'msg_live_terminal_ignores_history',
        finish: 'stop',
      });
      await advanceTimersAndFlush(50);

      expect(outcome.status).toBe('resolved');
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(1);
      expect(sentAgentMessagesOfType(started.session, 'tool-call')).toHaveLength(0);
      expect(sentAgentMessagesOfType(started.session, 'tool-result')).toHaveLength(0);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('does not import acp-live-sync assistant history for an owned runtime session with no active turn', async () => {
    const client = createFakeClient();
    client.sessionMessagesList.mockResolvedValue([
      {
        info: { id: 'msg_idle_external_assistant', role: 'assistant', sessionID: 'ses_1', time: { completed: 1 }, finish: 'stop' },
        parts: [{ type: 'text', text: 'NO_ACTIVE_TURN_ASSISTANT_IMPORT_SHOULD_NOT_APPEAR' }],
      },
    ]);
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });
    await flushTranscriptCommitMicrotasks();

    expect(session.sendAgentMessageCommitted).not.toHaveBeenCalledWith(
      'opencode',
      expect.objectContaining({ message: expect.stringContaining('NO_ACTIVE_TURN_ASSISTANT_IMPORT_SHOULD_NOT_APPEAR') }),
      expect.objectContaining({ meta: expect.objectContaining({ importedFrom: 'acp-live-sync' }) }),
    );

    await runtime.reset().catch(() => {});
  });

  it('routes context-overflow session errors to context compaction lifecycle without failing the active turn', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest({
      localId: 'local-context-overflow-compaction',
      env: {
        HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
        HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
      },
    });
    const outcome = observePromiseSettlement(promptPromise);

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.error',
        properties: {
          sessionID: 'ses_1',
          error: { message: 'Context length exceeded. Please compact the session and try again.' },
        },
      },
    });
    await flushTranscriptCommitMicrotasks();

    expect(sentAgentMessagesOfType(session, 'context-compaction')).toHaveLength(1);
    expect(session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
    expect(sentAgentMessagesOfType(session, 'turn_failed')).toHaveLength(0);
    expect(outcome.status).toBe('pending');

    await runtime.cancel();
    await expect(promptPromise).rejects.toThrow('OpenCode session aborted');
  });

  it('clears overflow compaction suppression when normal terminal assistant output resumes', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest({
      localId: 'local-context-overflow-normal-output-resumes',
      env: {
        HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
        HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
      },
    });

    try {
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.error',
          properties: {
            sessionID: 'ses_1',
            error: { message: 'Context length exceeded. Please compact the session and try again.' },
          },
        },
      });
      await flushTranscriptCommitMicrotasks();

      expect(sentAgentMessagesOfType(session, 'context-compaction')).toHaveLength(1);
      expect(sentAgentMessagesOfType(session, 'turn_failed')).toHaveLength(0);

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_recovered_after_overflow',
        finish: 'stop',
        completed: 20,
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_recovered_after_overflow',
              type: 'text',
              sessionID: 'ses_1',
              messageID: 'msg_recovered_after_overflow',
              text: 'RECOVERED_AFTER_OVERFLOW',
            },
          },
        },
      });
      await flushTranscriptCommitMicrotasks();

      expect(getCommittedTranscriptRows(session, { type: 'message' }).map((row) => row.body.message)).toContain(
        'RECOVERED_AFTER_OVERFLOW',
      );

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      expect(sentAgentMessagesOfType(session, 'turn_failed')).toHaveLength(0);
    } finally {
      await runtime.cancel().catch(() => {});
      await promptPromise.catch(() => undefined);
      await runtime.reset().catch(() => {});
    }
  });

  it('does not complete the local turn while a live provider tool is still running', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest({
      localId: 'local-live-tool-completion-gate',
    });
    const outcome = observePromiseSettlement(promptPromise);
    try {
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_live_tool', partID: 'part_text_live_tool', delta: 'working' } },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_live_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_live',
              callID: 'call_live_tool',
              tool: 'bash',
              state: { status: 'running', input: { command: 'sleep 30' } },
            },
          },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await flushTranscriptCommitMicrotasks();

      expect(outcome.status).toBe('pending');
      expect(session.keepAlive).not.toHaveBeenLastCalledWith(false, 'remote');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      expect(session.sessionTurnLifecycle.completeTurn).not.toHaveBeenCalled();
      expect(sentAgentMessagesOfType(session, 'message')).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: expect.stringMatching(/still waiting|waiting on OpenCode tool/i) }),
        ]),
      );

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_live_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_live',
              callID: 'call_live_tool',
              tool: 'bash',
              state: {
                status: 'completed',
                input: { command: 'sleep 30' },
                output: 'done',
                metadata: {},
              },
            },
          },
        },
      });
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_live_tool_final', finish: 'stop' });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual([
        expect.objectContaining({ callId: 'call_live_tool' }),
      ]);
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await promptPromise.catch(() => undefined);
      await runtime.reset().catch(() => {});
    }
  });

  it('does not stream synthetic or ignored live text parts', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest({
      localId: 'local-filter-live-internal-parts',
    });
    try {
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_synthetic_text',
              type: 'text',
              sessionID: 'ses_1',
              messageID: 'msg_synthetic_text',
              text: 'SYNTHETIC_LIVE_TEXT_SHOULD_NOT_STREAM',
              synthetic: true,
            },
          },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: {
            sessionID: 'ses_1',
            messageID: 'msg_synthetic_text',
            partID: 'part_synthetic_text',
            delta: 'SYNTHETIC_DELTA_SHOULD_NOT_STREAM',
          },
        },
      });
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_synthetic_text', finish: 'stop' });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(JSON.stringify(getCommittedTranscriptRows(session))).not.toContain('SYNTHETIC_');
    } finally {
      await runtime.cancel().catch(() => {});
      await promptPromise.catch(() => undefined);
      await runtime.reset().catch(() => {});
    }
  });

  it('does not stream compaction text parts while a provider compaction lifecycle is active', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest({
      localId: 'local-filter-live-compaction-parts',
    });
    try {
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.compaction.started',
          properties: { sessionID: 'ses_1', compactionID: 'compact_1', reason: 'auto' },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_compaction_summary',
              type: 'text',
              sessionID: 'ses_1',
              messageID: 'msg_compaction_summary_live',
              text: 'COMPACTION_SUMMARY_SHOULD_NOT_STREAM',
            },
          },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: {
            sessionID: 'ses_1',
            messageID: 'msg_compaction_summary_live',
            partID: 'part_compaction_summary',
            delta: 'COMPACTION_DELTA_SHOULD_NOT_STREAM',
          },
        },
      });
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_compaction_summary_live',
        finish: 'stop',
        extraInfo: { summary: true, mode: 'compaction', agent: 'compaction' },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.compaction.ended',
          properties: { sessionID: 'ses_1', compactionID: 'compact_1' },
        },
      });
      await flushTranscriptCommitMicrotasks();

      expect(JSON.stringify(getCommittedTranscriptRows(session))).not.toContain('COMPACTION_');
      expect(sentAgentMessagesOfType(session, 'context-compaction')).toHaveLength(2);
    } finally {
      await runtime.cancel().catch(() => {});
      await promptPromise.catch(() => undefined);
      await runtime.reset().catch(() => {});
    }
  });

  it('drops compaction summary text that arrives after the provider compaction lifecycle completes', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest({
      localId: 'local-filter-post-compaction-summary-parts',
    });
    try {
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.compaction.started',
          properties: { sessionID: 'ses_1', compactionID: 'compact_after_end', reason: 'auto' },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.compaction.ended',
          properties: { sessionID: 'ses_1', compactionID: 'compact_after_end' },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: {
            sessionID: 'ses_1',
            messageID: 'msg_post_compaction_summary',
            partID: 'part_post_compaction_summary',
            delta: 'COMPACTION_AFTER_END_SHOULD_NOT_PERSIST',
          },
        },
      });
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_post_compaction_summary',
        finish: 'stop',
        extraInfo: { summary: true, mode: 'compaction', agent: 'compaction' },
      });
      await flushTranscriptCommitMicrotasks();

      expect(JSON.stringify(getCommittedTranscriptRows(session))).not.toContain('COMPACTION_AFTER_END_');
      expect(sentAgentMessagesOfType(session, 'context-compaction')).toHaveLength(2);
    } finally {
      await runtime.cancel().catch(() => {});
      await promptPromise.catch(() => undefined);
      await runtime.reset().catch(() => {});
    }
  });

  it('does not complete from missing status while current-turn history has a missed running provider tool', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
    });
    vi.useFakeTimers();
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      client.sessionPromptAsync = vi.fn(async () => {
        client.__setStatusType('busy');
      });
      client.sessionStatusList = vi.fn(async () => ({}));
      client.sessionMessagesList
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          {
            info: { id: 'msg_asst_cross_layer_running', role: 'assistant', sessionID: 'ses_1' },
            parts: [{
              id: 'part_cross_layer_running',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_asst_cross_layer_running',
              callID: 'call_cross_layer_running',
              tool: 'bash',
              state: { status: 'running', input: { command: 'sleep 30' } },
            }],
          },
        ]);
      const session = mirrorLifecycleMarkersForTest(createFakeSession());
      const started = await beginOpenCodePromptForTest({
        client,
        session,
        localId: 'local-cross-layer-history-running',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_cross_layer_running', partID: 'part_text_cross_layer_running', delta: 'working' } },
      });
      await emitAssistantMessageUpdated(started.client, { messageId: 'msg_asst_cross_layer_running', finish: 'stop' });
      await advanceTimersAndFlush(50);

      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      expect(session.sessionTurnLifecycle.completeTurn).not.toHaveBeenCalled();
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('ingests no-active-turn provider tool events without creating lifecycle rows or poisoning the next turn', async () => {
    const client = createFakeClient();
    const session = mirrorLifecycleMarkersForTest(createFakeSession());
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });
    try {
      await runtime.startOrLoad({});

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_no_active_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_no_active_tool',
              callID: 'call_no_active_tool',
              tool: 'bash',
              state: { status: 'running', input: { command: 'echo outside-turn' } },
            },
          },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_no_active_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_no_active_tool',
              callID: 'call_no_active_tool',
              tool: 'bash',
              state: {
                status: 'completed',
                input: { command: 'echo outside-turn' },
                output: 'outside-turn',
                metadata: {},
              },
            },
          },
        },
      });
      await flushTranscriptCommitMicrotasks();

      expect(sentAgentMessagesOfType(session, 'tool-call')).toEqual([
        expect.objectContaining({ callId: 'call_no_active_tool' }),
      ]);
      expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual([
        expect.objectContaining({ callId: 'call_no_active_tool' }),
      ]);
      expect(session.sessionTurnLifecycle.beginTurn).not.toHaveBeenCalled();
      expect(session.sessionTurnLifecycle.completeTurn).not.toHaveBeenCalled();

      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'hello', localId: 'local-after-no-active-tool' });
      void promptPromise.catch(() => undefined);
      await flushTranscriptCommitMicrotasks();
      expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_after_no_active_tool', partID: 'part_text_after_no_active_tool', delta: 'ok' } },
      });
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_after_no_active_tool' });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      expect(session.sessionTurnLifecycle.completeTurn).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
    }
  });

  it('does not retain no-active-turn session.next tool events as foreground work', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      const session = mirrorLifecycleMarkersForTest(createFakeSession());
      runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
      });
      await runtime.startOrLoad({});

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.tool.called',
          properties: {
            sessionID: 'ses_1',
            messageID: 'msg_no_active_next_tool',
            callID: 'call_no_active_next_tool',
            tool: 'bash',
            input: {},
          },
        },
      });
      await flushTranscriptCommitMicrotasks();
      expect(session.sessionTurnLifecycle.beginTurn).not.toHaveBeenCalled();
      expect(session.sessionTurnLifecycle.completeTurn).not.toHaveBeenCalled();

      runtime.beginTurn();
      promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'hello', localId: 'local-after-no-active-next-tool' });
      void promptPromise.catch(() => undefined);
      const outcome = observePromiseSettlement(promptPromise);
      await flushTranscriptCommitMicrotasks();

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_after_no_active_next_tool', partID: 'part_text_after_no_active_next_tool', delta: 'ok' } },
      });
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_after_no_active_next_tool' });
      await flushTranscriptCommitMicrotasks();

      expect(outcome.status).toBe('resolved');
      expect(client.sessionAbort).not.toHaveBeenCalled();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      expect(session.sessionTurnLifecycle.completeTurn).toHaveBeenCalledTimes(1);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('does not complete from missing status while refreshed current-turn history still contains a running provider tool', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
    });
    vi.useFakeTimers();
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      client.sessionPromptAsync = vi.fn(async () => {
        client.__setStatusType('busy');
      });
      client.sessionStatusList = vi.fn(async () => ({}));
      client.sessionMessagesList
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          {
            info: { id: 'msg_asst_history_running', role: 'assistant', sessionID: 'ses_1' },
            parts: [{
              id: 'part_history_running',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_asst_history_running',
              callID: 'call_history_running',
              tool: 'grep',
              state: { status: 'running', input: { pattern: 'needle', path: '/tmp/server.log' } },
            }],
          },
        ]);
      const started = await beginOpenCodePromptForTest({
        client,
        localId: 'local-missing-status-history-running',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_history_running', partID: 'part_text_history_running', delta: 'working' } },
      });
      await emitAssistantMessageUpdated(started.client, { messageId: 'msg_asst_history_running', finish: 'stop' });
      await advanceTimersAndFlush(100);

      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('ignores stale pre-prompt running tool history when resolving a later turn from missing status', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
    });
    vi.useFakeTimers();
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      client.sessionPromptAsync = vi.fn(async () => {
        client.__setStatusType('busy');
      });
      client.sessionStatusList = vi.fn(async () => ({}));
      client.sessionMessagesList.mockResolvedValue([
        {
          info: { id: 'msg_stale_running_tool', role: 'assistant', sessionID: 'ses_1' },
          parts: [{
            id: 'part_stale_running_tool',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_stale_running_tool',
            callID: 'call_stale_running_tool',
            tool: 'grep',
            state: { status: 'running', input: { pattern: 'old', path: '/tmp/old-server.log' } },
          }],
        },
      ]);
      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-missing-status-stale-history-running',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_current_text_after_stale_history', partID: 'part_current_text_after_stale_history', delta: 'done' } },
      });
      await emitAssistantMessageUpdated(started.client, { messageId: 'msg_current_text_after_stale_history', finish: 'stop' });
      await advanceTimersAndFlush(50);

      expect(outcome.status).toBe('resolved');
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(1);
      expect(started.session.sessionTurnLifecycle.completeTurn).toHaveBeenCalledTimes(1);
      expect(sentAgentMessagesOfType(started.session, 'tool-call')).toHaveLength(0);
      expect(sentAgentMessagesOfType(started.session, 'tool-result')).toHaveLength(0);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('does not forward stale pre-prompt terminal tool history into a later turn', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
    });
    vi.useFakeTimers();
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      client.sessionPromptAsync = vi.fn(async () => {
        client.__setStatusType('busy');
      });
      client.sessionStatusList = vi.fn(async () => ({}));
      client.sessionMessagesList.mockResolvedValue([
        {
          info: { id: 'msg_stale_terminal_tool', role: 'assistant', sessionID: 'ses_1' },
          parts: [{
            id: 'part_stale_terminal_tool',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_stale_terminal_tool',
            callID: 'call_stale_terminal_tool',
            tool: 'bash',
            state: {
              status: 'completed',
              input: { command: 'echo old' },
              output: 'old output',
              metadata: {},
            },
          }],
        },
      ]);
      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-missing-status-stale-history-terminal',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;

      await started.client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_current_text_after_stale_terminal_history', partID: 'part_current_text_after_stale_terminal_history', delta: 'done' } },
      });
      await emitAssistantMessageUpdated(started.client, { messageId: 'msg_current_text_after_stale_terminal_history', finish: 'stop' });
      await advanceTimersAndFlush(50);

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(1);
      expect(started.session.sessionTurnLifecycle.completeTurn).toHaveBeenCalledTimes(1);
      expect(sentAgentMessagesOfType(started.session, 'tool-call')).toHaveLength(0);
      expect(sentAgentMessagesOfType(started.session, 'tool-result')).toHaveLength(0);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('clears foreground provider work after explicit cancel so a later prompt can complete', async () => {
    const client = createFakeClient();
    const session = mirrorLifecycleMarkersForTest(createFakeSession());
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const firstPromptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'first', localId: 'local-cancel-active-tool-first' });
    void firstPromptPromise.catch(() => undefined);
    await flushTranscriptCommitMicrotasks();

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_cancelled_tool',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_cancelled_tool',
            callID: 'call_cancelled_tool',
            tool: 'bash',
            state: { status: 'running', input: { command: 'sleep 30' } },
          },
        },
      },
    });

    await runtime.cancel();
    await expect(firstPromptPromise).rejects.toThrow(/aborted/i);

    runtime.beginTurn();
    const secondPromptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'second', localId: 'local-cancel-active-tool-second' });
    void secondPromptPromise.catch(() => undefined);
    await flushTranscriptCommitMicrotasks();

    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_after_cancel', partID: 'part_after_cancel', delta: 'ok' } },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_after_cancel', finish: 'stop' });
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });

    await expect(secondPromptPromise).resolves.toBeUndefined();
    expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    expect(session.sessionTurnLifecycle.completeTurn).toHaveBeenCalledTimes(1);

    await runtime.reset().catch(() => {});
  });

  it('resolves turns when the control-plane /session/status reports idle and idle SSE signals are missing', async () => {
    const prevPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    const prevStatusPoll = process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';
    process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = '1';
    try {
      const client = createFakeClient();
      // OpenCode 1.2.17 omits idle sessions from /session/status (it only returns busy sessions),
      // so we need to treat "missing entry" as idle once turn activity has been observed.
      const baseStatusList = client.sessionStatusList;
      client.sessionStatusList = vi.fn(async () => {
        const statuses = await baseStatusList();
        const rec = statuses && typeof statuses === 'object' && !Array.isArray(statuses) ? (statuses as any).ses_1 : null;
        const statusType = rec && typeof rec === 'object' ? String((rec as any).type ?? '') : '';
        if (statusType === 'idle') return {};
        return statuses as any;
      });
      // Pre-prompt idle wait (if enabled) should not block the first prompt; we want to
      // simulate the session becoming busy only after prompt_async is accepted.
      client.sessionPromptAsync = vi.fn(async () => {
        client.__setStatusType('busy');
      });
      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });
      try {

        await runtime.startOrLoad({});
        runtime.beginTurn();

        const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-status-idle' });
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
        });
        client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'hi' } },
        });
        await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', finish: 'stop' });

        client.__setStatusType('idle');

        const outcome = await Promise.race([
          promptPromise.then(() => 'resolved' as const),
          new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 500)),
        ]);
        expect(outcome).toBe('resolved');
        expect(client.sessionStatusList.mock.calls.length).toBeGreaterThan(0);
      } finally {
        await runtime.cancel().catch(() => {});
        await runtime.reset().catch(() => {});
      }
    } finally {
      if (prevPollInterval === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = prevPollInterval;
      }
      if (prevStatusPoll === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = prevStatusPoll;
      }
    }
  });

  it('resolves turns from control-plane idle when terminal assistant evidence arrived before idle polling', async () => {
    const prevPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    const prevStatusPoll = process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';
    process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = '1';
    try {
      const client = createFakeClient();
      client.sessionPromptAsync = vi.fn(async () => {
        client.__setStatusType('busy');
      });
      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime(
        {
          directory: '/tmp',
          session,
          messageBuffer: new MessageBuffer(),
          mcpServers: {},
          permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
          onThinkingChange: vi.fn(),
        },
        {
          createClient: async () => client as any,
        },
      );
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();

        const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-status-idle-no-sse-activity' });
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        await expect.poll(() => client.sessionStatusList.mock.calls.length).toBeGreaterThan(0);
        await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_status_poll_terminal', finish: 'stop' });

        client.__setStatusType('idle');

        await expect(promptPromise).resolves.toBeUndefined();
        const taskCompleteCalls = session.sendAgentMessage.mock.calls.filter(
          (call: any[]) => call?.[0] === 'opencode' && call?.[1]?.type === 'task_complete',
        );
        expect(taskCompleteCalls).toHaveLength(1);
      } finally {
        await runtime.cancel().catch(() => {});
        await runtime.reset().catch(() => {});
      }
    } finally {
      if (prevPollInterval === undefined) delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      else process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = prevPollInterval;
      if (prevStatusPoll === undefined) delete process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
      else process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = prevStatusPoll;
    }
  });

  it('does not backfill assistant text after the former backfill grace window when live terminal evidence resolves the turn', async () => {
    const prevPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    const prevStatusPoll = process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';
    process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = '1';
    try {
      const client = createFakeClient() as any;
      const session = createFakeSession();

      let promptSent = false;
      let assistantReady = false;

      client.sessionPromptAsync = vi.fn(async () => {
        promptSent = true;
        client.__setStatusType('busy');
      });

      client.sessionMessagesList = vi.fn(async () => {
        if (!promptSent) return [];
        if (!assistantReady) return [];
        return [
          {
            info: { id: 'msg_asst_long_turn_1', role: 'assistant', time: { created: 2 } },
            parts: [{ type: 'text', text: 'LONG_TURN_ASSISTANT_OUTPUT_OK' }],
          },
        ];
      });

      const runtime = createOpenCodeServerRuntime(
        {
          directory: '/tmp',
          session,
          messageBuffer: new MessageBuffer(),
          mcpServers: {},
          permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
          onThinkingChange: vi.fn(),
        },
        {
          createClient: async () => client as any,
        },
      );
      try {

        await runtime.startOrLoad({});
        runtime.beginTurn();

        const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-backfill-after-grace' });
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        // Ensure the turn has activity (so it can resolve on idle) even if assistant text deltas were missed.
        client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: { id: 'part_reason_1', type: 'reasoning', sessionID: 'ses_1' } } },
        });
        client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.delta',
            properties: { sessionID: 'ses_1', messageID: 'msg_asst_long_turn_1', partID: 'part_reason_1', delta: 'thinking...' },
          },
        });

        // Wait beyond the former backfill window, then make history text available.
        // Live terminal evidence may complete the turn, but history text must not be injected.
        await new Promise<void>((resolve) => setTimeout(resolve, 150));
        assistantReady = true;
        await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_long_turn_1', finish: 'stop' });
        client.__setStatusType('idle');
        client.__emit({
          directory: '/tmp',
          payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
        });

        await expect(promptPromise).resolves.toBeUndefined();
        await flushTranscriptCommitMicrotasks();

        const committedCalls = getCommittedTranscriptRows(session, { type: 'message' }).filter(
          (row) => typeof row.meta.happierStreamKey === 'string' && row.meta.happierStreamKey.length > 0,
        );
        const matching = committedCalls.filter((row) => String(row.meta.happierStreamKey).includes('msg_asst_long_turn_1'));
        expect(matching).toHaveLength(0);
        expect(JSON.stringify(session.sendAgentMessageCommitted.mock.calls)).not.toContain('LONG_TURN_ASSISTANT_OUTPUT_OK');
      } finally {
        await runtime.cancel().catch(() => {});
        await runtime.reset().catch(() => {});
      }
    } finally {
      if (prevPollInterval === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = prevPollInterval;
      }
      if (prevStatusPoll === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = prevStatusPoll;
      }
    }
  });

  it('dispatches through prompt_async without using provider-wide session status as foreground admission authority', async () => {
    const prevPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    const prevStatusPoll = process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';
    process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = '1';
    try {
      const client = createFakeClient() as any;
      const session = createFakeSession();

      let statusType: 'busy' | 'idle' = 'busy';
      let statusCalls = 0;
      const callSequence: string[] = [];
      client.sessionStatusList = vi.fn(async () => {
        statusCalls += 1;
        if (statusCalls >= 2) statusType = 'idle';
        callSequence.push(`status:${statusType}`);
        return { ses_1: { type: statusType } };
      });
      client.sessionPromptAsync = vi.fn(async () => {
        callSequence.push('prompt');
      });

      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-preprompt-idle' });
      await expect.poll(() => (client.sessionPromptAsync as any).mock.calls.length).toBe(1);
      expect(callSequence.at(0)).toBe('prompt');

      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'hi' } },
      });
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', finish: 'stop' });
      client.__emit({
        directory: '/tmp',
        payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      expect((client.sessionPromptAsync as any).mock.calls.length).toBe(1);
    } finally {
      if (prevPollInterval === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = prevPollInterval;
      }
      if (prevStatusPoll === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = prevStatusPoll;
      }
    }
  });

  it('does not backfill assistant text from control-plane history when live deltas were missed', async () => {
    const prevPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    const prevStatusPoll = process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';
    process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = '1';
    try {
      const client = createFakeClient() as any;
      const session = createFakeSession();

      let promptSent = false;
      client.sessionPromptAsync = vi.fn(async () => {
        promptSent = true;
        client.__setStatusType('idle');
      });
      client.sessionMessagesList = vi.fn(async () => {
        if (!promptSent) return [];
        return [
          {
            info: { id: 'msg_asst_backfill_1', role: 'assistant', time: { created: 2 } },
            parts: [{ type: 'text', text: '| col_a | col_b |\\n| --- | --- |\\n| a | b |\\n\\nSTREAM_TABLE_E2E_OK' }],
          },
        ];
      });

      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'please stream a table', localId: 'local-backfill-1' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_backfill_1', finish: 'stop' });
      await expect(promptPromise).resolves.toBeUndefined();
      await flushTranscriptCommitMicrotasks();

      const committedCalls = getCommittedTranscriptRows(session, { type: 'message' }).filter(
        (row) => typeof row?.meta?.happierStreamKey === 'string' && row.meta.happierStreamKey.length > 0,
      );
      const matching = committedCalls.filter((row) => String(row.meta.happierStreamKey).includes('msg_asst_backfill_1'));
      expect(matching).toHaveLength(0);
      expect(JSON.stringify(session.sendAgentMessageCommitted.mock.calls)).not.toContain('STREAM_TABLE_E2E_OK');
    } finally {
      if (prevPollInterval === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = prevPollInterval;
      }
      if (prevStatusPoll === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = prevStatusPoll;
      }
    }
  });

  it('does not backfill assistant text from control-plane history when the turn only streamed thinking activity', async () => {
    const prevPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    const prevStatusPoll = process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';
    process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = '1';
    try {
      const client = createFakeClient() as any;
      const session = createFakeSession();

      let promptSent = false;
      let releasePrompt!: () => void;
      const gate = new Promise<void>((resolve) => {
        releasePrompt = () => resolve();
      });

      client.sessionPromptAsync = vi.fn(async () => {
        await gate;
        promptSent = true;
        client.__setStatusType('idle');
      });

      client.sessionMessagesList = vi.fn(async () => {
        if (!promptSent) return [];
        return [
          {
            info: { id: 'msg_asst_backfill_2', role: 'assistant', time: { created: 2 } },
            parts: [{ type: 'text', text: '| col_a | col_b |\\n| --- | --- |\\n| a | b |\\n\\nSTREAM_TABLE_E2E_OK' }],
          },
        ];
      });

      const runtime = createOpenCodeServerRuntime(
        {
          directory: '/tmp',
          session,
          messageBuffer: new MessageBuffer(),
          mcpServers: {},
          permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
          onThinkingChange: vi.fn(),
        },
        {
          createClient: async () => client as any,
        },
      );

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'please stream a table', localId: 'local-backfill-2' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      // Simulate turn activity (reasoning deltas), but never stream assistant text deltas.
      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.updated', properties: { part: { id: 'part_reason_1', type: 'reasoning', sessionID: 'ses_1' } } },
      });
      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_asst_backfill_2', partID: 'part_reason_1', delta: 'thinking...' },
        },
      });

      releasePrompt();
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_backfill_2', finish: 'stop' });
      await expect(promptPromise).resolves.toBeUndefined();
      await flushTranscriptCommitMicrotasks();

      const committedCalls = getCommittedTranscriptRows(session, { type: 'message' }).filter(
        (row) => typeof row?.meta?.happierStreamKey === 'string' && row.meta.happierStreamKey.length > 0,
      );
      const matching = committedCalls.filter((row) => String(row.meta.happierStreamKey).includes('msg_asst_backfill_2'));
      expect(matching).toHaveLength(0);
      expect(JSON.stringify(session.sendAgentMessageCommitted.mock.calls)).not.toContain('STREAM_TABLE_E2E_OK');
    } finally {
      if (prevPollInterval === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = prevPollInterval;
      }
      if (prevStatusPoll === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = prevStatusPoll;
      }
    }
  });

  it('streams inline assistant text snapshots from message.part.updated when no assistant delta arrives', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'inline snapshot please', localId: 'local-inline-updated-1' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_inline_1',
            type: 'text',
            sessionID: 'ses_1',
            messageID: 'msg_asst_inline_1',
            text: 'INLINE_UPDATED_E2E_OK',
          },
        },
      },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_inline_1', finish: 'stop' });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    const outcome = await Promise.race([
      promptPromise.then(() => 'resolved' as const),
      new Promise<'timeout'>((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), 250);
        timer.unref?.();
      }),
    ]);

    expect(outcome).toBe('resolved');
    await flushTranscriptCommitMicrotasks();

    const matching = getCommittedTranscriptRows(session, { type: 'message' }).filter(
      (row) => String(row.meta?.happierStreamKey ?? '').includes('msg_asst_inline_1'),
    );
    expect(matching[matching.length - 1]?.body?.message).toContain('INLINE_UPDATED_E2E_OK');
  });

  it('does not stream vendor-assigned resumed user prompt snapshots as assistant output', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    session.__getMetadata().opencodeSessionId = 'ses_remote';

    let promptSent = false;
    client.sessionPromptAsync = vi.fn(async () => {
      promptSent = true;
    });
    client.sessionMessagesList = vi.fn(async () => {
      if (!promptSent) return [];
      return [
        {
          info: { id: 'msg_vendor_user_1', role: 'user', time: { created: 1 } },
          parts: [{ type: 'text', text: 'please continue' }],
        },
      ];
    });

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'please continue', localId: 'resume-local-user-snapshot-1' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = (client.sessionPromptAsync as any).mock.calls[0]?.[0] as any;
    const effectivePrompt = firstCall.parts[0]?.text;
    expect(effectivePrompt).toBe('please continue');
    expect(firstCall.messageId).toBeUndefined();

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'msg_vendor_user_1',
            role: 'user',
            sessionID: 'ses_remote',
          },
        },
      },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_user_prompt_1',
            type: 'text',
            sessionID: 'ses_remote',
            messageID: 'msg_vendor_user_1',
            text: effectivePrompt,
          },
        },
      },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'msg_asst_resume_1',
            role: 'assistant',
            sessionID: 'ses_remote',
          },
        },
      },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_asst_resume_1',
            type: 'text',
            sessionID: 'ses_remote',
            messageID: 'msg_asst_resume_1',
            text: 'assistant resumed OK',
          },
        },
      },
    });
    await emitTerminalAssistantAndIdle(client, { sessionId: 'ses_remote', messageId: 'msg_asst_resume_1' });

    await expect(promptPromise).resolves.toBeUndefined();
    await flushTranscriptCommitMicrotasks();

    const committedMessages = getCommittedTranscriptRows(session, { type: 'message' });
    expect(committedMessages).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({
          body: expect.objectContaining({
            message: expect.stringContaining(OPENCODE_CHANGE_TITLE_INSTRUCTION),
          }),
        }),
      ]),
    );
    expect(committedMessages).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({
          meta: expect.objectContaining({
            happierStreamKey: expect.stringContaining('msg_vendor_user_1'),
          }),
        }),
      ]),
    );
    expect(committedMessages[committedMessages.length - 1]?.body?.message).toContain('assistant resumed OK');
  });

  it('streams inline reasoning snapshots from message.part.updated when no reasoning delta arrives', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'inline reasoning please', localId: 'local-inline-reasoning-1' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_inline_reasoning_1',
            type: 'reasoning',
            sessionID: 'ses_1',
            messageID: 'msg_asst_inline_reasoning_1',
            text: 'INLINE_REASONING_UPDATED_OK',
          },
        },
      },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_inline_reasoning_1', finish: 'stop' });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();
    await flushTranscriptCommitMicrotasks();

    const matching = getCommittedTranscriptRows(session, { type: 'thinking' }).filter(
      (row) => String(row.meta?.happierStreamKey ?? '').includes('msg_asst_inline_reasoning_1'),
    );
    expect(matching[matching.length - 1]?.body?.text).toContain('INLINE_REASONING_UPDATED_OK');
  });

  it.each([
    {
      name: 'after the assistant role update',
      expectedOutcome: 'resolved' as const,
      expectedMessage: 'INLINE_REUSED_ID_E2E_OK',
      emitSequence: async (client: ReturnType<typeof createFakeClient>, messageId: string) => {
        client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: {
              info: {
                id: messageId,
                role: 'assistant',
                sessionID: 'ses_1',
                finish: 'stop',
                time: { completed: 1 },
              },
            },
          },
        });
        client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.updated',
            properties: {
              part: {
                id: 'part_inline_reused_1',
                type: 'text',
                sessionID: 'ses_1',
                messageID: messageId,
                text: 'INLINE_REUSED_ID_E2E_OK',
              },
            },
          },
        });
      },
    },
    {
      name: 'before the assistant role update',
      expectedOutcome: 'resolved' as const,
      expectedMessage: 'INLINE_REUSED_ID_E2E_OK',
      emitSequence: async (client: ReturnType<typeof createFakeClient>, messageId: string) => {
        client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.updated',
            properties: {
              part: {
                id: 'part_inline_reused_1',
                type: 'text',
                sessionID: 'ses_1',
                messageID: messageId,
                text: 'INLINE_REUSED_ID_E2E_OK',
              },
            },
          },
        });
        client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: {
              info: {
                id: messageId,
                role: 'assistant',
                sessionID: 'ses_1',
                finish: 'stop',
                time: { completed: 1 },
              },
            },
          },
        });
      },
    },
    {
      name: 'without any assistant role update',
      expectedOutcome: 'timeout' as const,
      expectedMessage: null,
      emitSequence: async (client: ReturnType<typeof createFakeClient>, messageId: string) => {
        client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.updated',
            properties: {
              part: {
                id: 'part_inline_reused_1',
                type: 'text',
                sessionID: 'ses_1',
                messageID: messageId,
                text: 'INLINE_REUSED_ID_E2E_OK',
              },
            },
          },
        });
      },
    },
  ])('handles inline assistant text snapshots when OpenCode reuses the prompt message id $name', async ({ emitSequence, expectedOutcome, expectedMessage }) => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'inline reused id please', localId: 'local-inline-updated-reused-1' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = client.sessionPromptAsync.mock.calls.at(0)?.at(0) as any;

    await emitSequence(client, firstCall.messageId);
    if (expectedOutcome === 'resolved') {
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });
    } else {
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await flushTranscriptCommitMicrotasks();
    }

    const outcome = await Promise.race([
      promptPromise.then(() => 'resolved' as const),
      new Promise<'timeout'>((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), 250);
        timer.unref?.();
      }),
    ]);

    expect(outcome).toBe(expectedOutcome);
    await flushTranscriptCommitMicrotasks();

    const matching = getCommittedTranscriptRows(session, { type: 'message' }).filter(
      (row) => String(row.meta?.happierStreamKey ?? '').includes(firstCall.messageId),
    );
    if (expectedMessage === null) {
      expect(matching).toHaveLength(0);
      return;
    }
    expect(matching[matching.length - 1]?.body?.message).toContain(expectedMessage);
  });

  it('keeps the SSE-owned turn alive when best-effort status polling repeatedly fails', async () => {
    const prevPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    const prevStatusPoll = process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;

    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';
    process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = '1';
    try {
      const client = createFakeClient() as any;
      client.sessionStatusList = vi.fn(async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:1234');
      });

      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-control-plane-fail' });
      // Avoid unhandled rejections in the RED phase (turn may be canceled in finally).
      void promptPromise.catch(() => {});
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      await expect.poll(() => client.sessionStatusList.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_after_status_failures', partID: 'part_after_status_failures', delta: 'done' } },
      });
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_after_status_failures' });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();

      await runtime.reset().catch(() => {});
    } finally {
      if (prevPollInterval === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = prevPollInterval;
      }
      if (prevStatusPoll === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = prevStatusPoll;
      }
    }
  });

  it('surfaces session.error as sanitized primary-session failure', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-error' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    const providerError = {
      name: 'UnknownError',
      data: { message: 'Model not found: openai/does_not_exist.' },
    };
    useCompletedProviderErrorInventory(client, providerError);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.error',
        properties: {
          sessionID: 'ses_1',
          error: providerError,
        },
      },
    });
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
    });

    await expect(promptPromise).rejects.toThrow('Model not found');

    const errorMessages = session.sendAgentMessage.mock.calls.filter(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'message',
    );
    expect(errorMessages).toHaveLength(0);
    expect(session.sendAgentMessage.mock.calls.some(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'turn_failed',
    )).toBe(false);
    expect(session.sendAgentMessage.mock.calls.some(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'turn_aborted',
    )).toBe(false);
    expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode',
      issue: expect.objectContaining({
        source: 'provider_session_error',
        sanitizedPreview: 'Model not found: openai/does_not_exist',
        providerTurnId: expect.any(String),
      }),
      providerTurnId: expect.any(String),
    }));
    expect(JSON.stringify(session.sessionTurnLifecycle.failTurn.mock.calls)).toContain('Model not found: openai/does_not_exist');
  });

  it('maps structured OpenCode usage-limit session errors into runtime issue details', async () => {
    const client = createFakeClient();
    const session = createFakeSession('happy_sess_opencode_usage_error');
    const acceptedIssues: Array<import('@happier-dev/protocol').SessionRuntimeIssueV1> = [];
    const lifecycle = createSessionTurnLifecycle({ sessionId: session.sessionId, enqueueSessionTurn: async (mutation) => {
      if (mutation.action === 'fail' && mutation.issue) acceptedIssues.push(mutation.issue);
    } });
    session.sessionTurnLifecycle = lifecycle;
    const failTurn = vi.spyOn(lifecycle, 'failTurn');
    session.sendAgentMessage.mockImplementation((provider: import('@/api/session/sessionMessageTypes').ACPProvider, body: import('@/api/session/sessionMessageTypes').ACPMessageData) => {
      void lifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
    });
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      env: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai',
          groupId: 'team-pool',
          activeProfileId: 'primary',
          fallbackProfileId: 'backup',
          generation: 3,
        }]),
      },
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-limit' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    const providerError = {
      name: 'GoUsageLimitError',
      message: 'OpenCode account rate limit',
      headers: { 'retry-after': '5' },
      metadata: { workspace: 'team-a', limitName: 'daily_tokens' },
      action: { url: 'https://opencode.ai/billing' },
    };
    useCompletedProviderErrorInventory(client, providerError);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.error',
        properties: {
          sessionID: 'ses_1',
          error: providerError,
        },
      },
    });
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
    });

    await expect(promptPromise).rejects.toThrow('OpenCode account rate limit');
    await expect.poll(
      () => mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mock.calls.length,
      { timeout: 5_000 },
    ).toBe(1);

    expect(failTurn).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode',
      issue: expect.objectContaining({
        source: 'usage_limit',
        providerTurnId: expect.any(String),
        usageLimit: expect.objectContaining({
          retryAfterMs: 5_000,
          resetAtMs: null,
          providerLimitId: 'daily_tokens',
          action: {
            kind: 'open_url',
            url: 'https://opencode.ai/billing',
          },
          connectedService: expect.objectContaining({
            serviceId: 'openai',
            profileId: 'primary',
            groupId: 'team-pool',
          }),
        }),
      }),
      providerTurnId: expect.any(String),
    }));
    expect(mockNotifyDaemonConnectedServiceRuntimeAuthFailure).toHaveBeenCalledWith({
      reportId: expect.stringMatching(/^runtime-auth-report:/),
      sessionId: 'happy_sess_opencode_usage_error',
      switchesThisTurn: 0,
      classification: expect.objectContaining({
        runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(acceptedIssues[0]!),
        kind: 'usage_limit',
        serviceId: 'openai',
        profileId: 'primary',
        groupId: 'team-pool',
        resetsAtMs: null,
        retryAfterMs: 5_000,
        providerLimitId: 'daily_tokens',
        quotaScope: 'workspace',
        action: {
          kind: 'open_url',
          url: 'https://opencode.ai/billing',
        },
        rateLimits: expect.objectContaining({
          providerLimitId: 'daily_tokens',
          retryAfterMs: 5_000,
        }),
      }),
    }, {
      timeoutMs: CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS,
    });
  });

  it('fails active turns when OpenCode reports a usage-limit retry over session.status SSE', async () => {
    mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mockClear();
    const client = createFakeClient();
    const session = createFakeSession('happy_sess_opencode_status_retry');
    const retryNextAtMs = Date.now() + 60_000;
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      env: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai',
          groupId: 'team-pool',
          activeProfileId: 'primary',
          fallbackProfileId: 'backup',
          generation: 3,
        }]),
      },
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-status-retry-sse' });
    const outcomePromise = Promise.race([
      promptPromise.then(
        () => ({ type: 'resolved' as const }),
        (error: unknown) => ({ type: 'rejected' as const, message: error instanceof Error ? error.message : String(error) }),
      ),
      new Promise<{ type: 'timeout' }>((resolve) => setTimeout(() => resolve({ type: 'timeout' }), 250)),
    ]);
    try {
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.status',
          properties: {
            sessionID: 'ses_1',
            status: {
              type: 'retry',
              attempt: 10,
              message: 'The usage limit has been reached',
              next: retryNextAtMs,
            },
          },
        },
      });

      const outcome = await outcomePromise;
      expect(outcome).toEqual({ type: 'rejected', message: 'The usage limit has been reached' });
      await expect.poll(
        () => mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mock.calls.length,
        { timeout: 5_000 },
      ).toBe(1);

      expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'opencode',
        issue: expect.objectContaining({
          source: 'usage_limit',
          providerTurnId: expect.any(String),
          usageLimit: expect.objectContaining({
            resetAtMs: null,
            retryAfterMs: expect.any(Number),
            connectedService: expect.objectContaining({
              serviceId: 'openai',
              profileId: 'primary',
              groupId: 'team-pool',
            }),
          }),
        }),
        providerTurnId: expect.any(String),
      }));
      expect(mockNotifyDaemonConnectedServiceRuntimeAuthFailure).toHaveBeenCalledWith({
        reportId: expect.stringMatching(/^runtime-auth-report:/),
        sessionId: 'happy_sess_opencode_status_retry',
        switchesThisTurn: 0,
        classification: expect.objectContaining({
          kind: 'usage_limit',
          serviceId: 'openai',
          profileId: 'primary',
          groupId: 'team-pool',
          resetsAtMs: null,
          retryAfterMs: expect.any(Number),
        }),
      }, {
        timeoutMs: CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS,
      });
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      await promptPromise.catch(() => undefined);
    }
  });

  it('does not re-emit daemon typed runtime-auth recovery projection for OpenCode session.status usage-limit reports', async () => {
    mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mockReset();
    mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mockResolvedValueOnce(createScheduledRuntimeAuthRecoveryReport());
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      env: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai',
          groupId: 'team-pool',
          activeProfileId: 'primary',
          fallbackProfileId: 'backup',
          generation: 3,
        }]),
      },
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-status-projection-sse' });
    const promptOutcomePromise = promptPromise.catch(() => undefined);
    try {
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.status',
          properties: {
            sessionID: 'ses_1',
            status: {
              type: 'retry',
              attempt: 10,
              message: 'The usage limit has been reached',
              next: Date.now() + 60_000,
            },
          },
        },
      });

      await expect.poll(() => mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mock.calls.length).toBe(1);
      expect(session.sendSessionEvent).not.toHaveBeenCalledWith(expect.objectContaining({
        type: 'connected-service-runtime-auth-recovery',
      }));
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      await promptOutcomePromise;
    }
  });

  it('emits a generic recovery message when OpenCode receives a typed diagnostic without a transcript event', async () => {
    mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mockReset();
    mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mockResolvedValueOnce(
      createScheduledRuntimeAuthRecoveryReport({ includeTranscriptEvent: false }),
    );
    const client = createFakeClient();
    const session = createFakeSession('happy_sess_opencode_projection_fallback');
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      env: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai',
          groupId: 'team-pool',
          activeProfileId: 'primary',
          fallbackProfileId: 'backup',
          generation: 3,
        }]),
      },
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-status-projection-fallback' });
    const promptOutcomePromise = promptPromise.catch(() => undefined);
    try {
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.status',
          properties: {
            sessionID: 'ses_1',
            status: {
              type: 'retry',
              attempt: 10,
              message: 'The usage limit has been reached',
              next: Date.now() + 60_000,
            },
          },
        },
      });

      await expect.poll(
        () => mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mock.calls.length,
        { timeout: 5_000 },
      ).toBe(1);
      await expect.poll(() => session.sendSessionEvent.mock.calls.length).toBe(1);
      expect(session.sendSessionEvent).toHaveBeenCalledWith({
        type: 'message',
        message: expect.stringContaining('retry scheduled'),
      });
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      await promptOutcomePromise;
    }
  });

  it('fails active turns when OpenCode control-plane status polling reports a usage-limit retry', async () => {
    const prevPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    const prevStatusPoll = process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';
    process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = '1';
    mockNotifyDaemonConnectedServiceRuntimeAuthFailure.mockClear();
    try {
      const client = createFakeClient();
      const session = createFakeSession();
      const retryNextAtMs = Date.now() + 60_000;
      client.sessionStatusList = vi.fn(async () => ({
        ses_1: {
          type: 'retry',
          attempt: 10,
          message: 'The usage limit has been reached',
          next: retryNextAtMs,
        },
      }));
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        env: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'profile',
            serviceId: 'openai',
            profileId: 'primary',
          }]),
        },
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-status-retry-poll' });
      const outcomePromise = Promise.race([
        promptPromise.then(
          () => ({ type: 'resolved' as const }),
          (error: unknown) => ({ type: 'rejected' as const, message: error instanceof Error ? error.message : String(error) }),
        ),
        new Promise<{ type: 'timeout' }>((resolve) => setTimeout(() => resolve({ type: 'timeout' }), 500)),
      ]);
      try {
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        const outcome = await outcomePromise;
        expect(outcome).toEqual({ type: 'rejected', message: 'The usage limit has been reached' });

        expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
          provider: 'opencode',
          issue: expect.objectContaining({
            source: 'usage_limit',
            providerTurnId: expect.any(String),
            usageLimit: expect.objectContaining({
              resetAtMs: null,
              retryAfterMs: expect.any(Number),
              connectedService: expect.objectContaining({
                serviceId: 'openai',
                profileId: 'primary',
              }),
            }),
          }),
          providerTurnId: expect.any(String),
        }));
        expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
      } finally {
        await runtime.cancel().catch(() => {});
        await runtime.reset().catch(() => {});
        await promptPromise.catch(() => undefined);
      }
    } finally {
      if (prevPollInterval === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = prevPollInterval;
      }
      if (prevStatusPoll === undefined) {
        delete process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED;
      } else {
        process.env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED = prevStatusPoll;
      }
    }
  });

  it('keeps generic OpenCode retry statuses pending without failing the turn immediately', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-generic-retry' });
    const settlement = observePromiseSettlement(promptPromise);
    try {
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.status',
          properties: {
            sessionID: 'ses_1',
            status: {
              type: 'retry',
              attempt: 1,
              message: 'Temporary provider transport failure',
              next: Date.now() + 60_000,
            },
          },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.status',
          properties: {
            sessionID: 'ses_1',
            status: {
              type: 'retry',
              attempt: 2,
              message: 'Temporary provider transport failure',
              next: Date.now() + 120_000,
            },
          },
        },
      });

      await flushTranscriptCommitMicrotasks();

      expect(settlement.status).toBe('pending');
      expect(client.sessionAbort).not.toHaveBeenCalled();
      expect(session.sendAgentMessage.mock.calls.filter(
        (call: any[]) => call?.[0] === 'opencode' && call?.[1]?.type === 'message',
      )).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      await promptPromise.catch(() => undefined);
    }
  });

  it('fails a silent active OpenCode turn through the deadlock guard', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    try {
      const client = createFakeClient();
      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-deadlock-guard' });
      const settlement = observePromiseSettlement(promptPromise);
      await flushTranscriptCommitMicrotasks();
      expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
      });
      await advanceTimersAndFlush(10_500);

      expect(settlement.status).toBe('rejected');
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
      expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'opencode',
        issue: expect.objectContaining({
          source: 'stream_error',
          providerTurnId: expect.any(String),
        }),
        providerTurnId: expect.any(String),
      }));

      await promptPromise.catch(() => undefined);
      await runtime.reset().catch(() => {});
    } finally {
      restoreEnv();
      vi.useRealTimers();
    }
  });

  it('fails the caller promise when prompt_async hangs before OpenCode emits events', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    try {
      const client = createFakeClient();
      client.sessionPromptAsync = vi.fn(() => new Promise<void>(() => {}));
      const session = createFakeSession();
      runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-hung-prompt-async' });
      const settlement = observePromiseSettlement(promptPromise);
      void promptPromise.catch(() => undefined);
      await flushTranscriptCommitMicrotasks();
      expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);

      await advanceTimersAndFlush(10_500);

      expect(settlement.status).toBe('rejected');
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
      expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'opencode',
        issue: expect.objectContaining({
          source: 'stream_error',
          providerTurnId: expect.any(String),
        }),
        providerTurnId: expect.any(String),
      }));
    } finally {
      restoreEnv();
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('surfaces prompt_async failures as sanitized primary-session failure', async () => {
    const client = createFakeClient() as any;
    client.sessionPromptAsync = vi.fn(async () => {
      throw new Error('Model not found: openai/does_not_exist.');
    });

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    await expect((runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-prompt-error' })).rejects.toThrow('Model not found');

    const errorMessages = session.sendAgentMessage.mock.calls.filter(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'message',
    );
    expect(errorMessages).toHaveLength(0);
    expect(session.sendAgentMessage.mock.calls.some(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'turn_failed',
    )).toBe(false);
    expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode',
      issue: expect.objectContaining({
        source: 'stream_error',
        sanitizedPreview: 'Model not found: openai/does_not_exist',
        providerTurnId: expect.any(String),
      }),
      providerTurnId: expect.any(String),
    }));
    expect(JSON.stringify(session.sessionTurnLifecycle.failTurn.mock.calls)).not.toContain('Model not found: openai/does_not_exist.');
  });

  it('does not surface abort-like prompt_async errors as agent messages', async () => {
    const client = createFakeClient() as any;
    client.sessionPromptAsync = vi.fn(async () => {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      throw error;
    });

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    await expect((runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-abort-prompt-async' })).rejects.toBeTruthy();

    const errorMessages = session.sendAgentMessage.mock.calls.filter(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'message',
    );
    expect(errorMessages).toHaveLength(0);
    expect(session.sendAgentMessage.mock.calls.some(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'turn_aborted',
    )).toBe(true);
  });

  it('does not surface abort-like session.error details as agent messages', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-session-abort' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    const providerError = {
      name: 'AbortError',
      message: 'The operation was aborted.',
    };
    useCompletedProviderErrorInventory(client, providerError);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.error',
        properties: {
          sessionID: 'ses_1',
          error: providerError,
        },
      },
    });
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
    });

    await expect(promptPromise).rejects.toBeTruthy();

    const errorMessages = session.sendAgentMessage.mock.calls.filter(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'message',
    );
    expect(errorMessages).toHaveLength(0);
    expect(session.sendAgentMessage.mock.calls.some(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'turn_aborted',
    )).toBe(true);
  });

  it('emits tool-result errors with { status: \"failed\" } and omits empty metadata (matches ACP dialect baselines)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-tool-error' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'tool_part_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_asst_1',
            callID: 'call_1',
            tool: 'Read',
            state: {
              status: 'error',
              error: 'Error: File not found: /tmp/missing.txt',
              metadata: {},
            },
          },
        },
      },
    });

    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();

    const toolResultCalls = session.sendAgentMessage.mock.calls.filter(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'tool-result',
    );

    expect(toolResultCalls).toHaveLength(1);
    expect(toolResultCalls[0]?.[1]).toMatchObject({
      callId: 'call_1',
      isError: true,
      output: {
        status: 'failed',
        error: 'Error: File not found: /tmp/missing.txt',
      },
    });
    expect(toolResultCalls[0]?.[1]?.output?.metadata).toBeUndefined();
  });

  it.each(['failed', 'cancelled', 'aborted'] as const)(
    'emits tool-result errors for terminal %s tool parts',
    async (status) => {
      const client = createFakeClient();
      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: `local-tool-${status}` });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: `tool_part_${status}`,
              type: 'tool',
              sessionID: 'ses_1',
              messageID: `msg_asst_${status}`,
              callID: `call_${status}`,
              tool: 'bash',
              state: {
                status,
                input: { command: 'echo terminal' },
                error: `${status} by provider`,
                metadata: {},
              },
            },
          },
        },
      });

      await emitTerminalAssistantAndIdle(client, { messageId: `msg_asst_${status}` });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual([
        expect.objectContaining({
          callId: `call_${status}`,
          isError: true,
          output: expect.objectContaining({
            status: 'failed',
            error: `${status} by provider`,
          }),
        }),
      ]);

      await runtime.reset().catch(() => {});
    },
  );

  it('does not emit duplicate task_complete when both session.status idle and session.idle arrive for a turn', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-3' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'hi' } },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', finish: 'stop' });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();

    const taskCompleteCalls = session.sendAgentMessage.mock.calls.filter(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'task_complete',
    );
    expect(taskCompleteCalls.length).toBe(1);
  });

  it('emits a canonical Diff tool from native session diff data when a turn completes', async () => {
    const client = createFakeClient();
    client.sessionDiff.mockResolvedValue([
      {
        path: 'src/native.ts',
        diff: 'diff --git a/src/native.ts b/src/native.ts\n--- a/src/native.ts\n+++ b/src/native.ts\n@@ -1 +1 @@\n-old\n+new\n',
      },
    ]);
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-diff-1' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'hi' } },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();

    expect(client.sessionDiff).toHaveBeenCalledTimes(1);
    expect(client.sessionDiff).toHaveBeenCalledWith({
      sessionId: 'ses_1',
      messageId: expect.any(String),
    });

    expect(session.sendAgentMessage.mock.calls).toEqual(
      expect.arrayContaining([
        [
          'opencode',
          expect.objectContaining({
            type: 'tool-call',
            name: 'Diff',
            input: expect.objectContaining({
              files: [
                expect.objectContaining({
                  file_path: 'src/native.ts',
                  unified_diff: expect.stringContaining('src/native.ts'),
                }),
              ],
              _happier: expect.objectContaining({
                provider: 'opencode',
                rawToolName: 'OpenCodeDiff',
                workspaceMutationSignal: 'turn-change-set',
                sessionChangeScope: 'turn',
              }),
            }),
          }),
        ],
      ]),
    );
  });

  it('does not hang turn completion when native session diff never resolves', async () => {
    const prior = process.env.HAPPIER_OPENCODE_SERVER_SESSION_DIFF_TIMEOUT_MS;
    process.env.HAPPIER_OPENCODE_SERVER_SESSION_DIFF_TIMEOUT_MS = '25';
    try {
      const client = createFakeClient() as any;
      client.sessionDiff = vi.fn(async () => await new Promise<unknown[]>(() => {}));

      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-diff-timeout-1' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.updated', properties: { part: { id: 'part_timeout_1', type: 'text', sessionID: 'ses_1' } } },
      });
      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_timeout_1', partID: 'part_timeout_1', delta: 'hi' } },
      });
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_timeout_1' });

      const outcome = await Promise.race([
        promptPromise.then(() => 'resolved' as const),
        new Promise<'timeout'>((resolve) => {
          const timer = setTimeout(() => resolve('timeout'), 250);
          timer.unref?.();
        }),
      ]);

      expect(outcome).toBe('resolved');
      expect(client.sessionDiff).toHaveBeenCalledTimes(1);
      expect(session.sendAgentMessage.mock.calls.some(
        (call: any[]) => call?.[0] === 'opencode' && call?.[1]?.type === 'task_complete',
      )).toBe(true);
      expect(session.sendAgentMessage.mock.calls.some(
        (call: any[]) => call?.[0] === 'opencode' && call?.[1]?.type === 'tool-call' && call?.[1]?.name === 'Diff',
      )).toBe(false);
    } finally {
      if (typeof prior === 'string') {
        process.env.HAPPIER_OPENCODE_SERVER_SESSION_DIFF_TIMEOUT_MS = prior;
      } else {
        delete process.env.HAPPIER_OPENCODE_SERVER_SESSION_DIFF_TIMEOUT_MS;
      }
    }
  });

  it('emits a canonical Diff tool for the first prompt after resume using the vendor-assigned user message id', async () => {
    const client = createFakeClient() as any;
    const session = createFakeSession();
    session.__getMetadata().opencodeSessionId = 'ses_remote';

    let promptSent = false;
    client.sessionPromptAsync = vi.fn(async () => {
      promptSent = true;
    });
    client.sessionMessagesList = vi.fn(async () => {
      if (!promptSent) {
        return [
          {
            info: { id: 'msg_existing_1', role: 'assistant', time: { created: 1 } },
            parts: [{ type: 'text', text: 'existing' }],
          },
        ];
      }
      return [
        {
          info: { id: 'msg_existing_1', role: 'assistant', time: { created: 1 } },
          parts: [{ type: 'text', text: 'existing' }],
        },
        {
          info: { id: 'msg_vendor_user_1', role: 'user', time: { created: 2 } },
          parts: [{ type: 'text', text: 'first after resume' }],
        },
      ];
    });
    client.sessionDiff.mockResolvedValue([
      {
        path: 'src/resumed.ts',
        diff: 'diff --git a/src/resumed.ts b/src/resumed.ts\n--- a/src/resumed.ts\n+++ b/src/resumed.ts\n@@ -1 +1 @@\n-old\n+new\n',
      },
    ]);

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'first after resume', localId: 'resume-local-diff-1' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const firstCall = client.sessionPromptAsync.mock.calls[0]?.[0] as any;
    expect(firstCall.messageId).toBeUndefined();

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_resume_1', type: 'text', sessionID: 'ses_remote' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_remote', messageID: 'msg_asst_resume_1', partID: 'part_resume_1', delta: 'hi' } },
    });
    await emitTerminalAssistantAndIdle(client, { sessionId: 'ses_remote', messageId: 'msg_asst_resume_1' });

    await expect(promptPromise).resolves.toBeUndefined();

    expect(client.sessionDiff).toHaveBeenCalledTimes(1);
    expect(client.sessionDiff).toHaveBeenCalledWith({
      sessionId: 'ses_remote',
      messageId: 'msg_vendor_user_1',
    });

    expect(session.sendAgentMessage.mock.calls).toEqual(
      expect.arrayContaining([
        [
          'opencode',
          expect.objectContaining({
            type: 'tool-call',
            name: 'Diff',
            input: expect.objectContaining({
              files: [
                expect.objectContaining({
                  file_path: 'src/resumed.ts',
                  unified_diff: expect.stringContaining('src/resumed.ts'),
                }),
              ],
            }),
          }),
        ],
      ]),
    );
  });

	  it('emits a single tool-call when tool updates gain additional input fields (e.g. command)', async () => {
	    const client = createFakeClient();
	    const session = createFakeSession();
	    const runtime = createOpenCodeServerRuntime({
	      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-tool-update' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    const emitToolUpdate = (input: unknown, status = 'running') => {
      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_tool_1',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_1',
              callID: 'call_1',
              tool: 'bash',
              state: { status, input, ...(status === 'completed' ? { output: 'ok', metadata: {} } : {}) },
            },
          },
        },
      });
    };

	    emitToolUpdate({});
	    emitToolUpdate({ command: 'echo hi' });
	    emitToolUpdate({ command: 'echo hi' }, 'completed');

	    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_final_tool_update' });
	    await expect(promptPromise).resolves.toBeUndefined();

	    const calls = session.sendAgentMessage.mock.calls
	      .filter((c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'tool-call' && c?.[1]?.callId === 'call_1');
	    expect(calls.length).toBe(1);
	    expect((calls[0]?.[1] as any)?.input?.command).toBe('echo hi');
	  });

  it('emits tool-call for tool parts on message.part.created (reduces perceived batching)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-tool-created' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.created',
        properties: {
          part: {
            id: 'part_tool_created_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_1',
            callID: 'call_created_1',
            tool: 'bash',
            state: { status: 'running', input: { command: 'echo hi' } },
          },
        },
      },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_child_tool_1',
            type: 'tool',
            sessionID: 'ses_child_1',
            messageID: 'msg_child_tool_1',
            callID: 'call_child_tool_1',
            tool: 'bash',
            state: { status: 'completed', input: { command: 'echo child' }, output: 'child', metadata: {} },
          },
        },
      },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_task_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_task_1',
            callID: 'call_task_1',
            tool: 'task',
            state: {
              status: 'completed',
              input: { description: 'Run child' },
              output: '<task_metadata>\nsession_id: ses_child_1\n</task_metadata>\n\n<task_result>\nCHILD_OK\n</task_result>',
              metadata: { sessionId: 'ses_child_1' },
            },
          },
        },
      },
    });

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_1', delta: 'hi' } },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_created_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_1',
            callID: 'call_created_1',
            tool: 'bash',
            state: { status: 'completed', input: { command: 'echo hi' }, output: 'ok', metadata: {} },
          },
        },
      },
    });
    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

    await expect(promptPromise).resolves.toBeUndefined();

    const toolCalls = session.sendAgentMessage.mock.calls.filter(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'tool-call' && c?.[1]?.callId === 'call_created_1',
    );
    expect(toolCalls.length).toBe(1);
    expect(toolCalls[0]?.[1]?.name).toBe('bash');
  });

  it('aliases OpenCode grep tool to search (normalizes downstream to CodeSearch)', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-grep-alias' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_grep_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_grep_1',
            callID: 'call_grep_1',
            tool: 'grep',
            state: { status: 'completed', input: { pattern: 'TOKEN', path: '/tmp' }, output: 'TOKEN', metadata: {} },
          },
        },
      },
    });

    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_final_grep_alias' });
    await expect(promptPromise).resolves.toBeUndefined();

    const toolCalls = session.sendAgentMessage.mock.calls.filter(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'tool-call' && c?.[1]?.callId === 'call_grep_1',
    );
    expect(toolCalls.length).toBe(1);
    expect(toolCalls[0]?.[1]?.name).toBe('search');
  });

  it('imports remote transcript history into a fresh session on resume (meta.importedFrom="acp-history")', async () => {
    const client = createFakeClient() as any;
    client.sessionMessagesList = vi.fn(async () => ([
      {
        info: { role: 'user', id: 'msg_u1', time: { created: 1 }, sessionID: 'ses_remote' },
        parts: [{ type: 'text', text: 'phase1 user' }],
      },
      {
        info: { role: 'assistant', id: 'msg_a1', time: { created: 2 }, sessionID: 'ses_remote' },
        parts: [{ type: 'text', text: 'IMPORT_PHASE1_TEXT_OK' }],
      },
    ]));

    const session = createFakeSession();
    session.__setLastObservedMessageSeq(0);

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });

    await expect.poll(() => session.sendAgentMessageCommitted.mock.calls.length).toBeGreaterThan(0);
    const importedAssistant = session.sendAgentMessageCommitted.mock.calls.find(
      (c: any[]) =>
        c?.[0] === 'opencode' &&
        c?.[1]?.type === 'message' &&
        typeof c?.[1]?.message === 'string' &&
        c[1].message.includes('IMPORT_PHASE1_TEXT_OK') &&
        c?.[2]?.meta?.importedFrom === 'acp-history',
    );
    expect(importedAssistant).toBeTruthy();
  });

  it('does not import already committed remote history when resuming into an existing Happier session', async () => {
    const client = createFakeClient() as any;
    client.sessionMessagesList = vi.fn(async () => ([
      {
        info: { role: 'assistant', id: 'msg_a1', time: { created: 2, completed: 3 }, finish: 'stop', sessionID: 'ses_remote' },
        parts: [{ type: 'text', text: 'SHOULD_NOT_IMPORT' }],
      },
    ]));

    const session = createFakeSession();
    session.__getMetadata().opencodeSessionId = 'ses_remote';
    session.fetchCommittedTranscriptIdentitySnapshot.mockResolvedValue({ complete: true, rows: [{
      localId: 'prior-assistant', role: 'agent', provider: 'opencode',
      meta: { opencodeMessageId: 'msg_a1', opencodeRemoteSessionId: 'ses_remote' },
    }] });

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(client.sessionMessagesList).toHaveBeenCalledTimes(1);
    expect(client.sessionMessagesList).toHaveBeenCalledWith({ sessionId: 'ses_remote' });
    expect(session.sendAgentMessageCommitted).not.toHaveBeenCalled();
    expect(session.sendUserTextMessageCommitted).not.toHaveBeenCalled();
  });

  it('reconciles a normal resume before importing native history when metadata has no saved OpenCode identity', async () => {
    const client = createFakeClient();
    client.sessionMessagesList.mockResolvedValue([
      { info: { role: 'user', id: 'msg_prior_user', time: { created: 1 }, sessionID: 'ses_remote' },
        parts: [{ type: 'text', text: 'provider instructions plus the original prompt' }] },
      { info: { role: 'assistant', id: 'msg_prior_answer', time: { created: 2, completed: 3 }, finish: 'stop', sessionID: 'ses_remote' },
        parts: [{ type: 'text', text: 'prior answer' }] },
    ]);
    const session = createFakeSession();
    session.fetchCommittedTranscriptIdentitySnapshot.mockResolvedValue({ complete: true, rows: [
      { localId: 'original-ui-prompt', role: 'user', meta: { source: 'ui' } },
      { localId: 'original-answer', role: 'agent', provider: 'opencode',
        meta: { opencodeMessageId: 'msg_prior_answer', opencodeRemoteSessionId: 'ses_remote' } },
    ] });
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp', session, messageBuffer: new MessageBuffer(), mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler, onThinkingChange: vi.fn(),
    }, { createClient: async () => client });
    try {
      // The prompt loop explicitly disables replay import on an ordinary resume.
      // A returning Agent can lack the old correlation metadata; its transcript
      // still owns these messages, including the prompt before provider wrapping.
      await runtime.startOrLoad({ resumeId: 'ses_remote', importHistory: false });
      await vi.waitFor(() => expect(client.sessionMessagesList).toHaveBeenCalled());
      expect(session.sendUserTextMessageCommitted).not.toHaveBeenCalled();
      expect(session.sendAgentMessageCommitted).not.toHaveBeenCalled();
      expect(session.fetchCommittedTranscriptIdentitySnapshot).toHaveBeenCalled();

      client.sessionMessagesList.mockResolvedValue([
        { info: { role: 'user', id: 'msg_new_native', time: { created: 4 }, sessionID: 'ses_remote' },
          parts: [{ type: 'text', text: 'new prompt from the native terminal' }] },
      ]);
      await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_remote' } } });
      await vi.waitFor(() => expect(session.sendUserTextMessageCommitted).toHaveBeenCalledWith(
        'new prompt from the native terminal', expect.objectContaining({ meta: expect.objectContaining({ importedFrom: 'acp-history' }) }),
      ));
    } finally {
      await runtime.reset();
    }
  });

  it('drains accepted pending queue rows through the input consumer after resuming a server session', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const drainPending = vi.fn(async () => ({ materialized: 2, stoppedReason: 'no_pending' as const }));
    const popPendingMessage = vi.fn(async () => false);
    const pendingQueue = {
      drainAfterStartOrLoad: true,
      drainPending,
      popPendingMessage,
    };

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as any,
      onThinkingChange: vi.fn(),
      pendingQueue,
    }, {
      createClient: async () => client,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });

    expect(runtime.getSessionId()).toBe('ses_remote');
    expect(drainPending).toHaveBeenCalledWith({
      logPrefix: '[OpenCodeServer]',
      reason: 'opencode_server_start_or_load',
    });
    expect(popPendingMessage).not.toHaveBeenCalled();
  });

  it('treats the canonical OpenCode runtime descriptor as the existing session identity during resume', async () => {
    const client = createFakeClient() as any;
    client.sessionMessagesList = vi.fn(async () => ([
      {
        info: { role: 'assistant', id: 'msg_a1', time: { created: 2 }, sessionID: 'ses_remote' },
        parts: [{ type: 'text', text: 'SHOULD_NOT_IMPORT' }],
      },
    ]));

    const session = createFakeSession();
    session.__getMetadata().opencodeSessionId = 'legacy_remote';
    session.__getMetadata().agentRuntimeDescriptorV1 = {
      v: 1,
      providerId: 'opencode',
      provider: {
        backendMode: 'server',
        vendorSessionId: 'ses_remote',
      },
    };

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({ resumeId: 'ses_remote' });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(client.sessionMessagesList).toHaveBeenCalledTimes(1);
    expect(client.sessionMessagesList).toHaveBeenCalledWith({ sessionId: 'ses_remote' });
    expect(session.sendAgentMessageCommitted).not.toHaveBeenCalled();
    expect(session.sendUserTextMessageCommitted).not.toHaveBeenCalled();
  });

  it.each(['success', 'failed'] as const)('publishes root-session V2 tools while running and after %s', async (outcome) => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const identity = { sessionID: 'ses_1', assistantMessageID: 'native-tool-message', id: 'native-root-tool' };
    const input = outcome === 'success' ? { path: '/tmp/example.txt' } : {};
    const emitNative = (type: string, data: Record<string, unknown>) => {
      const normalized = normalizeOpenCodeV2Event(type, { ...identity, ...data });
      return client.__emit({ directory: '/tmp', payload: normalized });
    };
    const calls = () => sentAgentMessagesOfType(session, 'tool-call');
    const results = () => sentAgentMessagesOfType(session, 'tool-result');

    try {
      await emitNative('session.tool.input.started', { name: 'read' });
      expect(calls()).toHaveLength(0);
      const call = { input, executed: outcome === 'success' };
      await Promise.all([emitNative('session.tool.called', call), emitNative('session.tool.called', call)]);
      await expect.poll(calls).toMatchObject([{ callId: identity.id, name: 'read', input }]);
      expect(results()).toHaveLength(0);

      const terminal = outcome === 'success'
        ? { content: [{ type: 'text', text: 'native file contents' }], executed: true }
        : { error: { type: 'tool.execution', message: 'native tool failure' }, executed: false };
      await emitNative(`session.tool.${outcome}`, terminal);
      await emitNative(`session.tool.${outcome}`, terminal);
      await emitTerminalAssistantAndIdle(client, { messageId: 'native-tool-turn-end' });
      await promptPromise;

      expect(calls()).toHaveLength(1);
      expect(results()).toMatchObject([outcome === 'success'
        ? { callId: identity.id, output: { output: 'native file contents' } }
        : { callId: identity.id, isError: true, output: { status: 'failed', error: 'native tool failure' } }]);
    } finally {
      await runtime.reset();
    }
  });

  it.each([false, true])('routes released V2 subagent tool progress until child termination (terminal before acknowledgement: %s)', async (terminalBeforeAcknowledgement) => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const emitNative = async (type: string, data: Record<string, unknown>) => {
      const normalized = normalizeOpenCodeV2Event(type, data);
      await client.__emit({ directory: '/tmp', payload: { type: normalized.type, properties: normalized.properties } });
    };
    const parentTool = { sessionID: 'ses_1', assistantMessageID: 'parent-native-message', id: 'native-subagent-call' };
    await emitNative('session.tool.input.started', { ...parentTool, name: 'subagent' });
    await emitNative('session.tool.called', { ...parentTool, input: { agent: 'explore', description: 'Native child', prompt: 'Work', background: true }, executed: true });
    await emitNative('session.tool.progress', { ...parentTool, metadata: { sessionID: 'ses_child', status: 'running' } });
    const childTool = { sessionID: 'ses_child', assistantMessageID: 'child-tool-message', id: 'child-native-tool' };
    await emitNative('session.tool.input.started', { ...childTool, name: 'bash' });
    await emitNative('session.tool.called', { ...childTool, input: { command: 'echo child' }, executed: true });
    await emitNative('session.tool.success', { ...childTool, content: [{ type: 'text', text: 'child tool output' }], executed: true });
    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result').some((value) =>
      (value as { callId?: string; sidechainId?: string }).callId === 'child-native-tool'
      && (value as { sidechainId?: string }).sidechainId === 'native-subagent-call')).toBe(true);
    if (terminalBeforeAcknowledgement) {
      await emitNative('session.text.delta', { sessionID: 'ses_child', assistantMessageID: 'child-native-message', ordinal: 0, delta: 'NATIVE_CHILD' });
      await emitNative('session.execution.succeeded', { sessionID: 'ses_child' });
      await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result').some((value) => (value as { callId?: string }).callId === 'native-subagent-call')).toBe(true);
    }
    await emitNative('session.tool.success', { ...parentTool, content: [{ type: 'text', text: 'launch acknowledged' }], metadata: { sessionID: 'ses_child', status: 'running' }, executed: true });
    expect(sentAgentMessagesOfType(session, 'tool-call')).toEqual(expect.arrayContaining([expect.objectContaining({ callId: 'native-subagent-call', name: 'subagent' })]));
    if (!terminalBeforeAcknowledgement) expect(sentAgentMessagesOfType(session, 'tool-result')).not.toEqual(expect.arrayContaining([expect.objectContaining({ callId: 'native-subagent-call' })]));
    await emitTerminalAssistantAndIdle(client, { messageId: 'parent-complete' });
    await promptPromise;
    if (!terminalBeforeAcknowledgement) {
      await emitNative('session.text.delta', { sessionID: 'ses_child', assistantMessageID: 'child-native-message', ordinal: 0, delta: 'NATIVE_CHILD' });
      await emitNative('session.execution.succeeded', { sessionID: 'ses_child' });
    }
    await expect.poll(() => getCommittedTranscriptRows(session, { sidechainId: 'native-subagent-call' }).some((row) => row.body.message === 'NATIVE_CHILD')).toBe(true);
    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result').some((value) => (value as { callId?: string }).callId === 'native-subagent-call')).toBe(true);
    expect(sentAgentMessagesOfType(session, 'tool-result').filter((value) => (value as { callId?: string }).callId === 'native-subagent-call')).toHaveLength(1);
    await runtime.reset();
  });

  it.each(['succeeded', 'failed', 'interrupted'] as const)('settles native background child from released V2 execution %s evidence without settling its parent', async (outcome) => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'task-background-part', type: 'tool', sessionID: 'ses_1', messageID: 'task-parent-message',
      callID: 'background-task', tool: 'subagent', state: { status: 'completed', input: { description: 'Background task' },
        output: 'launch acknowledged', metadata: { sessionID: 'ses_child', status: 'running' } },
    } } } });
    const parentSettlement = observePromiseSettlement(promptPromise);
    const normalized = normalizeOpenCodeV2Event(`session.execution.${outcome}`, {
      sessionID: 'ses_child', reason: 'user', error: { name: 'ProviderError', message: 'Child failed' },
    });
    await client.__emit({ directory: '/tmp', payload: { type: normalized.type, properties: normalized.properties } });
    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result').some((value) =>
      (value as { callId?: string }).callId === 'background-task')).toBe(true);
    expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'background-task', ...(outcome === 'succeeded' ? {} : { isError: true }) }),
    ]));
    expect(parentSettlement.status).toBe('pending');
    await runtime.reset();
    await promptPromise.catch(() => undefined);
  });

  it('retires only a terminal child’s pending attention through the real permission owner', async () => {
    let agentState: AgentState = { requests: {}, completedRequests: {} };
    const session = { ...createFakeSession(), getAgentStateSnapshot: () => agentState };
    const permissionSession = createMutableApiSessionClientFixture({ overrides: {
      sessionId: session.sessionId,
      getAgentStateSnapshot: () => agentState,
      updateAgentState: async (updater) => { agentState = updater(agentState); },
      updateAgentStateRequestSettlement: async (updater) => { agentState = updater(agentState); },
    } });
    const onAbortRequested = vi.fn();
    const permissionHandler = new ProviderEnforcedPermissionHandler(permissionSession, { logPrefix: '[Test]', onAbortRequested });
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ permissionHandler, session });
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'attention-launch', type: 'tool', sessionID: 'ses_1', messageID: 'attention-parent', callID: 'attention-task', tool: 'task',
      state: { status: 'completed', input: { background: true }, metadata: { sessionId: 'attention-child', background: true } },
    } } } });
    await emitTerminalAssistantAndIdle(client, { messageId: 'attention-parent-complete' });
    await promptPromise;
    const neighbor = permissionHandler.handleToolCall('neighbor-permission', 'bash', { command: 'echo neighbor' });
    await client.__emit({ directory: '/tmp', payload: { type: 'question.asked', properties: {
      id: 'pending-child-question', sessionID: 'attention-child', questions: [{ question: 'Continue?', header: 'Question', options: [] }],
    } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'permission.asked', properties: {
      id: 'pending-child-permission', sessionID: 'attention-child', permission: 'bash', patterns: ['echo child'],
    } } });
    await expect.poll(() => Object.keys(agentState.requests ?? {}).length).toBe(3);
    const terminal = normalizeOpenCodeV2Event('session.execution.succeeded', { sessionID: 'attention-child' });
    const terminalWork = client.__emit({ directory: '/tmp', payload: { type: terminal.type, properties: terminal.properties } });
    const resumedWork = client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'resumed-attention-launch', type: 'tool', sessionID: 'ses_1', messageID: 'resumed-attention-parent',
      callID: 'resumed-attention-task', tool: 'task',
      state: { status: 'completed', input: { background: true }, metadata: { sessionId: 'attention-child', background: true } },
    } } } });
    await Promise.all([terminalWork, resumedWork]);
    try {
      await expect.poll(() => Object.keys(agentState.requests ?? {})).toEqual(['neighbor-permission']);
      expect(agentState.completedRequests?.['pending-child-question']?.status).toBe('canceled');
      expect(onAbortRequested).not.toHaveBeenCalled();
      expect(client.questionReply).not.toHaveBeenCalled();
      expect(client.questionReject).not.toHaveBeenCalled();
      expect(client.permissionReply).not.toHaveBeenCalled();
    } finally {
      permissionHandler.cancelPendingRequest('neighbor-permission', 'Test finished');
      permissionHandler.cancelPendingRequest('pending-child-question', 'Test finished');
      permissionHandler.cancelPendingRequest('pending-child-permission', 'Test finished');
      await neighbor;
      await runtime.reset();
    }
  });

  it('settles parent foreground work while its known child still has a running tool', async () => {
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest();
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'parent-task', type: 'tool', sessionID: 'ses_1', messageID: 'parent-tool-message', callID: 'parent-task-call', tool: 'task',
      state: { status: 'completed', input: { description: 'Child' }, metadata: { sessionId: 'ses_child', background: true } },
    } } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'child-tool', type: 'tool', sessionID: 'ses_child', messageID: 'child-tool-message', callID: 'child-call', tool: 'bash',
      state: { status: 'running', input: { command: 'sleep while parent completes' } },
    } } } });
    const parentSettlement = observePromiseSettlement(promptPromise);
    try {
      await emitTerminalAssistantAndIdle(client, { messageId: 'parent-finished' });
      await expect.poll(() => parentSettlement.status).toBe('resolved');
    } finally {
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it('keeps background Task output and attention routed after the parent completes, until child termination', async () => {
    const permissionHandler = createFakePermissionHandler();
    const { client, session, runtime, promptPromise, onThinkingChange } = await beginOpenCodePromptForTest({ permissionHandler });
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'task-background-part', type: 'tool', sessionID: 'ses_1', messageID: 'task-parent-message',
      callID: 'background-task', tool: 'task', state: { status: 'completed',
        input: { description: 'Background task' }, output: 'launch acknowledged',
        metadata: { sessionId: 'ses_child', background: true } },
    } } } });
    await flushTranscriptCommitMicrotasks();
    expect(sentAgentMessagesOfType(session, 'tool-result')).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'background-task' }),
    ]));
    await emitTerminalAssistantAndIdle(client, { messageId: 'parent-complete' });
    await promptPromise;
    const parentStarts = sentAgentMessagesOfType(session, 'task_started').length;
    await emitAssistantMessageUpdated(client, { sessionId: 'ses_child', messageId: 'child-message', completed: null });
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'child-text', type: 'text', sessionID: 'ses_child', messageID: 'child-message',
    } } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.delta', properties: {
      sessionID: 'ses_child', messageID: 'child-message', partID: 'child-text', delta: 'Late child output',
    } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'child-tool', type: 'tool', sessionID: 'ses_child', messageID: 'child-tool-message',
      callID: 'child-tool-call', tool: 'bash', state: { status: 'running', input: { command: 'echo child' } },
    } } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } } });
    expect(onThinkingChange.mock.calls.at(-1)).toEqual([false]);
    await client.__emit({ directory: '/tmp', payload: { type: 'question.asked', properties: {
      id: 'child-question', sessionID: 'ses_child', questions: [{ question: 'Continue?', header: 'Question', options: [] }],
    } } });
    await expect.poll(() => client.questionReply.mock.calls.length).toBe(1);
    await client.__emit({ directory: '/tmp', payload: { type: 'permission.asked', properties: {
      id: 'child-permission', sessionID: 'ses_child', permission: 'bash', patterns: ['echo child'],
    } } });
    await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
    await emitTerminalAssistantAndIdle(client, { sessionId: 'ses_child', messageId: 'child-message' });
    await expect.poll(() => getCommittedTranscriptRows(session, { sidechainId: 'background-task' })
      .some((row) => row.body.message === 'Late child output')).toBe(true);
    expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'background-task' }),
    ]));
    expect(sentAgentMessagesOfType(session, 'task_started')).toHaveLength(parentStarts);
    expect(onThinkingChange.mock.calls.at(-1)).toEqual([false]);
    await client.__emit({ directory: '/tmp', payload: { type: 'question.asked', properties: {
      id: 'late-retired-question', sessionID: 'ses_child', questions: [{ question: 'Retired?', options: [] }],
    } } });
    await flushTranscriptCommitMicrotasks();
    expect(client.questionReply).toHaveBeenCalledTimes(1);
    await runtime.reset();
  });

  it('streams Task child session deltas and tool calls into a sidechain (during the turn)', async () => {
    const client = createFakeClient() as any;
    client.sessionMessagesList = vi.fn(async () => ([] as unknown[]));

    const session = createFakeSession();

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-task-sidechain-stream' });
    void promptPromise.catch(() => undefined);
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    // Parent Task tool part references a child session early via metadata.
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_task_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_task_1',
            callID: 'call_task_1',
            tool: 'task',
            state: {
              status: 'running',
              input: { description: 'Run child' },
              metadata: { sessionId: 'ses_child_1' },
            },
          },
        },
      },
    });

    // Child session streams text.
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_child_text_1', type: 'text', sessionID: 'ses_child_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_child_1', messageID: 'msg_child_asst_1', partID: 'part_child_text_1', delta: 'CH' } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_child_1', messageID: 'msg_child_asst_1', partID: 'part_child_text_1', delta: 'CHILD_OK' } },
    });

    // Child session streams tools.
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.created',
        properties: {
          part: {
            id: 'part_child_tool_1',
            type: 'tool',
            sessionID: 'ses_child_1',
            messageID: 'msg_child_tool_1',
            callID: 'call_child_tool_1',
            tool: 'bash',
            state: { status: 'completed', input: { command: 'echo child' }, output: 'child', metadata: {} },
          },
        },
      },
    });

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_task_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_task_1',
            callID: 'call_task_1',
            tool: 'task',
            state: {
              status: 'completed',
              input: { description: 'Run child' },
              output: 'Child finished',
              metadata: { sessionId: 'ses_child_1' },
            },
          },
        },
      },
    });

    // Parent assistant activity so the turn can resolve even if sidechain routing is broken.
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_parent_text_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_parent_asst_1', partID: 'part_parent_text_1', delta: 'PARENT_OK' } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });

    await expect.poll(() =>
      getCommittedTranscriptRows(session, { type: 'message', sidechainId: 'call_task_1' }).some((row) => row.body?.message === 'CHILD_OK'),
    ).toBe(true);
    const sidechainText = getCommittedTranscriptRows(session, { type: 'message', sidechainId: 'call_task_1' }).find((row) => row.body?.message === 'CHILD_OK');
    expect(sidechainText).toBeTruthy();
    expect(sidechainText?.meta).toMatchObject({
      importedFrom: 'acp-sidechain',
      remoteSessionId: 'ses_child_1',
      sidechainId: 'call_task_1',
    });
    expect(typeof sidechainText?.meta?.happierStreamKey).toBe('string');
    expect(sidechainText?.meta?.happierSidechainStreamKey).toBe(sidechainText?.meta?.happierStreamKey);

    const sidechainToolCall = session.sendAgentMessage.mock.calls.find(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'tool-call' && c?.[1]?.sidechainId === 'call_task_1' && c?.[1]?.callId === 'call_child_tool_1',
    );
    expect(sidechainToolCall).toBeTruthy();
    expect(sidechainToolCall?.[2]?.meta).toMatchObject({
      importedFrom: 'acp-sidechain',
      remoteSessionId: 'ses_child_1',
      sidechainId: 'call_task_1',
    });
    await runtime.cancel().catch(() => {});
    await promptPromise.catch(() => undefined);
  });

  it('streams sidechain text as incremental deltas (avoids duplicate prefixes when OpenCode emits cumulative deltas)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MS', '0');
    vi.stubEnv('HAPPIER_STREAM_CHECKPOINT_MIN_CHARS', '1');
    try {
      const client = createFakeClient() as any;
      client.sessionMessagesList = vi.fn(async () => ([] as unknown[]));

      const session = createFakeSession();

      const runtime = createOpenCodeServerRuntime(
        {
          directory: '/tmp',
          session,
          messageBuffer: new MessageBuffer(),
          mcpServers: {},
          permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
          onThinkingChange: vi.fn(),
        },
        {
          createClient: async () => client as any,
        },
      );

      await runtime.startOrLoad({});
      runtime.beginTurn();

      const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-sidechain-incremental' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_tool_task_1',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_task_1',
              callID: 'call_task_1',
              tool: 'task',
              state: { status: 'running', input: { description: 'Run child' }, metadata: { sessionId: 'ses_child_1' } },
            },
          },
        },
      });

      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.updated', properties: { part: { id: 'part_child_text_1', type: 'text', sessionID: 'ses_child_1' } } },
      });

      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_child_1', messageID: 'msg_child_asst_1', partID: 'part_child_text_1', delta: 'H' } },
      });
      await vi.advanceTimersByTimeAsync(60);
      await flushTranscriptCommitMicrotasks();

      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_child_1', messageID: 'msg_child_asst_1', partID: 'part_child_text_1', delta: 'HE' } },
      });
      await vi.advanceTimersByTimeAsync(60);
      await flushTranscriptCommitMicrotasks();

      const sidechainCommitted = getCommittedTranscriptRows(session, { type: 'message', sidechainId: 'call_task_1' })
        .map((row) => row.body?.message ?? '');
      expect(sidechainCommitted).toContain('H');
      expect(sidechainCommitted).toContain('HE');

      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.updated', properties: { part: { id: 'part_parent_text_1', type: 'text', sessionID: 'ses_1' } } },
      });
      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_parent_asst_1', partID: 'part_parent_text_1', delta: 'PARENT_OK' } },
      });
      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_tool_task_1',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_task_1',
              callID: 'call_task_1',
              tool: 'task',
              state: {
                status: 'completed',
                input: { description: 'Run child' },
                output: '<task_metadata>\nsession_id: ses_child_1\n</task_metadata>\n\n<task_result>\nHE\n</task_result>',
                metadata: { sessionId: 'ses_child_1' },
              },
            },
          },
        },
      });
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_parent_asst_1' });

      await expect(promptPromise).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

	  it('imports Task child session messages as a sidechain (meta.importedFrom="acp-sidechain")', async () => {
	    const client = createFakeClient() as any;
    let resolveChildMessages!: (value: any[]) => void;
    const childMessagesPromise = new Promise<any[]>((resolve) => {
      resolveChildMessages = (value) => resolve(value);
    });
    client.sessionMessagesList = vi.fn(async ({ sessionId }: { sessionId: string }) => {
      if (sessionId !== 'ses_child') return [];
      return await childMessagesPromise;
    });

    const session = createFakeSession();

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-task-sidechain' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_task_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_task_1',
            callID: 'call_task_1',
            tool: 'task',
            state: {
              status: 'completed',
              output:
                'task_id: ses_child (for resuming to continue this task if needed)\\n\\n<task_result>\\nSUBTASK_OK\\n</task_result>',
              title: 'Run subtask',
              metadata: { sessionId: 'ses_child' },
            },
          },
        },
      },
    });

    await emitTerminalAssistantAndIdle(client, { messageId: 'msg_parent_sidechain_import_complete' });

    let didResolve = false;
    void promptPromise.then(() => {
      didResolve = true;
    });

    // Give the runtime a chance to observe the idle signal and start sidechain import.
    // The turn must not resolve while the Task sidechain import is still pending.
    await expect.poll(() => (client.sessionMessagesList as any).mock.calls.some((c: any[]) => c?.[0]?.sessionId === 'ses_child')).toBe(true);
    expect(didResolve).toBe(false);

    resolveChildMessages([
      {
        info: { role: 'assistant', id: 'msg_child_a1', time: { created: 10 }, sessionID: 'ses_child' },
        parts: [{ type: 'text', text: 'SUBTASK_OK' }],
      },
    ]);

    await expect(promptPromise).resolves.toBeUndefined();

    await expect.poll(() => session.sendAgentMessageCommitted.mock.calls.length).toBeGreaterThan(0);
    const sidechainCall = session.sendAgentMessageCommitted.mock.calls.find(
      (c: any[]) =>
        c?.[0] === 'opencode' &&
        c?.[1]?.type === 'message' &&
        c?.[1]?.sidechainId === 'call_task_1' &&
        c?.[2]?.meta?.importedFrom === 'acp-sidechain',
    );
    expect(sidechainCall).toBeTruthy();
  });

  it('does not resolve the turn before a late Task sidechain import starts when idle arrives early', async () => {
    const client = createFakeClient() as any;
    client.sessionMessagesList = vi.fn(async ({ sessionId }: { sessionId: string }) => {
      if (sessionId === 'ses_child') {
        return [
          {
            info: { role: 'assistant', id: 'msg_child_a1', time: { created: 10 }, sessionID: 'ses_child' },
            parts: [{ type: 'text', text: 'SUBTASK_OK' }],
          },
        ];
      }
      return [];
    });

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-task-sidechain-idle-early' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_task_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_task_1',
            callID: 'call_task_1',
            tool: 'task',
            state: {
              status: 'running',
              input: { prompt: 'Respond with EXACTLY: SUBTASK_OK' },
            },
          },
        },
      },
    });

    client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });

    let didResolve = false;
    void promptPromise.then(() => {
      didResolve = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(didResolve).toBe(false);

    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_task_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_task_1',
            callID: 'call_task_1',
            tool: 'task',
            state: {
              status: 'completed',
              output:
                '<task_metadata>\\nsession_id: ses_child\\n</task_metadata>\\n\\n<task_result>\\nSUBTASK_OK\\n</task_result>',
              title: 'Run subtask',
              metadata: { sessionId: 'ses_child' },
            },
          },
        },
      },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_parent_late_sidechain_complete', finish: 'stop' });

    await expect(promptPromise).resolves.toBeUndefined();
    const sidechainCall = session.sendAgentMessageCommitted.mock.calls.find(
      (c: any[]) =>
        c?.[0] === 'opencode' &&
        c?.[1]?.type === 'message' &&
        c?.[1]?.sidechainId === 'call_task_1' &&
        c?.[2]?.meta?.importedFrom === 'acp-sidechain',
    );
    expect(sidechainCall).toBeTruthy();
  });

  it('does not let idle overtake a task tool event that is still flushing stream state', async () => {
    const client = createFakeClient() as any;
    let resolveChildMessages!: (value: any[]) => void;
    const childMessagesPromise = new Promise<any[]>((resolve) => {
      resolveChildMessages = resolve;
    });
    client.sessionMessagesList = vi.fn(async ({ sessionId }: { sessionId: string }) => {
      if (sessionId !== 'ses_child') return [];
      return await childMessagesPromise;
    });

    let releaseCommittedFlush!: () => void;
    const committedFlushPromise = new Promise<void>((resolve) => {
      releaseCommittedFlush = resolve;
    });

    const session = createFakeSession();
    let shouldBlockCommittedFlush = true;
    session.sendAgentMessageCommitted = vi.fn(async () => {
      if (!shouldBlockCommittedFlush) return;
      shouldBlockCommittedFlush = false;
      await committedFlushPromise;
    });

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-task-sidechain-serialized-idle' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_text_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_text_1', delta: 'HELLO' } },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_task_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_task_1',
            callID: 'call_task_1',
            tool: 'task',
            state: {
              status: 'completed',
              output:
                '<task_metadata>\nsession_id: ses_child\n</task_metadata>\n\n<task_result>\nSUBTASK_OK\n</task_result>',
              title: 'Run subtask',
              metadata: { sessionId: 'ses_child' },
            },
          },
        },
      },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', finish: 'stop' });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });

    let didResolve = false;
    void promptPromise.then(() => {
      didResolve = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(didResolve).toBe(false);

    releaseCommittedFlush();
    await expect.poll(() => (client.sessionMessagesList as any).mock.calls.some((call: any[]) => call?.[0]?.sessionId === 'ses_child')).toBe(true);
    expect(didResolve).toBe(false);

    resolveChildMessages([
      {
        info: { role: 'assistant', id: 'msg_child_a1', time: { created: 10 }, sessionID: 'ses_child' },
        parts: [{ type: 'text', text: 'SUBTASK_OK' }],
      },
    ]);

    await expect(promptPromise).resolves.toBeUndefined();
    const sidechainCall = session.sendAgentMessageCommitted.mock.calls.find(
      (c: any[]) =>
        c?.[0] === 'opencode' &&
        c?.[1]?.type === 'message' &&
        c?.[1]?.sidechainId === 'call_task_1' &&
        c?.[2]?.meta?.importedFrom === 'acp-sidechain',
    );
    expect(sidechainCall).toBeTruthy();
  });

  it('drains queued Task child deltas before resolving idle so live sidechain streaming is not dropped', async () => {
    const client = createFakeClient() as any;
    client.sessionMessagesList = vi.fn(async () => ([] as unknown[]));

    let releaseCommittedFlush!: () => void;
    const committedFlushPromise = new Promise<void>((resolve) => {
      releaseCommittedFlush = resolve;
    });

    const session = createFakeSession();
    let shouldBlockCommittedFlush = true;
    session.sendAgentMessageCommitted = vi.fn(async (...args: any[]) => {
      if (args?.[1]?.sidechainId === 'call_task_live_stream') return;
      if (!shouldBlockCommittedFlush) return;
      shouldBlockCommittedFlush = false;
      await committedFlushPromise;
    });

    const runtime = createOpenCodeServerRuntime(
      {
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      },
      {
        createClient: async () => client as any,
      },
    );

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-task-sidechain-drain-before-idle' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_parent_text_queued', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_parent_text_queued', partID: 'part_parent_text_queued', delta: 'PARENT' } },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_task_live_stream',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_task_live_stream',
            callID: 'call_task_live_stream',
            tool: 'task',
            state: {
              status: 'completed',
              input: { description: 'Run child' },
              output: '<task_metadata>\nsession_id: ses_child_live_stream\n</task_metadata>\n\n<task_result>\nSUBTASK_OK\n</task_result>',
              title: 'Run child',
              metadata: { sessionId: 'ses_child_live_stream' },
            },
          },
        },
      },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_child_text_live_stream', type: 'text', sessionID: 'ses_child_live_stream' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_child_live_stream', messageID: 'msg_child_live_stream', partID: 'part_child_text_live_stream', delta: 'CH' } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_child_live_stream', messageID: 'msg_child_live_stream', partID: 'part_child_text_live_stream', delta: 'CHILD_OK' } },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_parent_text_queued', finish: 'stop' });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
    });

    let didResolve = false;
    void promptPromise.then(() => {
      didResolve = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(didResolve).toBe(false);

    releaseCommittedFlush();
    await expect(promptPromise).resolves.toBeUndefined();
    await flushTranscriptCommitMicrotasks();

    const sidechainCommits = getCommittedTranscriptRows(session, { type: 'message', sidechainId: 'call_task_live_stream' });
    expect(sidechainCommits.length).toBeGreaterThan(0);
    expect(sidechainCommits[sidechainCommits.length - 1]?.body?.message).toBe('CHILD_OK');
  });

  it('waits to emit task_complete until in-flight tool forwarding finishes after idle', async () => {
    const client = createFakeClient() as any;
    const session = createFakeSession();

    let releaseCommittedFlush!: () => void;
    const committedFlushPromise = new Promise<void>((resolve) => {
      releaseCommittedFlush = resolve;
    });

    let shouldBlockCommittedFlush = true;
    session.sendAgentMessageCommitted = vi.fn(async () => {
      if (!shouldBlockCommittedFlush) return;
      shouldBlockCommittedFlush = false;
      await committedFlushPromise;
    });

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as any,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-tool-forwarding-order' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.updated', properties: { part: { id: 'part_text_1', type: 'text', sessionID: 'ses_1' } } },
    });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_1', partID: 'part_text_1', delta: 'HELLO' } },
    });
    client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: 'part_tool_1',
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_tool_1',
            callID: 'call_1',
            tool: 'bash',
            state: {
              status: 'completed',
              input: { command: 'echo hi' },
              output: 'ok',
              title: 'Run bash',
              metadata: {},
            },
          },
        },
      },
    });
    await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_1', finish: 'stop' });
    client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });

    let didResolve = false;
    void promptPromise.then(() => {
      didResolve = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(didResolve).toBe(false);
    expect(session.sendAgentMessage.mock.calls.some(
      (call: any[]) => call?.[0] === 'opencode' && call?.[1]?.type === 'task_complete',
    )).toBe(false);

    releaseCommittedFlush();

    await expect(promptPromise).resolves.toBeUndefined();

    const toolCallIndex = session.sendAgentMessage.mock.calls.findIndex(
      (call: any[]) => call?.[0] === 'opencode' && call?.[1]?.type === 'tool-call' && call?.[1]?.callId === 'call_1',
    );
    const toolResultIndex = session.sendAgentMessage.mock.calls.findIndex(
      (call: any[]) => call?.[0] === 'opencode' && call?.[1]?.type === 'tool-result' && call?.[1]?.callId === 'call_1',
    );
    const taskCompleteIndex = session.sendAgentMessage.mock.calls.findIndex(
      (call: any[]) => call?.[0] === 'opencode' && call?.[1]?.type === 'task_complete',
    );

    expect(toolCallIndex).toBeGreaterThanOrEqual(0);
    expect(toolResultIndex).toBeGreaterThan(toolCallIndex);
    expect(taskCompleteIndex).toBeGreaterThan(toolResultIndex);
  });

  it('does not carry timed-out tool forwarding work into the next turn after idle completion', async () => {
    const prior = process.env.HAPPIER_OPENCODE_SERVER_IDLE_PENDING_TOOL_FORWARDING_TIMEOUT_MS;
    const priorPollInterval = process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
    process.env.HAPPIER_OPENCODE_SERVER_IDLE_PENDING_TOOL_FORWARDING_TIMEOUT_MS = '100';
    process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = '25';

    try {
      const client = createFakeClient() as any;
      const session = createFakeSession();
      const permissionHandler = { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) };

      let releaseCommittedFlush!: () => void;
      const committedFlushPromise = new Promise<void>((resolve) => {
        releaseCommittedFlush = resolve;
      });

      session.sendAgentMessageCommitted = vi.fn(async () => {
        await committedFlushPromise;
      });

      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: permissionHandler as any,
        onThinkingChange: vi.fn(),
      }, {
        createClient: async () => client as any,
      });

      await runtime.startOrLoad({});

      runtime.beginTurn();
      const firstPromptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-turn-1' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_tool_1',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_1',
              callID: 'call_1',
              tool: 'bash',
              state: {
                status: 'completed',
                input: { command: 'echo hi' },
                output: 'ok',
                title: 'Run bash',
                metadata: {},
              },
            },
          },
        },
      });
      await flushTranscriptCommitMicrotasks();
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_asst_1' });

      const firstTurnOutcome = await Promise.race([
        firstPromptPromise.then(() => 'resolved' as const),
        new Promise<'timeout'>((resolve) => {
          const timer = setTimeout(() => resolve('timeout'), 1_000);
          timer.unref?.();
        }),
      ]);
      expect(firstTurnOutcome).toBe('resolved');

      let secondTurnIdleAllowed = false;
      let secondTurnStatusReads = 0;
      client.sessionStatusList.mockImplementation(async () => {
        secondTurnStatusReads += 1;
        return {
          ses_1: {
            type: secondTurnStatusReads <= 1 || secondTurnIdleAllowed ? 'idle' : 'busy',
          },
        };
      });

      runtime.beginTurn();
      const secondPromptPromise = (runtime as any).sendPromptWithMeta({ text: 'second turn', localId: 'local-turn-2' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);

      let secondTurnResolved = false;
      void secondPromptPromise.then(() => {
        secondTurnResolved = true;
      });

      releaseCommittedFlush();

      await vi.waitFor(() => {
        expect(session.sendAgentMessage.mock.calls.some(
          (call: any[]) => call?.[0] === 'opencode'
            && call?.[1]?.type === 'tool-result'
            && call?.[1]?.callId === 'call_1',
        )).toBe(true);
      });

      expect(secondTurnResolved).toBe(false);

      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.updated', properties: { part: { id: 'part_text_2', type: 'text', sessionID: 'ses_1' } } },
      });
      client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.delta', properties: { sessionID: 'ses_1', messageID: 'msg_asst_2', partID: 'part_text_2', delta: 'SECOND' } },
      });
      secondTurnIdleAllowed = true;
      await emitAssistantMessageUpdated(client, { messageId: 'msg_asst_2', finish: 'stop' });
      client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(secondPromptPromise).resolves.toBeUndefined();

      expect(session.sendAgentMessage.mock.calls.some(
        (call: any[]) => call?.[0] === 'opencode'
          && call?.[1]?.type === 'tool-call'
          && call?.[1]?.name === 'Diff',
      )).toBe(false);
    } finally {
      if (typeof prior === 'string') {
        process.env.HAPPIER_OPENCODE_SERVER_IDLE_PENDING_TOOL_FORWARDING_TIMEOUT_MS = prior;
      } else {
        delete process.env.HAPPIER_OPENCODE_SERVER_IDLE_PENDING_TOOL_FORWARDING_TIMEOUT_MS;
      }
      if (typeof priorPollInterval === 'string') {
        process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS = priorPollInterval;
      } else {
        delete process.env.HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS;
      }
    }
  });

  it('cancel resolves even if the OpenCode abort endpoint hangs (does not wedge runner abort handling)', async () => {
    const prior = process.env.HAPPIER_OPENCODE_SERVER_ABORT_TIMEOUT_MS;
    process.env.HAPPIER_OPENCODE_SERVER_ABORT_TIMEOUT_MS = '25';
    try {
      const client = createFakeClient() as any;
      client.sessionAbort = vi.fn(async () => await new Promise<void>(() => {}));

      const session = createFakeSession();
      const runtime = createOpenCodeServerRuntime(
        {
          directory: '/tmp',
          session,
          messageBuffer: new MessageBuffer(),
          mcpServers: {},
          permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
          onThinkingChange: vi.fn(),
        },
        {
          createClient: async () => client as any,
        },
      );

      await runtime.startOrLoad({});

      const outcome = await Promise.race([
        runtime.cancel().then(() => 'cancelled' as const),
        new Promise<'timeout'>((resolve) => {
          const timer = setTimeout(() => resolve('timeout'), 250);
          timer.unref?.();
        }),
      ]);

      expect(outcome).toBe('cancelled');
    } finally {
      if (typeof prior === 'string') {
        process.env.HAPPIER_OPENCODE_SERVER_ABORT_TIMEOUT_MS = prior;
      } else {
        delete process.env.HAPPIER_OPENCODE_SERVER_ABORT_TIMEOUT_MS;
      }
    }
  });

  it('cancel rejects an in-flight turn so sendPromptWithMeta does not hang forever', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime(
      {
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      },
      {
        createClient: async () => client as any,
      },
    );

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-cancel' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    await runtime.cancel();

    const outcome = await Promise.race([
      promptPromise.then(() => 'resolved' as const).catch(() => 'rejected' as const),
      new Promise<'timeout'>((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), 250);
        timer.unref?.();
      }),
    ]);

    expect(outcome).toBe('rejected');
  });

  it('persists explicit cancel as a cancelled session turn without completing the turn', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime(
      {
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
        onThinkingChange: vi.fn(),
      },
      {
        createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
      },
    );

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'hello', localId: 'local-explicit-cancel' });
    void promptPromise.catch(() => undefined);
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const startedMarker = sentAgentMessagesOfType(session, 'task_started')[0] as { id?: unknown } | undefined;

    await runtime.cancel();

    await expect(promptPromise).rejects.toThrow(/aborted/i);
    expect(session.sessionTurnLifecycle.cancelTurn).toHaveBeenCalledWith({
      provider: 'opencode',
      providerTurnId: startedMarker?.id,
    });
    expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
    expect(session.sessionTurnLifecycle.completeTurn).not.toHaveBeenCalled();
    expect(session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();

    await runtime.reset().catch(() => {});
  });

  it('does not emit an extra turn_aborted when explicit cancel produces a session.error event', async () => {
    const client = createFakeClient();
    client.sessionAbort = vi.fn(async () => {
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.error',
          properties: {
            sessionID: 'ses_1',
            error: {
              name: 'AbortError',
              message: 'The operation was aborted.',
            },
          },
        },
      });
    });

    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime(
      {
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      },
      {
        createClient: async () => client as any,
      },
    );

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-cancel-session-error' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    await runtime.cancel();

    await expect(promptPromise).rejects.toBeTruthy();

    const turnAbortedMessages = session.sendAgentMessage.mock.calls.filter(
      (c: any[]) => c?.[0] === 'opencode' && c?.[1]?.type === 'turn_aborted',
    );
    expect(turnAbortedMessages).toHaveLength(0);
  });

  it('does not suppress later unrelated session.error after explicit cancel completes', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime(
      {
        directory: '/tmp',
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: { handleToolCall: vi.fn(async () => ({ decision: 'approved' })) } as any,
        onThinkingChange: vi.fn(),
      },
      {
        createClient: async () => client as any,
      },
    );

    await runtime.startOrLoad({});
    runtime.beginTurn();

    const promptPromise = (runtime as any).sendPromptWithMeta({ text: 'hello', localId: 'local-cancel-then-error' });
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    await runtime.cancel();
    await expect(promptPromise).rejects.toBeTruthy();
    const cancelledSessionId = 'ses_1';
    expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: cancelledSessionId });

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.status',
        properties: {
          sessionID: cancelledSessionId,
          status: { type: 'idle' },
        },
      },
    });
    await flushTranscriptCommitMicrotasks();
    expect(client.sessionMessagesList).toHaveBeenCalled();

    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'session.error',
        properties: {
          sessionID: cancelledSessionId,
          error: {
            name: 'UnknownError',
            message: 'model provider failed later',
          },
        },
      },
    });

    await expect.poll(() => session.sessionTurnLifecycle.failTurn.mock.calls.length).toBe(1);
    expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode',
      issue: expect.objectContaining({
        source: 'provider_session_error',
        sanitizedPreview: 'Provider session failed',
      }),
    }));

    await runtime.reset().catch(() => {});
  });

  it('keeps status polling alive when one status lookup throws', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
      HAPPIER_OPENCODE_SERVER_ACTIVE_CONTROL_POLL_INTERVAL_MS: '25',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
    });
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let statusReadCount = 0;
      client.sessionStatusList = vi.fn(async () => {
        statusReadCount += 1;
        if (statusReadCount === 1) {
          const statuses: Record<string, unknown> = {};
          Object.defineProperty(statuses, 'ses_1', {
            get() {
              throw new Error('status lookup exploded');
            },
          });
          return statuses;
        }
        return { ses_1: { type: 'busy' } };
      });

      const started = await beginOpenCodePromptForTest({ client, localId: 'local-status-lookup-throw' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;

      await expect.poll(() => client.sessionStatusList.mock.calls.length, { timeout: 500, interval: 25 }).toBeGreaterThan(1);
    } finally {
      await runtime?.cancel().catch(() => {});
      await runtime?.reset().catch(() => {});
      await promptPromise?.catch(() => undefined);
      restoreEnv();
    }
  });

  it('honors generic retry backoff before retry timeout', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
      HAPPIER_OPENCODE_SERVER_RETRY_MAX_WAIT_MS: '60000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({ localId: 'local-generic-retry-timeout' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session } = started;
      const outcome = observePromiseSettlement(promptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.status',
          properties: {
            sessionID: 'ses_1',
            status: {
              type: 'retry',
              attempt: 1,
              message: 'provider temporarily unavailable',
              next: Date.now() + 30_000,
            },
          },
        },
      });

      await advanceTimersAndFlush(12_000);
      expect(outcome.status).toBe('pending');
      expect(client.sessionAbort).not.toHaveBeenCalled();

      await advanceTimersAndFlush(29_000);
      expect(outcome.status).toBe('rejected');
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
      expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'opencode',
        issue: expect.objectContaining({
          source: expect.stringMatching(/retry|status|stream/),
        }),
      }));
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('does not abort a long-running silent tool before it emits meaningful input', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({ localId: 'local-silent-tool' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session } = started;
      const outcome = observePromiseSettlement(promptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_silent_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_silent',
              callID: 'call_silent_tool',
              tool: 'bash',
              state: { status: 'running', input: {} },
            },
          },
        },
      });

      await advanceTimersAndFlush(30_000);
      expect(outcome.status).toBe('pending');
      expect(client.sessionAbort).not.toHaveBeenCalled();
      expect(sentAgentMessagesOfType(session, 'tool-call')).toHaveLength(0);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('keeps a live idle frame without terminal assistant evidence from completing the turn', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const onProviderPromptSubmitted = vi.fn(async () => {});
      const promptPromise = (runtime as unknown as OpenCodeRuntimePromptHarness).sendPromptWithMeta({
        text: 'reach OpenCode through the authenticated prompt endpoint',
        localId: 'local-live-provenance-unavailable',
        onProviderPromptSubmitted,
      });
      await flushTranscriptCommitMicrotasks();

      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      expect(onProviderPromptSubmitted).toHaveBeenCalledTimes(1);

      await client.__emitLive({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      const replayOutcome = await Promise.race([
        promptPromise.then(() => 'resolved' as const),
        new Promise<'pending'>((resolve) => {
          const timer = setTimeout(() => resolve('pending'), 25);
          timer.unref?.();
        }),
      ]);

      expect(replayOutcome).toBe('pending');
      expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);
      expect(sentAgentMessagesOfType(session, 'tool-call')).toHaveLength(0);
      expect(sentAgentMessagesOfType(session, 'tool-result')).toHaveLength(0);
      expect(client.sessionAbort).not.toHaveBeenCalled();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_live_after_idle_without_terminal' });
      await expect(promptPromise).resolves.toBeUndefined();
      expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('ignores unrelated control-plane history rows when refreshing live-known reconnect state', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({
        localId: 'local-reconnect-history-unrelated-ignored',
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session } = started;
      const outcome = observePromiseSettlement(promptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_reconnect_live_known',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_reconnect_live_known',
              callID: 'call_reconnect_live_known',
              tool: 'bash',
              state: { status: 'running', input: { command: 'sleep 30' } },
            },
          },
        },
      });

      client.sessionMessagesList.mockResolvedValue([
        {
          info: {
            id: 'msg_unrelated_terminal_assistant_from_history',
            role: 'assistant',
            sessionID: 'ses_1',
            time: { completed: 100 },
            finish: 'stop',
          },
          parts: [{ type: 'text', text: 'UNRELATED_RECONNECT_HISTORY_TEXT' }],
        },
        {
          info: {
            id: 'msg_unrelated_terminal_tool_from_history',
            role: 'assistant',
            sessionID: 'ses_1',
            time: { completed: 101 },
          },
          parts: [{
            type: 'tool',
            sessionID: 'ses_1',
            messageID: 'msg_unrelated_terminal_tool_from_history',
            callID: 'call_unrelated_reconnect_tool',
            tool: 'grep',
            state: {
              status: 'completed',
              input: { pattern: 'unrelated' },
              output: 'UNRELATED_RECONNECT_TOOL_RESULT',
              metadata: {},
            },
          }],
        },
      ]);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'server.connected', properties: {} },
      });
      await flushTranscriptCommitMicrotasks();

      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'tool-result')).toHaveLength(0);
      expect(JSON.stringify(session.sendAgentMessageCommitted.mock.calls)).not.toContain('UNRELATED_RECONNECT_HISTORY_TEXT');
      expect(JSON.stringify(session.sendAgentMessageCommitted.mock.calls)).not.toContain('UNRELATED_RECONNECT_TOOL_RESULT');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it.each(['failed', 'cancelled', 'aborted'] as const)(
    'reconciles a missed terminal %s tool from control-plane history without forwarding provider input',
    async (status) => {
      const restoreEnv = withEnvForTest({
        HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
        HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
      });
      vi.useFakeTimers();
      vi.setSystemTime(new Date(0));
      let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
      let promptPromise: Promise<void> | null = null;
      try {
        const started = await beginOpenCodePromptForTest({ localId: `local-reconnect-tool-${status}` });
        runtime = started.runtime;
        promptPromise = started.promptPromise;
        const { client, session } = started;

        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.updated',
            properties: {
              part: {
                id: `part_reconnect_tool_${status}`,
                type: 'tool',
                sessionID: 'ses_1',
                messageID: `msg_tool_reconnect_${status}`,
                callID: `call_reconnect_tool_${status}`,
                tool: 'bash',
                state: { status: 'running', input: { command: 'echo terminal' } },
              },
            },
          },
        });
        await advanceTimersAndFlush(30_000);

        client.sessionMessagesList.mockResolvedValue([
          {
            info: {
              id: `msg_tool_reconnect_${status}`,
              role: 'assistant',
              sessionID: 'ses_1',
              time: { created: 1000 },
            },
            parts: [{
              type: 'tool',
              sessionID: 'ses_1',
              messageID: `msg_tool_reconnect_${status}`,
              callID: `call_reconnect_tool_${status}`,
              tool: 'bash',
              state: {
                status,
                input: { command: 'echo terminal' },
                error: `${status} from history`,
                metadata: {},
              },
            }],
          },
        ]);

        await client.__emit({
          directory: '/tmp',
          payload: { type: 'server.connected', properties: {} },
        });
        await flushTranscriptCommitMicrotasks();
        await emitAssistantMessageUpdated(client, { messageId: `msg_final_reconnect_${status}`, finish: 'stop' });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });

        await expect(promptPromise).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'tool-result')).toHaveLength(0);
      } finally {
        await runtime?.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        vi.useRealTimers();
        await runtime?.reset().catch(() => {});
        restoreEnv();
      }
    },
  );

  it('forwards a tool result after a long silent running period', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({ localId: 'local-delayed-tool-completion' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session } = started;

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_delayed_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_delayed',
              callID: 'call_delayed_tool',
              tool: 'bash',
              state: { status: 'running', input: {} },
            },
          },
        },
      });
      await advanceTimersAndFlush(30_000);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.updated',
          properties: {
            part: {
              id: 'part_delayed_tool',
              type: 'tool',
              sessionID: 'ses_1',
              messageID: 'msg_tool_delayed',
              callID: 'call_delayed_tool',
              tool: 'bash',
              state: {
                status: 'completed',
                input: { command: 'sleep 30 && echo done' },
                output: 'done',
                title: 'Run bash',
                metadata: {},
              },
            },
          },
        },
      });
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_tool_delayed_final' });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'tool-call')).toEqual([
        expect.objectContaining({ callId: 'call_delayed_tool', name: 'bash' }),
      ]);
      expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual([
        expect.objectContaining({ callId: 'call_delayed_tool' }),
      ]);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('uses a final status liveness probe before deadlock aborting a busy OpenCode session', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let finalProbeStatus: 'busy' | 'idle' = 'busy';
      client.sessionStatusList = vi.fn(async () => ({ ses_1: { type: finalProbeStatus } }));
      const started = await beginOpenCodePromptForTest({ client, localId: 'local-final-status-probe-busy' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);

      await advanceTimersAndFlush(12_000);
      expect(outcome.status).toBe('pending');
      expect(client.sessionStatusList).toHaveBeenCalled();
      expect(client.sessionAbort).not.toHaveBeenCalled();

      finalProbeStatus = 'idle';
      await advanceTimersAndFlush(12_000);
      expect(outcome.status).toBe('rejected');
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('adds final liveness probe diagnostics to deadlock guard failures', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      client.sessionStatusList = vi.fn(async () => ({ ses_1: { type: 'idle' } }));
      const started = await beginOpenCodePromptForTest({ client, localId: 'local-final-status-probe-diagnostics' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;

      await advanceTimersAndFlush(12_000);

      await expect(promptPromise).rejects.toThrow(/final liveness probe/u);
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it.each(['permission', 'question'] as const)('does not fire deadlock guard while %s waits for the user', async (kind) => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    let releaseUserWait!: () => void;
    const userWait = new Promise<void>((resolve) => {
      releaseUserWait = resolve;
    });
    try {
      const permissionHandler = {
        handleToolCall: vi.fn(async () => {
          await userWait;
          if (kind === 'question') return { decision: 'approved' as const, answers: { q1: ['yes'] } };
          return { decision: 'approved' as const };
        }),
      };
      const started = await beginOpenCodePromptForTest({
        permissionHandler,
        localId: `local-${kind}-wait-guard`,
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client } = started;
      const outcome = observePromiseSettlement(promptPromise);

      if (kind === 'permission') {
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: {
              id: 'perm_wait',
              sessionID: 'ses_1',
              permission: 'edit',
              patterns: ['AGENTS.md'],
              always: ['*'],
              metadata: {},
              tool: { messageID: 'msg_tool_wait', callID: 'call_wait' },
            },
          },
        });
      } else {
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'question.asked',
            properties: {
              id: 'question_wait',
              sessionID: 'ses_1',
              questions: [{ question: 'Continue?', header: 'Continue', options: [], multiple: false }],
            },
          },
        });
      }
      await flushTranscriptCommitMicrotasks();
      expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(1);

      await advanceTimersAndFlush(30_000);
      expect(outcome.status).toBe('pending');
      expect(client.sessionAbort).not.toHaveBeenCalled();

      releaseUserWait();
      await flushTranscriptCommitMicrotasks();
      if (kind === 'permission') {
        await expect.poll(() => client.permissionReply.mock.calls.length, { timeout: 500, interval: 25 }).toBe(1);
      } else {
        await expect.poll(() => client.questionReply.mock.calls.length, { timeout: 500, interval: 25 }).toBe(1);
      }
      await advanceTimersAndFlush(12_000);
      expect(outcome.status).toBe('rejected');
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
    } finally {
      releaseUserWait?.();
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('resets compaction guard state across turns', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let firstPromptPromise: Promise<void> | null = null;
    let secondPromptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({ localId: 'local-compaction-turn-1' });
      runtime = started.runtime;
      firstPromptPromise = started.promptPromise;
      const { client } = started;
      const firstOutcome = observePromiseSettlement(firstPromptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.compaction.started',
          properties: { sessionID: 'ses_1', id: 'compact_guard_1', reason: 'threshold' },
        },
      });
      await advanceTimersAndFlush(30_000);
      expect(firstOutcome.status).toBe('pending');
      expect(client.sessionAbort).not.toHaveBeenCalled();

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.error',
          properties: {
            sessionID: 'ses_1',
            error: { name: 'UnknownError', message: 'first turn failed' },
          },
        },
      });
      useCompletedProviderErrorInventory(client, {
        name: 'UnknownError',
        message: 'first turn failed',
      }, 'msg_first_turn_failed');
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } },
      });
      await expect(firstPromptPromise).rejects.toThrow('first turn failed');

      runtime.beginTurn();
      secondPromptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'second', localId: 'local-compaction-turn-2' });
      void secondPromptPromise.catch(() => undefined);
      await flushTranscriptCommitMicrotasks();
      expect(client.sessionPromptAsync.mock.calls.length).toBe(2);
      const secondOutcome = observePromiseSettlement(secondPromptPromise);

      await advanceTimersAndFlush(12_000);
      expect(secondOutcome.status).toBe('rejected');
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
    } finally {
      await runtime?.cancel().catch(() => {});
      await firstPromptPromise?.catch(() => undefined);
      await secondPromptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('treats session.next text reasoning and step events as guard activity', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({ localId: 'local-session-next-activity' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client } = started;
      const outcome = observePromiseSettlement(promptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.next.text.delta', properties: { sessionID: 'ses_1', messageID: 'msg_next_1', delta: 'A' } },
      });
      await advanceTimersAndFlush(9_000);
      expect(outcome.status).toBe('pending');

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.next.reasoning.delta', properties: { sessionID: 'ses_1', messageID: 'msg_next_1', delta: 'thinking' } },
      });
      await advanceTimersAndFlush(9_000);
      expect(outcome.status).toBe('pending');

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.next.step.started', properties: { sessionID: 'ses_1', id: 'step_1' } },
      });
      await advanceTimersAndFlush(9_000);
      expect(outcome.status).toBe('pending');

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.next.step.ended', properties: { sessionID: 'ses_1', id: 'step_1' } },
      });
      await advanceTimersAndFlush(12_000);
      expect(outcome.status).toBe('rejected');
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('treats session.next tool events as guard tool lifecycle', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({ localId: 'local-session-next-tool' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client } = started;
      const outcome = observePromiseSettlement(promptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.tool.called',
          properties: {
            sessionID: 'ses_1',
            messageID: 'msg_next_tool',
            callID: 'call_next_tool',
            tool: 'bash',
            input: {},
          },
        },
      });
      await advanceTimersAndFlush(30_000);
      expect(outcome.status).toBe('pending');
      expect(client.sessionAbort).not.toHaveBeenCalled();

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.tool.success',
          properties: {
            sessionID: 'ses_1',
            messageID: 'msg_next_tool',
            callID: 'call_next_tool',
            tool: 'bash',
            output: 'done',
          },
        },
      });
      await advanceTimersAndFlush(12_000);
      expect(outcome.status).toBe('rejected');
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('routes session.next retried through generic retry handling', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
      HAPPIER_OPENCODE_SERVER_RETRY_MAX_WAIT_MS: '60000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({ localId: 'local-session-next-retried' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session } = started;
      const outcome = observePromiseSettlement(promptPromise);

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.retried',
          properties: {
            sessionID: 'ses_1',
            attempt: 1,
            message: 'provider temporarily unavailable',
            next: Date.now() + 30_000,
          },
        },
      });
      await flushTranscriptCommitMicrotasks();

      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'message').filter((message) => /retry/i.test(String((message as { message?: unknown }).message ?? '')))).toHaveLength(1);

      await advanceTimersAndFlush(61_000);
      expect(outcome.status).toBe('rejected');
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('routes nested session.next retried usage-limit errors through fail-fast handling', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const started = await beginOpenCodePromptForTest({ localId: 'local-session-next-retried-usage' });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const { client, session } = started;

      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'session.next.retried',
          properties: {
            sessionID: 'ses_1',
            attempt: 1,
            error: { message: 'The usage limit has been reached' },
            next: Date.now() + 30_000,
          },
        },
      });

      await expect(promptPromise).rejects.toThrow(/usage limit/i);
      expect(client.sessionAbort).toHaveBeenCalledWith({ sessionId: 'ses_1' });
      expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'opencode',
        issue: expect.objectContaining({
          source: 'usage_limit',
          usageLimit: expect.objectContaining({
            resetAtMs: null,
            retryAfterMs: expect.any(Number),
          }),
        }),
      }));
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      vi.useRealTimers();
      await runtime?.reset().catch(() => {});
      restoreEnv();
    }
  });
});

describe('createOpenCodeServerRuntime managed-server generation recovery (Lane E)', () => {
  const buildIdentity = (generationKey: string): OpenCodeManagedServerIdentity => ({
    baseUrl: 'http://127.0.0.1:7777',
    pid: 4242,
    startedAtMs: 1,
    generationKey,
  });

  const toolHistoryMessage = (status: string, opts?: { messageId?: string; callId?: string; sessionId?: string; tool?: string }) => {
    const messageId = opts?.messageId ?? 'msg_tool';
    const callId = opts?.callId ?? 'call_x';
    const sessionId = opts?.sessionId ?? 'ses_1';
    const tool = opts?.tool ?? 'read';
    return {
      info: { id: messageId, role: 'assistant', sessionID: sessionId },
      parts: [{
        id: `part_${callId}`,
        type: 'tool',
        sessionID: sessionId,
        messageID: messageId,
        callID: callId,
        tool,
        state: { status, ...(status === 'completed' ? { output: 'done', input: {} } : { input: {} }) },
      }],
    };
  };

  const emitRunningTool = async (
    client: ReturnType<typeof createFakeClient>,
    opts?: { messageId?: string; callId?: string; sessionId?: string; tool?: string },
  ) => {
    const messageId = opts?.messageId ?? 'msg_tool';
    const callId = opts?.callId ?? 'call_x';
    const sessionId = opts?.sessionId ?? 'ses_1';
    const tool = opts?.tool ?? 'read';
    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'message.part.updated',
        properties: {
          part: {
            id: `part_${callId}`,
            type: 'tool',
            sessionID: sessionId,
            messageID: messageId,
            callID: callId,
            tool,
            state: { status: 'running', input: {} },
          },
        },
      },
    });
    await flushTranscriptCommitMicrotasks();
  };

  async function startGenerationRecoveryTurn() {
    const client = createFakeClient();
    const session = createFakeSession();
    const onThinkingChange = vi.fn();
    let capturedOnChange: ((change: OpenCodeManagedServerIdentityChange) => void) | null = null;
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange,
    }, {
      createClient: async (clientParams) => {
        capturedOnChange = clientParams.onManagedServerIdentityChanged ?? null;
        return client as unknown as OpenCodeServerRuntimeClient;
      },
    });
    await runtime.startOrLoad({});
    runtime.beginTurn();
    const promptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'hello', localId: 'local-gen' });
    void promptPromise.catch(() => undefined);
    await flushTranscriptCommitMicrotasks();
    return { client, session, runtime, promptPromise, getOnChange: () => capturedOnChange };
  }

  it('fails the active turn once with opencode_server_restarted_during_turn when a live-known tool stays non-terminal after a generation change', async () => {
    const { client, session, runtime, promptPromise, getOnChange } = await startGenerationRecoveryTurn();
    try {
      await emitRunningTool(client);
      // Replacement server reattaches durable history, but the tool is still `running` (orphaned).
      (client.sessionMessagesList as any).mockResolvedValue([toolHistoryMessage('running')]);
      client.__setManagedServerIdentity(buildIdentity('gen-B'));

      const onChange = getOnChange();
      expect(onChange).toBeTruthy();
      onChange?.({ previous: buildIdentity('gen-initial'), current: buildIdentity('gen-B'), reason: 'http_retry_ensure' });
      await flushTranscriptCommitMicrotasks();
      await flushTranscriptCommitMicrotasks();

      const restartTurnFailedCount = () =>
        (sentAgentMessagesOfType(session, 'turn_failed') as Array<{ code?: string }>)
          .filter((m) => m.code === OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE).length;
      const restartFailTurnCount = () =>
        ((session.sessionTurnLifecycle.failTurn as any).mock.calls as Array<[{ issue?: { code?: string } }]>)
          .filter((call) => call[0]?.issue?.code === OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE).length;
      // Fires EXACTLY once: a single user-visible turn_failed and a single failTurn persist, not
      // merely "at least once".
      expect(restartTurnFailedCount()).toBe(1);
      expect(restartFailTurnCount()).toBe(1);
      const failArg = (session.sessionTurnLifecycle.failTurn as any).mock.calls.at(-1)?.[0];
      expect(failArg?.issue?.code).toBe(OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE);
      expect(failArg?.issue?.source).toBe('stream_error');
      // No task_complete, no sessionAbort, no prompt replay.
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      expect(client.sessionAbort).not.toHaveBeenCalled();
      expect((client.sessionPromptAsync as any).mock.calls.length).toBe(1);
      await expect(promptPromise).rejects.toMatchObject({ code: OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE });

      // A SECOND generation change AFTER the turn already failed must NOT double-fail: the turn is
      // settled, so the supervisor sees no active turn and only clears orphaned work.
      client.__setManagedServerIdentity(buildIdentity('gen-C'));
      getOnChange()?.({ previous: buildIdentity('gen-B'), current: buildIdentity('gen-C'), reason: 'http_retry_ensure' });
      await flushTranscriptCommitMicrotasks();
      await flushTranscriptCommitMicrotasks();
      expect(restartTurnFailedCount()).toBe(1);
      expect(restartFailTurnCount()).toBe(1);
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('does not fail with the restart issue when the live-known tool reconciles terminal on the replacement server', async () => {
    const { client, session, runtime, getOnChange } = await startGenerationRecoveryTurn();
    try {
      await emitRunningTool(client);
      // Replacement server's durable history shows the tool completed: forward + continue.
      (client.sessionMessagesList as any).mockResolvedValue([toolHistoryMessage('completed')]);
      client.__setManagedServerIdentity(buildIdentity('gen-B'));

      getOnChange()?.({ previous: buildIdentity('gen-initial'), current: buildIdentity('gen-B'), reason: 'http_retry_ensure' });
      await flushTranscriptCommitMicrotasks();
      await flushTranscriptCommitMicrotasks();

      const turnFailed = sentAgentMessagesOfType(session, 'turn_failed') as Array<{ code?: string }>;
      expect(turnFailed.some((m) => m.code === OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE)).toBe(false);
      expect(client.sessionAbort).not.toHaveBeenCalled();
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('clears orphaned work without a user-visible failure when the generation changes with no active turn', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    let capturedOnChange: ((change: OpenCodeManagedServerIdentityChange) => void) | null = null;
    const getOnChange = () => capturedOnChange;
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async (clientParams) => {
        capturedOnChange = clientParams.onManagedServerIdentityChanged ?? null;
        return client as unknown as OpenCodeServerRuntimeClient;
      },
    });
    try {
      await runtime.startOrLoad({});
      client.__setManagedServerIdentity(buildIdentity('gen-B'));
      const onChange = getOnChange();
      expect(onChange).toBeTruthy();
      onChange?.({ previous: buildIdentity('gen-initial'), current: buildIdentity('gen-B'), reason: 'sse_reconnect_state_refresh' });
      await flushTranscriptCommitMicrotasks();

      expect(sentAgentMessagesOfType(session, 'turn_failed')).toHaveLength(0);
      expect(session.sessionTurnLifecycle.failTurn as any).not.toHaveBeenCalled();
    } finally {
      await runtime.reset().catch(() => {});
    }
  });

  it('does not count orphaned old-generation provider work as live when probing turn liveness (closes F4)', async () => {
    const { client, runtime, getOnChange } = await startGenerationRecoveryTurn();
    try {
      // session-next tool: tracked active but NOT live-known, so the supervisor will not fail the turn.
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.next.tool.started', properties: { sessionID: 'ses_1', callID: 'call_sn' } },
      });
      await flushTranscriptCommitMicrotasks();
      expect((await runtime.probeTurnLiveness()).active).toBe(true);

      // Generation advances; no live-known tools means no proactive failure — the turn stays active.
      (client.sessionMessagesList as any).mockResolvedValue([]);
      client.__setManagedServerIdentity(buildIdentity('gen-B'));
      getOnChange()?.({ previous: buildIdentity('gen-initial'), current: buildIdentity('gen-B'), reason: 'http_retry_ensure' });
      await flushTranscriptCommitMicrotasks();

      // The orphaned session-next work belongs to the replaced generation: not live for the new one.
      expect((await runtime.probeTurnLiveness()).active).toBe(false);
    } finally {
      await runtime.reset().catch(() => {});
    }
  });
});

describe('createOpenCodeServerRuntime origin-agnostic transcript projection (Lane H / S2)', () => {
  async function startSessionWithoutTurn() {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });
    await runtime.startOrLoad({});
    return { client, session, runtime };
  }

  const externalUserMessage = () => ({
    info: { id: 'msg_tui_user', role: 'user', sessionID: 'ses_1', time: { created: 10 } },
    parts: [{ id: 'p_u', type: 'text', text: 'hello from the TUI' }],
  });
  const externalAssistantMessage = () => ({
    info: { id: 'msg_tui_assistant', role: 'assistant', sessionID: 'ses_1', finish: 'stop', time: { created: 11, completed: 12 } },
    parts: [{ id: 'p_a', type: 'text', text: 'reply from OpenCode' }],
  });

  it('mirrors a TUI-originated user message and its assistant response exactly once and never re-enqueues it', async () => {
    const { client, session } = await startSessionWithoutTurn();
    (client.sessionMessagesList as any).mockResolvedValue([externalUserMessage(), externalAssistantMessage()]);

    // A TUI-authored assistant message materializes while no Happier turn is active.
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.updated', properties: { info: { id: 'msg_tui_assistant', role: 'assistant', sessionID: 'ses_1', finish: 'stop', time: { completed: 12 } } } },
    });
    await flushTranscriptCommitMicrotasks();
    await flushTranscriptCommitMicrotasks();

    const userCommits = (session.sendUserTextMessageCommitted as any).mock.calls;
    const assistantCommits = (session.sendAgentMessageCommitted as any).mock.calls;
    expect(userCommits).toHaveLength(1);
    expect(userCommits[0]?.[0]).toBe('hello from the TUI');
    expect(userCommits[0]?.[1]?.meta?.source).toBe('cli');
    expect(assistantCommits.some((c: any[]) => c?.[1]?.message === 'reply from OpenCode')).toBe(true);
    // Mirror-only: the imported user message is never sent back to OpenCode as a prompt.
    expect((client.sessionPromptAsync as any).mock.calls.length).toBe(0);

    // Re-emitting the same message must not duplicate (dedupe gate + deterministic import ids).
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.updated', properties: { info: { id: 'msg_tui_assistant', role: 'assistant', sessionID: 'ses_1', finish: 'stop', time: { completed: 12 } } } },
    });
    await flushTranscriptCommitMicrotasks();
    await flushTranscriptCommitMicrotasks();
    expect((session.sendUserTextMessageCommitted as any).mock.calls).toHaveLength(1);
  });

  it('keeps TUI-originated history message ids distinct by exact bytes', async () => {
    const { client, session } = await startSessionWithoutTurn();
    (client.sessionMessagesList as any).mockResolvedValue([
      externalUserMessage(),
      {
        info: { id: ' msg_tui_user\n', role: 'user', sessionID: 'ses_1', time: { created: 11 } },
        parts: [{ id: 'p_u_alias', type: 'text', text: 'hello from the exact alias' }],
      },
      externalAssistantMessage(),
    ]);

    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.updated', properties: { info: { id: 'msg_tui_assistant', role: 'assistant', sessionID: 'ses_1', finish: 'stop', time: { completed: 12 } } } },
    });
    await flushTranscriptCommitMicrotasks();
    await flushTranscriptCommitMicrotasks();

    expect((session.sendUserTextMessageCommitted as any).mock.calls.map((call: any[]) => call[0])).toEqual([
      'hello from the TUI',
      'hello from the exact alias',
    ]);

    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.updated', properties: { info: { id: 'msg_tui_assistant', role: 'assistant', sessionID: 'ses_1', finish: 'stop', time: { completed: 12 } } } },
    });
    await flushTranscriptCommitMicrotasks();
    await flushTranscriptCommitMicrotasks();

    expect((session.sendUserTextMessageCommitted as any).mock.calls.map((call: any[]) => call[0])).toEqual([
      'hello from the TUI',
      'hello from the exact alias',
    ]);
  });

  it('does not mirror an in-progress (non-terminal) assistant message', async () => {
    const { client, session } = await startSessionWithoutTurn();
    (client.sessionMessagesList as any).mockResolvedValue([
      externalUserMessage(),
      // Assistant has no completed time -> not settled.
      { info: { id: 'msg_partial', role: 'assistant', sessionID: 'ses_1' }, parts: [{ id: 'p', type: 'text', text: 'partial...' }] },
    ]);

    await client.__emit({
      directory: '/tmp',
      payload: { type: 'message.updated', properties: { info: { id: 'msg_tui_user', role: 'user', sessionID: 'ses_1' } } },
    });
    await flushTranscriptCommitMicrotasks();
    await flushTranscriptCommitMicrotasks();

    expect((session.sendUserTextMessageCommitted as any).mock.calls).toHaveLength(1);
    const assistantCommits = (session.sendAgentMessageCommitted as any).mock.calls;
    expect(assistantCommits.some((c: any[]) => typeof c?.[1]?.message === 'string' && String(c[1].message).includes('partial'))).toBe(false);
  });
});

describe('createOpenCodeServerRuntime — connected-service broker preflight (fail-closed)', () => {
  async function writeUsableDaemonState(path: string): Promise<void> {
    await writeFile(path, JSON.stringify({
      httpPort: 1234,
      connectedServiceBrokerRefreshToken: 'broker-refresh-token',
    }), 'utf8');
  }

  function buildConnectedEnv(overrides: Readonly<{
    brokered?: boolean;
    daemonStatePath?: string;
    brokerLoadNonce?: string;
  }>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      [OPENCODE_CONNECTED_SERVICE_SELECTION_IDENTITY_ENV]: 'opencode|connected|openai-codex:primary:',
    };
    // Always control the broker inputs explicitly so the verdict is deterministic regardless of
    // the ambient process env.
    delete env[OPEN_CODE_BROKER_SELECTIONS_ENV];
    delete env[OPEN_CODE_BROKER_STATE_PATH_ENV];
    delete env[OPEN_CODE_BROKER_LOAD_NONCE_ENV];
    if (overrides.brokered) {
      env[OPEN_CODE_BROKER_SELECTIONS_ENV] = serializeOpenCodeBrokerSelections({
        openai: { serviceId: 'openai-codex', profileId: 'primary', accountId: null, planType: null },
      });
    }
    if (typeof overrides.daemonStatePath === 'string') {
      env[OPEN_CODE_BROKER_STATE_PATH_ENV] = overrides.daemonStatePath;
    }
    if (typeof overrides.brokerLoadNonce === 'string') {
      env[OPEN_CODE_BROKER_LOAD_NONCE_ENV] = overrides.brokerLoadNonce;
    }
    return env;
  }

  function startConnectedRuntime(
    env: NodeJS.ProcessEnv,
    opts: Readonly<{ emitServerConnectedOnSubscribe?: boolean }> = {},
  ) {
    const client = createFakeClient(opts);
    const session = mirrorLifecycleMarkersForTest(createFakeSession());
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      env,
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });
    return { client, session, runtime };
  }

  it('reuses the actual managed-server generation nonce for a second connected session preflight', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-opencode-runtime-broker-reuse-home-'));
    const daemonStatePath = join(home, 'daemon.state.json');
    const managedStatePath = join(home, 'opencode', 'managed-server-reuse-test.json');
    const brokerSelections = serializeOpenCodeBrokerSelections({
      openai: { serviceId: 'openai-codex', profileId: 'primary', accountId: null, planType: null },
    });
    const restoreHome = withEnvForTest({
      HAPPIER_HOME_DIR: home,
      HAPPIER_OPENCODE_SERVER_STATE_PATH: managedStatePath,
      [OPENCODE_CONNECTED_SERVICE_SELECTION_IDENTITY_ENV]: 'opencode|connected|openai-codex:primary:',
      [OPEN_CODE_BROKER_SELECTIONS_ENV]: brokerSelections,
      [OPEN_CODE_BROKER_STATE_PATH_ENV]: daemonStatePath,
      [OPEN_CODE_BROKER_LOAD_NONCE_ENV]: undefined,
    });
    reloadConfiguration();
    await writeUsableDaemonState(daemonStatePath);
    await ensureOpenCodeBrokerPluginAssets({ providers: ['openai'], happyHomeDir: configuration.happyHomeDir });

    const actualSpawnNonce = 'managed-generation-nonce';
    let managedState: SharedManagedOpenCodeServerState | null = null;
    const startServer = vi.fn(async (params?: {
      onSpawned?: (started: Readonly<{
        baseUrl: string;
        pid: number;
        brokerLoadNonce?: string;
      }>) => void | Promise<void>;
    }) => {
      const started = {
        baseUrl: 'http://127.0.0.1:7777',
        pid: 4242,
        brokerLoadNonce: actualSpawnNonce,
      } as const;
      await params?.onSpawned?.(started);
      return started;
    });
    const deps = {
      withLock: async <T>(fn: () => Promise<T>) => await fn(),
      readState: vi.fn(async () => managedState),
      writeState: vi.fn(async (state: SharedManagedOpenCodeServerState) => {
        managedState = state;
      }),
      isPidAlive: vi.fn(() => true),
      probeHealth: vi.fn(async () => true),
      startServer,
      currentLaunchFingerprint: 'connected-openai-primary',
      nowMs: () => 5,
    };

    try {
      const first = await resolveSharedManagedOpenCodeServerBaseUrl(deps);
      expect(first).toEqual({
        baseUrl: 'http://127.0.0.1:7777',
        didStart: true,
        brokerLoadNonce: actualSpawnNonce,
      });
      expect(managedState).toEqual(expect.objectContaining({ brokerLoadNonce: actualSpawnNonce }));

      const second = await resolveSharedManagedOpenCodeServerBaseUrl(deps);
      expect(second).toEqual({
        baseUrl: 'http://127.0.0.1:7777',
        didStart: false,
        brokerLoadNonce: actualSpawnNonce,
      });
      expect(startServer).toHaveBeenCalledTimes(1);

      const launchEnvFingerprint = resolveOpenCodeManagedServerLaunchFingerprint({
        baseEnv: process.env,
        xdgRootDir: null,
        isolateConfig: false,
      });
      const persistedManagedState = deps.writeState.mock.calls.at(-1)?.[0];
      if (!persistedManagedState) throw new Error('Expected the first managed OpenCode spawn to persist state');
      await writeFile(managedStatePath, JSON.stringify({
        ...persistedManagedState,
        pid: process.pid,
        startedAtMs: Date.now(),
        launchEnvFingerprint,
      }), 'utf8');
      const healthFetch = vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === 'http://127.0.0.1:7777/api/health') {
          return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
        }
        if (url === 'http://127.0.0.1:7777/global/health') {
          return new Response(JSON.stringify({ healthy: true, version: 'test' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error(`Unexpected OpenCode client request in broker reuse test: ${url}`);
      });
      vi.stubGlobal('fetch', healthFetch as unknown as typeof fetch);
      const env = buildConnectedEnv({ brokered: true, daemonStatePath });
      const productionClient = await createOpenCodeServerRuntimeClient({
        directory: '/tmp',
        env,
        messageBuffer: new MessageBuffer(),
      });
      await productionClient.dispose();
      expect(env[OPEN_CODE_BROKER_LOAD_NONCE_ENV]).toBe(actualSpawnNonce);

      mockQueryDaemonOpenCodeBrokerLoadHandshake.mockImplementation(
        async (_selectionIdentity: string, loadNonce: string) => loadNonce === actualSpawnNonce,
      );
      const { client, runtime } = startConnectedRuntime(env);

      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'hello reused broker', localId: 'local-broker-reused-generation' });
      void promptPromise.catch(() => undefined);

      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      expect(mockQueryDaemonOpenCodeBrokerLoadHandshake).toHaveBeenCalledWith(
        'opencode|connected|openai-codex:primary:',
        actualSpawnNonce,
        ['openai'],
        '1',
        'opencode_managed_server',
      );

      await runtime.cancel().catch(() => {});
      await promptPromise.catch(() => undefined);
      await runtime.reset().catch(() => {});
    } finally {
      mockQueryDaemonOpenCodeBrokerLoadHandshake.mockReset();
      vi.unstubAllGlobals();
      restoreHome();
      reloadConfiguration();
    }
  });

  it('waits for server.connected before evaluating connected broker readiness for the first prompt', async () => {
    const env = buildConnectedEnv({ brokered: true });
    const { client, session, runtime } = startConnectedRuntime(env, { emitServerConnectedOnSubscribe: false });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const promptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'hello', localId: 'local-broker-preflight-after-connected' });
    void promptPromise.catch(() => undefined);
    const outcome = observePromiseSettlement(promptPromise);

    await flushTranscriptCommitMicrotasks();

    expect(client.sessionPromptAsync).not.toHaveBeenCalled();
    expect(outcome.status).toBe('pending');
    expect(session.sessionTurnLifecycle.failTurn).not.toHaveBeenCalled();
    expect(sentAgentMessagesOfType(session, 'turn_failed')).toHaveLength(0);

    await client.__emit({
      directory: '/tmp',
      payload: { type: 'server.connected', properties: {} },
    });

    await expect(promptPromise).rejects.toThrow();
    expect(client.sessionPromptAsync).not.toHaveBeenCalled();
    expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode',
      issue: expect.objectContaining({
        code: OPENCODE_CONNECTED_AUTH_NOT_MATERIALIZED_CODE,
      }),
    }));
  });

  it('does not forward a prompt when the turn is cancelled while broker preflight is pending', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-opencode-runtime-broker-home-'));
    const restoreHome = withEnvForTest({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    const daemonStatePath = join(home, 'daemon.state.json');
    await writeUsableDaemonState(daemonStatePath);
    await ensureOpenCodeBrokerPluginAssets({ providers: ['openai'], happyHomeDir: configuration.happyHomeDir });

    let resolveHandshake!: (ready: boolean) => void;
    mockQueryDaemonOpenCodeBrokerLoadHandshake.mockImplementation(
      () => new Promise<boolean>((resolve) => {
        resolveHandshake = resolve;
      }),
    );

    const env = buildConnectedEnv({
      brokered: true,
      daemonStatePath,
      brokerLoadNonce: 'managed-generation-nonce',
    });
    const { client, runtime } = startConnectedRuntime(env);

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'hello while broker readiness is pending', localId: 'local-broker-preflight-cancelled' });
      void promptPromise.catch(() => undefined);
      const outcome = observePromiseSettlement(promptPromise);

      await expect.poll(() => mockQueryDaemonOpenCodeBrokerLoadHandshake.mock.calls.length).toBe(1);
      expect(outcome.status).toBe('pending');
      expect(client.sessionPromptAsync).not.toHaveBeenCalled();

      await runtime.cancel();
      resolveHandshake(true);
      await flushTranscriptCommitMicrotasks();

      await expect.poll(() => outcome.status).toBe('rejected');
      expect(client.sessionPromptAsync).not.toHaveBeenCalled();
    } finally {
      mockQueryDaemonOpenCodeBrokerLoadHandshake.mockReset();
      await runtime.reset().catch(() => {});
      restoreHome();
      reloadConfiguration();
    }
  });

  it('fails the turn closed for a connected brokered session when the broker is not ready, never forwarding the prompt to OpenCode', async () => {
    // Brokered provider present but no daemon-state bridge path => preflight is not ready.
    const env = buildConnectedEnv({ brokered: true });
    const { client, session, runtime } = startConnectedRuntime(env);

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const promptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'hello', localId: 'local-broker-preflight-not-ready' });

    const promptError = await promptPromise.then(
      () => null,
      (error: unknown) => error,
    );
    expect(promptError).toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
    expect(promptError).toMatchObject({
      reason: 'provider_unavailable_before_acceptance',
    });

    // Fail-closed: the prompt must NEVER be forwarded to OpenCode (no native/upstream fallback).
    expect(client.sessionPromptAsync).not.toHaveBeenCalled();

    // The turn is failed with the canonical auth-materialization issue code.
    expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode',
      issue: expect.objectContaining({
        code: OPENCODE_CONNECTED_AUTH_NOT_MATERIALIZED_CODE,
        status: 'failed',
        scope: 'primary_session',
      }),
    }));
    const failedMarkers = sentAgentMessagesOfType(session, 'turn_failed');
    expect(failedMarkers.length).toBe(1);
    expect((failedMarkers[0] as { code?: string }).code).toBe(OPENCODE_CONNECTED_AUTH_NOT_MATERIALIZED_CODE);
    expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

    await runtime.reset().catch(() => {});
  });

  it('does not run the broker preflight for a native session (proceeds to send the prompt)', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env[OPENCODE_CONNECTED_SERVICE_SELECTION_IDENTITY_ENV];
    const { client, runtime } = startConnectedRuntime(env);

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const promptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'hello', localId: 'local-broker-preflight-native' });
    void promptPromise.catch(() => undefined);

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    await runtime.cancel().catch(() => {});
    await promptPromise.catch(() => undefined);
    await runtime.reset().catch(() => {});
  });

  it('treats a connected direct-API-key session (no brokered provider) as ready and proceeds', async () => {
    const env = buildConnectedEnv({ brokered: false });
    const { client, runtime } = startConnectedRuntime(env);

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const promptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'hello', localId: 'local-broker-preflight-direct-key' });
    void promptPromise.catch(() => undefined);

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    await runtime.cancel().catch(() => {});
    await promptPromise.catch(() => undefined);
    await runtime.reset().catch(() => {});
  });

  it('rechecks connected broker readiness after runtime reset instead of reusing a previous ready verdict', async () => {
    const env = buildConnectedEnv({ brokered: false });
    const firstClient = createFakeClient();
    const secondClient = createFakeClient();
    const clients = [firstClient, secondClient];
    const session = mirrorLifecycleMarkersForTest(createFakeSession());
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      env,
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => {
        const next = clients.shift();
        if (!next) throw new Error('No fake OpenCode client available');
        return next as unknown as OpenCodeServerRuntimeClient;
      },
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const firstPrompt = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'hello direct key', localId: 'local-direct-key-before-reset' });
    void firstPrompt.catch(() => undefined);

    await expect.poll(() => firstClient.sessionPromptAsync.mock.calls.length).toBe(1);
    await runtime.cancel().catch(() => {});
    await firstPrompt.catch(() => undefined);
    await runtime.reset().catch(() => {});

    env[OPEN_CODE_BROKER_SELECTIONS_ENV] = serializeOpenCodeBrokerSelections({
      openai: { serviceId: 'openai-codex', profileId: 'primary', accountId: null, planType: null },
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const secondPrompt = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'hello brokered', localId: 'local-brokered-after-reset' });

    await expect(secondPrompt).rejects.toThrow();
    expect(secondClient.sessionPromptAsync).not.toHaveBeenCalled();
    expect(session.sessionTurnLifecycle.failTurn).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode',
      issue: expect.objectContaining({
        code: OPENCODE_CONNECTED_AUTH_NOT_MATERIALIZED_CODE,
      }),
    }));

    await runtime.reset().catch(() => {});
  });
});

describe('buildOpenCodeRetryStatusError', () => {
  it('keeps a plain rate-limit retry transient and names allowance retries only from structured reasons or usage-limit text', () => {
    // OpenCode v1.19.6 `session/retry.ts:99-144` marks the Zen free tier `free_tier_limit` and the
    // Go allowance `account_rate_limit`; a retry whose text only says "rate limit" is a throttle
    // OpenCode itself is waiting out, not an exhausted account (sol S1 F3).
    expect(buildOpenCodeRetryStatusError({ type: 'retry', message: 'Rate limit exceeded', attempt: 1 }).name)
      .toBe('OpenCodeRetryStatusError');
    expect(buildOpenCodeRetryStatusError({
      type: 'retry',
      message: 'Rate limit exceeded',
      action: { reason: 'account_rate_limit' },
    }).name).toBe('GoUsageLimitError');
    expect(buildOpenCodeRetryStatusError({
      type: 'retry',
      message: 'Free tier exhausted',
      action: { reason: 'free_tier_limit' },
    }).name).toBe('FreeUsageLimitError');
    expect(buildOpenCodeRetryStatusError({ type: 'retry', message: 'Usage limit reached for today' }).name)
      .toBe('FreeUsageLimitError');
  });
});

describe('createOpenCodeServerRuntime V2 in-flight steer pump, availability gating, and multi-message reconciliation', () => {
  it('starts the active-turn pending pump once prompt_async dispatches and gates steerability during permissions', async () => {
    const client = createFakeClient();
    let agentState: AgentState = { requests: {}, completedRequests: {} };
    const session = { ...createFakeSession(), getAgentStateSnapshot: () => agentState };
    const permissionSession = createMutableApiSessionClientFixture({
      overrides: {
        sessionId: session.sessionId,
        getAgentStateSnapshot: () => agentState,
        updateAgentState: async (updater) => {
          agentState = updater(agentState);
        },
        updateAgentStateRequestSettlement: async (updater) => {
          agentState = updater(agentState);
        },
      },
    });
    const permissionHandler = new ProviderEnforcedPermissionHandler(permissionSession, { logPrefix: '[Test]' });
    const respondToPermission = (payload: unknown) => permissionSession.rpcHandlerManager.invokeLocal('permission', payload);
    const availabilityEvents: boolean[] = [];
    const pumpSignals: AbortSignal[] = [];
    let resolvePumpStarted!: () => void;
    const pumpStarted = new Promise<void>((resolve) => {
      resolvePumpStarted = resolve;
    });

    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      onThinkingChange: vi.fn(),
      pendingQueue: {
        drainPending: vi.fn(async () => ({ materialized: 0, stoppedReason: 'no_pending' as const })),
        pumpPendingWhileActive: vi.fn(async ({ abortSignal }) => {
          pumpSignals.push(abortSignal);
          if (pumpSignals.length === 1) resolvePumpStarted();
          await new Promise<void>((resolve) => {
            if (abortSignal.aborted) {
              resolve();
              return;
            }
            abortSignal.addEventListener('abort', () => resolve(), { once: true });
          });
        }),
        drainAfterStartOrLoad: true,
      },
      onInFlightSteerAvailabilityChange: (available) => {
        availabilityEvents.push(available);
      },
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    expect(runtime.supportsInFlightSteer()).toBe(false);
    expect(runtime.canSteerPrompt()).toBe(false);

    await runtime.startOrLoad({});
    expect(runtime.supportsInFlightSteer()).toBe(true);
    expect(runtime.canSteerPrompt()).toBe(false);
    expect(availabilityEvents).toEqual([false]);

    runtime.beginTurn();
    expect(runtime.canSteerPrompt()).toBe(false);

    let resolvePromptAsync!: () => void;
    client.sessionPromptAsync.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolvePromptAsync = resolve;
    }));
    const promptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'initial turn prompt', localId: 'local-initial-steer-pump' });
    void promptPromise.catch(() => undefined);

    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    expect(runtime.canSteerPrompt()).toBe(false);

    resolvePromptAsync();
    await pumpStarted;
    expect(runtime.canSteerPrompt()).toBe(true);
    expect(availabilityEvents).toEqual([false, true]);
    expect(pumpSignals).toHaveLength(1);
    expect(pumpSignals[0]?.aborted).toBe(false);

    // Asking a permission pauses steerability, aborts the active-turn pump, and refuses direct steer calls.
    await client.__emit({
      directory: '/tmp',
      payload: {
        type: 'permission.asked',
        properties: {
          id: 'perm_1',
          sessionID: 'ses_1',
          permission: 'bash',
          patterns: ['ls'],
          always: [],
          metadata: {},
        },
      },
    });
    await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_1');
    expect(runtime.canSteerPrompt()).toBe(false);
    expect(pumpSignals[0]?.aborted).toBe(true);
    expect(availabilityEvents).toEqual([false, true, false]);

    const rejectedHook = vi.fn();
    await expect(runtime.steerPrompt('too early during permission', {
      localId: 'local-blocked-perm',
      onProviderPromptRejected: rejectedHook,
    })).rejects.toThrow(/not currently steerable/i);
    expect(rejectedHook).toHaveBeenCalledTimes(1);

    // Answering the permission through the real RPC boundary re-opens steerability and restarts the active-turn pump.
    await respondToPermission({ id: 'perm_1', approved: true, decision: 'approved' });
    await expect.poll(() => runtime.canSteerPrompt()).toBe(true);
    expect(pumpSignals).toHaveLength(2);
    expect(availabilityEvents).toEqual([false, true, false, true]);

    await runtime.cancel();
    await promptPromise.catch(() => undefined);
    expect(runtime.canSteerPrompt()).toBe(false);
    expect(pumpSignals[1]?.aborted).toBe(true);
    expect(availabilityEvents).toEqual([false, true, false, true, false]);
    await runtime.reset();
  });

  it('calls onProviderPromptRejected when OpenCode refuses a steer with a 4xx HTTP error', async () => {
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest();
    try {
      client.sessionPromptAsync.mockRejectedValueOnce(
        new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'),
      );
      const onProviderPromptRejected = vi.fn();
      const onProviderPromptAccepted = vi.fn();
      await expect(runtime.steerPrompt('steer rejected by server', {
        localId: 'local-409-steer',
        onProviderPromptRejected,
        onProviderPromptAccepted,
      })).rejects.toThrow(/409/);
      expect(onProviderPromptRejected).toHaveBeenCalledTimes(1);
      expect(onProviderPromptAccepted).not.toHaveBeenCalled();
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('reconciles steered multi-message turns on idle without tripping single-terminal ambiguity or stale pre-steer completions', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'first step', localId: 'local-turn-u1' });
      void promptPromise.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      const u1MessageId = readOpenCodePromptAsyncCall(client, 0).messageId;
      expect(u1MessageId).toBeTruthy();

      // First assistant message finishes before the user steers.
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a1',
        finish: 'stop',
        extraInfo: { parentID: u1MessageId, time: { created: 100, completed: 110 } },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_a1', partID: 'part_a1', partType: 'text', delta: 'First reply' },
        },
      });

      // Now user steers mid-turn before idle completes.
      await runtime.steerPrompt('second steered instruction', { localId: 'local-turn-u2' });
      const u2MessageId = readOpenCodePromptAsyncCall(client, 1).messageId;
      expect(u2MessageId).toBeTruthy();
      expect(u2MessageId).not.toBe(u1MessageId);

      // Premature idle before msg_a2 exists must NOT falsely complete on stale msg_a1.
      const outcome = observePromiseSettlement(promptPromise);
      client.sessionMessagesList.mockResolvedValue([
        { info: { id: u1MessageId, role: 'user', sessionID: 'ses_1', time: { created: 99 } }, parts: [{ type: 'text', text: 'first step' }] },
        { info: { id: 'msg_a1', role: 'assistant', parentID: u1MessageId, sessionID: 'ses_1', finish: 'stop', time: { created: 100, completed: 110 } }, parts: [{ type: 'text', text: 'First reply' }] },
        { info: { id: u2MessageId, role: 'user', sessionID: 'ses_1', time: { created: 120 } }, parts: [{ type: 'text', text: 'second steered instruction' }] },
      ]);
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await flushTranscriptCommitMicrotasks();
      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

      // Now authoritative inventory has BOTH a1 (under u1) and a2 (under u2), simulating missed SSE for a2.
      client.sessionMessagesList.mockResolvedValue([
        { info: { id: u1MessageId, role: 'user', sessionID: 'ses_1', time: { created: 99 } }, parts: [{ type: 'text', text: 'first step' }] },
        { info: { id: 'msg_a1', role: 'assistant', parentID: u1MessageId, sessionID: 'ses_1', finish: 'stop', time: { created: 100, completed: 110 } }, parts: [{ type: 'text', text: 'First reply' }] },
        { info: { id: u2MessageId, role: 'user', sessionID: 'ses_1', time: { created: 120 } }, parts: [{ type: 'text', text: 'second steered instruction' }] },
        { info: { id: 'msg_a2', role: 'assistant', parentID: u2MessageId, sessionID: 'ses_1', finish: 'stop', time: { created: 130, completed: 140 } }, parts: [{ type: 'text', text: 'Steered follow-up reply' }] },
      ]);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      const committed = getCommittedTranscriptRows(session, { type: 'message' });
      expect(committed.some((row) => row.body.message === 'Steered follow-up reply')).toBe(true);
      expect(session.sendAgentMessage).toHaveBeenCalledWith('opencode', expect.objectContaining({ type: 'task_complete' }));
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('does not falsely settle a steered turn on stale pre-steer assistant completion before the steered reply arrives', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'first step', localId: 'local-stale-u1' });
      const outcome = observePromiseSettlement(promptPromise);
      void promptPromise.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      const u1MessageId = readOpenCodePromptAsyncCall(client, 0).messageId;
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a1',
        finish: 'stop',
        extraInfo: { parentID: u1MessageId, time: { created: 100, completed: 110 } },
      });

      await runtime.steerPrompt('wait for new answer', { localId: 'local-stale-u2' });
      const u2MessageId = readOpenCodePromptAsyncCall(client, 1).messageId;

      client.sessionMessagesList.mockResolvedValue([
        { info: { id: u1MessageId, role: 'user', sessionID: 'ses_1', time: { created: 99 } }, parts: [{ type: 'text', text: 'first step' }] },
        { info: { id: 'msg_a1', role: 'assistant', parentID: u1MessageId, sessionID: 'ses_1', finish: 'stop', time: { created: 100, completed: 110 } }, parts: [{ type: 'text', text: 'First reply' }] },
        { info: { id: u2MessageId, role: 'user', sessionID: 'ses_1', time: { created: 120 } }, parts: [{ type: 'text', text: 'wait for new answer' }] },
      ]);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await flushTranscriptCommitMicrotasks();
      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

      // Now the steered reply arrives and finishes.
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a2',
        finish: 'stop',
        extraInfo: { parentID: u2MessageId, time: { created: 130, completed: 140 } },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_a2', partID: 'part_a2', partType: 'text', delta: 'Fresh steered reply' },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('preserves steered completion evidence arriving during steer HTTP wait and rolls back markers on 4xx rejection', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'first step', localId: 'local-in-flight-steer-race-u1' });
      const outcome = observePromiseSettlement(promptPromise);
      void promptPromise.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      const u1MessageId = readOpenCodePromptAsyncCall(client, 0).messageId;

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a1',
        finish: 'stop',
        extraInfo: { parentID: u1MessageId, time: { created: 100, completed: 110 } },
      });

      // Steer #1 finishes over SSE BEFORE the steer HTTP call resolves; its completion must survive.
      let resolveSteerRequest!: () => void;
      client.sessionPromptAsync.mockImplementationOnce(
        (opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return new Promise<void>((resolve) => {
            resolveSteerRequest = resolve;
          });
        },
      );
      const steerPromise = runtime.steerPrompt('fast steered instruction', { localId: 'local-race-u2' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);
      const u2MessageId = readOpenCodePromptAsyncCall(client, 1).messageId;

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a2',
        finish: 'stop',
        extraInfo: { parentID: u2MessageId, time: { created: 120, completed: 130 } },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_a2', partID: 'part_a2', partType: 'text', delta: 'Fast steered reply' },
        },
      });

      resolveSteerRequest();
      await steerPromise;

      // Steer #2 is rejected with 409; pre-steer completion evidence from msg_a2 must be restored.
      client.sessionPromptAsync.mockRejectedValueOnce(
        new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'),
      );
      await expect(runtime.steerPrompt('rejected late steer', { localId: 'local-race-u3' })).rejects.toThrow(/409/);

      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await expect(promptPromise).resolves.toBeUndefined();
      expect(outcome.status).toBe('resolved');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('ignores late live completion updates for pre-steer assistant messages while awaiting the steered reply', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'first step', localId: 'local-late-live-u1' });
      const outcome = observePromiseSettlement(promptPromise);
      void promptPromise.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      const u1MessageId = readOpenCodePromptAsyncCall(client, 0).messageId;

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a1',
        completed: null,
        extraInfo: { parentID: u1MessageId, time: { created: 100 } },
      });

      await runtime.steerPrompt('steered instruction', { localId: 'local-late-live-u2' });
      const u2MessageId = readOpenCodePromptAsyncCall(client, 1).messageId;

      // Late live terminal update for msg_a1 (parentID = u1) arrives before msg_a2; it must NOT clear the steer guard.
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a1',
        finish: 'stop',
        extraInfo: { parentID: u1MessageId, time: { created: 100, completed: 115 } },
      });
      client.sessionMessagesList.mockResolvedValue([
        { info: { id: u1MessageId, role: 'user', sessionID: 'ses_1', time: { created: 99 } }, parts: [{ type: 'text', text: 'first step' }] },
        { info: { id: 'msg_a1', role: 'assistant', parentID: u1MessageId, sessionID: 'ses_1', finish: 'stop', time: { created: 100, completed: 115 } }, parts: [{ type: 'text', text: 'Old reply' }] },
        { info: { id: u2MessageId, role: 'user', sessionID: 'ses_1', time: { created: 120 } }, parts: [{ type: 'text', text: 'steered instruction' }] },
      ]);
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await flushTranscriptCommitMicrotasks();
      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

      // Now the steered reply msg_a2 completes and settles the turn.
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a2',
        finish: 'stop',
        extraInfo: { parentID: u2MessageId, time: { created: 130, completed: 140 } },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_a2', partID: 'part_a2', partType: 'text', delta: 'Steered answer' },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('preserves session.idle and original reply completion arriving while a rejected 4xx steer request is in flight', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'first step', localId: 'local-409-idle-u1' });
      void promptPromise.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      const u1MessageId = readOpenCodePromptAsyncCall(client, 0).messageId;

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a1',
        completed: null,
        extraInfo: { parentID: u1MessageId, time: { created: 100 } },
      });

      let rejectSteerRequest!: (error: Error) => void;
      client.sessionPromptAsync.mockImplementationOnce(
        () => new Promise<void>((_resolve, reject) => {
          rejectSteerRequest = reject;
        }),
      );
      const steerPromise = runtime.steerPrompt('late steer', { localId: 'local-409-idle-u2' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);

      // Original reply finishes AND session.idle arrives BEFORE the steer POST rejects with 409.
      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a1',
        finish: 'stop',
        extraInfo: { parentID: u1MessageId, time: { created: 100, completed: 115 } },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_a1', partID: 'part_a1', partType: 'text', delta: 'Original done' },
        },
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      rejectSteerRequest(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'));
      await expect(steerPromise).rejects.toThrow(/409/);

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('recovers unstreamed earlier replies alongside steered completion and ignores pre-steer errors while awaiting steer', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'first step', localId: 'local-recover-a1-u1' });
      const outcome = observePromiseSettlement(promptPromise);
      void promptPromise.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      const u1MessageId = readOpenCodePromptAsyncCall(client, 0).messageId;

      await runtime.steerPrompt('steered step', { localId: 'local-recover-a1-u2' });
      const u2MessageId = readOpenCodePromptAsyncCall(client, 1).messageId;

      // History temporarily has only U1's earlier provider error (not observed at steer time) and lacks U2; must NOT fail the turn.
      client.sessionMessagesList.mockResolvedValue([
        { info: { id: u1MessageId, role: 'user', sessionID: 'ses_1', time: { created: 99 } }, parts: [{ type: 'text', text: 'first step' }] },
        { info: { id: 'msg_e1', role: 'assistant', parentID: u1MessageId, sessionID: 'ses_1', error: { message: 'transient fail' }, time: { created: 100, completed: 105 } }, parts: [] },
      ]);
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await flushTranscriptCommitMicrotasks();
      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

      // Now history has U1 -> A1 (unstreamed) + U2 -> A2 (terminal); BOTH A1 and A2 must be projected.
      client.sessionMessagesList.mockResolvedValue([
        { info: { id: u1MessageId, role: 'user', sessionID: 'ses_1', time: { created: 99 } }, parts: [{ type: 'text', text: 'first step' }] },
        { info: { id: 'msg_a1', role: 'assistant', parentID: u1MessageId, sessionID: 'ses_1', finish: 'stop', time: { created: 106, completed: 110 } }, parts: [{ type: 'text', text: 'Unstreamed earlier reply' }] },
        { info: { id: u2MessageId, role: 'user', sessionID: 'ses_1', time: { created: 120 } }, parts: [{ type: 'text', text: 'steered step' }] },
        { info: { id: 'msg_a2', role: 'assistant', parentID: u2MessageId, sessionID: 'ses_1', finish: 'stop', time: { created: 130, completed: 140 } }, parts: [{ type: 'text', text: 'Final steered reply' }] },
      ]);
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      const committed = getCommittedTranscriptRows(session, { type: 'message' });
      expect(committed.some((row) => row.body.message === 'Unstreamed earlier reply')).toBe(true);
      expect(committed.some((row) => row.body.message === 'Final steered reply')).toBe(true);
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('replays deferred steer completion after a nested 409-rejected steer without requiring history read', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const availabilityEvents: boolean[] = [];
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
      onInFlightSteerAvailabilityChange: (available) => {
        availabilityEvents.push(available);
      },
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'first step', localId: 'local-nested-u1' });
      void promptPromise.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

      // U2 is accepted cleanly.
      await runtime.steerPrompt('second step', { localId: 'local-nested-u2' });
      const u2MessageId = readOpenCodePromptAsyncCall(client, 1).messageId;

      // U3 starts, and while U3 is in flight, U2's reply finishes AND session.idle arrives.
      let rejectU3!: (error: Error) => void;
      client.sessionPromptAsync.mockImplementationOnce(
        () => new Promise<void>((_resolve, reject) => {
          rejectU3 = reject;
        }),
      );
      const u3Promise = runtime.steerPrompt('third step', { localId: 'local-nested-u3' });
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(3);

      await emitAssistantMessageUpdated(client, {
        messageId: 'msg_a2',
        finish: 'stop',
        extraInfo: { parentID: u2MessageId, time: { created: 120, completed: 130 } },
      });
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'message.part.delta',
          properties: { sessionID: 'ses_1', messageID: 'msg_a2', partID: 'part_a2', partType: 'text', delta: 'U2 completed' },
        },
      });
      // History stays empty so resolution MUST come from replaying deferred U2 completion, not history read.
      client.sessionMessagesList.mockResolvedValue([]);
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      rejectU3(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'));
      await expect(u3Promise).rejects.toThrow(/409/);

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('throws ProviderPromptSubmissionUnconfirmedError and invalidates capability cache on non-4xx steer transport failure', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const availabilityEvents: boolean[] = [];
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
      onInFlightSteerAvailabilityChange: (available) => {
        availabilityEvents.push(available);
      },
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const promptPromise = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'hello', localId: 'local-uncertain-base' });
    void promptPromise.catch(() => undefined);
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    try {
      client.sessionPromptAsync.mockRejectedValueOnce(new Error('fetch failed'));
      const onProviderPromptRejected = vi.fn();
      const onProviderPromptAccepted = vi.fn();
      const steerErr = await runtime.steerPrompt('uncertain steer', {
        localId: 'local-uncertain-1',
        onProviderPromptRejected,
        onProviderPromptAccepted,
      }).then(() => null, (err: unknown) => err);
      expect(steerErr).toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);
      expect(onProviderPromptRejected).not.toHaveBeenCalled();
      expect(onProviderPromptAccepted).not.toHaveBeenCalled();

      // Next busy observation re-emits availability (repairing any corrective bounce write).
      const beforeCount = availabilityEvents.length;
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
      });
      await expect.poll(() => availabilityEvents.length).toBeGreaterThan(beforeCount);
      expect(availabilityEvents.at(-1)).toBe(true);
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('classifies pre-POST skill resolution failures as pre-effect rejections and keeps publication cache invalidated after rejected-steer rollback', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const availabilityEvents: boolean[] = [];
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
      onInFlightSteerAvailabilityChange: (available) => {
        availabilityEvents.push(available);
      },
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'hello', localId: 'local-prepost-base' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        // Simulate pre-POST rejection (e.g., OpenCodeSkillIdentityError / marked pre-POST failure from client.ts).
        const { OpenCodeSkillIdentityError } = await import('./client');
        client.sessionPromptAsync.mockRejectedValueOnce(new OpenCodeSkillIdentityError());
        const onProviderPromptRejected = vi.fn();
        const err = await runtime.steerPrompt('steer with missing skill', {
          localId: 'local-prepost-skill',
          onProviderPromptRejected,
        }).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
        expect(onProviderPromptRejected).toHaveBeenCalledTimes(1);

        // Even after rollback syncInFlightSteerState(), lastPublishedInFlightSteerState was cleared so
        // a subsequent busy observation repairs any corrective bounce write.
        const beforeCount = availabilityEvents.length;
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
        });
        await expect.poll(() => availabilityEvents.length).toBeGreaterThan(beforeCount);
        expect(availabilityEvents.at(-1)).toBe(true);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('allows original completed reply to settle the turn when an uncertain steer never appeared in OpenCode history', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'first step', localId: 'local-uncertain-idle-u1' });
      void promptPromise.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      const u1MessageId = readOpenCodePromptAsyncCall(client, 0).messageId;

      client.sessionPromptAsync.mockRejectedValueOnce(new Error('network error'));
      await expect(runtime.steerPrompt('uncertain lost steer', { localId: 'local-uncertain-idle-u2' }))
        .rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);

      // Original reply completed; uncertain steer never appeared in history.
      client.sessionMessagesList.mockResolvedValue([
        { info: { id: u1MessageId, role: 'user', sessionID: 'ses_1', time: { created: 99 } }, parts: [{ type: 'text', text: 'first step' }] },
        { info: { id: 'msg_a1', role: 'assistant', parentID: u1MessageId, sessionID: 'ses_1', finish: 'stop', time: { created: 100, completed: 110 } }, parts: [{ type: 'text', text: 'Original finished' }] },
      ]);
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('restores turnSteerOutcomeUncertain when a follow-up steer after an uncertain steer is rejected before acceptance', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    try {
      await runtime.startOrLoad({});
      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'first step', localId: 'local-uncertain-chain-u1' });
      void promptPromise.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
      const u1MessageId = readOpenCodePromptAsyncCall(client, 0).messageId;

      // Steer #1 fails ambiguously (network error).
      client.sessionPromptAsync.mockRejectedValueOnce(new Error('network error'));
      await expect(runtime.steerPrompt('uncertain steer 1', { localId: 'local-uncertain-chain-u2' }))
        .rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);

      // Steer #2 receives a confirmed 409 rejection; rollback must restore Steer #1's uncertainty flag.
      client.sessionPromptAsync.mockRejectedValueOnce(
        new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'),
      );
      await expect(runtime.steerPrompt('rejected steer 2', { localId: 'local-uncertain-chain-u3' }))
        .rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);

      // Original reply completed; Steer #1 never appeared in history. Turn must still settle cleanly.
      client.sessionMessagesList.mockResolvedValue([
        { info: { id: u1MessageId, role: 'user', sessionID: 'ses_1', time: { created: 99 } }, parts: [{ type: 'text', text: 'first step' }] },
        { info: { id: 'msg_a1', role: 'assistant', parentID: u1MessageId, sessionID: 'ses_1', finish: 'stop', time: { created: 100, completed: 110 } }, parts: [{ type: 'text', text: 'Original finished' }] },
      ]);
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      await runtime.cancel().catch(() => {});
      await runtime.reset().catch(() => {});
      restoreEnv();
    }
  });

  it('pauses the idle-failure timer while a steer POST is pending and settles cleanly after 409 rollback', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      // Intentionally shorter than the pending steer POST wait to prove the idle-failure timer pauses while pending.
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'first step', localId: 'local-slow-post-u1' });
        const outcome = observePromiseSettlement(promptPromise);
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        const u1MessageId = readOpenCodePromptAsyncCall(client, 0).messageId;

        let rejectSlowSteer!: (error: Error) => void;
        client.sessionPromptAsync.mockImplementationOnce(
          (opts) => {
            opts?.beforePostCheck?.();
            opts?.onBeforePost?.();
            return new Promise<void>((_resolve, reject) => {
              rejectSlowSteer = reject;
            });
          },
        );
        const steerPromise = runtime.steerPrompt('slow steer', { localId: 'local-slow-post-u2' });
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);

        // Original reply completes and session.idle arrives while the steer POST is still pending.
        await emitAssistantMessageUpdated(client, {
          messageId: 'msg_a1',
          finish: 'stop',
          extraInfo: { parentID: u1MessageId, time: { created: 100, completed: 110 } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });

        // Wait longer than the 50ms idle-failure timer; turn must NOT fail while steer POST is pending.
        await new Promise((resolve) => setTimeout(resolve, 90));
        expect(outcome.status).toBe('pending');
        expect(sentAgentMessagesOfType(session, 'turn_failed')).toHaveLength(0);

        // Now the steer POST rejects with 409; turn must settle cleanly using the original reply.
        rejectSlowSteer(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'));
        await expect(steerPromise).rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
        await expect(promptPromise).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('rejects steer targeting an expired turn token and rechecks eligibility in beforePostCheck', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const turn1Token = runtime.getActiveTurnToken();
    expect(turn1Token).not.toBeNull();
    const prompt1 = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'turn 1', localId: 'local-token-u1' });
    void prompt1.catch(() => undefined);
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

    // beforePostCheck sees a permission prompt that arrived after buildOpenCodePromptParts and rejects pre-POST.
    client.sessionPromptAsync.mockImplementationOnce(async ({ beforePostCheck }) => {
      await client.__emit({
        directory: '/tmp',
        payload: {
          type: 'permission.asked',
          properties: { id: 'perm_mid_lookup', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], always: [], metadata: {} },
        },
      });
      beforePostCheck?.();
    });
    const onRejectedDuringCheck = vi.fn();
    await expect(runtime.steerPrompt('late steer', {
      localId: 'local-token-perm',
      expectedTurnToken: turn1Token,
      onProviderPromptRejected: onRejectedDuringCheck,
    })).rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
    expect(onRejectedDuringCheck).toHaveBeenCalledTimes(1);

    await runtime.cancel().catch(() => {});
    await prompt1.catch(() => undefined);

    // Start turn 2; turn 1's token must be rejected without touching turn 2.
    runtime.beginTurn();
    const turn2Token = runtime.getActiveTurnToken();
    expect(turn2Token).not.toBe(turn1Token);
    const prompt2 = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'turn 2', localId: 'local-token-u2' });
    void prompt2.catch(() => undefined);
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);

    const onRejectedStaleTurn = vi.fn();
    await expect(runtime.steerPrompt('stale turn 1 steer', {
      localId: 'local-token-stale',
      expectedTurnToken: turn1Token,
      onProviderPromptRejected: onRejectedStaleTurn,
    })).rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
    expect(onRejectedStaleTurn).toHaveBeenCalledTimes(1);
    expect(client.sessionPromptAsync).toHaveBeenCalledTimes(2);

    await runtime.cancel().catch(() => {});
    await prompt2.catch(() => undefined);
    await runtime.reset().catch(() => {});
  });

  it('closes steer admission immediately when cancel starts and discards stale status poll busy results', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_INTERVAL_MS: '25',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    let releaseAbort!: () => void;
    const abortStarted = new Promise<void>((resolve) => {
      client.sessionAbort.mockImplementationOnce(async () => {
        resolve();
        await new Promise<void>((r) => { releaseAbort = r; });
      });
    });
    let resolveStalePoll!: (value: { ses_1: { type: string } }) => void;
    const stalePollStarted = new Promise<void>((resolve) => {
      client.sessionStatusList.mockImplementationOnce(async () => {
        resolve();
        return await new Promise<{ ses_1: { type: string } }>((r) => { resolveStalePoll = r; });
      });
    });
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'running turn', localId: 'local-cancel-poll-u1' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        await stalePollStarted;
        expect(runtime.canSteerPrompt()).toBe(true);

        // Begin cancel; even before sessionAbort resolves, canSteerPrompt must close immediately.
        const cancelPromise = runtime.cancel();
        await abortStarted;
        expect(runtime.canSteerPrompt()).toBe(false);
        await expect(runtime.steerPrompt('late steer during cancel', { localId: 'local-cancel-steer' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);

        releaseAbort();
        await cancelPromise;
        await expect(promptPromise).rejects.toThrow();

        // Now the stale status poll from before cancel resolves with `busy`; it must be ignored.
        resolveStalePoll({ ses_1: { type: 'busy' } });
        await flushTranscriptCommitMicrotasks();
        expect(runtime.isTurnInFlight()).toBe(false);
        expect(runtime.canSteerPrompt()).toBe(false);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('completes partially streamed earlier replies during steered multi-message reconciliation', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'first prompt', localId: 'local-partial-u1' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        const u1Id = readOpenCodePromptAsyncCall(client, 0).messageId!;

        // Stream only a prefix of msg_a1 before steering (so msg_a1 is already in observedRemoteTextMessageIds).
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.updated',
            properties: {
              part: { id: 'p1', sessionID: 'ses_1', messageID: 'msg_a1', type: 'text', text: 'First ' },
              delta: 'First ',
            },
          },
        });

        await runtime.steerPrompt('second prompt', { localId: 'local-partial-u2' });
        const u2Id = readOpenCodePromptAsyncCall(client, 1).messageId!;

        // History returns the complete text for both msg_a1 and msg_a2.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: u1Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'first prompt' }] },
          {
            info: { id: 'msg_a1', sessionID: 'ses_1', role: 'assistant', parentID: u1Id, finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p1', type: 'text', text: 'First reply complete.' }],
          },
          { info: { id: u2Id, sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'second prompt' }] },
          {
            info: { id: 'msg_a2', sessionID: 'ses_1', role: 'assistant', parentID: u2Id, finish: 'stop', time: { created: 111, completed: 120 } },
            parts: [{ id: 'p2', type: 'text', text: 'Second reply.' }],
          },
        ]);

        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();

        const committedRows = getCommittedTranscriptRows(session, { type: 'message' });
        const finalTextBySegmentId = new Map<string, string>();
        for (const row of committedRows) {
          const segmentMeta = row.meta?.happierStreamSegmentV1 as { segmentLocalId?: unknown } | undefined;
          const segmentLocalId = typeof segmentMeta?.segmentLocalId === 'string' && segmentMeta.segmentLocalId.trim().length > 0
            ? segmentMeta.segmentLocalId
            : String(row.localId ?? '');
          finalTextBySegmentId.set(segmentLocalId, String(row.body.message ?? ''));
        }
        expect(finalTextBySegmentId.size).toBe(2);
        expect([...finalTextBySegmentId.values()]).toEqual(['First reply complete.', 'Second reply.']);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('treats HTTP 408 as unconfirmed delivery, reconciles identical-text resumed steers, and clears activeManualCompaction on reset', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        // 1. V2 manual compaction interrupted by reset must not permanently disable steering.
        await runtime.startOrLoad({});
        await runtime.compactContext('/compact');
        await runtime.reset();

        // 2. Resumed session omits custom messageId on both initial prompt and steer, and handles identical text.
        client.sessionMessagesListRaw.mockResolvedValueOnce([]);
        await runtime.startOrLoad({ resumeId: 'ses_1', importHistory: false });
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'continue', localId: 'local-resume-u1' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        expect(runtime.canSteerPrompt()).toBe(true);

        // Steer identical text "continue" TWICE on the resumed session (no custom messageId),
        // including a live user message.updated SSE frame for the first steered message.
        await runtime.steerPrompt('continue', { localId: 'local-resume-u2' });
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: { info: { id: 'msg_u2_res', sessionID: 'ses_1', role: 'user', time: { created: 110 } } },
          },
        });
        await runtime.steerPrompt('continue', { localId: 'local-resume-u3' });
        expect(readOpenCodePromptAsyncCall(client, 1).messageId).toBeUndefined();
        expect(readOpenCodePromptAsyncCall(client, 2).messageId).toBeUndefined();

        // HTTP 408 Request Timeout must be classified as unconfirmed (not rejected-before-effect) and
        // close further unidentified steers on this turn to prevent ambiguous text correlation.
        client.sessionPromptAsync.mockImplementationOnce((opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return Promise.reject(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 408 Request Timeout'));
        });
        await expect(runtime.steerPrompt('timed out steer', { localId: 'local-408-steer' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);
        expect(runtime.canSteerPrompt()).toBe(false);
        await expect(runtime.steerPrompt('continue', { localId: 'local-blocked-after-uncertain' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);

        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: 'msg_u1_res', sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'continue' }] },
          {
            info: { id: 'msg_a1_res', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u1_res', finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p1', type: 'text', text: 'Part 1' }],
          },
          { info: { id: 'msg_u2_res', sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'continue' }] },
          {
            info: { id: 'msg_a2_res', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u2_res', finish: 'stop', time: { created: 111, completed: 115 } },
            parts: [{ id: 'p2', type: 'text', text: 'Part 2' }],
          },
          { info: { id: 'msg_u3_res', sessionID: 'ses_1', role: 'user', time: { created: 120 } }, parts: [{ type: 'text', text: 'continue' }] },
          {
            info: { id: 'msg_a3_res', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u3_res', finish: 'stop', time: { created: 121, completed: 125 } },
            parts: [{ id: 'p3', type: 'text', text: 'Part 3' }],
          },
        ]);

        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
        const committedText = getCommittedTranscriptRows(session, { type: 'message' })
          .map((row) => String(row.body.message ?? ''))
          .join('\n');
        expect(committedText).toContain('Part 3');
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('does not emit task_complete, leak stale diff, or resolve a replacement turn when cancelled during idle completion awaits', async () => {
    const client = createFakeClient();
    const session = createFakeSession();
    let releaseDiff!: () => void;
    const diffStarted = new Promise<void>((resolve) => {
      client.sessionDiff.mockImplementationOnce(async () => {
        resolve();
        await new Promise<void>((r) => { releaseDiff = r; });
        return [{ file: 'stale-turn-1.ts', before: 'old\n', after: 'stale-turn-1-change\n' }];
      });
    });
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    const turn1 = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'turn 1', localId: 'local-cancel-idle-1' });
    void turn1.catch(() => undefined);
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
    const u1Id = readOpenCodePromptAsyncCall(client, 0).messageId;

    await emitAssistantMessageUpdated(client, {
      messageId: 'msg_a1_cancel',
      finish: 'stop',
      extraInfo: { parentID: u1Id, time: { created: 100, completed: 110 } },
    });
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });
    await diffStarted;

    // Cancel turn 1 while maybeResolveTurnOnIdleSignal is awaiting sessionDiff, then start turn 2.
    await runtime.cancel();
    await expect(turn1).rejects.toThrow();

    runtime.beginTurn();
    const turn2 = (runtime as unknown as {
      sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
    }).sendPromptWithMeta({ text: 'turn 2', localId: 'local-cancel-idle-2' });
    const turn2Outcome = observePromiseSettlement(turn2);
    void turn2.catch(() => undefined);
    await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);
    const u2Id = readOpenCodePromptAsyncCall(client, 1).messageId;

    // Release turn 1's blocked sessionDiff (returning a nonempty diff); it must NOT emit task_complete,
    // resolve turn 2, or record its stale diff into turn 2's collector.
    releaseDiff();
    await flushTranscriptCommitMicrotasks();
    expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
    expect(turn2Outcome.status).toBe('pending');

    // Complete turn 2 with an empty native diff; turn 2 must NOT publish turn 1's stale diff.
    client.sessionDiff.mockResolvedValueOnce([]);
    await emitAssistantMessageUpdated(client, {
      messageId: 'msg_a2_clean',
      finish: 'stop',
      extraInfo: { parentID: u2Id, time: { created: 200, completed: 210 } },
    });
    await client.__emit({
      directory: '/tmp',
      payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
    });
    await expect(turn2).resolves.toBeUndefined();
    expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    const emittedDiffTools = sentAgentMessagesOfType(session, 'tool-call')
      .filter((msg) => JSON.stringify(msg).includes('stale-turn-1'));
    expect(emittedDiffTools).toHaveLength(0);

    await runtime.reset().catch(() => {});
  });

  it('preserves confirmed steer floor during uncertain follow-ups and blocks further unidentified steers while an uncertain steer is unresolved', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        // Resumed session: confirmed steer 1 followed by uncertain steer 2 that never reaches OpenCode.
        client.sessionMessagesListRaw.mockResolvedValueOnce([]);
        await runtime.startOrLoad({ resumeId: 'ses_1', importHistory: false });
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'start', localId: 'local-floor-u0' });
        const outcome = observePromiseSettlement(promptPromise);
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        await runtime.steerPrompt('continue', { localId: 'local-floor-confirmed' });

        client.sessionPromptAsync.mockImplementationOnce((opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return Promise.reject(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 500 Internal Server Error'));
        });
        await expect(runtime.steerPrompt('extra uncertain', { localId: 'local-floor-uncertain-2' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);
        // Steering closes while the unidentified uncertain steer is unresolved, preventing ambiguous identical-text follow-ups.
        expect(runtime.canSteerPrompt()).toBe(false);

        // Intermediate idle sees a0 and u1 (no a1 yet): must NOT prematurely settle on a0 because confirmed steer 1 has no reply yet.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: 'msg_u0_f', sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'start' }] },
          {
            info: { id: 'msg_a0_f', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u0_f', finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p0', type: 'text', text: 'Pre-steer answer' }],
          },
          { info: { id: 'msg_u1_f', sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'continue' }] },
        ]);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await flushTranscriptCommitMicrotasks();
        expect(outcome.status).toBe('pending');
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

        // Now confirmed steer 1 finishes a1; uncertain steer 2 still never appeared -> settles cleanly on a1.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: 'msg_u0_f', sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'start' }] },
          {
            info: { id: 'msg_a0_f', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u0_f', finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p0', type: 'text', text: 'Pre-steer answer' }],
          },
          { info: { id: 'msg_u1_f', sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'continue' }] },
          {
            info: { id: 'msg_a1_f', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u1_f', finish: 'stop', time: { created: 111, completed: 120 } },
            parts: [{ id: 'p1', type: 'text', text: 'Confirmed steer answer' }],
          },
        ]);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
        const committed = getCommittedTranscriptRows(session, { type: 'message' })
          .map((row) => String(row.body.message ?? ''))
          .join('\n');
        expect(committed).toContain('Confirmed steer answer');
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('discards stale in-flight control-plane idle polls when newer busy or SSE idle arrived', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_INTERVAL_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    let resolveStaleIdlePoll!: (value: { ses_1: { type: string } }) => void;
    const stalePollStarted = new Promise<void>((resolve) => {
      client.sessionStatusList.mockImplementationOnce(async () => {
        resolve();
        return await new Promise<{ ses_1: { type: string } }>((r) => { resolveStaleIdlePoll = r; });
      });
    });
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'busy after poll start', localId: 'local-stale-idle-poll' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        await stalePollStarted;

        // While the initial control-plane poll is in flight, SSE reports session busy.
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
        });
        expect(runtime.canSteerPrompt()).toBe(true);

        // Now the stale initial poll returns idle; it MUST be discarded so steering stays open.
        resolveStaleIdlePoll({ ses_1: { type: 'idle' } });
        await flushTranscriptCommitMicrotasks();
        expect(runtime.canSteerPrompt()).toBe(true);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('preserves concurrent unidentified steer matches across a 409 follow-up rollback and ignores stale busy polls after SSE idle', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_INTERVAL_MS: '5000',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    let resolveStaleBusyPoll!: (value: { ses_1: { type: string } }) => void;
    const staleBusyPollStarted = new Promise<void>((resolve) => {
      client.sessionStatusList.mockImplementationOnce(async () => {
        resolve();
        return await new Promise<{ ses_1: { type: string } }>((r) => { resolveStaleBusyPoll = r; });
      });
    });
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        client.sessionMessagesListRaw.mockResolvedValueOnce([]);
        await runtime.startOrLoad({ resumeId: 'ses_1', importHistory: false });
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'start', localId: 'local-r409-u0' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        await staleBusyPollStarted;

        // S1 (resumed, unidentified) succeeds.
        await runtime.steerPrompt('step one', { localId: 'local-r409-s1' });

        // S2 starts and hangs before returning 409.
        let rejectS2!: (error: Error) => void;
        client.sessionPromptAsync.mockImplementationOnce((opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return new Promise<void>((_resolve, reject) => {
            rejectS2 = reject;
          });
        });
        const s2Promise = runtime.steerPrompt('step two', { localId: 'local-r409-s2' });
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(3);

        // While S2 is pending, S1 completes in history and SSE session.idle triggers reconcile (matching u1!).
        const inventoryWithS1Done = [
          { info: { id: 'msg_u0_r', sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'start' }] },
          { info: { id: 'msg_u1_r', sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'step one' }] },
          {
            info: { id: 'msg_a1_r', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u1_r', finish: 'stop', time: { created: 111, completed: 115 } },
            parts: [{ id: 'p1', type: 'text', text: 'Step one done' }],
          },
        ];
        client.sessionMessagesListRaw.mockResolvedValue(inventoryWithS1Done);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await flushTranscriptCommitMicrotasks();

        // A stale in-flight control-plane `busy` poll resolves AFTER SSE idle; it must NOT clear idleSignalSeen.
        resolveStaleBusyPoll({ ses_1: { type: 'busy' } });
        await flushTranscriptCommitMicrotasks();

        // Now S2 rejects with 409; rollback must keep u1 matched and settle cleanly on a1!
        rejectS2(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'));
        await expect(s2Promise).rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
        await expect(promptPromise).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('does not let pre-steer TUI text consume a later unidentified steer and accepts post-floor reconciled completions', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        client.sessionMessagesListRaw.mockResolvedValueOnce([]);
        await runtime.startOrLoad({ resumeId: 'ses_1', importHistory: false });
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'start', localId: 'local-tui-u0' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        // Pre-steer user message with identical text "continue" observed via SSE before steering.
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: { info: { id: 'msg_u_tui', sessionID: 'ses_1', role: 'user', time: { created: 105 } } },
          },
        });

        // Confirmed steer "continue" followed by an uncertain steer "late" (408) that eventually lands after it.
        await runtime.steerPrompt('continue', { localId: 'local-tui-confirmed' });
        client.sessionPromptAsync.mockImplementationOnce((opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return Promise.reject(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 408 Request Timeout'));
        });
        await expect(runtime.steerPrompt('late', { localId: 'local-tui-uncertain' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);

        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: 'msg_u0_t', sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'start' }] },
          { info: { id: 'msg_u_tui', sessionID: 'ses_1', role: 'user', time: { created: 105 } }, parts: [{ type: 'text', text: 'continue' }] },
          {
            info: { id: 'msg_a_tui', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u_tui', finish: 'stop', time: { created: 106, completed: 108 } },
            parts: [{ id: 'p_tui', type: 'text', text: 'TUI reply' }],
          },
          { info: { id: 'msg_u_s2', sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'continue' }] },
          {
            info: { id: 'msg_a_s2', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u_s2', finish: 'stop', time: { created: 111, completed: 115 } },
            parts: [{ id: 'p_s2', type: 'text', text: 'Steer reply' }],
          },
          { info: { id: 'msg_u_late', sessionID: 'ses_1', role: 'user', time: { created: 120 } }, parts: [{ type: 'text', text: 'late' }] },
          {
            info: { id: 'msg_a_late', sessionID: 'ses_1', role: 'assistant', parentID: 'msg_u_late', finish: 'stop', time: { created: 121, completed: 125 } },
            parts: [{ id: 'p_late', type: 'text', text: 'Delayed uncertain reply' }],
          },
        ]);

        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
        const committed = getCommittedTranscriptRows(session, { type: 'message' })
          .map((row) => String(row.body.message ?? ''))
          .join('\n');
        expect(committed).toContain('Delayed uncertain reply');
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('refuses to settle an uncertain steer from a stale inventory snapshot read while the steer POST was still in flight', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'base prompt', localId: 'local-stale-snap-u0' });
        const outcome = observePromiseSettlement(promptPromise);
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        const u0Id = readOpenCodePromptAsyncCall(client, 0).messageId!;

        let rejectSteer!: (error: Error) => void;
        client.sessionPromptAsync.mockImplementationOnce((opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return new Promise<void>((_resolve, reject) => {
            rejectSteer = reject;
          });
        });
        const steerPromise = runtime.steerPrompt('steer text', { localId: 'local-stale-snap-u1' });
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);
        const u1Id = readOpenCodePromptAsyncCall(client, 1).messageId!;

        // Idle triggers reconcile Call #1 while the steer POST is still in flight; hold Call #1 open.
        let resolveStaleHistory!: (value: unknown[]) => void;
        const staleHistoryStarted = new Promise<void>((resolve) => {
          client.sessionMessagesListRaw.mockImplementationOnce(async () => {
            resolve();
            return await new Promise<unknown[]>((r) => { resolveStaleHistory = r; });
          });
        });
        // Call #2 (post-settlement) sees u1 materialized without a1 yet.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: u0Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'base prompt' }] },
          {
            info: { id: 'msg_a0_s', sessionID: 'ses_1', role: 'assistant', parentID: u0Id, finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p0', type: 'text', text: 'Base answer' }],
          },
          { info: { id: u1Id, sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'steer text' }] },
        ]);

        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await staleHistoryStarted;

        // Now steer POST fails with 408 (uncertain) while stale Call #1 is still pending.
        rejectSteer(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 408 Request Timeout'));
        await expect(steerPromise).rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);

        // Stale Call #1 resolves with pre-steer snapshot [u0, a0]; it MUST NOT prematurely settle on a0.
        resolveStaleHistory([
          { info: { id: u0Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'base prompt' }] },
          {
            info: { id: 'msg_a0_s', sessionID: 'ses_1', role: 'assistant', parentID: u0Id, finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p0', type: 'text', text: 'Base answer' }],
          },
        ]);
        await flushTranscriptCommitMicrotasks();
        expect(outcome.status).toBe('pending');
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

        // Once u1 finishes a1 and idle arrives, the turn resolves with a1.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: u0Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'base prompt' }] },
          {
            info: { id: 'msg_a0_s', sessionID: 'ses_1', role: 'assistant', parentID: u0Id, finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p0', type: 'text', text: 'Base answer' }],
          },
          { info: { id: u1Id, sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'steer text' }] },
          {
            info: { id: 'msg_a1_s', sessionID: 'ses_1', role: 'assistant', parentID: u1Id, finish: 'stop', time: { created: 111, completed: 120 } },
            parts: [{ id: 'p1', type: 'text', text: 'Steered answer after 408' }],
          },
        ]);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('enforces a materialized earlier uncertain steer as a floor when a subsequent uncertain steer never arrives', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'base prompt', localId: 'local-mat-floor-u0' });
        const outcome = observePromiseSettlement(promptPromise);
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        const u0Id = readOpenCodePromptAsyncCall(client, 0).messageId!;

        // Steer 1 fails with 408 (uncertain) but DOES materialize as u1 on OpenCode.
        client.sessionPromptAsync.mockImplementationOnce((opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return Promise.reject(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 408 Request Timeout'));
        });
        await expect(runtime.steerPrompt('first uncertain', { localId: 'local-mat-floor-u1' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);
        const u1Id = readOpenCodePromptAsyncCall(client, 1).messageId!;

        // Steer 2 fails with 500 (uncertain) and NEVER reaches OpenCode.
        client.sessionPromptAsync.mockImplementationOnce((opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return Promise.reject(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 500 Internal Server Error'));
        });
        await expect(runtime.steerPrompt('second uncertain', { localId: 'local-mat-floor-u2' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);

        // Idle arrives when u1 IS in inventory without a1 yet: must NOT settle prematurely on a0!
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: u0Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'base prompt' }] },
          {
            info: { id: 'msg_a0_mf', sessionID: 'ses_1', role: 'assistant', parentID: u0Id, finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p0', type: 'text', text: 'Pre-steer answer' }],
          },
          { info: { id: u1Id, sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'first uncertain' }] },
        ]);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await flushTranscriptCommitMicrotasks();
        expect(outcome.status).toBe('pending');
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

        // Once u1 finishes a1, the turn settles cleanly on a1.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: u0Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'base prompt' }] },
          {
            info: { id: 'msg_a0_mf', sessionID: 'ses_1', role: 'assistant', parentID: u0Id, finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p0', type: 'text', text: 'Pre-steer answer' }],
          },
          { info: { id: u1Id, sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'first uncertain' }] },
          {
            info: { id: 'msg_a1_mf', sessionID: 'ses_1', role: 'assistant', parentID: u1Id, finish: 'stop', time: { created: 111, completed: 120 } },
            parts: [{ id: 'p1', type: 'text', text: 'Materialized uncertain steer answer' }],
          },
        ]);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
        const committed = getCommittedTranscriptRows(session, { type: 'message' })
          .map((row) => String(row.body.message ?? ''))
          .join('\n');
        expect(committed).toContain('Materialized uncertain steer answer');
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('serializes direct overlapping steerPrompt calls so an earlier 409 cannot clobber a later confirmed steer', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'base prompt', localId: 'local-serial-u0' });
        const outcome = observePromiseSettlement(promptPromise);
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        const u0Id = readOpenCodePromptAsyncCall(client, 0).messageId!;

        let rejectS1!: (error: Error) => void;
        client.sessionPromptAsync.mockImplementationOnce((opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return new Promise<void>((_resolve, reject) => {
            rejectS1 = reject;
          });
        });

        // Fire two overlapping steerPrompt calls directly without awaiting s1 first.
        const s1 = runtime.steerPrompt('steer 1', { localId: 'local-serial-s1' });
        const s2 = runtime.steerPrompt('steer 2', { localId: 'local-serial-s2' });

        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);
        // S2 must remain queued behind S1 until S1 settles.
        await flushTranscriptCommitMicrotasks();
        expect(client.sessionPromptAsync).toHaveBeenCalledTimes(2);

        // S1 rejects with 409; S2 then dispatches and confirms 204 cleanly.
        rejectS1(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'));
        await expect(s1).rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
        await expect(s2).resolves.toBeUndefined();
        expect(client.sessionPromptAsync).toHaveBeenCalledTimes(3);
        const u2Id = readOpenCodePromptAsyncCall(client, 2).messageId!;

        // Idle with only a0 and u2 (no a2 yet) must NOT prematurely settle on a0.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: u0Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'base prompt' }] },
          {
            info: { id: 'msg_a0_ser', sessionID: 'ses_1', role: 'assistant', parentID: u0Id, finish: 'stop', time: { created: 101, completed: 105 } },
            parts: [{ id: 'p0', type: 'text', text: 'Pre-steer answer' }],
          },
          { info: { id: u2Id, sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'steer 2' }] },
        ]);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await flushTranscriptCommitMicrotasks();
        expect(outcome.status).toBe('pending');
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);

        // Once u2 completes a2, the turn resolves cleanly.
        await emitAssistantMessageUpdated(client, {
          messageId: 'msg_a2_ser',
          finish: 'stop',
          extraInfo: { parentID: u2Id, time: { created: 111, completed: 120 } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('detaches a stalled cancelled turn steer from turn 2 steers and ignores stale pre-completion error snapshots after live steer completion', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '5000',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let turn1: Promise<void> | null = null;
    let turn2: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        // Turn 1 has a stalled steer POST when cancelled.
        runtime.beginTurn();
        turn1 = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'turn 1', localId: 'local-detach-t1' });
        void turn1.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        client.sessionPromptAsync.mockImplementationOnce((opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          return new Promise<void>(() => {});
        });
        const stalledTurn1Steer = runtime.steerPrompt('stalled turn 1 steer', { localId: 'local-detach-s1' });
        void stalledTurn1Steer.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);

        await runtime.cancel();
        await expect(turn1).rejects.toThrow();

        // Turn 2 steer must NOT block behind Turn 1's stalled steer.
        runtime.beginTurn();
        turn2 = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'turn 2', localId: 'local-detach-t2' });
        void turn2.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(3);
        const t2u0Id = readOpenCodePromptAsyncCall(client, 2).messageId!;

        await runtime.steerPrompt('turn 2 steer', { localId: 'local-detach-s2' });
        expect(client.sessionPromptAsync).toHaveBeenCalledTimes(4);
        const t2u1Id = readOpenCodePromptAsyncCall(client, 3).messageId!;

        // Hold reconcile history read open; live SSE delivers post-steer terminal_success while history returns pre-steer error.
        let resolveStaleErrorHistory!: (value: unknown[]) => void;
        const historyStarted = new Promise<void>((resolve) => {
          client.sessionMessagesListRaw.mockImplementationOnce(async () => {
            resolve();
            return await new Promise<unknown[]>((r) => { resolveStaleErrorHistory = r; });
          });
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await historyStarted;

        await emitAssistantMessageUpdated(client, {
          messageId: 'msg_t2_a1_ok',
          finish: 'stop',
          extraInfo: { parentID: t2u1Id, time: { created: 200, completed: 205 } },
        });

        resolveStaleErrorHistory([
          { info: { id: t2u0Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'turn 2' }] },
          {
            info: {
              id: 'msg_t2_a0_err',
              sessionID: 'ses_1',
              role: 'assistant',
              parentID: t2u0Id,
              error: { message: 'transient pre-steer fail' },
              time: { created: 101, completed: 102 },
            },
            parts: [],
          },
        ]);

        await expect(turn2).resolves.toBeUndefined();
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
        expect(sentAgentMessagesOfType(session, 'turn_failed')).toHaveLength(0);
      } finally {
        await runtime.cancel().catch(() => {});
        await turn1?.catch(() => undefined);
        await turn2?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('keeps steering unavailable after a failed permission reply until authoritative list clears it, and rejects native command steer when allowNativeCommandSteer=false', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    client.appCommands.mockResolvedValue([{ name: 'review' }]);
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'base', localId: 'local-perm-fail-u0' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        expect(runtime.canSteerPrompt()).toBe(true);

        // Managed caller passes allowNativeCommandSteer=false: even if catalog newly recognizes /review, steerPrompt must reject pre-effect.
        await expect(runtime.steerPrompt('/review main', {
          localId: 'local-managed-cmd-reject',
          allowNativeCommandSteer: false,
        })).rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
        expect(client.sessionCommand).not.toHaveBeenCalled();

        // Permission reply fails before reaching OpenCode AND authoritative refresh still lists it as pending -> steering must stay false!
        client.permissionReply.mockRejectedValueOnce(new Error('network blip'));
        client.permissionList.mockResolvedValueOnce([
          { id: 'perm_stuck', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], always: [], metadata: {} },
        ]);
        // Second attempt during refresh succeeds!
        client.permissionReply.mockResolvedValueOnce(true);
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_stuck', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], always: [], metadata: {} },
          },
        });

        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(2);
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // Now fail permissionReply AND have permissionList reject too: steering must stay false until authoritative list shows empty.
        client.permissionReply.mockRejectedValueOnce(new Error('network down'));
        client.permissionList.mockRejectedValue(new Error('still down'));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_still_blocked', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(3);
        await flushTranscriptCommitMicrotasks();
        expect(runtime.canSteerPrompt()).toBe(false);

        // Once the connection recovers and OpenCode emits server.connected with an empty permission list,
        // steering availability recovers automatically.
        client.permissionList.mockResolvedValue([]);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'server.connected', properties: {} },
        });
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // Persistent permissionReply failure while permissionList still returns the request must NOT tight-loop:
        // after the initial refresh retry fails, subsequent retries must wait on bounded backoff (250ms).
        const repliesBeforePersistentFail = client.permissionReply.mock.calls.length;
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        try {
          client.permissionReply.mockRejectedValue(new Error('persistent 500'));
          client.permissionList
            .mockResolvedValueOnce([
              { id: 'perm_persistent', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], always: [], metadata: {} },
            ])
            .mockImplementationOnce(() => new Promise(() => {}));
          await client.__emit({
            directory: '/tmp',
            payload: {
              type: 'permission.asked',
              properties: { id: 'perm_persistent', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], always: [], metadata: {} },
            },
          });
          await expect.poll(() => client.permissionReply.mock.calls.length).toBe(repliesBeforePersistentFail + 2);
          await expect.poll(() => setTimeoutSpy.mock.calls.some(([, ms]) => ms === 250)).toBe(true);
          await flushTranscriptCommitMicrotasks();
          expect(client.permissionReply.mock.calls.length).toBe(repliesBeforePersistentFail + 2);
          expect(runtime.canSteerPrompt()).toBe(false);
        } finally {
          setTimeoutSpy.mockRestore();
        }
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('keeps initial-prompt provider errors scoped away from an unmaterialized uncertain first steer until the steer resolves', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'initial prompt', localId: 'local-err-scope-u1' });
        let settled = false;
        let rejectedWith: unknown = null;
        void promptPromise.then(
          () => {
            settled = true;
          },
          (err) => {
            settled = true;
            rejectedWith = err;
          },
        );
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        const u1Id = readOpenCodePromptAsyncCall(client, 0).messageId!;

        // First steer fails with HTTP 408 (uncertain outcome, no confirmed steer floor).
        client.sessionPromptAsync.mockRejectedValueOnce(
          new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 408 Request Timeout'),
        );
        await expect(runtime.steerPrompt('delayed uncertain steer', { localId: 'local-err-scope-u2' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);
        const u2Id = readOpenCodePromptAsyncCall(client, 1).messageId!;

        // Fresh post-settlement idle inventory contains ONLY u1 + a completed provider error for u1.
        // Local turn tracking must NOT reject immediately on u1's error while u2 is still outstanding.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: u1Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'initial prompt' }] },
          {
            info: {
              id: 'msg_a1_err',
              sessionID: 'ses_1',
              role: 'assistant',
              parentID: u1Id,
              error: { message: 'transient initial prompt failure' },
              time: { created: 101, completed: 105 },
            },
            parts: [],
          },
        ]);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await flushTranscriptCommitMicrotasks();
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(settled).toBe(false);
        expect(rejectedWith).toBeNull();

        // Now OpenCode processes u2 and finishes cleanly -> turn settles with u2's reply.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: u1Id, sessionID: 'ses_1', role: 'user', time: { created: 100 } }, parts: [{ type: 'text', text: 'initial prompt' }] },
          {
            info: {
              id: 'msg_a1_err',
              sessionID: 'ses_1',
              role: 'assistant',
              parentID: u1Id,
              error: { message: 'transient initial prompt failure' },
              time: { created: 101, completed: 105 },
            },
            parts: [],
          },
          { info: { id: u2Id, sessionID: 'ses_1', role: 'user', time: { created: 110 } }, parts: [{ type: 'text', text: 'delayed uncertain steer' }] },
          {
            info: { id: 'msg_a2_ok', sessionID: 'ses_1', role: 'assistant', parentID: u2Id, finish: 'stop', time: { created: 111, completed: 120 } },
            parts: [{ id: 'p_a2_ok', type: 'text', text: 'Recovered steered answer.' }],
          },
        ]);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();
        const committed = getCommittedTranscriptRows(session, { type: 'message' }).map((row) => String(row.body.message ?? ''));
        expect(committed).toContain('Recovered steered answer.');
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('retries the exact decided permission and question replies across inventory refresh even if permission mode changes or V1 returns false', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    let agentState: AgentState = { requests: {}, completedRequests: {} };
    const session = { ...createFakeSession(), getAgentStateSnapshot: () => agentState };
    const permissionSession = createMutableApiSessionClientFixture({
      overrides: {
        sessionId: session.sessionId,
        getAgentStateSnapshot: () => agentState,
        updateAgentState: async (updater) => {
          agentState = updater(agentState);
        },
        updateAgentStateRequestSettlement: async (updater) => {
          agentState = updater(agentState);
        },
      },
    });
    const permissionHandler = new ProviderEnforcedPermissionHandler(permissionSession, { logPrefix: '[Test]' });
    const respondToPermission = (payload: unknown) => permissionSession.rpcHandlerManager.invokeLocal('permission', payload);
    let currentPermissionMode: 'default' | 'yolo' | 'read-only' = 'default';
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      getPermissionMode: () => currentPermissionMode,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'run check', localId: 'local-verdict-retry-u1' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        // User denies perm_deny through the real permission RPC boundary in default mode,
        // and the V1 client returns false (unacknowledged). Before inventory refresh finishes,
        // user switches session mode to yolo.
        let releasePermList!: (rows: Array<Record<string, unknown>>) => void;
        client.permissionReply
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        client.permissionList.mockImplementationOnce(() => new Promise((resolve) => {
          releasePermList = resolve;
        }));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_deny', sessionID: 'ses_1', permission: 'bash', patterns: ['rm -rf /tmp/x'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_deny');
        await respondToPermission({ id: 'perm_deny', approved: false, decision: 'denied' });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
        expect(client.permissionReply).toHaveBeenNthCalledWith(1, { requestId: 'perm_deny', reply: 'reject' });
        expect(runtime.canSteerPrompt()).toBe(false);

        // Switch mode to yolo before inventory refresh completes; retry MUST still send 'reject', NOT 'once',
        // and must NOT create a new UI permission request.
        currentPermissionMode = 'yolo';
        releasePermList([
          { id: 'perm_deny', sessionID: 'ses_1', permission: 'bash', patterns: ['rm -rf /tmp/x'], always: [], metadata: {} },
        ]);
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(2);
        expect(client.permissionReply).toHaveBeenNthCalledWith(2, { requestId: 'perm_deny', reply: 'reject' });
        expect(Object.keys(agentState.requests ?? {})).not.toContain('perm_deny');
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // Question reply V1 `false` acknowledgement must retain exact user answers without emitting a premature
        // tool-result or re-prompting through the permission handler, and succeed on retry.
        const toolResultsBeforeQuestion = sentAgentMessagesOfType(session, 'tool-result').length;
        let releaseQuestionList!: (rows: Array<Record<string, unknown>>) => void;
        client.questionReply
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        client.questionList.mockImplementationOnce(() => new Promise((resolve) => {
          releaseQuestionList = resolve;
        }));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'question.asked',
            properties: {
              id: 'q_keep_answer',
              sessionID: 'ses_1',
              questions: [{ question: 'Pick one?', header: 'Choice', options: [{ label: 'Option A', description: 'A' }] }],
            },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('q_keep_answer');
        await respondToPermission({
          id: 'q_keep_answer',
          approved: true,
          decision: 'approved',
          structuredAnswersV1: { 'Pick one?': ['Option A'] },
        });
        await expect.poll(() => client.questionReply.mock.calls.length).toBe(1);
        // Must NOT emit tool-result while questionReply returned false!
        expect(sentAgentMessagesOfType(session, 'tool-result').length).toBe(toolResultsBeforeQuestion);
        expect(runtime.canSteerPrompt()).toBe(false);

        releaseQuestionList([
          {
            id: 'q_keep_answer',
            sessionID: 'ses_1',
            questions: [{ question: 'Pick one?', header: 'Choice', options: [{ label: 'Option A', description: 'A' }] }],
          },
        ]);
        await expect.poll(() => client.questionReply.mock.calls.length).toBe(2);
        expect(client.questionReply).toHaveBeenNthCalledWith(2, { requestId: 'q_keep_answer', answers: [['Option A']] });
        expect(Object.keys(agentState.requests ?? {})).not.toContain('q_keep_answer');
        expect(sentAgentMessagesOfType(session, 'tool-result').length).toBe(toolResultsBeforeQuestion + 1);
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // Conversely, a failed permissive-mode (`yolo`) automatic approval must revalidate against a
        // stricter mode on retry: switching `yolo` -> `read-only` before inventory refresh sends `reject`.
        currentPermissionMode = 'yolo';
        let releaseAutoApproveList!: (rows: Array<Record<string, unknown>>) => void;
        client.permissionReply
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        client.permissionList.mockImplementationOnce(() => new Promise((resolve) => {
          releaseAutoApproveList = resolve;
        }));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_auto_tighten', sessionID: 'ses_1', permission: 'bash', patterns: ['echo hi'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(3);
        expect(client.permissionReply).toHaveBeenNthCalledWith(3, { requestId: 'perm_auto_tighten', reply: 'once' });
        expect(runtime.canSteerPrompt()).toBe(false);

        currentPermissionMode = 'read-only';
        releaseAutoApproveList([
          { id: 'perm_auto_tighten', sessionID: 'ses_1', permission: 'bash', patterns: ['echo hi'], always: [], metadata: {} },
        ]);
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(4);
        expect(client.permissionReply).toHaveBeenNthCalledWith(4, { requestId: 'perm_auto_tighten', reply: 'reject' });
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // Parent permission and question blockers also schedule bounded exponential backoff recovery
        // when inventory refresh fails transiently or a refreshed reply fails again.
        currentPermissionMode = 'yolo';
        const backoffSetTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        try {
          let releasePermBackoffAttempt2!: (rows: Array<Record<string, unknown>>) => void;
          let releasePermBackoffAttempt3!: (rows: Array<Record<string, unknown>>) => void;
          client.permissionReply
            .mockRejectedValueOnce(new Error('lost HTTP response'))
            .mockRejectedValueOnce(new Error('second lost HTTP response'));
          client.permissionList
            .mockRejectedValueOnce(new Error('transient permission list failure'))
            .mockImplementationOnce(() => new Promise((resolve) => {
              releasePermBackoffAttempt2 = resolve;
            }))
            .mockImplementationOnce(() => new Promise((resolve) => {
              releasePermBackoffAttempt3 = resolve;
            }));
          const permListCallsBeforeParentBlocker = client.permissionList.mock.calls.length;
          await client.__emit({
            directory: '/tmp',
            payload: {
              type: 'permission.asked',
              properties: { id: 'perm_parent_backoff', sessionID: 'ses_1', permission: 'bash', patterns: ['pwd'], always: [], metadata: {} },
            },
          });
          // Attempt 1 fails permissionList -> schedules 250ms backoff -> triggers Attempt 2.
          await expect.poll(() => client.permissionList.mock.calls.length, { timeout: 3000 }).toBe(permListCallsBeforeParentBlocker + 2);
          expect(backoffSetTimeoutSpy.mock.calls.some(([, ms]) => ms === 250)).toBe(true);
          expect(runtime.canSteerPrompt()).toBe(false);
          // Attempt 2 returns the permission still active; retry reply fails again -> schedules 500ms backoff -> Attempt 3.
          releasePermBackoffAttempt2([
            { id: 'perm_parent_backoff', sessionID: 'ses_1', permission: 'bash', patterns: ['pwd'], always: [], metadata: {} },
          ]);
          await expect.poll(() => client.permissionList.mock.calls.length, { timeout: 3000 }).toBe(permListCallsBeforeParentBlocker + 3);
          expect(backoffSetTimeoutSpy.mock.calls.some(([, ms]) => ms === 500)).toBe(true);
          expect(runtime.canSteerPrompt()).toBe(false);
          releasePermBackoffAttempt3([]);
          await expect.poll(() => runtime.canSteerPrompt(), { timeout: 3000 }).toBe(true);

          // Backoff attempt count resets once parent permission blocker clears; verify both
          // transient questionList rejection (250ms) and refreshed questionReply re-failure (500ms).
          backoffSetTimeoutSpy.mockClear();
          let releaseQuestionBackoffAttempt2!: (rows: Array<Record<string, unknown>>) => void;
          let releaseQuestionBackoffAttempt3!: (rows: Array<Record<string, unknown>>) => void;
          client.questionReply
            .mockRejectedValueOnce(new Error('lost question HTTP response'))
            .mockRejectedValueOnce(new Error('second lost question HTTP response'));
          client.questionList
            .mockRejectedValueOnce(new Error('transient question list failure'))
            .mockImplementationOnce(() => new Promise((resolve) => {
              releaseQuestionBackoffAttempt2 = resolve;
            }))
            .mockImplementationOnce(() => new Promise((resolve) => {
              releaseQuestionBackoffAttempt3 = resolve;
            }));
          const questionListCallsBeforeParentBlocker = client.questionList.mock.calls.length;
          await client.__emit({
            directory: '/tmp',
            payload: {
              type: 'question.asked',
              properties: {
                id: 'q_parent_backoff',
                sessionID: 'ses_1',
                questions: [{ question: 'Continue?', header: 'Confirm', options: [{ label: 'Yes', description: 'Continue' }] }],
              },
            },
          });
          await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('q_parent_backoff');
          await respondToPermission({
            id: 'q_parent_backoff',
            approved: true,
            decision: 'approved',
            structuredAnswersV1: { 'Continue?': ['Yes'] },
          });
          await expect.poll(() => client.questionList.mock.calls.length, { timeout: 3000 }).toBe(questionListCallsBeforeParentBlocker + 2);
          expect(backoffSetTimeoutSpy.mock.calls.some(([, ms]) => ms === 250)).toBe(true);
          expect(runtime.canSteerPrompt()).toBe(false);
          releaseQuestionBackoffAttempt2([
            {
              id: 'q_parent_backoff',
              sessionID: 'ses_1',
              questions: [{ question: 'Continue?', header: 'Confirm', options: [{ label: 'Yes', description: 'Continue' }] }],
            },
          ]);
          await expect.poll(() => client.questionList.mock.calls.length, { timeout: 3000 }).toBe(questionListCallsBeforeParentBlocker + 3);
          expect(backoffSetTimeoutSpy.mock.calls.some(([, ms]) => ms === 500)).toBe(true);
          expect(runtime.canSteerPrompt()).toBe(false);
          releaseQuestionBackoffAttempt3([]);
          await expect.poll(() => runtime.canSteerPrompt(), { timeout: 3000 }).toBe(true);
        } finally {
          backoffSetTimeoutSpy.mockRestore();
        }
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('does not strand parent blockers across external turn-token flips and resets parent backoff on sendPromptWithMeta', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      getPermissionMode: () => 'yolo',
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({ resumeId: 'ses_1', importHistory: false });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
        });
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // External turn (!turnInFlight): permissionReply fails and permissionList is in-flight when
        // session.idle flips currentTurnInstanceToken to null. Resolving permissionList empty must
        // still clear the parent blocker rather than stranding it across future external turns.
        let releaseExternalPermList!: (rows: Array<Record<string, unknown>>) => void;
        client.permissionReply.mockRejectedValueOnce(new Error('lost HTTP response'));
        client.permissionList.mockImplementationOnce(() => new Promise((resolve) => {
          releaseExternalPermList = resolve;
        }));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_ext_flip', sessionID: 'ses_1', permission: 'bash', patterns: ['pwd'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => client.permissionList.mock.calls.length).toBe(1);
        expect(runtime.canSteerPrompt()).toBe(false);

        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        releaseExternalPermList([]);
        await flushTranscriptCommitMicrotasks();
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
        });
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // During an externally active execution (!turnInFlight), an unconfirmed steer closes steering
        // for the remainder of that external turn until idle, then a subsequent external busy turn reopens it.
        client.sessionPromptAsync.mockImplementationOnce(async (opts) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          throw new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 408 Request Timeout');
        });
        await expect(runtime.steerPrompt('external uncertain steer')).rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);
        expect(runtime.canSteerPrompt()).toBe(false);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
        });
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // An in-flight external steer that fails unconfirmed AFTER a new Happier turn starts directly
        // via sendPromptWithMeta (without beginTurn) must NOT poison steering on the new Happier turn.
        let rejectExternalInFlightSteer!: (error: Error) => void;
        client.sessionPromptAsync.mockImplementationOnce((opts) => new Promise((_resolve, reject) => {
          opts?.beforePostCheck?.();
          opts?.onBeforePost?.();
          rejectExternalInFlightSteer = reject;
        }));
        const externalInFlightSteerPromise = runtime.steerPrompt('external steer racing new turn');
        await expect.poll(() => typeof rejectExternalInFlightSteer).toBe('function');

        const promptCallsBeforeDirectTurn = client.sessionPromptAsync.mock.calls.length;
        const directTurnPromptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'direct happier turn', localId: 'local-direct-turn-u1' });
        void directTurnPromptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(promptCallsBeforeDirectTurn + 1);
        expect(runtime.canSteerPrompt()).toBe(true);
        rejectExternalInFlightSteer(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 408 Request Timeout'));
        await expect(externalInFlightSteerPromise).rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);
        expect(runtime.canSteerPrompt()).toBe(true);
        await runtime.cancel();
        await directTurnPromptPromise.catch(() => undefined);
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
        });
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // Next, arm an external parent blocker backoff (250ms -> attempt 1) and verify starting a new
        // Happier turn via sendPromptWithMeta clears the stale timer and resets backoff to 250ms.
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        try {
          client.permissionReply.mockRejectedValueOnce(new Error('ext fail'));
          client.permissionList.mockRejectedValue(new Error('ext list fail'));
          await client.__emit({
            directory: '/tmp',
            payload: {
              type: 'permission.asked',
              properties: { id: 'perm_ext_backoff', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], always: [], metadata: {} },
            },
          });
          await expect.poll(() => setTimeoutSpy.mock.calls.some(([, ms]) => ms === 250)).toBe(true);

          const promptCallsBeforeNewTurn = client.sessionPromptAsync.mock.calls.length;
          runtime.beginTurn();
          promptPromise = (runtime as unknown as {
            sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
          }).sendPromptWithMeta({ text: 'new turn', localId: 'local-reset-backoff-u1' });
          void promptPromise.catch(() => undefined);
          await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(promptCallsBeforeNewTurn + 1);

          setTimeoutSpy.mockClear();
          client.permissionReply.mockRejectedValueOnce(new Error('new turn fail'));
          await client.__emit({
            directory: '/tmp',
            payload: {
              type: 'permission.asked',
              properties: { id: 'perm_new_turn', sessionID: 'ses_1', permission: 'bash', patterns: ['pwd'], always: [], metadata: {} },
            },
          });
          await expect.poll(
            () => setTimeoutSpy.mock.calls.some(([, ms]) => ms === 250 || ms === 500 || ms === 1000),
            { timeout: 3000 },
          ).toBe(true);
          const firstBackoffAfterNewTurn = setTimeoutSpy.mock.calls.find(([, ms]) => ms === 250 || ms === 500 || ms === 1000);
          expect(firstBackoffAfterNewTurn?.[1]).toBe(250);
        } finally {
          setTimeoutSpy.mockRestore();
        }
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('revalidates handler session-allowance auto-approvals on mode switch while retaining explicit user approvals', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    let agentState: AgentState = { requests: {}, completedRequests: {} };
    const session = { ...createFakeSession(), getAgentStateSnapshot: () => agentState };
    const permissionSession = createMutableApiSessionClientFixture({
      overrides: {
        sessionId: session.sessionId,
        getAgentStateSnapshot: () => agentState,
        updateAgentState: async (updater) => {
          agentState = updater(agentState);
        },
        updateAgentStateRequestSettlement: async (updater) => {
          agentState = updater(agentState);
        },
      },
    });
    const permissionHandler = new ProviderEnforcedPermissionHandler(permissionSession, { logPrefix: '[Test]' });
    const handleToolCallSpy = vi.spyOn(permissionHandler, 'handleToolCall');
    const respondToPermission = (payload: unknown) => permissionSession.rpcHandlerManager.invokeLocal('permission', payload);
    let currentPermissionMode: 'default' | 'read-only' | 'yolo' = 'default';
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      getPermissionMode: () => currentPermissionMode,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'run allowance check', localId: 'local-allowlist-reval-u1' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        // 1. User explicitly approves `perm_seed` with `approved_for_session` so `bash` is added to the session allowlist.
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_seed', sessionID: 'ses_1', permission: 'bash', patterns: ['echo ok'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_seed');
        await respondToPermission({ id: 'perm_seed', approved: true, decision: 'approved_for_session' });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
        expect(client.permissionReply).toHaveBeenNthCalledWith(1, { requestId: 'perm_seed', reply: 'once' });

        // 2. Subsequent matching `perm_allow_auto` is auto-approved by the handler via session allowance (no UI prompt).
        //    Its first permissionReply fails (`false`), and user switches to `read-only` before inventory refresh completes:
        //    retry MUST revalidate current mode and send `reject`, NOT replay a cached `once`.
        let releaseAllowAutoList: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        client.permissionReply
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        client.permissionList.mockImplementationOnce(() => new Promise((resolve) => {
          releaseAllowAutoList = resolve;
        }));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_allow_auto', sessionID: 'ses_1', permission: 'bash', patterns: ['echo ok'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(2);
        await expect.poll(() => typeof releaseAllowAutoList).toBe('function');
        expect(client.permissionReply).toHaveBeenNthCalledWith(2, { requestId: 'perm_allow_auto', reply: 'once' });
        expect(Object.keys(agentState.requests ?? {})).not.toContain('perm_allow_auto');
        expect(runtime.canSteerPrompt()).toBe(false);

        currentPermissionMode = 'read-only';
        releaseAllowAutoList!([
          { id: 'perm_allow_auto', sessionID: 'ses_1', permission: 'bash', patterns: ['echo ok'], always: [], metadata: {} },
        ]);
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(3);
        expect(client.permissionReply).toHaveBeenNthCalledWith(3, { requestId: 'perm_allow_auto', reply: 'reject' });
        await expect.poll(() => agentState.completedRequests?.['perm_allow_auto']?.status).toBe('denied');
        expect(agentState.completedRequests?.['perm_allow_auto']?.decision).toBe('denied');
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // 3a. An explicit user approval on a non-allowlisted tool (`edit`) whose first permissionReply
        //     fails (`false`) MUST replay `once` directly on inventory refresh while mode permits it,
        //     without re-entering handleToolCall or creating a second UI prompt.
        currentPermissionMode = 'default';
        let releaseExplicitList: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        client.permissionReply
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        client.permissionList.mockImplementationOnce(() => new Promise((resolve) => {
          releaseExplicitList = resolve;
        }));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_explicit_keep', sessionID: 'ses_1', permission: 'edit', patterns: ['/tmp/a.txt'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_explicit_keep');
        const handleToolCallCountBeforeExplicitRetry = handleToolCallSpy.mock.calls.length;
        await respondToPermission({ id: 'perm_explicit_keep', approved: true, decision: 'approved' });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(4);
        await expect.poll(() => typeof releaseExplicitList).toBe('function');
        expect(client.permissionReply).toHaveBeenNthCalledWith(4, { requestId: 'perm_explicit_keep', reply: 'once' });
        expect(runtime.canSteerPrompt()).toBe(false);

        releaseExplicitList!([
          { id: 'perm_explicit_keep', sessionID: 'ses_1', permission: 'edit', patterns: ['/tmp/a.txt'], always: [], metadata: {} },
        ]);
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(5);
        expect(client.permissionReply).toHaveBeenNthCalledWith(5, { requestId: 'perm_explicit_keep', reply: 'once' });
        expect(handleToolCallSpy.mock.calls.length).toBe(handleToolCallCountBeforeExplicitRetry);
        expect(Object.keys(agentState.requests ?? {})).not.toContain('perm_explicit_keep');
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // 3b. If the user tightens the session to `read-only` while an earlier explicit `approved_for_session`
        //     approval has not yet reached OpenCode, durable denial admission failure MUST block `reject`
        //     dispatch and retain conversion metadata for retry; once admission succeeds, recovery dispatches
        //     `reject` even if OpenCode accepts it while its HTTP ACK is lost and the next inventory is empty.
        let releaseExplicitTightenList: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        let releaseAfterAdmissionFailList: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        let releaseLostAckInventoryList: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        client.permissionReply
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(false);
        client.permissionList
          .mockImplementationOnce(() => new Promise((resolve) => {
            releaseExplicitTightenList = resolve;
          }))
          .mockImplementationOnce(() => new Promise((resolve) => {
            releaseAfterAdmissionFailList = resolve;
          }))
          .mockImplementationOnce(() => new Promise((resolve) => {
            releaseLostAckInventoryList = resolve;
          }));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_explicit_tighten', sessionID: 'ses_1', permission: 'edit', patterns: ['/tmp/a2.txt'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_explicit_tighten');
        const handleToolCallCountBeforeTightenRetry = handleToolCallSpy.mock.calls.length;
        await respondToPermission({ id: 'perm_explicit_tighten', approved: true, decision: 'approved_for_session' });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(6);
        await expect.poll(() => typeof releaseExplicitTightenList).toBe('function');
        expect(client.permissionReply).toHaveBeenNthCalledWith(6, { requestId: 'perm_explicit_tighten', reply: 'once' });
        expect(runtime.canSteerPrompt()).toBe(false);

        let releaseDenialStateWrite: (() => void) | null = null;
        const originalSettle = permissionSession.updateAgentStateRequestSettlement.bind(permissionSession);
        const denialWriteSpy = vi.spyOn(permissionSession, 'updateAgentStateRequestSettlement')
          .mockRejectedValueOnce(Object.assign(new Error('journal disk full'), { code: 'ENOSPC' }))
          .mockImplementationOnce((updater, options) => (
            new Promise<void>((resolve) => {
              releaseDenialStateWrite = () => {
                void Promise.resolve(originalSettle(updater, options)).then(() => resolve());
              };
            })
          ));
        try {
          currentPermissionMode = 'read-only';
          releaseExplicitTightenList!([
            { id: 'perm_explicit_tighten', sessionID: 'ses_1', permission: 'edit', patterns: ['/tmp/a2.txt'], always: [], metadata: {} },
          ]);
          // First durable denial admission fails (`ENOSPC`): `reject` MUST NOT dispatch yet, and recovery
          // must schedule backoff retry while retaining conversion metadata.
          await expect.poll(() => typeof releaseAfterAdmissionFailList, { timeout: 3000 }).toBe('function');
          expect(client.permissionReply.mock.calls.length).toBe(6);
          expect(agentState.completedRequests?.['perm_explicit_tighten']?.status).toBe('approved');
          expect(runtime.canSteerPrompt()).toBe(false);

          // Recovery retry re-attempts durable denial admission and STILL holds `reject` until admitted.
          releaseAfterAdmissionFailList!([
            { id: 'perm_explicit_tighten', sessionID: 'ses_1', permission: 'edit', patterns: ['/tmp/a2.txt'], always: [], metadata: {} },
          ]);
          await expect.poll(() => typeof releaseDenialStateWrite).toBe('function');
          await flushTranscriptCommitMicrotasks();
          expect(client.permissionReply.mock.calls.length).toBe(6);
          releaseDenialStateWrite!();
        } finally {
          denialWriteSpy.mockRestore();
        }
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(7);
        await expect.poll(() => typeof releaseLostAckInventoryList, { timeout: 3000 }).toBe('function');
        expect(client.permissionReply).toHaveBeenNthCalledWith(7, { requestId: 'perm_explicit_tighten', reply: 'reject' });
        expect(handleToolCallSpy.mock.calls.length).toBe(handleToolCallCountBeforeTightenRetry);
        // Even though the `reject` HTTP ACK was lost (`false`), durable denial admission already
        // recorded `denied` and revoked the `approved_for_session` allowlist grant.
        await expect.poll(() => agentState.completedRequests?.['perm_explicit_tighten']?.status).toBe('denied');
        expect(agentState.completedRequests?.['perm_explicit_tighten']?.decision).toBe('denied');
        releaseLostAckInventoryList!([]);
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // 4. Switching back to `default` must NOT auto-approve a subsequent `edit` request via the revoked
        //    `approved_for_session` allowlist; and a pending request auto-approved by switching mode to `yolo`
        //    must NOT bypass revalidation via coordinator cachedDecisions if delivery fails and mode returns
        //    to `default` before retry.
        currentPermissionMode = 'default';
        permissionHandler.setPermissionMode('default');
        let releaseModeSwitchList: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        client.permissionReply
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        client.permissionList.mockImplementationOnce(() => new Promise((resolve) => {
          releaseModeSwitchList = resolve;
        }));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_mode_switch_reval', sessionID: 'ses_1', permission: 'edit', patterns: ['/tmp/a2.txt'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_mode_switch_reval');
        // Switching handler mode to `yolo` auto-resolves the pending request (policy-derived, NOT explicit RPC).
        currentPermissionMode = 'yolo';
        permissionHandler.setPermissionMode('yolo');
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(8);
        await expect.poll(() => typeof releaseModeSwitchList).toBe('function');
        expect(client.permissionReply).toHaveBeenNthCalledWith(8, { requestId: 'perm_mode_switch_reval', reply: 'once' });
        expect(runtime.canSteerPrompt()).toBe(false);

        // Switch back to `default` before inventory refresh resolves; retry MUST re-prompt the user!
        currentPermissionMode = 'default';
        permissionHandler.setPermissionMode('default');
        releaseModeSwitchList!([
          { id: 'perm_mode_switch_reval', sessionID: 'ses_1', permission: 'edit', patterns: ['/tmp/a2.txt'], always: [], metadata: {} },
        ]);
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_mode_switch_reval');
        expect(client.permissionReply.mock.calls.length).toBe(8);
        await respondToPermission({ id: 'perm_mode_switch_reval', approved: false, decision: 'denied' });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(9);
        expect(client.permissionReply).toHaveBeenNthCalledWith(9, { requestId: 'perm_mode_switch_reval', reply: 'reject' });
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // 5. A stale in-flight permissionList() started BEFORE an approved_for_session request lost its
        //    HTTP ACK (or a duplicate SSE permission.asked while unconfirmed) MUST NOT prematurely revoke
        //    the grant or send `reject` after switching to `read-only` when the post-failure list is empty.
        currentPermissionMode = 'default';
        permissionHandler.setPermissionMode('default');
        let releaseStaleRefresh: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        let releasePostFailureRefresh: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        client.permissionReply
          .mockResolvedValueOnce(false) // perm_trigger_refresh starts Refresh #1
          .mockResolvedValueOnce(false) // perm_stale_grant loses HTTP ACK while Refresh #1 is in flight
          .mockResolvedValueOnce(true); // perm_surviving_grant later auto-approved in default mode
        client.permissionList
          .mockImplementationOnce(() => new Promise((resolve) => {
            releaseStaleRefresh = resolve;
          }))
          .mockImplementationOnce(() => new Promise((resolve) => {
            releasePostFailureRefresh = resolve;
          }));

        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_trigger_refresh', sessionID: 'ses_1', permission: 'write', patterns: ['/tmp/t0.txt'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_trigger_refresh');
        await respondToPermission({ id: 'perm_trigger_refresh', approved: false, decision: 'denied' });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(10);
        await expect.poll(() => typeof releaseStaleRefresh).toBe('function');

        // While Refresh #1 is in flight, perm_stale_grant is explicitly approved_for_session and loses its ACK.
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_stale_grant', sessionID: 'ses_1', permission: 'write', patterns: ['/tmp/keep.txt'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_stale_grant');
        await respondToPermission({ id: 'perm_stale_grant', approved: true, decision: 'approved_for_session' });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(11);
        expect(client.permissionReply).toHaveBeenNthCalledWith(11, { requestId: 'perm_stale_grant', reply: 'once' });

        // User switches to read-only. Neither a duplicate SSE permission.asked nor Refresh #1's stale
        // pre-failure snapshot containing perm_stale_grant may downgrade or revoke the grant.
        currentPermissionMode = 'read-only';
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_stale_grant', sessionID: 'ses_1', permission: 'write', patterns: ['/tmp/keep.txt'], always: [], metadata: {} },
          },
        });
        releaseStaleRefresh!([
          { id: 'perm_stale_grant', sessionID: 'ses_1', permission: 'write', patterns: ['/tmp/keep.txt'], always: [], metadata: {} },
        ]);
        await expect.poll(() => typeof releasePostFailureRefresh).toBe('function');
        expect(client.permissionReply.mock.calls.length).toBe(11);
        expect(agentState.completedRequests?.['perm_stale_grant']?.status).toBe('approved');

        // Post-failure Refresh #2 returns empty (confirming OpenCode already accepted `once`):
        // steering reopens and the approved_for_session grant survives once mode returns to default.
        releasePostFailureRefresh!([]);
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);
        expect(agentState.completedRequests?.['perm_stale_grant']?.status).toBe('approved');

        currentPermissionMode = 'default';
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_surviving_grant', sessionID: 'ses_1', permission: 'write', patterns: ['/tmp/keep.txt'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(12);
        expect(client.permissionReply).toHaveBeenNthCalledWith(12, { requestId: 'perm_surviving_grant', reply: 'once' });
        expect(Object.keys(agentState.requests ?? {})).not.toContain('perm_surviving_grant');
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);

        // 6. Overlapping inventory read during a 2nd recovery retry (while already unconfirmed) MUST NOT
        //    pass the fence when Attempt #2 loses its HTTP ACK and mode tightens to `read-only`.
        currentPermissionMode = 'default';
        let releaseRetry1List: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        let releaseAttempt2Reply: ((ack: boolean) => void) | null = null;
        let releaseOverlappingList: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        let releasePostAttempt2List: ((rows: Array<Record<string, unknown>>) => void) | null = null;
        client.permissionReply
          .mockResolvedValueOnce(false) // Attempt #1 fails -> perm_retry_gen enters unconfirmed (gen N)
          .mockImplementationOnce(() => new Promise((resolve) => {
            releaseAttempt2Reply = resolve; // Attempt #2 in flight while overlapping list starts
          }))
          .mockResolvedValueOnce(true); // perm_retry_gen_survives auto-approved after returning to default
        client.permissionList
          .mockImplementationOnce(() => new Promise((resolve) => {
            releaseRetry1List = resolve;
          }))
          .mockImplementationOnce(() => new Promise((resolve) => {
            releaseOverlappingList = resolve;
          }))
          .mockImplementationOnce(() => new Promise((resolve) => {
            releasePostAttempt2List = resolve;
          }));

        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_retry_gen', sessionID: 'ses_1', permission: 'glob', patterns: ['**/*.ts'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_retry_gen');
        await respondToPermission({ id: 'perm_retry_gen', approved: true, decision: 'approved_for_session' });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(13);
        await expect.poll(() => typeof releaseRetry1List).toBe('function');

        // Refresh #1 sees perm_retry_gen still pending and starts Attempt #2 (`once`), paused in flight.
        releaseRetry1List!([
          { id: 'perm_retry_gen', sessionID: 'ses_1', permission: 'glob', patterns: ['**/*.ts'], always: [], metadata: {} },
        ]);
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(14);
        await expect.poll(() => typeof releaseAttempt2Reply).toBe('function');

        // Trigger an overlapping Refresh #2 via server.connected while Attempt #2 is still in flight.
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'server.connected', properties: {} },
        });
        await expect.poll(() => typeof releaseOverlappingList).toBe('function');

        // Attempt #2 now loses its HTTP ACK (after OpenCode executed `once`), bumping attempt generation,
        // and user switches to `read-only` before Refresh #2's stale pre-Attempt-#2 snapshot resolves.
        releaseAttempt2Reply!(false);
        await flushTranscriptCommitMicrotasks();
        currentPermissionMode = 'read-only';
        releaseOverlappingList!([
          { id: 'perm_retry_gen', sessionID: 'ses_1', permission: 'glob', patterns: ['**/*.ts'], always: [], metadata: {} },
        ]);
        await expect.poll(() => typeof releasePostAttempt2List).toBe('function');
        // Stale Refresh #2 MUST be fenced (no call #15 `reject`, no denial recorded).
        expect(client.permissionReply.mock.calls.length).toBe(14);
        expect(agentState.completedRequests?.['perm_retry_gen']?.status).toBe('approved');

        releasePostAttempt2List!([]);
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);
        expect(agentState.completedRequests?.['perm_retry_gen']?.status).toBe('approved');

        // Returning to default confirms the approved_for_session grant for `glob` survived intact.
        currentPermissionMode = 'default';
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_retry_gen_survives', sessionID: 'ses_1', permission: 'glob', patterns: ['**/*.ts'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(15);
        expect(client.permissionReply).toHaveBeenNthCalledWith(15, { requestId: 'perm_retry_gen_survives', reply: 'once' });
        expect(Object.keys(agentState.requests ?? {})).not.toContain('perm_retry_gen_survives');
        await expect.poll(() => runtime.canSteerPrompt()).toBe(true);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('guards turnAwaitingUserResponseCount increments and decrements against stale permission and question waits from prior turns', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const client = createFakeClient();
    let agentState: AgentState = { requests: {}, completedRequests: {} };
    const session = { ...createFakeSession(), getAgentStateSnapshot: () => agentState };
    const permissionSession = createMutableApiSessionClientFixture({
      overrides: {
        sessionId: session.sessionId,
        getAgentStateSnapshot: () => agentState,
        updateAgentState: async (updater) => {
          agentState = updater(agentState);
        },
        updateAgentStateRequestSettlement: async (updater) => {
          agentState = updater(agentState);
        },
      },
    });
    const permissionHandler = new ProviderEnforcedPermissionHandler(permissionSession, { logPrefix: '[Test]' });
    const respondToPermission = (payload: unknown) => permissionSession.rpcHandlerManager.invokeLocal('permission', payload);
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      getPermissionMode: () => 'default',
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let turn1Promise: Promise<void> | null = null;
    let turn2Promise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        turn1Promise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'turn 1', localId: 'local-stale-wait-u1' });
        void turn1Promise.catch(() => undefined);
        await flushTranscriptCommitMicrotasks();
        expect(client.sessionPromptAsync).toHaveBeenCalledTimes(1);

        // Emit a permission, a question, and a bridge-lookup permission in Turn 1.
        // The first two enter the real permission handler; the third pauses in resolvePermissionAskedToolBridge.
        let releaseBridgeLookup: ((rows: unknown[]) => void) | null = null;
        client.sessionMessagesList.mockImplementationOnce(() => new Promise((resolve) => {
          releaseBridgeLookup = resolve;
        }));
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_turn1_stale', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], always: [], metadata: {} },
          },
        });
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'question.asked',
            properties: {
              id: 'q_turn1_stale',
              sessionID: 'ses_1',
              questions: [{ question: 'Proceed?', header: 'Q1', options: [{ label: 'Yes', description: 'Yes' }] }],
            },
          },
        });
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: {
              id: 'perm_turn1_bridge',
              sessionID: 'ses_1',
              permission: 'edit',
              patterns: ['/tmp/bridge.txt'],
              always: [],
              metadata: {},
              tool: { messageID: 'msg_bridge_1', callID: 'call_bridge_1' },
            },
          },
        });
        await flushTranscriptCommitMicrotasks();
        expect(Object.keys(agentState.requests ?? {})).toContain('perm_turn1_stale');
        expect(Object.keys(agentState.requests ?? {})).toContain('q_turn1_stale');
        expect(typeof releaseBridgeLookup).toBe('function');
        expect(runtime.canSteerPrompt()).toBe(false);

        // Cancel Turn 1 (resets turnAwaitingUserResponseCount to 0 and advances turnAwaitingUserResponseEpoch)
        // and start Turn 2 while Turn 1's requests are still unresolved.
        await runtime.cancel();
        await turn1Promise.catch(() => undefined);
        turn1Promise = null;
        const abortCallsAfterTurn1Cancel = client.sessionAbort.mock.calls.length;

        runtime.beginTurn();
        turn2Promise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'turn 2', localId: 'local-stale-wait-u2' });
        const turn2Outcome = observePromiseSettlement(turn2Promise);
        await flushTranscriptCommitMicrotasks();
        expect(client.sessionPromptAsync).toHaveBeenCalledTimes(2);
        expect(runtime.canSteerPrompt()).toBe(true);

        // Unblock Turn 1's stale bridge lookup during Turn 2: it MUST bail out without incrementing
        // Turn 2's wait count or creating a prompt in agentState.requests.
        releaseBridgeLookup!([]);
        await flushTranscriptCommitMicrotasks();
        expect(Object.keys(agentState.requests ?? {})).not.toContain('perm_turn1_bridge');
        expect(Object.keys(agentState.requests ?? {})).not.toContain('call_bridge_1');
        expect(runtime.canSteerPrompt()).toBe(true);

        // Turn 2 enters its own user wait (`turnAwaitingUserResponseCount === 1`).
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_turn2_live', sessionID: 'ses_1', permission: 'bash', patterns: ['pwd'], always: [], metadata: {} },
          },
        });
        await flushTranscriptCommitMicrotasks();
        expect(Object.keys(agentState.requests ?? {})).toContain('perm_turn2_live');
        expect(runtime.canSteerPrompt()).toBe(false);

        // Answer Turn 1's stale permission and question through the real RPC boundary; their `finally` blocks
        // MUST NOT decrement Turn 2's wait counter. Advancing well past the 10s inactivity timeout must
        // keep Turn 2 alive (deadlock guard still sees turnAwaitingUserResponseCount === 1).
        await respondToPermission({ id: 'perm_turn1_stale', approved: false, decision: 'denied' });
        await respondToPermission({ id: 'q_turn1_stale', approved: false, decision: 'denied' });
        await flushTranscriptCommitMicrotasks();
        expect(client.permissionReply).toHaveBeenCalledTimes(1);
        expect(client.questionReject).toHaveBeenCalledTimes(1);

        await advanceTimersAndFlush(20_000);
        expect(turn2Outcome.status).toBe('pending');
        expect(client.sessionAbort).toHaveBeenCalledTimes(abortCallsAfterTurn1Cancel);
        expect(runtime.canSteerPrompt()).toBe(false);

        // Answering Turn 2's live permission through the real RPC boundary decrements Turn 2's wait count
        // to 0, reopens steering, and allows the deadlock guard to resume normally after inactivity.
        await respondToPermission({ id: 'perm_turn2_live', approved: true, decision: 'approved' });
        await flushTranscriptCommitMicrotasks();
        expect(client.permissionReply).toHaveBeenCalledTimes(2);
        expect(runtime.canSteerPrompt()).toBe(true);

        await advanceTimersAndFlush(12_000);
        expect(turn2Outcome.status).toBe('rejected');
        expect(client.sessionAbort).toHaveBeenCalledTimes(abortCallsAfterTurn1Cancel + 1);
      } finally {
        await runtime.cancel().catch(() => {});
        await turn1Promise?.catch(() => undefined);
        await turn2Promise?.catch(() => undefined);
        vi.useRealTimers();
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('reconciles an uncertain resumed-session steer from live user message events and reopens steering before idle', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({ resumeId: 'ses_1', importHistory: false });
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'base task', localId: 'local-live-reconcile-u1' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        expect(runtime.canSteerPrompt()).toBe(true);

        // Resumed-session steer (no caller messageId) loses its HTTP response -> uncertain -> steering closes.
        client.sessionPromptAsync.mockRejectedValueOnce(
          new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 408 Request Timeout'),
        );
        await expect(runtime.steerPrompt('steer while active', { localId: 'local-live-reconcile-u2' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionUnconfirmedError);
        expect(runtime.canSteerPrompt()).toBe(false);

        // While the turn is STILL active (no session.idle), OpenCode emits the steered user message over live SSE.
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: {
              info: { id: 'msg_live_steer_u2', sessionID: 'ses_1', role: 'user', time: { created: 110 } },
            },
          },
        });
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.updated',
            properties: {
              part: {
                id: 'part_live_steer_u2',
                sessionID: 'ses_1',
                messageID: 'msg_live_steer_u2',
                type: 'text',
                text: 'steer while active',
              },
            },
          },
        });

        // Steering must reopen IMMEDIATELY before idle and accept another steer!
        expect(runtime.canSteerPrompt()).toBe(true);
        await expect(runtime.steerPrompt('second live steer', { localId: 'local-live-reconcile-u3' }))
          .resolves.toBeUndefined();
        expect(client.sessionPromptAsync).toHaveBeenCalledTimes(3);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('reconciles buffered live steer user text before replaying deferred terminal replies on 409 rollback', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({ resumeId: 'ses_1', importHistory: false });
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'base task', localId: 'local-rollback-order-u1' });
        void promptPromise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);

        // Steer U2 is accepted without caller messageId.
        await runtime.steerPrompt('keep going', { localId: 'local-rollback-order-u2' });

        // Steer U3 sends identical text; hold U3's POST in flight while U2's user message and terminal
        // assistant reply arrive over live SSE.
        let rejectSteer3!: (err: Error) => void;
        client.sessionPromptAsync.mockImplementationOnce((args) => {
          args?.beforePostCheck?.();
          args?.onBeforePost?.();
          return new Promise<void>((_resolve, reject) => {
            rejectSteer3 = reject;
          });
        });
        const steer3Promise = runtime.steerPrompt('keep going', { localId: 'local-rollback-order-u3' });
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(3);

        // U2's user message arrives while U3 is in flight (buffered because U3 is in_flight with identical text),
        // followed by U2's terminal assistant reply (deferred while U3 is in flight).
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: { info: { id: 'msg_u2_buffered', sessionID: 'ses_1', role: 'user', time: { created: 110 } } },
          },
        });
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.updated',
            properties: {
              part: { id: 'p_u2_buf', sessionID: 'ses_1', messageID: 'msg_u2_buffered', type: 'text', text: 'keep going' },
            },
          },
        });
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: {
              info: {
                id: 'msg_a2_deferred',
                sessionID: 'ses_1',
                role: 'assistant',
                parentID: 'msg_u2_buffered',
                finish: 'stop',
                time: { created: 111, completed: 115 },
              },
            },
          },
        });

        // U3 returns 409 -> rollback MUST match msg_u2_buffered BEFORE replaying msg_a2_deferred so
        // terminal evidence is immediately satisfied even if idle history read fails!
        rejectSteer3(new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'));
        await expect(steer3Promise).rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);

        client.sessionMessagesListRaw.mockRejectedValueOnce(new Error('history read unavailable'));
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('retains speculative steer-matching text until message.updated confirms assistant role and discards stale retry status polls', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1',
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_INTERVAL_MS: '15',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    let resolveStaleStatusPoll!: (value: { ses_1: { type: string; attempt?: number; message?: string; next?: number } }) => void;
    let statusPollCalls = 0;
    client.sessionStatusList.mockImplementation(() => {
      statusPollCalls += 1;
      if (statusPollCalls === 1) {
        return new Promise((resolve) => {
          resolveStaleStatusPoll = resolve;
        });
      }
      return Promise.resolve({ ses_1: { type: 'busy' } });
    });
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({ resumeId: 'ses_1', importHistory: false });
        // Pre-prompt history contains a completed assistant message whose text also equals "keep going".
        // Replayed events for it during a steered turn must NEVER leak into the durable transcript.
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: 'msg_pre_assistant_echo', sessionID: 'ses_1', role: 'assistant', finish: 'stop', time: { created: 10, completed: 11 } }, parts: [{ type: 'text', text: 'keep going' }] },
        ]);
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'initial task', localId: 'local-spec-u1' });
        let rejected: unknown = null;
        void promptPromise.catch((err) => {
          rejected = err;
        });
        await expect.poll(() => statusPollCalls).toBeGreaterThanOrEqual(1);

        // Advance poll epoch via live SSE busy before the stale status poll returns a usage-limit retry.
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
        });
        resolveStaleStatusPoll({
          ses_1: { type: 'retry', attempt: 1, message: 'Usage limit exceeded', next: Date.now() + 60_000 },
        });
        await flushTranscriptCommitMicrotasks();
        expect(rejected).toBeNull();

        // Stream an earlier assistant reply so turnStreamedAssistantMessageIds is non-empty, then steer "keep going".
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.updated', properties: { info: { id: 'msg_a1_pre', sessionID: 'ses_1', role: 'assistant', time: { created: 101 } } } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: { id: 'p_a1_pre', sessionID: 'ses_1', messageID: 'msg_a1_pre', type: 'text', text: 'Working...' } } },
        });

        await runtime.steerPrompt('keep going', { localId: 'local-spec-u2' });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.updated', properties: { info: { id: 'msg_u2_real', sessionID: 'ses_1', role: 'user', time: { created: 110 } } } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: { id: 'p_u2_real', sessionID: 'ses_1', messageID: 'msg_u2_real', type: 'text', text: 'keep going' } } },
        });

        // Send an identical-text steer so turnPendingSteeredPromptTexts contains "keep going", then emit an
        // assistant reply whose text ALSO equals "keep going" BEFORE its assistant message.updated arrives,
        // plus a second assistant message that starts with "keep going" and grows before message.updated
        // (proving the earlier speculative snapshot does not truncate streamed assistant text).
        // Replayed pre-prompt terminal assistant must neither leak into transcript nor mark terminal
        // completion on idle (even when a steer subsequently fails with 409 rollback).
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: { id: 'p_pre_echo', sessionID: 'ses_1', messageID: 'msg_pre_assistant_echo', type: 'text', text: 'keep going' } } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: {
              info: {
                id: 'msg_pre_assistant_echo',
                sessionID: 'ses_1',
                role: 'assistant',
                finish: 'stop',
                time: { created: 10, completed: 11 },
              },
            },
          },
        });
        client.sessionPromptAsync.mockRejectedValueOnce(
          new Error('OpenCode HTTP POST /api/session/ses_1/prompt failed: 409 Conflict'),
        );
        await expect(runtime.steerPrompt('rejected steer after pre-prompt replay', { localId: 'local-spec-409' }))
          .rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
        client.sessionMessagesListRaw.mockResolvedValueOnce([
          { info: { id: 'msg_pre_assistant_echo', sessionID: 'ses_1', role: 'assistant', finish: 'stop', time: { created: 10, completed: 11 } }, parts: [{ type: 'text', text: 'keep going' }] },
        ]);
        let settlementBeforeRealReply: 'pending' | 'resolved' | 'rejected' = 'pending';
        void promptPromise.then(
          () => {
            settlementBeforeRealReply = 'resolved';
          },
          () => {
            settlementBeforeRealReply = 'rejected';
          },
        );
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await flushTranscriptCommitMicrotasks();
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(settlementBeforeRealReply).toBe('pending');

        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } },
        });
        await runtime.steerPrompt('keep going', { localId: 'local-spec-u3' });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: { id: 'p_a3_echo', sessionID: 'ses_1', messageID: 'msg_a3_echo', type: 'text', text: 'keep going' } } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: { id: 'p_a3_grow', sessionID: 'ses_1', messageID: 'msg_a3_grow', type: 'text', text: 'keep going' } } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: { id: 'p_a3_grow', sessionID: 'ses_1', messageID: 'msg_a3_grow', type: 'text', text: 'keep going — all checks passed' } } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.updated', properties: { info: { id: 'msg_u3_real', sessionID: 'ses_1', role: 'user', time: { created: 120 } } } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: { id: 'p_u3_real', sessionID: 'ses_1', messageID: 'msg_u3_real', type: 'text', text: 'keep going' } } },
        });
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: {
              info: {
                id: 'msg_a3_grow',
                sessionID: 'ses_1',
                role: 'assistant',
                parentID: 'msg_u3_real',
                time: { created: 121 },
              },
            },
          },
        });
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: {
              info: {
                id: 'msg_a3_echo',
                sessionID: 'ses_1',
                role: 'assistant',
                parentID: 'msg_u3_real',
                finish: 'stop',
                time: { created: 122, completed: 125 },
              },
            },
          },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(promptPromise).resolves.toBeUndefined();

        const committedRows = getCommittedTranscriptRows(session, { type: 'message' });
        const committed = committedRows.map((row) => String(row.body.message ?? ''));
        expect(committed).toContain('keep going');
        expect(committed).toContain('keep going — all checks passed');
        expect(committedRows.some((row) => row.meta?.opencodeMessageId === 'msg_pre_assistant_echo')).toBe(false);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('recovers failed native child permission replies without blocking parent steering or duplicating in-flight POSTs across parent turn rollover', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
    });
    const client = createFakeClient();
    let agentState: AgentState = { requests: {}, completedRequests: {} };
    const session = { ...createFakeSession(), getAgentStateSnapshot: () => agentState };
    const permissionSession = createMutableApiSessionClientFixture({
      overrides: {
        sessionId: session.sessionId,
        getAgentStateSnapshot: () => agentState,
        updateAgentState: async (updater) => {
          agentState = updater(agentState);
        },
        updateAgentStateRequestSettlement: async (updater) => {
          agentState = updater(agentState);
        },
      },
    });
    const permissionHandler = new ProviderEnforcedPermissionHandler(permissionSession, { logPrefix: '[Test]' });
    const respondToPermission = (payload: unknown) => permissionSession.rpcHandlerManager.invokeLocal('permission', payload);
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler,
      getPermissionMode: () => 'default',
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let turn1Promise: Promise<void> | null = null;
    let turn2Promise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        turn1Promise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'launch child', localId: 'local-child-rec-t1' });
        void turn1Promise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        const t1UserId = readOpenCodePromptAsyncCall(client, 0).messageId!;

        // Register a background Task child session.
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.part.updated',
            properties: {
              part: {
                id: 'child-launch',
                type: 'tool',
                sessionID: 'ses_1',
                messageID: 'msg_parent_launch',
                callID: 'task-child-1',
                tool: 'task',
                state: { status: 'completed', input: { background: true }, metadata: { sessionId: 'ses_child_1', background: true } },
              },
            },
          },
        });

        // Hold the child permission reply POST in flight across a parent turn rollover, then fail BOTH
        // the initial POST and the immediate inventory-driven retry (plus one failed inventory list read)
        // to prove bounded backoff recovery eventually replays the exact saved 'reject' verdict.
        let rejectFirstChildReply!: (err: Error) => void;
        client.permissionReply
          .mockImplementationOnce(() => new Promise<boolean>((_resolve, reject) => {
            rejectFirstChildReply = reject;
          }))
          .mockRejectedValueOnce(new Error('transient inventory retry failure'))
          .mockResolvedValueOnce(true);
        client.permissionList
          .mockResolvedValueOnce([
            { id: 'perm_child_1', sessionID: 'ses_child_1', permission: 'bash', patterns: ['echo child'], always: [], metadata: {} },
          ])
          .mockRejectedValueOnce(new Error('transient inventory read failure'))
          .mockResolvedValue([
            { id: 'perm_child_1', sessionID: 'ses_child_1', permission: 'bash', patterns: ['echo child'], always: [], metadata: {} },
          ]);

        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_child_1', sessionID: 'ses_child_1', permission: 'bash', patterns: ['echo child'], always: [], metadata: {} },
          },
        });
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toContain('perm_child_1');
        // Child permission request must never block parent steering!
        expect(runtime.canSteerPrompt()).toBe(true);

        await respondToPermission({ id: 'perm_child_1', approved: false, decision: 'denied' });
        await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
        expect(client.permissionReply).toHaveBeenNthCalledWith(1, { requestId: 'perm_child_1', reply: 'reject' });

        // Complete Turn 1 and start Turn 2 while child permission reply POST #1 is STILL unsettled.
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'message.updated',
            properties: { info: { id: 'msg_t1_done', sessionID: 'ses_1', role: 'assistant', parentID: t1UserId, finish: 'stop', time: { created: 105, completed: 106 } } },
          },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
        });
        await expect(turn1Promise).resolves.toBeUndefined();

        runtime.beginTurn();
        turn2Promise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'turn 2', localId: 'local-child-rec-t2' });
        void turn2Promise.catch(() => undefined);
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);

        // Re-emitting the same child permission.asked during Turn 2 while POST #1 is still in flight
        // MUST NOT send a duplicate permissionReply POST (proving child in-flight guard survived rollover).
        await client.__emit({
          directory: '/tmp',
          payload: {
            type: 'permission.asked',
            properties: { id: 'perm_child_1', sessionID: 'ses_child_1', permission: 'bash', patterns: ['echo child'], always: [], metadata: {} },
          },
        });
        await flushTranscriptCommitMicrotasks();
        expect(client.permissionReply).toHaveBeenCalledTimes(1);

        // Now POST #1 fails: immediate inventory retry fails too, next backoff permissionList fails,
        // and the subsequent backoff recovery replays the exact recorded 'reject' verdict without
        // blocking Turn 2 steering!
        rejectFirstChildReply(new Error('transient child reply failure'));
        await expect.poll(() => client.permissionReply.mock.calls.length, { timeout: 3_000 }).toBe(3);
        expect(client.permissionReply).toHaveBeenNthCalledWith(2, { requestId: 'perm_child_1', reply: 'reject' });
        expect(client.permissionReply).toHaveBeenNthCalledWith(3, { requestId: 'perm_child_1', reply: 'reject' });
        expect(runtime.canSteerPrompt()).toBe(true);
      } finally {
        await runtime.cancel().catch(() => {});
        await turn1Promise?.catch(() => undefined);
        await turn2Promise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });

  it('requires confirmed provider abort in cancelActiveTurnForInterrupt before tearing down local turn for Pending interrupt_and_send', async () => {
    const restoreEnv = withEnvForTest({
      HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      HAPPIER_OPENCODE_SERVER_ABORT_TIMEOUT_MS: '40',
    });
    const client = createFakeClient();
    const session = createFakeSession();
    const runtime = createOpenCodeServerRuntime({
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
      onThinkingChange: vi.fn(),
    }, {
      createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
    });

    let promptPromise: Promise<void> | null = null;
    try {
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        promptPromise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'long task', localId: 'local-interrupt-confirm-u1' });
        let settlement: 'pending' | 'resolved' | 'rejected' = 'pending';
        void promptPromise.then(
          () => {
            settlement = 'resolved';
          },
          () => {
            settlement = 'rejected';
          },
        );
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        const turn1Token = runtime.getActiveTurnToken();
        expect(turn1Token).not.toBeNull();

        // 1. Mismatched expectedTurnToken refuses to call sessionAbort.
        await expect(runtime.cancelActiveTurnForInterrupt({ expectedTurnToken: { stale: true } }))
          .rejects.toThrow(/changed before interrupt/i);
        expect(client.sessionAbort).not.toHaveBeenCalled();
        expect(settlement).toBe('pending');
        expect(runtime.canSteerPrompt()).toBe(true);

        // 2. Rejected sessionAbort (even if OpenCode emitted a live session.error during the attempt)
        // throws and keeps local turn active without emitting duplicate turn_aborted markers.
        client.sessionAbort.mockImplementationOnce(async () => {
          await client.__emit({
            directory: '/tmp',
            payload: {
              type: 'session.error',
              properties: { sessionID: 'ses_1', error: { name: 'AbortError', data: { message: 'aborted' } } },
            },
          });
          throw new Error('503 interrupt failed');
        });
        await expect(runtime.cancelActiveTurnForInterrupt({ expectedTurnToken: turn1Token }))
          .rejects.toThrow(/503 interrupt failed/i);
        expect(settlement).toBe('pending');
        expect(runtime.getActiveTurnToken()).toBe(turn1Token);
        expect(runtime.canSteerPrompt()).toBe(true);
        expect(sentAgentMessagesOfType(session, 'turn_aborted')).toHaveLength(0);

        // 3. Timed-out sessionAbort aborts the HTTP signal, throws, and keeps local turn active.
        let observedAbortSignal: AbortSignal | undefined;
        client.sessionAbort.mockImplementationOnce((opts?: unknown) => {
          observedAbortSignal = (opts && typeof opts === 'object' && 'signal' in opts)
            ? (opts as { signal?: AbortSignal }).signal
            : undefined;
          return new Promise<void>(() => {});
        });
        await expect(runtime.cancelActiveTurnForInterrupt({ expectedTurnToken: turn1Token }))
          .rejects.toThrow(/did not confirm/i);
        expect(observedAbortSignal?.aborted).toBe(true);
        expect(settlement).toBe('pending');
        expect(runtime.getActiveTurnToken()).toBe(turn1Token);
        expect(runtime.canSteerPrompt()).toBe(true);

        // 4. Confirmed sessionAbort (even when OpenCode emits AbortError session.error during abort)
        // does not reject the turn early or emit duplicate turn_aborted markers; tears down cleanly.
        client.sessionAbort.mockImplementationOnce(async () => {
          await client.__emit({
            directory: '/tmp',
            payload: {
              type: 'session.error',
              properties: { sessionID: 'ses_1', error: { name: 'AbortError', data: { message: 'aborted' } } },
            },
          });
        });
        await expect(runtime.cancelActiveTurnForInterrupt({ expectedTurnToken: turn1Token }))
          .resolves.toBeUndefined();
        await expect.poll(() => settlement).toBe('rejected');
        expect(runtime.canSteerPrompt()).toBe(false);
        expect(sentAgentMessagesOfType(session, 'turn_aborted')).toHaveLength(0);

        // 5. If OpenCode emits V2 session.execution.interrupted while the interrupt HTTP response times out,
        // cancelActiveTurnForInterrupt still rejects (withholding replacement send), while the old turn
        // settles cleanly as cancelled rather than opencode_idle_without_terminal_assistant failure.
        runtime.beginTurn();
        const turn2Promise = (runtime as unknown as {
          sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
        }).sendPromptWithMeta({ text: 'second long task', localId: 'local-interrupt-outcome-u2' });
        let turn2Settlement: 'pending' | 'resolved' | 'rejected' = 'pending';
        let turn2Error: unknown = null;
        void turn2Promise.then(
          () => {
            turn2Settlement = 'resolved';
          },
          (err) => {
            turn2Settlement = 'rejected';
            turn2Error = err;
          },
        );
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);
        const turn2Token = runtime.getActiveTurnToken();
        const cancelTurnCallsBefore = session.sessionTurnLifecycle.cancelTurn.mock.calls.length;
        const failTurnCallsBefore = session.sessionTurnLifecycle.failTurn.mock.calls.length;

        client.sessionAbort.mockImplementationOnce(() => {
          const interrupted = normalizeOpenCodeV2Event('session.execution.interrupted', {
            sessionID: 'ses_1',
            reason: 'user_interrupt',
          });
          void client.__emit({
            directory: '/tmp',
            payload: { type: interrupted.type, properties: interrupted.properties },
          });
          return new Promise<void>(() => {});
        });
        await expect(runtime.cancelActiveTurnForInterrupt({ expectedTurnToken: turn2Token }))
          .rejects.toThrow(/did not confirm/i);
        await expect.poll(() => turn2Settlement).toBe('rejected');
        expect(turn2Error).toBeInstanceOf(Error);
        expect((turn2Error as Error).name).toBe('AbortError');
        expect(String(turn2Error)).toMatch(/interrupted/i);
        expect(session.sessionTurnLifecycle.cancelTurn.mock.calls.length).toBe(cancelTurnCallsBefore + 1);
        expect(session.sessionTurnLifecycle.failTurn.mock.calls.length).toBe(failTurnCallsBefore);
      } finally {
        await runtime.cancel().catch(() => {});
        await promptPromise?.catch(() => undefined);
        await runtime.reset().catch(() => {});
      }
    } finally {
      restoreEnv();
    }
  });
});
