import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Metadata } from '@/api/types';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import {
  ProviderPromptSubmissionRejectedBeforeEffectError,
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
import { resolveOpenCodeUserMessageIdFromMetadata } from './openCodeUserMessageIds';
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
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createSessionProviderInputConsumer } from '@/agent/runtime/sessionInput/SessionProviderInputConsumer';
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
    sessionDelete: vi.fn<OpenCodeServerRuntimeClient['sessionDelete']>(async () => {}),
    sessionUpdate: vi.fn(async ({ sessionId }: { sessionId: string }) => ({ id: sessionId })),
    sessionSetModel: vi.fn<OpenCodeServerRuntimeClient['sessionSetModel']>(async () => {}),
    sessionSetAgent: vi.fn<OpenCodeServerRuntimeClient['sessionSetAgent']>(async () => {}),
    sessionMessageGet: vi.fn<OpenCodeServerRuntimeClient['sessionMessageGet']>(async () => null),
    sessionMessagesList: vi.fn(async (_params: { sessionId: string }) => ([] as unknown[])),
    sessionDiff: vi.fn(async () => ([] as unknown[])),
    sessionPromptAsync: vi.fn<OpenCodeServerRuntimeClient['sessionPromptAsync']>(async () => {}),
    sessionCommand: vi.fn<OpenCodeServerRuntimeClient['sessionCommand']>(async () => {}),
    sessionSummarize: vi.fn(async (_input?: unknown) => {}),
    sessionAbort: vi.fn(async (_input?: unknown) => {}),
    sessionFork: vi.fn(async () => ({ id: 'ses_fork' })),
    sessionTodo: vi.fn(async () => ([] as unknown[])),
    sessionStatusList: vi.fn(async (_signal?: AbortSignal): Promise<Record<string, { type: string }>> => ({ ses_1: { type: statusType } })),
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
    // Use the subscriber's completion only when a test needs to assert what it did not publish.
    __emitAndWait: async (evt: OpenCodeGlobalEvent) => {
      await onEvent?.(evt, { provenance: 'accepted-live', connectionGeneration: 1 });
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
    __emitAndWait: (evt: OpenCodeGlobalEvent) => Promise<void>;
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
  resumeId?: string;
  env?: NodeJS.ProcessEnv;
  pendingQueue?: Parameters<typeof createOpenCodeServerRuntime>[0]['pendingQueue'];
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
    pendingQueue: opts?.pendingQueue,
  }, {
    createClient: async () => client as unknown as OpenCodeServerRuntimeClient,
  });

  await runtime.startOrLoad({ resumeId: opts?.resumeId, importHistory: false });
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
    await expect.poll(runtime.canSteerPrompt).toBe(true);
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
      await expect.poll(runtime.canSteerPrompt).toBe(true);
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

  it.each([false, true])('backfills the first resumed user id for native diff (late inventory: %s)', async (lateInventory) => {
    const client = createFakeClient();
    const session = createFakeSession();
    session.__getMetadata().opencodeSessionId = 'ses_remote';

    let promptSent = false;
    let userVisible = !lateInventory;
    let publishUserAfterNextRead = false;
    client.sessionPromptAsync = vi.fn(async () => {
      promptSent = true;
    });
    client.sessionMessagesList = vi.fn(async () => {
      const includeUser = promptSent && userVisible;
      if (publishUserAfterNextRead) userVisible = true;
      if (!includeUser) {
        return [
          {
            info: { id: 'msg_existing_1', role: 'assistant', time: { created: 1 } },
            parts: [{ type: 'text', text: 'existing' }],
          },
          ...(publishUserAfterNextRead ? [{
            info: { id: 'msg_external_user', role: 'user', time: { created: 3 } },
            parts: [{ type: 'text', text: 'unrelated OpenCode input' }],
          }] : []),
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
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0' },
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
    if (lateInventory) {
      await expect.poll(() => client.sessionMessagesList.mock.calls.filter(([input]) => input.sessionId === 'ses_remote').length)
        .toBeGreaterThanOrEqual(3);
      publishUserAfterNextRead = true;
    }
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

  it.each(['idle', 'failure-before-receipt', 'held identity write', 'failed identity write'] as const)(
    'uses the V2 admission identity for resumed history after the pre-prompt read fails (%s)',
    async (outcome) => {
      const client = createFakeClient();
      const session = createFakeSession();
      session.__getMetadata().opencodeSessionId = 'ses_remote';
      const runtime = createOpenCodeServerRuntime({
        directory: '/tmp',
        env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0' },
        session,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: createFakePermissionHandler() as unknown as ProviderEnforcedPermissionHandler,
        onThinkingChange: vi.fn(),
      }, { createClient: async () => client as unknown as OpenCodeServerRuntimeClient });

      await runtime.startOrLoad({ resumeId: 'ses_remote' });
      const writeMayFinish = createDeferred<void>();
      const writeIdentity = session.updateMetadata.getMockImplementation();
      let identityWrites = 0;
      if (outcome === 'held identity write' || outcome === 'failed identity write') {
        session.updateMetadata.mockImplementation(async (updater: (value: Metadata) => Metadata) => {
          const next = updater(session.__getMetadata());
          if (resolveOpenCodeUserMessageIdFromMetadata(next, 'resumed') && ++identityWrites === 1) {
            if (outcome === 'failed identity write') throw new Error('Temporary identity write failure');
            await writeMayFinish.promise;
          }
          await writeIdentity(updater);
        });
      }
      client.sessionMessagesList.mockRejectedValueOnce(new Error('Pre-prompt inventory unavailable'));
      const admission = createDeferred<string>();
      client.sessionPromptAsync.mockReturnValueOnce(admission.promise);
      if (outcome !== 'failure-before-receipt') admission.resolve('msg_acknowledged_user');
      runtime.beginTurn();
      if (!runtime.sendPromptWithMeta) throw new Error('See OpenCode prompt runtime contract');
      const prompt = runtime.sendPromptWithMeta({ text: 'first after resume', localId: 'resumed' });
      void prompt.catch(() => undefined);
      try {
        await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(1);
        const readsBeforeIdle = client.sessionMessagesList.mock.calls.length;
        client.sessionMessagesList.mockResolvedValue([
          {
            info: { id: 'msg_other_user', role: 'user', sessionID: 'ses_remote' },
            parts: [{ type: 'text', text: 'first after resume' }],
          },
          {
            info: { id: 'msg_other_idle', role: 'idle', sessionID: 'ses_remote', outcome: 'succeeded' },
            parts: [],
          },
          {
            info: { id: 'msg_acknowledged_user', role: 'user', sessionID: 'ses_remote' },
            parts: [{ type: 'text', text: 'first after resume' }],
          },
          {
            info: {
              id: 'msg_recovered_assistant', role: 'assistant', parentID: 'msg_acknowledged_user',
              sessionID: 'ses_remote', finish: 'stop', time: { created: 3, completed: 4 },
            },
            parts: [{ type: 'text', text: 'recovered response' }],
          },
          {
            info: {
              id: 'msg_owned_idle', role: 'idle', sessionID: 'ses_remote',
              ...(outcome !== 'failure-before-receipt' ? { outcome: 'succeeded' } : {
                outcome: 'failed', error: { type: 'output-limit', message: 'Output still truncated' },
              }),
            },
            parts: [],
          },
        ]);
        if (outcome !== 'failure-before-receipt') {
          await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_remote' } } });
          await expect.poll(() => client.sessionDiff.mock.calls.length).toBe(1);
          expect(client.sessionDiff).toHaveBeenCalledWith({ sessionId: 'ses_remote', messageId: 'msg_acknowledged_user' });
          const result = observePromiseSettlement(prompt);
          await expect.poll(() => result.status, { timeout: 500 }).toBe('resolved');
          await expect(prompt).resolves.toBeUndefined();
          writeMayFinish.resolve();
        } else {
          const failed = normalizeOpenCodeV2Event('session.execution.failed', {
            sessionID: 'ses_remote',
            error: { type: 'output-limit', message: 'Output still truncated' },
          });
          await client.__emit({ directory: '/tmp', payload: { type: failed.type, properties: failed.properties } });
          await flushTranscriptCommitMicrotasks();
          admission.resolve('msg_acknowledged_user');
          const result = observePromiseSettlement(prompt);
          await expect.poll(() => result.status).toBe('rejected');
          await expect(prompt).rejects.toThrow('Output still truncated');
          expect(client.sessionDiff).not.toHaveBeenCalled();
        }
        expect(client.sessionMessagesList.mock.calls.length - readsBeforeIdle).toBe(1);
        await expect.poll(() => resolveOpenCodeUserMessageIdFromMetadata(session.__getMetadata(), 'resumed'), {
          timeout: 500,
        }).toBe('msg_acknowledged_user');
        if (outcome === 'held identity write') expect(identityWrites).toBe(1);
        if (outcome === 'failed identity write') expect(identityWrites).toBe(2);
      } finally {
        writeMayFinish.resolve();
        admission.resolve('msg_acknowledged_user');
        await runtime.cancel();
        await prompt.catch(() => undefined);
        await runtime.reset();
      }
    },
  );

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

    await emitAssistantMessageUpdated(client, {
      messageId: 'msg_old_asst',
      finish: 'stop',
      extraInfo: { parentID: 'msg_old_user' },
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
    client.questionList.mockResolvedValue([event.payload.properties]);

    await client.__emit(event);
    await expect.poll(() => client.questionReject.mock.calls.length).toBe(1);
    await client.__emit(event);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(1);
    expect(client.questionReject).toHaveBeenCalledTimes(1);
    rejectFirstDelivery(new Error('transient question rejection delivery failure'));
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
      client.supportsInFlightSteer.mockReturnValue(false);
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

  it('does not poll permission or question inventories during normal live delivery', async () => {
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
      client.permissionList.mockClear();
      client.questionList.mockClear();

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
      client.permissionList.mockClear();
      client.questionList.mockClear();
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

  it.each([
    { generation: 'v2', firstFinish: 'stop', streamed: false },
    { generation: 'v2', firstFinish: 'stop', streamed: true },
    { generation: 'v1', firstFinish: 'length', streamed: false },
  ] as const)('fails closed on ambiguous $generation terminal completions (streamed: $streamed)', async ({ generation, firstFinish, streamed }) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      client.getApiGeneration.mockResolvedValue(generation);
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
              { id: 'msg_ambiguous_terminal_first', createdAtMs: 1_010, completedAtMs: 1_020, finish: firstFinish, text: 'FIRST' },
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

      if (streamed) {
        const messageId = 'msg_ambiguous_terminal_first';
        await emitAssistantMessageUpdated(client, {
          messageId, finish: 'stop', completed: 1_020, extraInfo: { parentID: promptUserMessageId },
        });
        await client.__emit({
          directory: '/tmp',
          payload: { type: 'message.part.updated', properties: { part: {
            id: 'part_streamed_terminal', type: 'text', sessionID: 'ses_1', messageID: messageId, text: 'FIRST',
          } } },
        });
      }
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

  it.each([2, 20])('settles output-limit continuations with one history read and %i prior messages', async (priorMessageCount) => {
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
      const priorMessages = Array.from({ length: priorMessageCount }, (_, index) => ({
        info: { id: `msg_prior_${index}`, role: 'user', sessionID: 'ses_1', time: { created: index } },
        parts: [],
      }));
      client.sessionMessagesList = vi.fn(async () => (promptSubmitted
        ? [
            ...priorMessages,
            ...buildExactParentAssistantInventory({
              promptMessageId: promptUserMessageId,
              assistants: [
                { id: 'msg_truncated_first', createdAtMs: 1_010, completedAtMs: 1_020, finish: 'length', text: 'PARTIAL_1' },
                { id: 'msg_truncated_second', createdAtMs: 1_025, completedAtMs: 1_030, finish: 'length', text: 'PARTIAL_2' },
                { id: 'msg_final_after_length', createdAtMs: 1_040, completedAtMs: 1_050, finish: 'stop', text: 'FINAL_AFTER_LENGTH' },
              ],
            }),
            {
              info: { id: 'msg_idle_succeeded', role: 'idle', sessionID: 'ses_1', outcome: 'succeeded', time: { created: 1_055 } },
              parts: [],
            },
          ]
        : priorMessages));

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-post-length-terminal-reconciliation',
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
      const historyReadsBeforeIdle = client.sessionMessagesList.mock.calls.length;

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
      expect(client.sessionMessagesList.mock.calls.length - historyReadsBeforeIdle).toBe(1);
      expect(JSON.stringify(getCommittedTranscriptRows(started.session, { type: 'message', sidechainId: null })))
        .toContain('FINAL_AFTER_LENGTH');
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it.each(['ordinary', 'steered', 'transient history failure'] as const)('surfaces V2 output-limit failure across the provider execution (%s)', async (scenario) => {
    const steered = scenario === 'steered';
    const retriesHistory = scenario === 'transient history failure';
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let runtime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
    let promptPromise: Promise<void> | null = null;
    try {
      const client = createFakeClient();
      let promptUserMessageId = '';
      let steeredUserMessageId = '';
      let promptSubmitted = false;
      let executionFinished = false;
      client.sessionPromptAsync = vi.fn(async (input) => {
        if (input.delivery === 'steer') {
          steeredUserMessageId = input.messageId ?? '';
        } else {
          promptUserMessageId = input.messageId ?? '';
          promptSubmitted = true;
        }
      });
      client.sessionMessagesList = vi.fn(async () => (promptSubmitted
        ? [
            ...buildExactParentAssistantInventory({
              promptMessageId: promptUserMessageId,
              assistants: [
                { id: 'msg_exhausted_1', createdAtMs: 1_010, completedAtMs: 1_020, finish: 'length', text: 'TRUNC_1' },
              ],
            }),
            ...(executionFinished ? buildExactParentAssistantInventory({
              promptMessageId: steeredUserMessageId || promptUserMessageId,
              assistants: [
                { id: 'msg_exhausted_2', createdAtMs: 1_025, completedAtMs: 1_035, finish: 'length', text: 'TRUNC_2' },
                { id: 'msg_exhausted_3', createdAtMs: 1_040, completedAtMs: 1_050, finish: 'length', text: 'TRUNC_3' },
              ],
            }).slice(steeredUserMessageId ? 0 : 1) : []),
            ...(executionFinished ? [{
              info: {
                id: 'msg_idle_output_limit_failed',
                role: 'idle',
                sessionID: 'ses_1',
                outcome: 'failed',
                error: { type: 'output-limit', message: 'Response still truncated after two output token limit continuations' },
                time: { created: 1_055 },
              },
              parts: [],
            }] : []),
          ]
        : []));

      const started = await beginOpenCodePromptForTest({
        client,
        session: mirrorLifecycleMarkersForTest(createFakeSession()),
        localId: 'local-output-limit-idle-failure',
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
          HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25',
          HAPPIER_OPENCODE_SERVER_ACTIVE_CONTROL_POLL_INTERVAL_MS: '25',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      runtime = started.runtime;
      promptPromise = started.promptPromise;
      const outcome = observePromiseSettlement(promptPromise);
      const messageId = 'msg_exhausted_1';
      await emitAssistantMessageUpdated(client, {
        messageId, finish: 'length', completed: 1_020, extraInfo: { parentID: promptUserMessageId },
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'message.part.updated', properties: { part: {
          id: 'part_exhausted_1', type: 'text', sessionID: 'ses_1', messageID: messageId, text: 'TRUNC_1',
        } } },
      });
      if (steered) client.sessionMessagesList.mockRejectedValueOnce(new Error('Settlement history temporarily unavailable'));
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await advanceTimersAndFlush(5);
      expect(outcome.status).toBe('pending');
      expect(started.onThinkingChange.mock.lastCall).toEqual([true]);
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);

      if (steered) {
        await runtime.steerPrompt('adjust course', { localId: 'steered-output-limit' });
        expect(steeredUserMessageId).not.toBe('');
      }
      executionFinished = true;

      const readsBeforeFailure = client.sessionMessagesList.mock.calls.length;
      if (retriesHistory) client.sessionMessagesList.mockRejectedValueOnce(new Error('Settlement history temporarily unavailable'));

      const normalizedFailed = normalizeOpenCodeV2Event('session.execution.failed', {
        sessionID: 'ses_1',
        error: { type: 'output-limit', message: 'Response still truncated after two output token limit continuations' },
      });
      await started.client.__emit({
        directory: '/tmp',
        payload: { type: normalizedFailed.type, properties: normalizedFailed.properties },
      });
      if (retriesHistory) {
        await advanceTimersAndFlush(5);
        expect(outcome.status).toBe('pending');
        expect(client.sessionMessagesList.mock.calls.length - readsBeforeFailure).toBe(1);
      }
      await advanceTimersAndFlush(25);

      expect(outcome.status).toBe('rejected');
      await expect(promptPromise).rejects.toThrow('Response still truncated after two output token limit continuations');
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
      expect(sentAgentMessagesOfType(started.session, 'turn_failed')).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'opencode_idle_without_terminal_assistant' }),
      ]));
      expect(started.session.sessionTurnLifecycle.failTurn).toHaveBeenCalledTimes(1);
      expect(client.sessionMessagesList.mock.calls.length - readsBeforeFailure).toBe(retriesHistory ? 2 : 1);
      expect(client.sessionStatusList).not.toHaveBeenCalled();
    } finally {
      await runtime?.cancel().catch(() => {});
      await promptPromise?.catch(() => undefined);
      await runtime?.reset().catch(() => {});
      vi.useRealTimers();
    }
  });

  it.each(['no prior idle', 'prior idle', 'idle superseded by busy'] as const)('scopes an uncorrelated V2 failure (%s)', async (status) => {
    const priorIdle = status !== 'no prior idle';
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    let started: Awaited<ReturnType<typeof beginOpenCodePromptForTest>> | undefined;
    try {
      const client = createFakeClient();
      started = await beginOpenCodePromptForTest({
        client,
        env: {
          ...process.env,
          HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
          HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS: '50',
          HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS: '10000',
        },
      });
      const outcome = observePromiseSettlement(started.promptPromise);
      const pendingIdleInventory = createDeferred<unknown[]>();
      if (priorIdle) {
        client.sessionMessagesList.mockReturnValueOnce(pendingIdleInventory.promise);
        await emitTerminalAssistantAndIdle(client, { messageId: 'msg_own_terminal_after_old_failure' });
      }
      const oldFailure = normalizeOpenCodeV2Event('session.execution.failed', {
        sessionID: 'ses_1',
        error: { type: 'output-limit', message: 'Previous execution failed' },
      });
      await client.__emit({ directory: '/tmp', payload: { type: oldFailure.type, properties: oldFailure.properties } });
      if (status === 'idle superseded by busy') {
        const busy = normalizeOpenCodeV2Event('session.execution.started', { sessionID: 'ses_1' });
        await client.__emit({ directory: '/tmp', payload: { type: busy.type, properties: busy.properties } });
      }
      if (priorIdle) {
        pendingIdleInventory.resolve([]);
        if (status === 'idle superseded by busy') {
          await advanceTimersAndFlush(5);
          expect(outcome.status).toBe('pending');
          expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(0);
          await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
        }
      } else {
        await advanceTimersAndFlush(100);
        expect(outcome.status).toBe('pending');
        await emitTerminalAssistantAndIdle(client, { messageId: 'msg_own_terminal_after_old_failure' });
      }
      await advanceTimersAndFlush(5);
      expect(outcome.status).toBe('resolved');
      expect(sentAgentMessagesOfType(started.session, 'turn_failed')).toHaveLength(0);
      await expect(started.promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(started.session, 'task_complete')).toHaveLength(1);
    } finally {
      await started?.runtime.cancel();
      await started?.promptPromise.catch(() => undefined);
      await started?.runtime.reset();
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
      client.sessionMessagesList = vi.fn(async () => promptUserMessageId ? [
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
      ] : []);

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

  it.each(['push', 'watchdog'] as const)('ignores an idle poll superseded by a busy %s observation', async (source) => {
    const client = createFakeClient();
    const status = createDeferred<{ ses_1: { type: string } }>();
    client.__setStatusType('busy');
    client.sessionStatusList.mockReturnValueOnce(status.promise);
    const { runtime, session, promptPromise } = await beginOpenCodePromptForTest({
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1' },
    });
    const outcome = observePromiseSettlement(promptPromise);
    try {
      await expect.poll(() => client.sessionStatusList.mock.calls.length).toBe(1);
      if (source === 'push') {
        const started = normalizeOpenCodeV2Event('session.execution.started', { sessionID: 'ses_1' });
        await client.__emit({ directory: '/tmp', payload: { type: started.type, properties: started.properties } });
      } else {
        expect((await runtime.probeTurnLiveness()).active).toBe(true);
        expect(client.sessionStatusList).toHaveBeenCalledTimes(2);
      }
      status.resolve({ ses_1: { type: 'idle' } });
      await new Promise<void>((resolve) => setImmediate(resolve));
      await emitAssistantMessageUpdated(client, { messageId: 'msg_before_new_execution', finish: 'stop' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      status.resolve({ ses_1: { type: 'busy' } });
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it.each([
    { source: 'poll', foreignSessions: 2 },
    { source: 'poll', foreignSessions: 20 },
    { source: 'watchdog', foreignSessions: 2 },
    { source: 'watchdog', foreignSessions: 20 },
  ])('settles from $source while $foreignSessions other OpenCode sessions stream', async ({ source, foreignSessions }) => {
    const client = createFakeClient();
    const status = createDeferred<{ ses_1: { type: string } }>();
    client.sessionStatusList.mockReturnValueOnce(status.promise);
    const { runtime, session, promptPromise } = await beginOpenCodePromptForTest({
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: source === 'poll' ? '1' : '0' },
    });
    try {
      const probe = source === 'watchdog' ? runtime.probeTurnLiveness() : undefined;
      await expect.poll(() => client.sessionStatusList.mock.calls.length).toBe(1);
      const userMessageId = readOpenCodePromptAsyncCall(client, 0).messageId;
      const history = [
        { info: { id: userMessageId, role: 'user', sessionID: 'ses_1', time: { created: 10 } }, parts: [] },
        {
          info: {
            id: 'terminal-assistant', role: 'assistant', parentID: userMessageId,
            sessionID: 'ses_1', finish: 'stop', time: { created: 11, completed: 12 },
          },
          parts: [{ id: 'assistant-text', type: 'text', text: 'finished' }],
        },
        { info: { id: 'terminal-idle', role: 'idle', sessionID: 'ses_1', outcome: 'succeeded', time: { created: 13 } }, parts: [] },
      ];
      client.sessionMessagesListRaw.mockClear();
      client.sessionMessagesListRaw.mockResolvedValue(history);
      for (let index = 0; index < foreignSessions; index++) {
        const started = normalizeOpenCodeV2Event('session.execution.started', { sessionID: `other-${index}` });
        await client.__emit({ directory: '/tmp', payload: { type: started.type, properties: started.properties } });
      }
      status.resolve({ ses_1: { type: 'idle' } });
      await probe;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      await expect(promptPromise).resolves.toBeUndefined();
      expect(client.sessionStatusList).toHaveBeenCalledTimes(1);
      expect(client.sessionMessagesListRaw).toHaveBeenCalledTimes(1);
    } finally {
      status.resolve({ ses_1: { type: 'idle' } });
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it.each(['settles', 'resumes', 'cancels'] as const)('handles a newer idle watchdog observation when the execution %s', async (outcome) => {
    const client = createFakeClient();
    const olderStatus = createDeferred<{ ses_1: { type: string } }>();
    client.sessionStatusList.mockReturnValueOnce(olderStatus.promise);
    const pausedHistory = createDeferred<unknown[]>();
    const historyReadStarted = createDeferred<void>();
    const { runtime, session, promptPromise } = await beginOpenCodePromptForTest({
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1' },
    });
    try {
      await expect.poll(() => client.sessionStatusList.mock.calls.length).toBe(1);
      const userMessageId = readOpenCodePromptAsyncCall(client, 0).messageId;
      if (!userMessageId) throw new Error('Expected the admitted provider user message ID');
      const history = [
        {
          info: { id: userMessageId, role: 'user', sessionID: 'ses_1', time: { created: 10 } },
          parts: [{ id: 'user-text', type: 'text', text: 'hello' }],
        },
        {
          info: {
            id: 'terminal-assistant', role: 'assistant', parentID: userMessageId,
            sessionID: 'ses_1', finish: 'stop', time: { created: 11, completed: 12 },
          },
          parts: [{ id: 'assistant-text', type: 'text', text: 'finished' }],
        },
        {
          info: { id: 'terminal-idle', role: 'idle', sessionID: 'ses_1', outcome: 'succeeded', time: { created: 13 } },
          parts: [],
        },
      ];
      client.sessionMessagesListRaw.mockResolvedValue(history);
      if (outcome !== 'settles') {
        client.sessionMessagesListRaw.mockImplementationOnce(() => {
          historyReadStarted.resolve();
          return pausedHistory.promise;
        });
      }
      const probe = runtime.probeTurnLiveness();
      if (outcome === 'cancels') {
        const probeOutcome = observePromiseSettlement(probe);
        await historyReadStarted.promise;
        await runtime.cancel();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(probeOutcome.status).toBe('resolved');
        expect((await probe).active).toBe(false);
        pausedHistory.resolve(history);
      } else if (outcome === 'resumes') {
        await historyReadStarted.promise;
        const started = normalizeOpenCodeV2Event('session.execution.started', { sessionID: 'ses_1' });
        await client.__emit({ directory: '/tmp', payload: { type: started.type, properties: started.properties } });
        await new Promise<void>(resolve => setImmediate(resolve));
        pausedHistory.resolve(history);
        expect((await probe).active).toBe(true);
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
        await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      } else {
        expect((await probe).active).toBe(false);
        expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      }
      expect(client.sessionStatusList).toHaveBeenCalledTimes(2);
      olderStatus.resolve({ ses_1: { type: 'idle' } });
      if (outcome === 'cancels') await expect(promptPromise).rejects.toThrow('OpenCode session aborted');
      else await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(outcome === 'cancels' ? 0 : 1);
    } finally {
      pausedHistory.resolve([]);
      olderStatus.resolve({ ses_1: { type: 'idle' } });
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('settles a cancelled submission and aborts its pending control-plane status read', async () => {
    const client = createFakeClient();
    const status = createDeferred<{ ses_1: { type: string } }>();
    client.sessionStatusList.mockImplementationOnce(signal => {
      signal?.addEventListener('abort', () => status.reject(signal.reason), { once: true });
      return status.promise;
    });
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '1' },
    });
    const outcome = observePromiseSettlement(promptPromise);
    try {
      await expect.poll(() => client.sessionStatusList.mock.calls.length).toBe(1);
      await runtime.cancel();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(outcome.status).toBe('rejected');
      expect(client.sessionStatusList.mock.calls[0]?.[0]?.aborted).toBe(true);
      await expect(promptPromise).rejects.toThrow('OpenCode session aborted');
    } finally {
      status.resolve({ ses_1: { type: 'idle' } });
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('releases a watchdog status read when the turn ends during shared transport recovery', async () => {
    const client = createFakeClient();
    const recovery = createDeferred<{ ses_1: { type: string } }>();
    client.sessionStatusList.mockReturnValueOnce(recovery.promise);
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0' },
    });
    try {
      const probe = runtime.probeTurnLiveness();
      const outcome = observePromiseSettlement(probe);
      await expect.poll(() => client.sessionStatusList.mock.calls.length).toBe(1);
      await runtime.cancel();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(outcome.status).toBe('resolved');
      expect((await probe).active).toBe(false);
      expect((await runtime.probeTurnLiveness()).active).toBe(false);
      expect(client.sessionStatusList).toHaveBeenCalledTimes(1);
    } finally {
      recovery.resolve({ ses_1: { type: 'busy' } });
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('reports an inactive watchdog after a terminal usage-limit retry', async () => {
    const client = createFakeClient();
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0' },
    });
    try {
      const status = { type: 'retry', attempt: 10, message: 'The usage limit has been reached', next: Date.now() + 60_000 };
      client.sessionStatusList.mockResolvedValueOnce({ ses_1: status });
      expect((await runtime.probeTurnLiveness()).active).toBe(false);
      await expect(promptPromise).rejects.toThrow('The usage limit has been reached');
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('ignores a watchdog status response that predates a newer idle event', async () => {
    const client = createFakeClient();
    const status = createDeferred<{ ses_1: { type: string } }>();
    const diff = createDeferred<unknown[]>();
    client.sessionStatusList.mockReturnValueOnce(status.promise);
    client.sessionDiff.mockReturnValueOnce(diff.promise);
    const { runtime, session, promptPromise } = await beginOpenCodePromptForTest({
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0' },
    });
    try {
      const probe = runtime.probeTurnLiveness();
      await expect.poll(() => client.sessionStatusList.mock.calls.length).toBe(1);
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_after_watchdog_read' });
      await expect.poll(() => client.sessionDiff.mock.calls.length).toBe(1);
      status.resolve({ ses_1: { type: 'busy' } });
      await probe;
      diff.resolve([]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
      await expect(promptPromise).resolves.toBeUndefined();
    } finally {
      status.resolve({ ses_1: { type: 'idle' } });
      diff.resolve([]);
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it.each(['handled', 'queued'])('restarts pending idle settlement on a %s busy event during the diff read', async (delivery) => {
    const client = createFakeClient();
    const diff = createDeferred<unknown[]>();
    client.sessionDiff.mockReturnValueOnce(diff.promise);
    const providers = createDeferred<Awaited<ReturnType<typeof client.providersList>>>();
    const { runtime, session, promptPromise } = await beginOpenCodePromptForTest({
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0' },
    });
    const outcome = observePromiseSettlement(promptPromise);
    try {
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_before_new_execution' });
      await expect.poll(() => client.sessionDiff.mock.calls.length).toBe(1);
      if (delivery === 'queued') {
        const previousProviderReads = client.providersList.mock.calls.length;
        client.providersList.mockReturnValueOnce(providers.promise);
        void client.__emit({ directory: '/tmp', payload: { type: 'provider.updated', properties: {} } });
        await expect.poll(() => client.providersList.mock.calls.length).toBe(previousProviderReads + 1);
      }
      const started = normalizeOpenCodeV2Event('session.execution.started', { sessionID: 'ses_1' });
      const eventDelivery = client.__emit({ directory: '/tmp', payload: { type: started.type, properties: started.properties } });
      if (delivery === 'handled') await eventDelivery;
      diff.resolve([]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      providers.resolve([]);
      await eventDelivery;
      await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      await expect(promptPromise).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      providers.resolve([]);
      diff.resolve([]);
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('does not publish a cancelled turn diff or complete a replacement prompt', async () => {
    const client = createFakeClient();
    const diff = createDeferred<unknown[]>();
    client.sessionDiff.mockReturnValueOnce(diff.promise);
    const { runtime, session, promptPromise } = await beginOpenCodePromptForTest({
      client,
      localId: 'native-diff-cancelled-prompt',
      env: {
        ...process.env,
        HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0',
      },
    });
    let replacement: Promise<void> | undefined;
    try {
      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_cancelled_diff_reply' });
      await expect.poll(() => client.sessionDiff.mock.calls.length).toBe(1);
      await runtime.cancel();
      await expect(promptPromise).rejects.toThrow('OpenCode session aborted');

      runtime.beginTurn();
      replacement = runtime.sendPromptWithMeta({ text: 'replacement', localId: 'native-diff-replacement-prompt' });
      const outcome = observePromiseSettlement(replacement);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);

      diff.resolve([
        { path: 'src/cancelled.ts', before: 'old', after: 'new' },
      ]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(outcome.status).toBe('pending');
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      expect(sentAgentMessagesOfType(session, 'tool-call')).not.toContainEqual(expect.objectContaining({ name: 'Diff' }));

      await emitTerminalAssistantAndIdle(client, { messageId: 'msg_replacement_diff_reply' });
      await expect(replacement).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      diff.resolve([]);
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await replacement?.catch(() => undefined);
    }
  });

  it('keeps a cancelled turn’s late diff and completion out of the next turn', async () => {
    const client = createFakeClient();
    let finishDiff: ((diff: unknown[]) => void) | undefined;
    client.sessionDiff.mockImplementationOnce(() => new Promise((resolve) => {
      finishDiff = resolve;
    }));
    const { runtime, session, promptPromise } = await beginOpenCodePromptForTest({ client });
    let nextPrompt: Promise<void> | undefined;
    try {
      await emitTerminalAssistantAndIdle(client, { messageId: 'old_turn_assistant' });
      await expect.poll(() => finishDiff !== undefined).toBe(true);
      await runtime.cancelActiveTurnForInterrupt();
      await expect(promptPromise).rejects.toThrow();

      runtime.beginTurn();
      nextPrompt = runtime.sendPromptWithMeta({ text: 'next turn', localId: 'next-turn' });
      void nextPrompt.catch(() => undefined);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);

      finishDiff?.([{ path: 'old.ts', oldText: 'a', newText: 'b' }]);
      await flushTranscriptCommitMicrotasks();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(0);
      expect(sentAgentMessagesOfType(session, 'tool-call')).toHaveLength(0);
      expect(runtime.isTurnInFlight()).toBe(true);
      await emitTerminalAssistantAndIdle(client, { messageId: 'new_turn_assistant' });
      await expect(nextPrompt).resolves.toBeUndefined();
      expect(sentAgentMessagesOfType(session, 'task_complete')).toHaveLength(1);
    } finally {
      finishDiff?.([]);
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await nextPrompt?.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('keeps cancelled turn history from claiming or rejecting the replacement input', async () => {
    const client = createFakeClient();
    const { runtime, session, promptPromise } = await beginOpenCodePromptForTest({ client, resumeId: 'ses_1' });
    let finishInventory: ((messages: unknown[]) => void) | undefined;
    client.sessionMessagesListRaw.mockImplementationOnce(() => new Promise((resolve) => {
      finishInventory = resolve;
    }));
    let nextPrompt: Promise<void> | undefined;
    try {
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await expect.poll(() => finishInventory !== undefined).toBe(true);
      await runtime.cancelActiveTurnForInterrupt();
      await expect(promptPromise).rejects.toThrow();

      runtime.beginTurn();
      nextPrompt = runtime.sendPromptWithMeta({ text: 'hello', localId: 'replacement-input' });
      const outcome = observePromiseSettlement(nextPrompt);
      await expect.poll(() => client.sessionPromptAsync.mock.calls.length).toBe(2);

      finishInventory?.([
        {
          info: { id: 'old_user', role: 'user', sessionID: 'ses_1', time: { created: 10 } },
          parts: [{ type: 'text', text: 'hello' }],
        },
        {
          info: {
            id: 'old_assistant', role: 'assistant', sessionID: 'ses_1', parentID: 'old_user',
            time: { created: 11, completed: 12 }, error: { name: 'UnknownError', data: { message: 'Old provider failure' } },
          },
          parts: [],
        },
      ]);
      await flushTranscriptCommitMicrotasks();
      expect(outcome.status).toBe('pending');
      expect(JSON.stringify(session.getMetadataSnapshot())).not.toContain('old_user');

      client.sessionMessagesListRaw.mockResolvedValue([
        {
          info: { id: 'replacement_user', role: 'user', sessionID: 'ses_1', time: { created: 20 } },
          parts: [{ type: 'text', text: 'hello' }],
        },
        {
          info: {
            id: 'replacement_assistant', role: 'assistant', sessionID: 'ses_1', parentID: 'replacement_user',
            finish: 'stop', time: { created: 21, completed: 22 },
          },
          parts: [{ type: 'text', text: 'OK' }],
        },
      ]);
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });
      await expect.poll(() => JSON.stringify(session.getMetadataSnapshot())).toContain('replacement_user');
      await expect(nextPrompt).resolves.toBeUndefined();
    } finally {
      finishInventory?.([]);
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await nextPrompt?.catch(() => undefined);
      await runtime.reset();
    }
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
      && (value as { sidechainId?: string }).sidechainId === 'ses_child')).toBe(true);
    if (terminalBeforeAcknowledgement) {
      await emitNative('session.text.delta', { sessionID: 'ses_child', assistantMessageID: 'child-native-message', ordinal: 0, delta: 'NATIVE_CHILD' });
      await client.__emitAndWait({
        directory: '/tmp',
        payload: normalizeOpenCodeV2Event('session.execution.succeeded', { sessionID: 'ses_child' }),
      });
      expect(sentAgentMessagesOfType(session, 'tool-result')).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ callId: 'native-subagent-call' }),
      ]));
    }
    await emitNative('session.tool.success', { ...parentTool, content: [{ type: 'text', text: 'launch acknowledged' }], metadata: { sessionID: 'ses_child', status: 'running' }, executed: true });
    expect(sentAgentMessagesOfType(session, 'tool-call')).toEqual(expect.arrayContaining([expect.objectContaining({ callId: 'native-subagent-call', name: 'subagent' })]));
    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'native-subagent-call', output: { status: 'async_launched', sidechainId: 'ses_child' } }),
    ]));
    await emitTerminalAssistantAndIdle(client, { messageId: 'parent-complete' });
    await promptPromise;
    if (!terminalBeforeAcknowledgement) {
      await emitNative('session.text.delta', { sessionID: 'ses_child', assistantMessageID: 'child-native-message', ordinal: 0, delta: 'NATIVE_CHILD' });
      await emitNative('session.execution.succeeded', { sessionID: 'ses_child' });
    }
    await expect.poll(() => getCommittedTranscriptRows(session, { sidechainId: 'ses_child' }).some((row) => row.body.message === 'NATIVE_CHILD')).toBe(true);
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
    const started = normalizeOpenCodeV2Event('session.execution.started', { sessionID: 'ses_child' });
    await client.__emitAndWait({ directory: '/tmp', payload: started });
    const parentSettlement = observePromiseSettlement(promptPromise);
    if (outcome === 'failed') {
      await emitAssistantMessageUpdated(client, { sessionId: 'ses_child', messageId: 'truncated-child', finish: 'length' });
      expect(sentAgentMessagesOfType(session, 'tool-result')).toMatchObject([
        { callId: 'background-task', output: { status: 'async_launched', sidechainId: 'ses_child' } },
      ]);
    }
    const normalized = normalizeOpenCodeV2Event(`session.execution.${outcome}`, {
      sessionID: 'ses_child', reason: 'user', error: { name: 'ProviderError', message: 'Child failed' },
    });
    await client.__emitAndWait({ directory: '/tmp', payload: { type: normalized.type, properties: normalized.properties } });
    expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'background-task', output: { status: 'async_launched', sidechainId: 'ses_child' } }),
      expect.objectContaining({
        ...(outcome === 'succeeded' ? {} : { isError: true }),
        output: expect.objectContaining({
          sidechainId: 'ses_child',
          status: { succeeded: 'completed', failed: 'failed', interrupted: 'cancelled' }[outcome],
        }),
      }),
    ]));
    expect(parentSettlement.status).toBe('pending');
    await runtime.reset();
    await promptPromise.catch(() => undefined);
  });

  it('acknowledges each submission to the same running child without duplicating its outcome', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const emitNative = async (type: string, data: Record<string, unknown>) => {
      const normalized = normalizeOpenCodeV2Event(type, data);
      await client.__emit({ directory: '/tmp', payload: { type: normalized.type, properties: normalized.properties } });
    };
    const initialCall = { sessionID: 'ses_1', assistantMessageID: 'parent-msg-1', id: 'subagent-launch-call' };
    await emitNative('session.tool.input.started', { ...initialCall, name: 'subagent' });
    await emitNative('session.tool.called', { ...initialCall, input: { agent: 'general', description: 'Initial child', prompt: 'Start work' }, executed: true });
    await emitNative('session.tool.success', { ...initialCall, content: [{ type: 'text', text: 'working in background' }], metadata: { sessionID: 'ses_child', status: 'running' }, executed: true });

    await emitNative('session.execution.started', { sessionID: 'ses_child' });
    await emitNative('session.text.delta', { sessionID: 'ses_child', assistantMessageID: 'child-msg-1', ordinal: 0, delta: 'PART_ONE' });

    const followupCall = { sessionID: 'ses_1', assistantMessageID: 'parent-msg-2', id: 'subagent-followup-call' };
    await emitNative('session.tool.input.started', { ...followupCall, name: 'subagent' });
    await emitNative('session.tool.called', { ...followupCall, input: { agent: 'general', description: 'Follow-up', prompt: 'Extra context' }, executed: true });
    await emitNative('session.tool.success', { ...followupCall, content: [{ type: 'text', text: 'working in background' }], metadata: { sessionID: 'ses_child', status: 'running' }, executed: true });

    await emitNative('session.text.delta', { sessionID: 'ses_child', assistantMessageID: 'child-msg-2', ordinal: 0, delta: 'PART_TWO' });
    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-call')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: followupCall.id }),
    ]));

    const receipts = [
      expect.objectContaining({ callId: initialCall.id, output: { status: 'async_launched', sidechainId: 'ses_child' } }),
      expect.objectContaining({ callId: followupCall.id, output: { status: 'async_launched', sidechainId: 'ses_child' } }),
    ];
    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual(receipts);

    await emitNative('session.execution.succeeded', { sessionID: 'ses_child' });
    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual([
      ...receipts,
      expect.objectContaining({ output: { status: 'completed', sidechainId: 'ses_child' } }),
    ]);
    await expect.poll(() => getCommittedTranscriptRows(session, { sidechainId: 'ses_child' })
      .map((row) => row.body.message)).toEqual(expect.arrayContaining(['PART_ONE', 'PART_TWO']));

    await emitTerminalAssistantAndIdle(client, { messageId: 'parent-complete' });
    await promptPromise;
    await runtime.reset();
  });

  it('does not use a previous live execution to settle a resumed child follow-up', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const child = { sessionID: 'ses_child' };
    const initial = { sessionID: 'ses_1', assistantMessageID: 'parent-msg-1', id: 'initial' };
    const followup = { ...initial, assistantMessageID: 'parent-msg-2', id: 'followup' };
    const metadata = { ...child, status: 'running' };
    const emit = (type: string, data: Record<string, unknown>) => client.__emitAndWait({
      directory: '/tmp', payload: normalizeOpenCodeV2Event(type, data),
    });
    const success = (call: typeof initial) => emit('session.tool.success', { ...call, executed: true,
      content: [{ type: 'text', text: 'started' }], metadata });
    const launch = async (call: typeof initial) => {
      await emit('session.tool.input.started', { ...call, name: 'subagent' });
      await emit('session.tool.called', { ...call, input: { prompt: call.id, ...(call === followup ? { sessionID: child.sessionID } : {}) }, executed: true });
      await emit('session.tool.progress', { ...call, metadata });
    };
    const results = () => sentAgentMessagesOfType(session, 'tool-result') as Array<{ callId: string }>;
    const receipts = () => results().filter((result) =>
      result.callId === initial.id || result.callId === followup.id);
    const runs = () => (sentAgentMessagesOfType(session, 'tool-call') as Array<{ callId: string; name: string }>)
      .filter((call) => call.name === 'SubAgent');
    const outcomes = () => results().filter((result) =>
      runs().some((run) => run.callId === result.callId));
    try {
      await launch(initial);
      await emit('session.execution.started', child);
      await success(initial);
      expect(receipts()).toMatchObject([{ callId: 'initial', output: { status: 'async_launched' } }]);
      expect(outcomes()).toHaveLength(0);
      await launch(followup);
      await emit('session.execution.succeeded', child);
      await emit('session.execution.started', child);
      await success(followup);
      expect(receipts()).toMatchObject([
        { callId: 'initial', output: { status: 'async_launched', sidechainId: 'ses_child' } },
        { callId: 'followup', output: { status: 'async_launched', sidechainId: 'ses_child' } },
      ]);
      expect(outcomes()).toMatchObject([{ output: { status: 'completed', sidechainId: 'ses_child' } }]);
      await emit('session.execution.failed', { ...child, error: { name: 'ProviderError', message: 'follow-up failed' } });
      expect(outcomes()).toMatchObject([
        { output: { status: 'completed', sidechainId: 'ses_child' } },
        { isError: true, output: { status: 'failed', sidechainId: 'ses_child', content: 'follow-up failed' } },
      ]);
      expect(new Set(runs().map((run) => run.callId)).size).toBe(2);
      expect(receipts()).toHaveLength(2);
    } finally {
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each([
    'live', 'history', 'retained', 'progress after foreground retirement', 'receipt after foreground retirement',
    'promotion before foreground idle', 'promotion after a replacement binding',
  ] as const)('preserves the original child sidechain for a promoted V1 task (%s)', async (evidence) => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const childId = 'ses_promoted_child';
    const retiredBeforeIdle = evidence === 'promotion before foreground idle';
    const replacement = evidence === 'promotion after a replacement binding';
    const retired = retiredBeforeIdle || replacement || evidence.endsWith('after foreground retirement');
    const task = { id: 'promoted-part', type: 'tool', sessionID: 'ses_1', messageID: 'parent-task-message', callID: 'promoted-task', tool: 'task' };
    const part = (status: 'running' | 'completed', metadata: Record<string, unknown>) => ({
      ...task, state: { status, input: { description: 'Promoted task' }, metadata },
    });
    const emitTask = (toolPart: ReturnType<typeof part>) => client.__emitAndWait({
      directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: toolPart } },
    });
    try {
      const background = { sessionId: childId, background: true, jobId: childId };
      const childBusy = () => client.__emitAndWait({ directory: '/tmp', payload: {
        type: 'session.status', properties: { sessionID: childId, status: { type: 'busy' } },
      } });
      if (evidence === 'retained') {
        await emitTask({ ...part('completed', background), id: 'previous-part', callID: 'previous-task' });
        await childBusy();
        await emitTerminalAssistantAndIdle(client, { sessionId: childId, messageId: 'previous-child-message' });
        await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
          expect.objectContaining({ output: { status: 'completed', sidechainId: childId } }),
        ]));
      }
      await emitTask(part('running', { sessionId: childId }));
      if (evidence === 'live') await childBusy();
      if (retiredBeforeIdle) {
        await emitAssistantMessageUpdated(client, { sessionId: childId, messageId: 'foreground-child-message', completed: 1, finish: 'stop' });
      } else if (retired || evidence === 'history') {
        await emitTerminalAssistantAndIdle(client, { sessionId: childId, messageId: 'foreground-child-message' });
      }
      if (evidence === 'history') {
        const parentSettlement = promptPromise.catch(() => undefined);
        await runtime.cancel();
        await parentSettlement;
        client.sessionMessagesListRaw.mockImplementation(async ({ sessionId }) => sessionId === 'ses_1' ? [{
          info: { role: 'assistant', id: task.messageID, sessionID: task.sessionID },
          parts: [part('completed', background)],
        }] : []);
        await client.__emitAndWait({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      } else if (retired) {
        if (replacement) {
          await emitTask({ ...part('completed', background), id: 'replacement-part', callID: 'replacement-task' });
        }
        await emitTask(part(evidence === 'receipt after foreground retirement' ? 'completed' : 'running', background));
        expect(sentAgentMessagesOfType(session, 'tool-call')
          .filter((call) => (call as { name?: string }).name === 'SubAgent')).toEqual([]);
        if (retiredBeforeIdle) {
          await childBusy();
          await client.__emitAndWait({ directory: '/tmp', payload: {
            type: 'session.idle', properties: { sessionID: childId },
          } });
          expect(sentAgentMessagesOfType(session, 'tool-call')
            .filter((call) => (call as { name?: string }).name === 'SubAgent')).toEqual([]);
        }
        await childBusy();
        await emitTask(part('completed', background));
      } else {
        await emitTask(part('running', background));
        if (evidence === 'live') {
          await emitTerminalAssistantAndIdle(client, { sessionId: childId, messageId: 'promoted-child-message' });
        } else {
          await childBusy();
        }
        await emitTask(part('completed', background));
      }
      const sidechainId = evidence === 'retained' || replacement ? childId : task.callID;
      await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
        expect.objectContaining({ callId: task.callID, output: { status: 'async_launched', sidechainId } }),
      ]));
      if (replacement) {
        expect(sentAgentMessagesOfType(session, 'tool-result')).toContainEqual(
          expect.objectContaining({ callId: 'replacement-task', output: { status: 'async_launched', sidechainId } }),
        );
      }
      const runs = sentAgentMessagesOfType(session, 'tool-call') as Array<{ callId: string; name: string; input: unknown }>;
      const childRuns = runs.filter(value => value.name === 'SubAgent');
      if (evidence === 'history') {
        expect(childRuns).toEqual([]);
        await emitAssistantMessageUpdated(client, { sessionId: childId, messageId: 'promoted-child-message', completed: 1, finish: 'stop' });
        expect(sentAgentMessagesOfType(session, 'tool-call')).toEqual(runs);
        expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual([
          expect.objectContaining({ callId: task.callID, output: { status: 'async_launched', sidechainId } }),
        ]);
        await childBusy();
        const liveRun = (sentAgentMessagesOfType(session, 'tool-call') as typeof runs).find((call) => call.name === 'SubAgent');
        expect(liveRun?.input).toMatchObject({ sidechainId });
        await emitTerminalAssistantAndIdle(client, { sessionId: childId, messageId: 'witnessed-child-message' });
        expect(sentAgentMessagesOfType(session, 'tool-result')).toContainEqual(
          expect.objectContaining({ callId: liveRun?.callId, output: { status: 'completed', sidechainId } }),
        );
        return;
      }
      expect(childRuns).toHaveLength(evidence === 'retained' ? 2 : 1);
      const run = childRuns.at(-1);
      expect(run?.input).toMatchObject({ sidechainId });
      if (evidence === 'retained' || retired) {
        await emitTerminalAssistantAndIdle(client, { sessionId: childId, messageId: 'promoted-child-message' });
      }
      await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
        expect.objectContaining({ callId: run?.callId, output: { status: 'completed', sidechainId } }),
      ]));
    } finally {
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each([
    { overlappingProgress: false, firstEvidence: 'attention' },
    { overlappingProgress: true, firstEvidence: 'attention' },
    { overlappingProgress: true, firstEvidence: 'text' },
  ] as const)('routes a reused V2 child on $firstEvidence after a missed start (overlap: $overlappingProgress)', async ({ overlappingProgress, firstEvidence }) => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const child = { sessionID: 'ses_reused_child' };
    const metadata = { ...child, status: 'running' };
    const initial = { sessionID: 'ses_1', assistantMessageID: 'first-task-message', id: 'first-task' };
    const followup = { ...initial, assistantMessageID: 'next-task-message', id: 'next-task' };
    const emit = (type: string, data: Record<string, unknown>) => client.__emitAndWait({
      directory: '/tmp', payload: normalizeOpenCodeV2Event(type, data),
    });
    const acknowledge = (call: typeof initial) => emit('session.tool.success', { ...call, metadata, executed: true });
    const askPermission = (id: string) => client.__emitAndWait({ directory: '/tmp', payload: {
      type: 'permission.asked', properties: { ...child, id, permission: 'bash', patterns: ['echo child'] },
    } });
    try {
      await emit('session.tool.input.started', { ...initial, name: 'subagent' });
      await emit('session.tool.progress', { ...initial, metadata });
      await emit('session.execution.started', child);
      const followupProgress = async () => {
        await emit('session.tool.input.started', { ...followup, name: 'subagent' });
        await emit('session.tool.called', { ...followup, input: { sessionID: child.sessionID, prompt: 'Follow up' }, executed: true });
        await emit('session.tool.progress', { ...followup, metadata });
      };
      if (overlappingProgress) {
        await acknowledge(initial);
        await followupProgress();
        await emit('session.execution.succeeded', child);
      } else {
        await emit('session.execution.succeeded', child);
        await acknowledge(initial);
        const permissionReads = client.permissionList.mock.calls.length;
        await askPermission('already-finished');
        await expect.poll(() => client.permissionList.mock.calls.length).toBe(permissionReads + 1);
        await followupProgress();
      }
      await acknowledge(followup);
      expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
        expect.objectContaining({ callId: followup.id, output: { status: 'async_launched', sidechainId: child.sessionID } }),
      ]));
      client.permissionList.mockClear();
      client.questionList.mockClear();
      const request = { ...child, id: 'reused-child-request', permission: 'bash', patterns: ['echo child'] };
      client.permissionList.mockResolvedValue([request]);
      const emitChildText = () => emit('session.text.delta', { ...child, assistantMessageID: 'followup-text', ordinal: 0, delta: 'Follow-up output' });
      if (firstEvidence === 'text') await emitChildText();
      await askPermission(request.id);
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([[{ requestId: request.id, reply: 'once' }]]);
      const inventoryReads = overlappingProgress && firstEvidence === 'attention' ? 1 : 0;
      expect(client.permissionList.mock.calls).toHaveLength(inventoryReads);
      expect(client.questionList.mock.calls).toHaveLength(inventoryReads);
      if (firstEvidence === 'attention') await emitChildText();
      await emit('session.execution.succeeded', child);
      expect(getCommittedTranscriptRows(session, { type: 'message', sidechainId: child.sessionID }))
        .toEqual(expect.arrayContaining([expect.objectContaining({ body: expect.objectContaining({ message: 'Follow-up output' }) })]));
      expect(sentAgentMessagesOfType(session, 'tool-call').filter(value => (value as { name?: string }).name === 'SubAgent')).toHaveLength(1);
    } finally {
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it('acknowledges a V2 background subagent without input.background when child terminates before tool acknowledgement', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const emitNative = async (type: string, data: Record<string, unknown>) => {
      const normalized = normalizeOpenCodeV2Event(type, data);
      await client.__emit({ directory: '/tmp', payload: { type: normalized.type, properties: normalized.properties } });
    };
    const fastCall = { sessionID: 'ses_1', assistantMessageID: 'parent-fast-msg', id: 'fast-subagent-call' };
    await emitNative('session.tool.input.started', { ...fastCall, name: 'subagent' });
    await emitNative('session.tool.called', { ...fastCall, input: { agent: 'general', description: 'Fast child', prompt: 'Quick task' }, executed: true });
    await emitNative('session.tool.progress', { ...fastCall, metadata: { sessionID: 'ses_fast_child', status: 'running' } });
    await emitNative('session.execution.succeeded', { sessionID: 'ses_fast_child' });
    await emitNative('session.tool.success', { ...fastCall, content: [{ type: 'text', text: 'working in background' }], metadata: { sessionID: 'ses_fast_child', status: 'running' }, executed: true });

    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')
      .filter((value) => (value as { callId?: string }).callId === 'fast-subagent-call')).toHaveLength(1);
    expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'fast-subagent-call', output: { status: 'async_launched', sidechainId: 'ses_fast_child' } }),
    ]));

    await emitTerminalAssistantAndIdle(client, { messageId: 'parent-fast-complete' });
    await promptPromise;
    await runtime.reset();
  });

  it.each(['tool_failed_first', 'child_settled_first'] as const)('does not emit duplicate tool-results when a V2 background subagent call fails (%s)', async (order) => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const emitNative = async (type: string, data: Record<string, unknown>) => {
      const normalized = normalizeOpenCodeV2Event(type, data);
      await client.__emit({ directory: '/tmp', payload: { type: normalized.type, properties: normalized.properties } });
    };
    const failingCall = { sessionID: 'ses_1', assistantMessageID: 'parent-fail-msg', id: `failing-subagent-${order}` };
    await emitNative('session.tool.input.started', { ...failingCall, name: 'subagent' });
    await emitNative('session.tool.called', { ...failingCall, input: { agent: 'general', description: 'Failing child', prompt: 'Work' }, executed: true });
    await emitNative('session.tool.progress', { ...failingCall, metadata: { sessionID: 'ses_fail_child', status: 'running' } });

    if (order === 'tool_failed_first') {
      await emitNative('session.tool.failed', { ...failingCall, error: 'Subagent launch failed', metadata: { sessionID: 'ses_fail_child', status: 'running' }, executed: true });
      await emitNative('session.execution.succeeded', { sessionID: 'ses_fail_child' });
    } else {
      await emitNative('session.execution.succeeded', { sessionID: 'ses_fail_child' });
      await emitNative('session.tool.failed', { ...failingCall, error: 'Late launch failure', metadata: { sessionID: 'ses_fail_child', status: 'running' }, executed: true });
    }

    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')
      .filter((value) => (value as { callId?: string }).callId === failingCall.id)).toHaveLength(1);
    const [result] = sentAgentMessagesOfType(session, 'tool-result')
      .filter((value) => (value as { callId?: string }).callId === failingCall.id) as Array<{ isError?: boolean; output?: { status?: string } }>;
    expect(result).toMatchObject({ isError: true, output: { status: 'failed' } });

    await emitTerminalAssistantAndIdle(client, { messageId: `parent-fail-complete-${order}` });
    await promptPromise;
    await runtime.reset();
  });

  it('preserves real tool input and publishes one call and result when progress precedes the input', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const emitNative = async (type: string, data: Record<string, unknown>) => {
      const normalized = normalizeOpenCodeV2Event(type, data);
      await client.__emit({ directory: '/tmp', payload: { type: normalized.type, properties: normalized.properties } });
    };
    const progressOnlyCall = { sessionID: 'ses_1', assistantMessageID: 'parent-progress-msg', id: 'progress-only-subagent-call' };
    await emitNative('session.tool.input.started', { ...progressOnlyCall, name: 'subagent' });
    await emitNative('session.tool.progress', { ...progressOnlyCall, metadata: { sessionID: 'ses_progress_child', status: 'running' } });
    await emitNative('session.execution.succeeded', { sessionID: 'ses_progress_child' });

    const input = { agent: 'general', description: 'Progress first', prompt: 'Do the work' };
    await emitNative('session.tool.called', { ...progressOnlyCall, input, executed: true });
    const ack = { ...progressOnlyCall, content: [{ type: 'text', text: 'working in background' }], metadata: { sessionID: 'ses_progress_child', status: 'running' }, executed: true };
    await emitNative('session.tool.success', ack);
    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: progressOnlyCall.id, output: { status: 'async_launched', sidechainId: 'ses_progress_child' } }),
    ]));
    const parentSettlement = promptPromise.catch(() => undefined);
    await runtime.cancel();
    await emitNative('session.tool.success', ack);
    const witness = { sessionID: 'ses_1', assistantMessageID: 'next-parent-message', id: 'later-tool' };
    await emitNative('session.tool.input.started', { ...witness, name: 'bash' });
    await emitNative('session.tool.called', { ...witness, input: { command: 'pwd' }, executed: true });
    await expect.poll(() => sentAgentMessagesOfType(session, 'tool-call')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: witness.id }),
    ]));
    const messages = session.sendAgentMessage.mock.calls
      .map(([, message]: unknown[]) => message)
      .filter((message: unknown) => (message as { callId?: string } | null)?.callId === progressOnlyCall.id);
    expect(messages).toEqual([
      expect.objectContaining({ type: 'tool-call', input }),
      expect.objectContaining({ type: 'tool-result' }),
    ]);

    await parentSettlement;
    await runtime.reset();
  });

  it.each(['new registration', 'new user message', 'new acknowledged call', 'new progress before acknowledgement'] as const)(
    'does not use stale passive history to settle current child work (%s)',
    async (staleEvidence) => {
      const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
      const childSessionId = 'ses_history_child';
      const emitChildOutcome = async (outcome: 'succeeded' | 'failed') => {
        const { type, properties } = normalizeOpenCodeV2Event(`session.execution.${outcome}`, {
          sessionID: childSessionId, error: 'Current run failed',
        });
        await client.__emit({ directory: '/tmp', payload: { type, properties } });
      };
      const attachChildCall = async (callId: string, status = 'completed') => {
        await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
          type: 'tool', sessionID: 'ses_1', messageID: `msg-${callId}`, callID: callId, tool: 'subagent',
          state: { status, input: { prompt: 'Work' }, metadata: { sessionID: childSessionId, status: 'running' } },
        } } } });
      };
      const currentCallId = 'current-history-child-call';
      await attachChildCall(staleEvidence === 'new user message' ? currentCallId : 'old-history-child-call');
      await client.__emitAndWait({ directory: '/tmp', payload: normalizeOpenCodeV2Event('session.execution.started', { sessionID: childSessionId }) });
      await emitTerminalAssistantAndIdle(client, { messageId: 'parent-before-child-history' });
      await promptPromise;

      const childHistory = createDeferred<unknown[]>();
      const secondParentRead = createDeferred<void>();
      let parentReads = 0;
      let firstChildRead = true;
      client.sessionMessagesListRaw.mockImplementation(async ({ sessionId }) => {
        if (sessionId === childSessionId && firstChildRead) {
          firstChildRead = false;
          return childHistory.promise;
        }
        if (sessionId === 'ses_1' && ++parentReads === 2) secondParentRead.resolve();
        return [];
      });
      const parentIdle = { directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } };
      client.sessionMessagesListRaw.mockClear();
      await client.__emit(parentIdle);
      await expect.poll(() => client.sessionMessagesListRaw.mock.calls).toContainEqual([{ sessionId: childSessionId }]);

      if (staleEvidence === 'new registration') {
        await emitChildOutcome('succeeded');
        await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
          expect.objectContaining({ output: { status: 'completed', sidechainId: childSessionId } }),
        ]));
        const started = normalizeOpenCodeV2Event('session.execution.started', { sessionID: childSessionId });
        await client.__emitAndWait({ directory: '/tmp', payload: started });
        expect(sentAgentMessagesOfType(session, 'tool-call')).toEqual(expect.arrayContaining([
          expect.objectContaining({ input: expect.objectContaining({ sidechainId: childSessionId }) }),
        ]));
      }
      if (staleEvidence !== 'new user message') {
        await attachChildCall(currentCallId, staleEvidence === 'new progress before acknowledgement' ? 'running' : 'completed');
        await expect.poll(() => sentAgentMessagesOfType(session, 'tool-call')).toEqual(expect.arrayContaining([
          expect.objectContaining({ callId: currentCallId }),
        ]));
      }
      await client.__emit(parentIdle);
      childHistory.resolve([
        { info: { role: 'idle', outcome: 'succeeded' } },
        ...(staleEvidence === 'new user message' ? [{ info: { role: 'user', id: 'later-child-prompt' } }] : []),
      ]);
      await secondParentRead.promise;
      if (staleEvidence === 'new progress before acknowledgement') await attachChildCall(currentCallId);
      await emitChildOutcome('failed');
      await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual(expect.arrayContaining([
        expect.objectContaining({ callId: currentCallId, output: { status: 'async_launched', sidechainId: childSessionId } }),
        expect.objectContaining({ isError: true,
          output: expect.objectContaining({ status: 'failed', sidechainId: childSessionId }) }),
      ]));
      await runtime.reset();
    },
  );

  it.each([true, false])('does not give a new child execution’s outcome to an earlier run after reconnect (witnessed start: %s)', async (witnessedStart) => {
    vi.stubEnv('HAPPIER_STREAM_INITIAL_CHECKPOINT_MS', '1000000');
    const session = createFakeSession();
    session.sendAgentMessageEphemeral = vi.fn(() => ({ accepted: true, epoch: 1 }));
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ session });
    const childId = 'ses_history_running';
    const emit = (type: string, data: Record<string, unknown>) => client.__emitAndWait({
      directory: '/tmp', payload: normalizeOpenCodeV2Event(type, data),
    });
    try {
      const call = { sessionID: 'ses_1', assistantMessageID: 'parent-history', id: 'history-launch' };
      await emit('session.tool.input.started', { ...call, name: 'subagent' });
      await emit('session.tool.called', { ...call, input: { prompt: 'Work' }, executed: true });
      await emit('session.tool.progress', { ...call, metadata: { sessionID: childId, status: 'running' } });
      if (witnessedStart) await emit('session.execution.started', { sessionID: childId });
      await emit('session.tool.success', { ...call, metadata: { sessionID: childId, status: 'running' }, executed: true });
      await emitTerminalAssistantAndIdle(client, { messageId: 'foreground-history-end' });
      await promptPromise;

      const childResults = () => (sentAgentMessagesOfType(session, 'tool-result') as Array<{ callId: string }>)
        .filter((result) => result.callId !== call.id);
      client.sessionMessagesListRaw.mockImplementation(async ({ sessionId }) => sessionId === childId ? [
        { info: { role: 'idle', outcome: 'succeeded', time: { created: 21 } } },
        { info: { role: 'user', id: 'another-prompt', time: { created: 22 } } },
        { info: { role: 'idle', outcome: 'failed', time: { created: 25 }, error: { message: 'Later execution failed' } } },
      ] : []);
      await client.__emitAndWait({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      const childMessageId = 'resumed-child-text';
      await emitAssistantMessageUpdated(client, { sessionId: childId, messageId: childMessageId, completed: null });
      await emit('session.text.delta', { sessionID: childId, assistantMessageID: childMessageId, ordinal: 0, delta: 'Buffered child text' });
      const committedChildText = () => getCommittedTranscriptRows(session, { type: 'message', sidechainId: childId })
        .map((row) => row.body.message);
      expect(committedChildText()).toEqual([]);
      await emit('session.execution.failed', { sessionID: childId, error: { message: 'Uncorrelated terminal' } });
      expect(committedChildText()).toEqual(['Buffered child text']);
      expect(childResults()).toMatchObject(witnessedStart ? [
        { output: { status: 'unknown', sidechainId: childId } },
      ] : []);

      await emit('session.execution.started', { sessionID: childId });
      await emit('session.execution.succeeded', { sessionID: childId });
      expect(childResults().at(-1)).toMatchObject({ output: { status: 'completed', sidechainId: childId } });
    } finally {
      vi.unstubAllEnvs();
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each(['completed', 'error'] as const)('recovers the exact live-known task acknowledgement from parent history after a stream gap (%s)', async (status) => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const identity = { sessionID: 'ses_1', assistantMessageID: 'parent-recovered-ack', id: 'recovered-ack' };
    const input = { agent: 'general', description: 'Recovery', prompt: 'Work', background: true };
    const metadata = { sessionID: 'ses_ack_child', status: 'running' };
    const emitNative = async (type: string, data: Record<string, unknown>) => {
      const normalized = normalizeOpenCodeV2Event(type, data);
      await client.__emit({ directory: '/tmp', payload: normalized });
    };
    try {
      await emitNative('session.tool.input.started', { ...identity, name: 'subagent' });
      await emitNative('session.tool.called', { ...identity, input, executed: true });
      await emitNative('session.tool.progress', { ...identity, metadata });
      await emitNative('session.execution.started', { sessionID: metadata.sessionID });
      await expect.poll(() => sentAgentMessagesOfType(session, 'tool-call')).toEqual(expect.arrayContaining([
        expect.objectContaining({ callId: identity.id, input }),
      ]));
      const parentSettlement = promptPromise.catch(() => undefined);
      await runtime.cancel();
      await parentSettlement;
      await emitNative('session.execution.succeeded', { sessionID: metadata.sessionID });
      client.sessionMessagesListRaw.mockClear();
      client.sessionMessagesListRaw.mockImplementation(async ({ sessionId }) => sessionId === 'ses_1' ? [{
        info: { role: 'assistant', id: identity.assistantMessageID, sessionID: identity.sessionID },
        parts: [
          { type: 'tool', id: 'mismatched-message', messageID: 'other-message', sessionID: identity.sessionID,
            callID: identity.id, tool: 'subagent', state: { status: 'error', input, error: 'Stale launch' } },
          { type: 'tool', id: 'mismatched-child', messageID: identity.assistantMessageID, sessionID: identity.sessionID,
            callID: identity.id, tool: 'subagent', state: { status: 'error', input, error: 'Different child',
              metadata: { sessionID: 'other-child' } } },
          { type: 'tool', id: 'unobserved', messageID: identity.assistantMessageID, sessionID: identity.sessionID,
            callID: 'unobserved', tool: 'subagent', state: { status: 'completed', input, metadata } },
          { type: 'tool', id: 'persisted-part', messageID: identity.assistantMessageID, sessionID: identity.sessionID,
            callID: identity.id, tool: 'subagent', state: { status, input, metadata,
              ...(status === 'error' ? { error: { name: 'ProviderError', message: 'Launch failed' } } : {}) } },
        ],
      }] : [{ info: { role: 'idle', outcome: 'succeeded' } }]);
      await client.__emit({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      await expect.poll(() => client.sessionMessagesListRaw.mock.calls).toContainEqual([{ sessionId: 'ses_1' }]);
      await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toEqual([
        expect.objectContaining({ output: { status: 'completed', sidechainId: metadata.sessionID } }),
        expect.objectContaining({ callId: identity.id, output: expect.objectContaining(status === 'error'
          ? { status: 'failed', error: 'Launch failed' }
          : { status: 'async_launched', sidechainId: metadata.sessionID }) }),
      ]);
      expect(sentAgentMessagesOfType(session, 'tool-call')).toEqual([
        expect.objectContaining({ callId: identity.id, input }),
        expect.objectContaining({ name: 'SubAgent', input: expect.objectContaining({ sidechainId: metadata.sessionID }) }),
      ]);
    } finally {
      await runtime.reset();
    }
  });

  it('settles the parent while a recovered submission is waiting to publish after its tool call', async () => {
    vi.stubEnv('HAPPIER_OPENCODE_SERVER_IDLE_PENDING_TOOL_FORWARDING_TIMEOUT_MS', '100');
    const session = createFakeSession();
    const flushStarted = createDeferred();
    const releaseFlush = createDeferred();
    session.sendAgentMessageCommitted = vi.fn(async () => {
      flushStarted.resolve();
      await releaseFlush.promise;
    });
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ session });
    const settlement = observePromiseSettlement(promptPromise);
    const identity = { sessionID: 'ses_1', assistantMessageID: 'tool-message', id: 'tool-launch' };
    const input = { prompt: 'Work' };
    const metadata = { sessionID: 'ses_child', status: 'running' };
    const emit = (type: string, data: Record<string, unknown>) => client.__emitAndWait({
      directory: '/tmp', payload: normalizeOpenCodeV2Event(type, data),
    });
    const launchEvents = () => session.sendAgentMessage.mock.calls
      .map(([, body]: [unknown, { callId?: string }]) => body)
      .filter((body: { callId?: string }) => body.callId === identity.id);
    try {
      await client.__emitAndWait({ directory: '/tmp', payload: { type: 'message.part.updated', properties: {
        part: { id: 'text-before-launch', type: 'text', sessionID: 'ses_1' },
      } } });
      await client.__emitAndWait({ directory: '/tmp', payload: { type: 'message.part.delta', properties: {
        sessionID: 'ses_1', messageID: 'text-message', partID: 'text-before-launch', delta: 'Working',
      } } });
      await emit('session.tool.input.started', { ...identity, name: 'subagent' });
      await emit('session.tool.called', { ...identity, input, executed: true });
      await emit('session.tool.progress', { ...identity, metadata });
      await flushStarted.promise;
      expect(launchEvents()).toEqual([]);

      client.sessionMessagesListRaw.mockResolvedValue([{
        info: { role: 'assistant', id: identity.assistantMessageID, sessionID: identity.sessionID },
        parts: [{ type: 'tool', id: 'persisted-part', messageID: identity.assistantMessageID, sessionID: identity.sessionID,
          callID: identity.id, tool: 'subagent', state: { status: 'completed', input, metadata } }],
      }]);
      await emitTerminalAssistantAndIdle(client, { messageId: 'foreground-finished' });
      await expect.poll(() => client.sessionMessagesListRaw.mock.calls).toContainEqual([{ sessionId: 'ses_1' }]);
      await expect.poll(() => settlement.status).toBe('resolved');

      releaseFlush.resolve();
      await expect.poll(launchEvents).toEqual([
        expect.objectContaining({ type: 'tool-call' }),
        expect.objectContaining({ type: 'tool-result', output: { status: 'async_launched', sidechainId: metadata.sessionID } }),
      ]);
    } finally {
      releaseFlush.resolve();
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each([true, false])('delivers retained and missed child requests after reconnect (steering: %s)', async (supportsSteering) => {
    let agentState: AgentState = { requests: {}, completedRequests: {} };
    const session = { ...createFakeSession(), getAgentStateSnapshot: () => agentState };
    const permissionSession = createMutableApiSessionClientFixture({ overrides: {
      sessionId: session.sessionId,
      getAgentStateSnapshot: () => agentState,
      updateAgentState: async (updater) => { agentState = updater(agentState); },
      updateAgentStateRequestSettlement: async (updater) => { agentState = updater(agentState); },
    } });
    const register = vi.spyOn(permissionSession.rpcHandlerManager, 'registerHandler');
    const permissionHandler = new ProviderEnforcedPermissionHandler(permissionSession, { logPrefix: '[Test]' });
    const reply = register.mock.calls.find(([method]) => method === 'permission')?.[1];
    if (!reply) throw new Error('Permission RPC was not registered');
    const requestClient = createFakeClient();
    requestClient.supportsInFlightSteer.mockReturnValue(supportsSteering);
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ client: requestClient, permissionHandler, session });
    const childId = 'retained-attention-child';
    const emit = (type: string, properties: Record<string, unknown>) => client.__emitAndWait({ directory: '/tmp', payload: { type, properties } });
    try {
      await emit('message.part.updated', { part: {
        id: 'retained-launch', type: 'tool', sessionID: 'ses_1', messageID: 'retained-parent', callID: 'retained-launch', tool: 'subagent',
        state: { status: 'completed', input: { background: true }, metadata: { sessionID: childId, status: 'running' } },
      } });
      await client.__emitAndWait({ directory: '/tmp', payload: normalizeOpenCodeV2Event('session.execution.started', { sessionID: childId }) });
      const questionWork = emit('question.asked', {
        id: 'retained-question', sessionID: childId, questions: [{ question: 'Continue?', header: 'Question', options: [] }],
      });
      const permissionWork = emit('permission.asked', {
        id: 'retained-permission', sessionID: childId, permission: 'bash', patterns: ['echo child'],
      });
      await expect.poll(() => Object.keys(agentState.requests ?? {}).sort()).toEqual(['retained-permission', 'retained-question']);
      client.permissionList.mockResolvedValue([
        { id: 'retained-permission', sessionID: childId, permission: 'bash', patterns: ['echo child'] },
        { id: 'missed-permission', sessionID: childId, permission: 'bash', patterns: ['echo missed'] },
        { id: 'unowned-permission', sessionID: 'unowned', permission: 'bash', patterns: ['echo unowned'] },
      ]);
      await emit('server.connected', {});
      await expect.poll(() => Object.keys(agentState.requests ?? {}).sort()).toEqual([
        'missed-permission', 'retained-permission', 'retained-question',
      ]);
      await reply({ id: 'retained-question', approved: false, decision: 'denied' });
      await reply({ id: 'retained-permission', approved: true, decision: 'approved' });
      await reply({ id: 'missed-permission', approved: false, decision: 'denied' });
      await Promise.all([questionWork, permissionWork]);
      await expect.poll(() => client.questionReject.mock.calls).toEqual([[{ requestId: 'retained-question' }]]);
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([
        [{ requestId: 'retained-permission', reply: 'once' }],
        [{ requestId: 'missed-permission', reply: 'reject' }],
      ]);
    } finally {
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it('imports settled history already requested for a background child that finishes during the read', async () => {
    const { client, runtime, promptPromise, session } = await beginOpenCodePromptForTest({});
    const childId = 'child-finishing-during-history';
    const historyRead = createDeferred();
    const childHistory = createDeferred<unknown[]>();
    const emit = (type: string, data: Record<string, unknown>) => client.__emitAndWait({
      directory: '/tmp', payload: normalizeOpenCodeV2Event(type, data),
    });
    const launch = { sessionID: 'ses_1', assistantMessageID: 'parent-history-race', id: 'launch-history-race' };
    try {
      await emit('session.tool.input.started', { ...launch, name: 'subagent' });
      await emit('session.tool.success', { ...launch, executed: true, metadata: { sessionID: childId, status: 'running' } });
      await emit('session.execution.started', { sessionID: childId });
      await emitTerminalAssistantAndIdle(client, { messageId: 'foreground-before-history-race' });
      await promptPromise;
      client.sessionMessagesListRaw.mockClear();
      client.sessionMessagesListRaw.mockImplementation(async ({ sessionId }) => {
        if (sessionId !== childId) return [];
        historyRead.resolve();
        return await childHistory.promise;
      });
      const idle = () => client.__emitAndWait({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      await idle();
      await historyRead.promise;
      await emit('session.execution.succeeded', { sessionID: childId });
      childHistory.resolve([{
        info: { id: 'child-text-during-gap', sessionID: childId, role: 'assistant', finish: 'stop', time: { completed: 1 } },
        parts: [{ type: 'text', text: 'Recovered background answer' }],
      }]);
      await expect.poll(() => getCommittedTranscriptRows(session, { type: 'message', sidechainId: childId })
        .map(row => row.body.message)).toEqual(['Recovered background answer']);
      await idle();
      expect(client.sessionMessagesListRaw.mock.calls.filter(([input]) => input.sessionId === childId)).toHaveLength(1);
    } finally {
      childHistory.resolve([]);
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each(['', ' and a missed suffix'])('recovers only unseen text when a finished child is reused (suffix %j)', async (suffix) => {
    const session = createFakeSession();
    session.sendAgentMessageEphemeral = vi.fn(() => ({ accepted: true, epoch: 1 }));
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ session });
    const childId = 'retained-transcript-child';
    const messageId = 'retained-transcript-message';
    const text = 'Saved from the first child execution';
    const emit = (type: string, data: Record<string, unknown>) => client.__emitAndWait({
      directory: '/tmp', payload: normalizeOpenCodeV2Event(type, data),
    });
    const launch = async (id: string) => {
      const identity = { sessionID: 'ses_1', assistantMessageID: `parent-${id}`, id };
      await emit('session.tool.input.started', { ...identity, name: 'subagent' });
      await emit('session.tool.success', { ...identity, executed: true, metadata: { sessionID: childId, status: 'running' } });
    };
    const texts = () => [...new Map(getCommittedTranscriptRows(session, { type: 'message', sidechainId: childId })
      .map(row => [row.localId, row.body.message])).values()];
    try {
      await launch('first-transcript-launch');
      await emit('session.execution.started', { sessionID: childId });
      await emit('session.text.delta', { sessionID: childId, assistantMessageID: messageId, ordinal: 0, delta: text });
      await emit('session.execution.succeeded', { sessionID: childId });
      expect(texts()).toEqual([text]);
      await emitTerminalAssistantAndIdle(client, { messageId: 'foreground-before-reuse' });
      await promptPromise;

      await launch('second-transcript-launch');
      client.sessionMessagesListRaw.mockImplementation(async ({ sessionId }) => sessionId === childId ? [
        { info: { id: messageId, sessionID: childId, role: 'assistant', finish: 'stop', time: { completed: 1 } },
          parts: [{ type: 'text', text: text + suffix }] },
        { info: { id: 'missed-text-from-followup', sessionID: childId, role: 'assistant', finish: 'stop', time: { completed: 2 } },
          parts: [{ type: 'text', text: 'Recovered follow-up' }] },
      ] : []);
      await client.__emitAndWait({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      await expect.poll(texts).toContain('Recovered follow-up');
      expect(texts()).toEqual([text, ...(suffix ? [suffix] : []), 'Recovered follow-up']);
    } finally {
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it('imports V1 child history without settling a follow-up from the previous assistant message', async () => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const childId = 'legacy-child';
    const sendTask = (callID: string) => client.__emitAndWait({ directory: '/tmp', payload: {
      type: 'message.part.updated', properties: { part: {
        id: callID, type: 'tool', sessionID: 'ses_1', messageID: `parent-${callID}`, callID, tool: 'task',
        state: { status: 'completed', input: { prompt: callID }, metadata: { sessionId: childId, background: true } },
      } },
    } });
    const childStatus = (type: 'busy' | 'idle') => client.__emitAndWait({
      directory: '/tmp', payload: { type: 'session.status', properties: { sessionID: childId, status: { type } } },
    });
    const settleChild = async (messageId: string, previousOutcomeCount: number) => {
      await emitAssistantMessageUpdated(client, { sessionId: childId, messageId, finish: 'stop' });
      // OpenCode's loop publishes busy again before noticing the completed assistant and going idle.
      await childStatus('busy');
      expect(childOutcomes()).toHaveLength(previousOutcomeCount);
      await childStatus('idle');
    };
    const childOutcomes = () => sentAgentMessagesOfType(session, 'tool-result')
      .filter((result) => (result as { output?: { status?: string } }).output?.status === 'completed');
    try {
      await sendTask('first');
      await childStatus('busy');
      await settleChild('previous-child-message', 0);
      await expect.poll(childOutcomes).toHaveLength(1);
      await sendTask('follow-up');
      await expect.poll(() => sentAgentMessagesOfType(session, 'tool-result')).toContainEqual(
        expect.objectContaining({ callId: 'follow-up', output: { status: 'async_launched', sidechainId: childId } }),
      );
      await emitTerminalAssistantAndIdle(client, { messageId: 'parent-finished' });
      await promptPromise;

      client.sessionMessagesListRaw.mockImplementation(async ({ sessionId }) => sessionId === childId ? [{
        info: { id: 'previous-child-message', sessionID: childId, role: 'assistant', finish: 'stop', time: { completed: 1 } },
        parts: [{ type: 'text', text: 'Previous child text' }],
      }] : []);
      await client.__emitAndWait({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
      await expect.poll(() => getCommittedTranscriptRows(session, { type: 'message', sidechainId: childId })
        .map((row) => row.body.message)).toEqual(['Previous child text']);
      expect(childOutcomes()).toHaveLength(1);
      await childStatus('busy');
      await settleChild('next-child-message', 1);
      await expect.poll(childOutcomes).toHaveLength(2);
    } finally {
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each(['before assistant creation', 'processor', 'processor after reconnect', 'processor after promotion', 'cleanup lost across reconnect', 'compaction'] as const)('routes V1 child cleanup and its observed outcome during %s', async (failure) => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const childId = 'legacy-failed-child';
    const emit = (type: string, properties: Record<string, unknown>) =>
      client.__emitAndWait({ directory: '/tmp', payload: { type, properties } });
    const childStatus = (type: 'busy' | 'idle') => emit('session.status', { sessionID: childId, status: { type } });
    const childResults = () => sentAgentMessagesOfType(session, 'tool-result')
      .filter((result) => (result as { callId?: string }).callId !== 'failed-child-launch');
    const error = { name: 'ProviderError', message: 'Could not finish the child' };
    const assistant = { id: 'legacy-child-assistant', role: 'assistant', sessionID: childId };
    const promoted = failure === 'processor after promotion';
    const sidechainId = promoted ? 'failed-child-launch' : childId;
    const emitTask = (status: 'running' | 'completed', metadata: Record<string, unknown>) => emit('message.part.updated', { part: {
      id: 'launch-part', type: 'tool', sessionID: 'ses_1', messageID: 'parent', callID: 'failed-child-launch', tool: 'task',
      state: { status, input: { prompt: 'Run child' }, metadata },
    } });
    try {
      if (promoted) await emitTask('running', { sessionId: childId });
      else await emitTask('completed', { sessionId: childId, background: true });
      await childStatus('busy');
      if (failure === 'before assistant creation') {
        await emit('session.error', { sessionID: childId, error });
      } else if (failure !== 'compaction') {
        await emit('message.updated', { info: { ...assistant, time: { created: 1 } } });
        if (promoted) {
          const background = { sessionId: childId, background: true, jobId: childId };
          await emitTask('running', background);
          await emitTask('completed', background);
        }
        if (failure === 'processor after reconnect') await emit('server.connected', {});
        await emit('session.error', { sessionID: childId, error });
        await childStatus('idle');
        await emit('session.idle', { sessionID: childId });
        const lost = failure === 'processor after reconnect';
        expect(childResults()).toHaveLength(lost ? 1 : 0);
        if (failure === 'cleanup lost across reconnect') {
          await emit('server.connected', {});
          expect(childResults()).toEqual([expect.objectContaining({ output: { status: 'unknown', sidechainId } })]);
          await childStatus('idle');
          await childStatus('busy');
          await emitTerminalAssistantAndIdle(client, { sessionId: childId, messageId: 'next-child-assistant' });
          expect(childResults()).toEqual([
            expect.objectContaining({ output: { status: 'unknown', sidechainId } }),
            expect.objectContaining({ output: { status: 'completed', sidechainId } }),
          ]);
          return;
        }
        await emit('message.part.updated', { part: {
          id: 'legacy-child-cleanup-tool', type: 'tool', sessionID: childId, messageID: assistant.id,
          callID: 'child-cleanup-tool', tool: 'bash', state: { status: 'error', input: { command: 'exit 1' }, error: 'Aborted' },
        } });
        expect(sentAgentMessagesOfType(session, 'tool-call')).toContainEqual(
          expect.objectContaining({ callId: 'child-cleanup-tool', sidechainId }),
        );
        await emit('message.updated', { info: { ...assistant, time: { completed: 2 }, error } });
      } else {
        await emit('message.updated', { info: { ...assistant, time: { completed: 2 }, finish: 'stop' } });
        const summary = { ...assistant, id: 'compaction-summary', summary: true };
        await emit('message.updated', { info: { ...summary, time: { created: 3 } } });
        await emit('message.updated', { info: { ...summary, time: { completed: 4 }, finish: 'error', error } });
      }
      await childStatus('idle');
      await emit('session.idle', { sessionID: childId });
      const outcomes = childResults().filter((result) => (result as { callId?: string }).callId !== 'child-cleanup-tool');
      expect(outcomes).toEqual([expect.objectContaining(failure === 'processor after reconnect'
        ? { output: { status: 'unknown', sidechainId } }
        : { isError: true, output: { status: 'failed', sidechainId, content: 'Could not finish the child' } })]);
    } finally {
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each([2, 20])('closes interrupted V1 observations without a status lookup for %i children', async (childCount) => {
    const { client, session, runtime, promptPromise } = await beginOpenCodePromptForTest();
    const sendTask = (childId: string, callId = childId, status = 'completed') => client.__emitAndWait({ directory: '/tmp', payload: {
      type: 'message.part.updated', properties: { part: {
        id: callId, type: 'tool', sessionID: 'ses_1', messageID: 'parent', callID: callId, tool: 'task',
        state: { status, input: { prompt: callId }, metadata: { sessionId: childId, background: true } },
      } },
    } });
    const childStates = () => sentAgentMessagesOfType(session, 'tool-result')
      .map((result) => (result as { output?: { sidechainId?: string; status?: string } }).output)
      .filter((output) => output?.sidechainId && output.status !== 'async_launched');
    const childId = 'busy-child-0';
    const reconnect = () => client.__emitAndWait({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
    const childStatus = (sessionID: string, type: 'idle' | 'busy') =>
      client.__emitAndWait({ directory: '/tmp', payload: { type: 'session.status', properties: { sessionID, status: { type } } } });
    try {
      const activeChildren = Array.from({ length: childCount - 1 }, (_, index) => `busy-child-${index}`);
      const children = ['idle-child', ...activeChildren];
      for (const id of children) {
        if (id === childId) continue;
        await sendTask(id);
        await childStatus(id, 'busy');
      }
      await emitTerminalAssistantAndIdle(client, { messageId: 'parent-finished' });
      await promptPromise;
      // A child can be known from Task metadata before its busy frame or receipt arrives.
      await sendTask(childId, childId, 'running');
      client.sessionStatusList.mockClear();
      client.sessionStatusList.mockResolvedValue(Object.fromEntries(activeChildren.map((id) => [id, { type: 'busy' }])));
      await reconnect();
      const lost = children.filter(id => id !== childId).map((sidechainId) => ({ sidechainId, status: 'unknown' }));
      await expect.poll(childStates).toEqual(lost);
      expect(client.sessionStatusList).not.toHaveBeenCalled();

      await reconnect();
      await childStatus(childId, 'busy');
      await emitAssistantMessageUpdated(client, { sessionId: childId, messageId: 'ambiguous-child-terminal', finish: 'stop' });
      expect(childStates()).toEqual(lost);

      const resumedChildId = 'idle-child';
      await sendTask(resumedChildId, 'new-follow-up');
      const emitChildMessage = (info: Record<string, unknown>) => client.__emitAndWait({ directory: '/tmp', payload: {
        type: 'message.updated', properties: { info: { sessionID: resumedChildId, ...info } },
      } });
      // V1 can replay a user prompt with a new ID during the old run's automatic
      // compaction, even after accepting a follow-up for this same background job.
      await emitChildMessage({ id: 'replayed-child-prompt', role: 'user', time: { created: 3 } });
      await emitChildMessage({ id: 'old-child-reply', role: 'assistant', parentID: 'replayed-child-prompt', time: { created: 4 } });
      await emitChildMessage({ id: 'old-child-reply', role: 'assistant', parentID: 'replayed-child-prompt', finish: 'stop', time: { completed: 5 } });
      expect(childStates()).toEqual(lost);

      await sendTask(resumedChildId, 'while-still-busy');
      await emitChildMessage({ id: 'later-old-child-reply', role: 'assistant', finish: 'stop', time: { completed: 6 } });
      expect(childStates()).toEqual(lost);
      await childStatus(resumedChildId, 'idle');
      await client.__emitAndWait({ directory: '/tmp', payload: {
        type: 'session.idle', properties: { sessionID: resumedChildId },
      } });
      await childStatus(resumedChildId, 'busy');
      await emitChildMessage({ id: 'observed-child-reply', role: 'assistant', finish: 'stop', time: { completed: 7 } });
      await childStatus(resumedChildId, 'idle');
      const settled = [...lost, { sidechainId: resumedChildId, status: 'completed' }];
      await expect.poll(childStates).toEqual(settled);

      // A retained child can also start again while the transport is disconnected.
      await reconnect();
      await childStatus(resumedChildId, 'busy');
      await emitChildMessage({ id: 'missed-reuse-child-reply', role: 'assistant', finish: 'stop', time: { completed: 8 } });
      expect(childStates()).toEqual(settled);
      expect(client.sessionStatusList).not.toHaveBeenCalled();
    } finally {
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each([
    { suffix: '', failFirstRecovery: false },
    { suffix: ' and recovered suffix', failFirstRecovery: false },
    { suffix: ' and recovered suffix', failFirstRecovery: true },
  ])('only imports the missing V2 child text on reconnect ($suffix, initial write failure: $failFirstRecovery)', async ({ suffix, failFirstRecovery }) => {
    vi.stubEnv('HAPPIER_STREAM_INITIAL_CHECKPOINT_MS', '1000000');
    const session = createFakeSession();
    session.sendAgentMessageEphemeral = vi.fn(() => ({ accepted: true, epoch: 1 }));
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ session });
    const childId = 'child-with-checkpoint';
    const messageId = 'child-reply';
    const text = 'Already shown';
    const emit = (type: string, data: Record<string, unknown>) => client.__emitAndWait({
      directory: '/tmp', payload: normalizeOpenCodeV2Event(type, data),
    });
    const childRows = new Map<string, string>();
    const failRecovery = createDeferred<void>();
    let recoveryWritable = !failFirstRecovery;
    type CommitAgentMessage = Parameters<typeof createOpenCodeServerRuntimeProduction>[0]['session']['sendAgentMessageCommitted'];
    session.sendAgentMessageCommitted = vi.fn<CommitAgentMessage>(async (_provider, body, options) => {
      if (body.type !== 'message' || body.sidechainId !== childId) return;
      if (body.message === suffix && !recoveryWritable) {
        failRecovery.resolve();
        throw new Error('test transcript write failure');
      }
      childRows.set(options.localId, body.message);
    });
    const childText = () => [...childRows.values()];
    try {
      const task = { sessionID: 'ses_1', assistantMessageID: 'parent-task', id: 'launch-checkpoint' };
      await emit('session.tool.input.started', { ...task, name: 'subagent' });
      await emit('session.tool.success', { ...task, executed: true, metadata: { sessionID: childId, status: 'running' } });
      await emit('session.execution.started', { sessionID: childId });
      await emit('session.text.delta', { sessionID: childId, assistantMessageID: messageId, ordinal: 0, delta: text });
      const childTool = { sessionID: childId, assistantMessageID: messageId, id: 'child-boundary' };
      await emit('session.tool.input.started', { ...childTool, name: 'bash' });
      await emit('session.tool.called', { ...childTool, input: { command: 'echo hi' }, executed: true });
      await expect.poll(childText).toEqual([text]);
      await emitTerminalAssistantAndIdle(client, { messageId: 'foreground-done' });
      await promptPromise;

      client.sessionMessagesListRaw.mockImplementation(async ({ sessionId }) => sessionId === childId ? [
        { info: { id: messageId, sessionID: childId, role: 'assistant', finish: 'stop', time: { completed: 1 } },
          parts: [{ type: 'text', text: text + suffix }] },
        { info: { id: 'other-message', sessionID: childId, role: 'assistant', finish: 'stop', time: { completed: 2 } },
          parts: [{ type: 'text', text: 'Missed entirely' }] },
      ] : []);
      await client.__emitAndWait({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      if (failFirstRecovery) {
        await failRecovery.promise;
        await expect.poll(childText).toContain('Missed entirely');
        expect(childText()).toEqual([text, 'Missed entirely']);
        recoveryWritable = true;
        await client.__emitAndWait({ directory: '/tmp', payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
        await expect.poll(childText, { timeout: 500 }).toEqual([text, 'Missed entirely', suffix]);
      } else {
        await expect.poll(childText).toContain('Missed entirely');
        expect(childText()).toEqual([text, ...(suffix ? [suffix] : []), 'Missed entirely']);
      }
    } finally {
      vi.unstubAllEnvs();
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it('ignores a pending request inventory captured before the child retired', async () => {
    const requestClient = createFakeClient();
    requestClient.supportsInFlightSteer.mockReturnValue(true);
    const permissionHandler = createFakePermissionHandler();
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ client: requestClient, permissionHandler });
    const retiredChild = { sessionID: 'retired-child' };
    const liveChild = { sessionID: 'live-child' };
    const inventory = createDeferred<unknown[]>();
    const emit = (type: string, data: Record<string, unknown>) => client.__emitAndWait({
      directory: '/tmp', payload: normalizeOpenCodeV2Event(type, data),
    });
    const launch = async (child: { sessionID: string }) => {
      const call = { sessionID: 'ses_1', assistantMessageID: 'parent-launches', id: `launch-${child.sessionID}` };
      await emit('session.tool.input.started', { ...call, name: 'subagent' });
      await emit('session.tool.success', { ...call, executed: true, metadata: { ...child, status: 'running' } });
      await emit('session.execution.started', child);
    };
    try {
      await launch(retiredChild);
      await launch(liveChild);
      client.permissionList.mockClear();
      client.permissionList.mockImplementation(() => inventory.promise);
      await client.__emitAndWait({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await expect.poll(() => client.permissionList.mock.calls.length).toBe(1);
      await emit('session.execution.succeeded', retiredChild);
      inventory.resolve([
        { id: 'expired', ...retiredChild, permission: 'bash', patterns: ['echo retired'] },
        { id: 'open', ...liveChild, permission: 'bash', patterns: ['echo active'] },
      ]);
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([[{ requestId: 'open', reply: 'once' }]]);
      expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(1);
    } finally {
      inventory.resolve([]);
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it('drops a background tool call and receipt when reset invalidates its waiting transcript flush', async () => {
    const session = createFakeSession();
    const flushStarted = createDeferred();
    const releaseFlush = createDeferred();
    session.sendAgentMessageCommitted = vi.fn(async () => {
      flushStarted.resolve();
      await releaseFlush.promise;
    });
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ session });
    const emit = (type: string, properties: Record<string, unknown>) => client.__emitAndWait({ directory: '/tmp', payload: { type, properties } });
    const callId = 'discarded-background-launch';
    try {
      await emit('message.part.updated', { part: { id: 'part_before_reset', type: 'text', sessionID: 'ses_1' } });
      await emit('message.part.delta', { sessionID: 'ses_1', messageID: 'parent_before_reset', partID: 'part_before_reset', delta: 'Working' });
      const launch = emit('message.part.updated', { part: {
        id: callId, type: 'tool', sessionID: 'ses_1', messageID: 'parent_tool_before_reset', callID: callId, tool: 'subagent',
        state: { status: 'completed', input: { background: true }, metadata: { sessionID: 'discarded-child', status: 'running' } },
      } });
      await flushStarted.promise;
      expect(sentAgentMessagesOfType(session, 'tool-call')).not.toContainEqual(expect.objectContaining({ callId }));
      await runtime.reset();
      releaseFlush.resolve();
      await launch;
      expect(sentAgentMessagesOfType(session, 'tool-call')).not.toContainEqual(expect.objectContaining({ callId }));
      expect(sentAgentMessagesOfType(session, 'tool-result')).not.toContainEqual(expect.objectContaining({ callId }));
    } finally {
      releaseFlush.resolve();
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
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

  it('keeps the parent steerable and settles it while its background child awaits permission', async () => {
    const permissionHandler = createFakePermissionHandler();
    const decision = createDeferred<Awaited<ReturnType<typeof permissionHandler.handleToolCall>>>();
    permissionHandler.handleToolCall.mockReturnValueOnce(decision.promise);
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ permissionHandler });
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'parent-task', type: 'tool', sessionID: 'ses_1', messageID: 'parent-tool-message', callID: 'parent-task-call', tool: 'task',
      state: { status: 'completed', input: { description: 'Child' }, metadata: { sessionId: 'ses_child', background: true } },
    } } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
      id: 'child-tool', type: 'tool', sessionID: 'ses_child', messageID: 'child-tool-message', callID: 'child-call', tool: 'bash',
      state: { status: 'running', input: { command: 'sleep while parent completes' } },
    } } } });
    await client.__emit({ directory: '/tmp', payload: { type: 'permission.asked', properties: {
      id: 'child-waiting-permission', sessionID: 'ses_child', permission: 'bash', patterns: ['echo child'],
    } } });
    await expect.poll(() => permissionHandler.handleToolCall.mock.calls.length).toBe(1);
    const parentSettlement = observePromiseSettlement(promptPromise);
    try {
      expect(runtime.canSteerPrompt()).toBe(true);
      await emitTerminalAssistantAndIdle(client, { messageId: 'parent-finished' });
      await expect.poll(() => parentSettlement.status).toBe('resolved');
      await client.__emit({ directory: '/tmp', payload: { type: 'permission.asked', properties: {
        id: 'child-waiting-permission', sessionID: 'ses_child', permission: 'bash', patterns: ['echo child'],
      } } });
      await flushTranscriptCommitMicrotasks();
      expect(permissionHandler.handleToolCall).toHaveBeenCalledTimes(1);
      decision.resolve({ decision: 'approved' });
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([
        [{ requestId: 'child-waiting-permission', reply: 'once' }],
      ]);
    } finally {
      decision.resolve({ decision: 'approved' });
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each(['completes', 'is cancelled', 'is interrupted for steering'] as const)('keeps background Task output and attention routed after the parent %s', async (parentOutcome) => {
    vi.stubEnv('HAPPIER_STREAM_INITIAL_CHECKPOINT_MS', '1000000');
    const userSession = createFakeSession();
    userSession.sendAgentMessageEphemeral = vi.fn(() => ({ accepted: true, epoch: 1 }));
    const permissionHandler = createFakePermissionHandler();
    const { client, session, runtime, promptPromise, onThinkingChange } = await beginOpenCodePromptForTest({ permissionHandler, session: userSession });
    try {
      await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
        id: 'task-background-part', type: 'tool', sessionID: 'ses_1', messageID: 'task-parent-message',
        callID: 'background-task', tool: 'task', state: { status: 'completed',
          input: { description: 'Background task' }, output: 'launch acknowledged',
          metadata: { sessionId: 'ses_child', background: true } },
      } } } });
      await flushTranscriptCommitMicrotasks();
      expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual([
        expect.objectContaining({ callId: 'background-task', output: { status: 'async_launched', sidechainId: 'ses_child' } }),
      ]);
      expect(sentAgentMessagesOfType(session, 'tool-call')).toHaveLength(1);
      await client.__emitAndWait({ directory: '/tmp', payload: {
        type: 'session.status', properties: { sessionID: 'ses_child', status: { type: 'busy' } },
      } });
      const legacyChildRuns = sentAgentMessagesOfType(session, 'tool-call').filter((call) => (call as { callId?: string }).callId !== 'background-task');
      expect(legacyChildRuns).toEqual([expect.objectContaining({
        name: 'SubAgent', input: expect.objectContaining({ sidechainId: 'ses_child' }),
      })]);
      const legacyChildRunId = (legacyChildRuns[0] as { callId: string }).callId;
      await emitAssistantMessageUpdated(client, { sessionId: 'ses_child', messageId: 'child-message', completed: null });
      await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
        id: 'child-text', type: 'text', sessionID: 'ses_child', messageID: 'child-message',
      } } } });
      await client.__emitAndWait({ directory: '/tmp', payload: { type: 'message.part.delta', properties: {
        sessionID: 'ses_child', messageID: 'child-message', partID: 'child-text', delta: 'Before parent completion. ',
      } } });
      expect(getCommittedTranscriptRows(session, { sidechainId: 'ses_child', type: 'message' })).toEqual([]);
      if (parentOutcome === 'completes') {
        await emitTerminalAssistantAndIdle(client, { messageId: 'parent-complete' });
        await promptPromise;
        client.sessionMessagesList.mockImplementation(async ({ sessionId }) => sessionId === 'ses_child' ? [{
          info: { id: 'child-truncated', role: 'assistant', sessionID: 'ses_child', finish: 'length', time: { created: 1_010, completed: 1_020 } },
          parts: [{ id: 'child-truncated-text', type: 'text', text: 'Recovered child truncation' }],
        }] : []);
        await client.__emitAndWait({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
        await expect.poll(() => getCommittedTranscriptRows(session, { sidechainId: 'ses_child' })
          .some((row) => row.body.message === 'Recovered child truncation')).toBe(true);
        expect(sentAgentMessagesOfType(session, 'tool-result')).toMatchObject([
          { callId: 'background-task', output: { status: 'async_launched', sidechainId: 'ses_child' } },
          { callId: legacyChildRunId, output: { status: 'unknown', sidechainId: 'ses_child' } },
        ]);
      } else {
        const assertCancelled = expect(promptPromise).rejects.toThrow('OpenCode session aborted');
        if (parentOutcome === 'is cancelled') await runtime.cancel();
        else await runtime.cancelActiveTurnForInterrupt();
        await assertCancelled;
      }
      const parentStarts = sentAgentMessagesOfType(session, 'task_started').length;
      const existingChildText = getCommittedTranscriptRows(session, { sidechainId: 'ses_child', type: 'message' });
      await client.__emit({ directory: '/tmp', payload: { type: 'message.part.delta', properties: {
        sessionID: 'ses_child', messageID: 'child-message', partID: 'child-text', delta: 'Late child output',
      } } });
      await client.__emitAndWait({ directory: '/tmp', payload: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } } });
      expect(getCommittedTranscriptRows(session, { sidechainId: 'ses_child', type: 'message' })).toEqual(existingChildText);
      await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
        id: 'child-tool', type: 'tool', sessionID: 'ses_child', messageID: 'child-tool-message',
        callID: 'child-tool-call', tool: 'bash', state: { status: 'running', input: { command: 'echo child' } },
      } } } });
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
      await expect.poll(() => getCommittedTranscriptRows(session, { sidechainId: 'ses_child', type: 'message' })
        .map(row => row.body.message)
        .filter(text => text !== 'Recovered child truncation')
        .join('')).toBe('Before parent completion. Late child output');
      const childResults = sentAgentMessagesOfType(session, 'tool-result')
        .filter((result) => (result as { callId?: string }).callId === legacyChildRunId);
      expect(childResults).toEqual([expect.objectContaining({
        output: { status: parentOutcome === 'completes' ? 'unknown' : 'completed', sidechainId: 'ses_child' },
      })]);
      expect(sentAgentMessagesOfType(session, 'tool-call').filter((value) => (value as { callId?: string }).callId === 'background-task')).toHaveLength(1);
      expect(sentAgentMessagesOfType(session, 'task_started')).toHaveLength(parentStarts);
      expect(onThinkingChange.mock.calls.at(-1)).toEqual([false]);
      await client.__emit({ directory: '/tmp', payload: { type: 'question.asked', properties: {
        id: 'late-retired-question', sessionID: 'ses_child', questions: [{ question: 'Retired?', options: [] }],
      } } });
      await flushTranscriptCommitMicrotasks();
      expect(client.questionReply).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      await runtime.reset();
    }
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

  it('publishes an exact recovered foreground tool after a successful turn outlasts its transcript flush', async () => {
    const restoreEnv = withEnvForTest({ HAPPIER_OPENCODE_SERVER_IDLE_PENDING_TOOL_FORWARDING_TIMEOUT_MS: '100' });
    const session = createFakeSession();
    const flushStarted = createDeferred();
    const releaseFlush = createDeferred();
    session.sendAgentMessageCommitted = vi.fn(async () => {
      flushStarted.resolve();
      await releaseFlush.promise;
    });
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({ session });
    const emit = (type: string, properties: Record<string, unknown>) => client.__emitAndWait({ directory: '/tmp', payload: { type, properties } });
    const part = {
      id: 'deferred-bash-part', type: 'tool', sessionID: 'ses_1', messageID: 'deferred-bash-message', callID: 'deferred-bash', tool: 'bash',
    };
    const input = { command: 'echo ready' };
    try {
      await emit('message.part.updated', { part: { id: 'before-deferred-bash', type: 'text', sessionID: 'ses_1' } });
      await emit('message.part.delta', { sessionID: 'ses_1', messageID: 'text-before-deferred-bash', partID: 'before-deferred-bash', delta: 'Working' });
      await client.__emitAndWait({ directory: '/tmp', payload: normalizeOpenCodeV2Event('session.tool.called', {
        sessionID: part.sessionID, assistantMessageID: part.messageID, id: part.callID, name: part.tool, input, executed: true,
      }) });
      await flushStarted.promise;
      client.sessionMessagesListRaw.mockResolvedValue([{
        info: { id: part.messageID, role: 'assistant', sessionID: 'ses_1', time: { created: 1 } },
        parts: [{ ...part, state: { status: 'completed', input, output: 'ready' } }],
      }]);
      await emit('server.connected', {});
      await emitTerminalAssistantAndIdle(client, { messageId: 'answer-after-deferred-bash' });
      await promptPromise;
      expect(sentAgentMessagesOfType(session, 'tool-call')).not.toContainEqual(expect.objectContaining({ callId: part.callID }));
      releaseFlush.resolve();
      const publications = () => {
        const calls: unknown[][] = session.sendAgentMessage.mock.calls;
        return calls.map(([, message]) => message).filter((message) =>
          typeof message === 'object' && message !== null && 'callId' in message && message.callId === part.callID);
      };
      const expected = [
        expect.objectContaining({ type: 'tool-call', input }),
        expect.objectContaining({ type: 'tool-result', output: expect.objectContaining({ output: 'ready' }) }),
      ];
      await expect.poll(publications).toEqual(expected);
      await emit('message.part.updated', { part: { ...part, state: { status: 'completed', input, output: 'ready' } } });
      expect(publications()).toEqual(expected);
    } finally {
      releaseFlush.resolve();
      await runtime.reset();
      await promptPromise.catch(() => undefined);
      restoreEnv();
    }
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
    'reconciles a missed terminal %s tool from control-plane history without replaying its call',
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
        expect(sentAgentMessagesOfType(session, 'tool-call')).toHaveLength(1);
        expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual([
          expect.objectContaining({ callId: `call_reconnect_tool_${status}`, isError: true }),
        ]);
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
    opts?: { messageId?: string; callId?: string; sessionId?: string; tool?: string; input?: Record<string, unknown> },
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
            state: { status: 'running', input: opts?.input ?? {} },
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
      await emitRunningTool(client, { input: { filePath: '/tmp/example' } });
      await expect.poll(() => sentAgentMessagesOfType(session, 'tool-call')).toContainEqual(
        expect.objectContaining({ callId: 'call_x' }),
      );
      // Replacement server's durable history shows the tool completed: forward + continue.
      (client.sessionMessagesList as any).mockResolvedValue([toolHistoryMessage('completed')]);
      client.__setManagedServerIdentity(buildIdentity('gen-B'));

      getOnChange()?.({ previous: buildIdentity('gen-initial'), current: buildIdentity('gen-B'), reason: 'http_retry_ensure' });
      await flushTranscriptCommitMicrotasks();
      await flushTranscriptCommitMicrotasks();

      const turnFailed = sentAgentMessagesOfType(session, 'turn_failed') as Array<{ code?: string }>;
      expect(sentAgentMessagesOfType(session, 'tool-result')).toEqual([
        expect.objectContaining({ callId: 'call_x', output: expect.objectContaining({ output: 'done' }) }),
      ]);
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

describe('OpenCode V2 steer delivery', () => {

  function createPermissionFixture() {
    let agentState: AgentState = { requests: {}, completedRequests: {} };
    const session = { ...createFakeSession(), getAgentStateSnapshot: () => agentState };
    const permissionSession = createMutableApiSessionClientFixture({ overrides: {
      sessionId: session.sessionId,
      getAgentStateSnapshot: () => agentState,
      updateAgentState: async (updater) => { agentState = updater(agentState); },
      updateAgentStateRequestSettlement: async (updater) => { agentState = updater(agentState); },
    } });
    const permissionHandler = new ProviderEnforcedPermissionHandler(permissionSession, { logPrefix: '[Test]' });
    return {
      session,
      permissionHandler,
      async approve(id: string) {
        await expect.poll(() => Object.keys(agentState.requests ?? {})).toEqual([id]);
        await permissionSession.rpcHandlerManager.invokeLocal('permission', {
          id, approved: true, decision: 'approved',
        });
      },
    };
  }
  it('keeps an unacknowledged answer recoverable without asking again', async () => {
    const client = createFakeClient();
    client.supportsInFlightSteer.mockReturnValue(false);
    client.getApiGeneration.mockResolvedValue('v1');
    const permissions = createPermissionFixture();
    const permission = { id: 'perm-unacknowledged', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], metadata: {} };
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({ ...permissions, client });
    try {
      client.permissionReply.mockResolvedValueOnce(false);
      const event = { directory: '/tmp', payload: { type: 'permission.asked', properties: permission } };
      await client.__emit(event);
      await permissions.approve(permission.id);
      await expect.poll(() => client.permissionReply.mock.calls.length).toBe(1);
      await flushTranscriptCommitMicrotasks();
      await client.__emit(event);
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([
        [{ requestId: permission.id, reply: 'once' }],
        [{ requestId: permission.id, reply: 'once' }],
      ]);
      expect(permissions.session.getAgentStateSnapshot().requests).toEqual({});
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('rechecks automatic approval after the permission mode tightens', async () => {
    const client = createFakeClient();
    const permissions = createPermissionFixture();
    const permission = { id: 'perm-mode-change', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], metadata: {} };
    let mode: 'yolo' | 'read-only' = 'yolo';
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({ ...permissions, client, getPermissionMode: () => mode });
    try {
      client.permissionReply.mockImplementationOnce(async () => {
        mode = 'read-only';
        throw new Error('fetch failed');
      });
      client.permissionList.mockResolvedValue([permission]);
      await client.__emit({ directory: '/tmp', payload: { type: 'permission.asked', properties: permission } });
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([
        [{ requestId: permission.id, reply: 'once' }],
        [{ requestId: permission.id, reply: 'reject' }],
      ]);
      expect(permissions.session.getAgentStateSnapshot()).toMatchObject({ requests: {}, completedRequests: {} });
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('finishes cancelling even if an old status read has not returned', async () => {
    const client = createFakeClient();
    let finishStatusRead: ((status: { ses_1: { type: string } }) => void) | undefined;
    client.sessionStatusList.mockImplementationOnce(() => new Promise((resolve) => {
      finishStatusRead = resolve;
    }));
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({ client });
    const outcome = vi.fn();
    void promptPromise.then(outcome, outcome);
    try {
      await expect.poll(() => finishStatusRead !== undefined).toBe(true);
      await runtime.cancelActiveTurnForInterrupt();
      await expect.poll(() => outcome.mock.calls.length).toBe(1);
      expect(runtime.isTurnInFlight()).toBe(false);
      finishStatusRead?.({ ses_1: { type: 'busy' } });
      await flushTranscriptCommitMicrotasks();
      expect(runtime.isTurnInFlight()).toBe(false);
    } finally {
      finishStatusRead?.({ ses_1: { type: 'busy' } });
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it.each([false, true])('recovers a permission first observed in the authoritative inventory after reconnect (transient list failure: %s)', async (failFirstRead) => {
    const client = createFakeClient();
    const permissions = createPermissionFixture();
    const permission = { id: 'perm-while-disconnected', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], metadata: {} };
    const foreignPermission = { ...permission, id: 'perm-foreign', sessionID: 'ses_other' };
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({
      ...permissions,
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25' },
    });
    try {
      if (failFirstRead) client.permissionList.mockRejectedValueOnce(new Error('inventory unavailable'));
      client.permissionList.mockResolvedValue([foreignPermission, permission]);
      await client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await permissions.approve(permission.id);
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([
        [{ requestId: permission.id, reply: 'once' }],
      ]);
      expect(permissions.session.getAgentStateSnapshot().requests).toEqual({});
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('discovers a background child request even when its parent completes during the inventory read', async () => {
    const permissions = createPermissionFixture();
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest(permissions);
    let finishInventory: ((requests: unknown[]) => void) | undefined;
    try {
      await client.__emit({ directory: '/tmp', payload: { type: 'message.part.updated', properties: { part: {
        id: 'parent-task', type: 'tool', sessionID: 'ses_1', messageID: 'parent-tool-message', callID: 'parent-task-call', tool: 'task',
        state: { status: 'completed', input: { description: 'Child' }, metadata: { sessionId: 'ses_child', background: true } },
      } } } });
      client.permissionList.mockImplementationOnce(() => new Promise((resolve) => {
        finishInventory = resolve;
      }));
      await client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await expect.poll(() => finishInventory !== undefined).toBe(true);
      await emitTerminalAssistantAndIdle(client, { messageId: 'parent-finished' });
      await expect(promptPromise).resolves.toBeUndefined();
      finishInventory?.([
        { id: 'perm-retired-parent', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'] },
        { id: 'perm-child', sessionID: 'ses_child', permission: 'bash', patterns: ['ls'] },
      ]);
      await permissions.approve('perm-child');
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([
        [{ requestId: 'perm-child', reply: 'once' }],
      ]);
    } finally {
      finishInventory?.([]);
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it('does not retry discovery indefinitely while a reconnected session has no live work', async () => {
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25' },
    });
    try {
      await emitTerminalAssistantAndIdle(client, { messageId: 'foreground-finished' });
      await expect(promptPromise).resolves.toBeUndefined();
      expect(runtime.isTurnInFlight()).toBe(false);

      vi.useFakeTimers();
      client.sessionStatusList.mockResolvedValue({});
      client.permissionList.mockRejectedValue(new Error('inventory unavailable'));
      const priorPermissionReads = client.permissionList.mock.calls.length;
      await client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await vi.advanceTimersByTimeAsync(100);
      expect(client.permissionList.mock.calls.length - priorPermissionReads).toBe(1);
    } finally {
      vi.useRealTimers();
      await runtime.reset();
      await promptPromise.catch(() => undefined);
    }
  });

  it.each([false, true])('recovers external work missed during disconnect (transient status failure: %s)', async (failFirstStatus) => {
    const permissions = createPermissionFixture();
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest({
      ...permissions,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25' },
    });
    const permission = { id: 'perm-external', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], metadata: {} };
    try {
      await emitTerminalAssistantAndIdle(client, { messageId: 'foreground-finished' });
      await expect(promptPromise).resolves.toBeUndefined();
      expect(runtime.isTurnInFlight()).toBe(false);

      if (failFirstStatus) client.sessionStatusList.mockRejectedValueOnce(new Error('status unavailable'));
      client.sessionStatusList.mockResolvedValue({ ses_1: { type: 'busy' } });
      client.permissionList.mockRejectedValueOnce(new Error('inventory unavailable')).mockResolvedValue([permission]);
      await client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });

      await permissions.approve(permission.id);
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([
        [{ requestId: permission.id, reply: 'once' }],
      ]);
    } finally {
      await runtime.reset();
    }
  });

  it('ignores a permission discovered by an inventory read across cancellation', async () => {
    const client = createFakeClient();
    const permissions = createPermissionFixture();
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({ ...permissions, client });
    let finishInventory: ((requests: unknown[]) => void) | undefined;
    try {
      client.permissionList.mockImplementationOnce(() => new Promise((resolve) => {
        finishInventory = resolve;
      }));
      await client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await expect.poll(() => finishInventory !== undefined).toBe(true);
      await runtime.cancelActiveTurnForInterrupt();
      await expect(promptPromise).rejects.toThrow();
      finishInventory?.([{ id: 'perm-retired', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], metadata: {} }]);
      await flushTranscriptCommitMicrotasks();
      expect(permissions.session.getAgentStateSnapshot()).toMatchObject({ requests: {}, completedRequests: {} });
      expect(client.permissionReply).not.toHaveBeenCalled();
    } finally {
      finishInventory?.([]);
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('recovers the original permission answer after reconnect confirms it is still open', async () => {
    const client = createFakeClient();
    const permissions = createPermissionFixture();
    const permission = { id: 'perm-reconnect', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], metadata: {} };
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({ ...permissions, client });
    try {
      const initialReads = client.permissionList.mock.calls.length;
      client.permissionReply.mockRejectedValueOnce(new Error('fetch failed'));
      client.permissionList.mockRejectedValueOnce(new Error('inventory unavailable')).mockResolvedValue([permission]);
      await client.__emit({ directory: '/tmp', payload: { type: 'permission.asked', properties: permission } });
      await permissions.approve(permission.id);
      await expect.poll(() => client.permissionList.mock.calls.length).toBe(initialReads + 1);
      await flushTranscriptCommitMicrotasks();
      expect(runtime.canSteerPrompt()).toBe(false);

      await client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await expect.poll(() => client.permissionReply.mock.calls).toEqual([
        [{ requestId: permission.id, reply: 'once' }],
        [{ requestId: permission.id, reply: 'once' }],
      ]);
      await expect.poll(runtime.canSteerPrompt).toBe(true);
      expect(permissions.session.getAgentStateSnapshot().requests).toEqual({});
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('recovers an outstanding permission after repeated delivery failures without a reconnect', async () => {
    const client = createFakeClient();
    const permissions = createPermissionFixture();
    const permission = { id: 'perm-multiple-retries', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], metadata: {} };
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({
      ...permissions,
      client,
      env: { ...process.env, HAPPIER_OPENCODE_SERVER_CONTROL_POLL_INTERVAL_MS: '25' },
    });
    try {
      client.permissionReply
        .mockRejectedValueOnce(new Error('initial reply failed'))
        .mockRejectedValueOnce(new Error('second reply failed'));
      client.permissionList
        .mockRejectedValueOnce(new Error('inventory unavailable'))
        .mockResolvedValue([permission]);
      await client.__emit({ directory: '/tmp', payload: { type: 'permission.asked', properties: permission } });
      await permissions.approve(permission.id);
      await expect.poll(() => client.permissionReply.mock.calls.length).toBe(3);
      await expect.poll(runtime.canSteerPrompt).toBe(true);
      expect(permissions.session.getAgentStateSnapshot().requests).toEqual({});
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('keeps steering unavailable when OpenCode still lists a permission whose reply failed', async () => {
    const client = createFakeClient();
    const permission = { id: 'perm-still-open', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], metadata: {} };
    client.permissionReply.mockRejectedValue(new Error('fetch failed'));
    const permissions = createPermissionFixture();
    const materialize = vi.fn(async () => ({ type: 'no_pending' as const }));
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<string>(() => 'mode'),
      session: {
        materializeNextPendingMessageSafely: materialize,
        waitForPendingEligibilityUpdate: (signal) => new Promise<boolean>((resolve) => {
          signal?.addEventListener('abort', () => resolve(false), { once: true });
        }),
      },
    });
    const { runtime, promptPromise } = await beginOpenCodePromptForTest({ ...permissions, client, pendingQueue: consumer });
    try {
      await expect.poll(runtime.canSteerPrompt).toBe(true);
      const initialReads = client.permissionList.mock.calls.length;
      client.permissionList.mockResolvedValue([permission]);
      await client.__emit({ directory: '/tmp', payload: { type: 'permission.asked', properties: permission } });
      await permissions.approve(permission.id);
      await expect.poll(() => client.permissionList.mock.calls.length).toBe(initialReads + 1);
      await flushTranscriptCommitMicrotasks();
      expect(runtime.canSteerPrompt()).toBe(false);
      expect(materialize).toHaveBeenCalledTimes(1);

      client.permissionList.mockResolvedValue([]);
      await client.__emit({ directory: '/tmp', payload: { type: 'server.connected', properties: {} } });
      await expect.poll(runtime.canSteerPrompt).toBe(true);
      // The provider eligibility transition is the only wake in this fixture.
      await expect.poll(() => materialize.mock.calls.length).toBe(2);
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });

  it('settles the incumbent when an accepted steer is still in the provider inbox', async () => {
    const { client, runtime, promptPromise } = await beginOpenCodePromptForTest();
    try {
      const { messageId } = readOpenCodePromptAsyncCall(client, 0);
      const accepted = vi.fn();
      await expect.poll(runtime.canSteerPrompt).toBe(true);
      await runtime.steerPrompt('Follow up when ready', {
        localId: 'local-inbox-follow-up',
        onProviderPromptAccepted: accepted,
      });
      expect(accepted).toHaveBeenCalledOnce();
      expect(readOpenCodePromptAsyncCall(client, 1)).toMatchObject({ delivery: 'steer' });

      const assistant = {
        id: 'msg_a_original', role: 'assistant', parentID: messageId, sessionID: 'ses_1',
        finish: 'stop', time: { created: 100, completed: 110 },
      };
      client.sessionMessagesList.mockResolvedValue([
        { info: { id: messageId, role: 'user', sessionID: 'ses_1', time: { created: 99 } }, parts: [] },
        { info: assistant, parts: [{ type: 'text', text: 'Original reply' }] },
      ]);
      await emitAssistantMessageUpdated(client, {
        messageId: assistant.id, finish: 'stop',
        extraInfo: { parentID: messageId, time: assistant.time },
      });
      await client.__emit({
        directory: '/tmp',
        payload: { type: 'session.idle', properties: { sessionID: 'ses_1' } },
      });

      const outcome = observePromiseSettlement(promptPromise);
      await expect.poll(() => outcome.status, { timeout: 1_000 }).toBe('resolved');

      // The pending interrupt may be claimed while the first turn is active but
      // reach the runtime after it settles. A follow-up then needs no abort.
      await expect(runtime.cancelActiveTurnForInterrupt?.()).resolves.toBeUndefined();
      expect(client.sessionAbort).not.toHaveBeenCalled();
    } finally {
      await runtime.cancel();
      await promptPromise.catch(() => undefined);
      await runtime.reset();
    }
  });
});
