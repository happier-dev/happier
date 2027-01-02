import { createProviderAccountUsageStore } from '../../../../../../../apps/cli/src/daemon/connectedServices/accountUsage/store';
import { ProviderAccountUsageAdoptionV1Schema } from '../../../../../../../apps/cli/src/daemon/connectedServices/accountUsage/adoption';
import { canonicalizeAgentAccountUsageSnapshot } from '../../../../../../../apps/cli/src/agent/runtime/registry/engineRegistry/nativeAgentAccountUsage';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { PluginError } from '@happier-dev/plugin-sdk';
import { CODEX_OPENAI_CONNECTED_ACCOUNT_SERVICE_KEY } from '../../../constants.js';
import { buildAgentAccountUsageRecordId, STEER_REQUIRES_OWN_TURN } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentAccountUsageRecordSnapshotInput,
  AgentAccountUsageSnapshot,
  AgentExecutionRunConversationEventV1,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionConversationRollbackRequest,
  AgentSessionRuntimeEvent,
  AgentSessionRuntimeAuthApplyRequest,
  AgentSessionRuntimeAuthApplyResult,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createSessionTaskSnapshotPublisher, type WorkStatePublisher } from '@happier-dev/plugin-sdk/sessions/work-state';
import { createCodexConnectedServiceRuntimeAuthAdapter } from '../../auth/services/runtime/control/runtimeAuthAdapter.js';
import type { CodexAppServerEvent } from './core.js';
import { createCodexAppServerRpcError } from './compatibility.js';
import { commitRuntimeTurnCancellationMarker } from '../../../../../../agent-session-host/src/projectRuntimeTranscriptEvent.js';

const clientState = vi.hoisted(() => {
  const handlers = new Map<string, (params: unknown) => void | Promise<void>>();
  const exitHandlers = new Set<(result: Readonly<{ exitCode: number | null; signal: string | null; stdout: string; stderr: string }>) => void>();
  const requestHandlers = new Map<string, (params: unknown) => unknown | Promise<unknown>>();
  const cleanBackgroundTerminals = vi.fn((_params: unknown): unknown => ({}));
  const requests: Array<{
    method: string;
    params: unknown;
    options?: Readonly<{ timeoutMs?: number | null }>;
  }> = [];
  let turnStartCount = 0;
  let deferEmptyStart = false;
  let rejectNextSteer: Error | null = null;
  let rejectNextInterrupt: Error | null = null;
  let rejectNextTurnStart: Error | null = null;
  let rejectNextThreadStart: Error | null = null;
  let delayedTurnStartPrompt: string | null = null;
  let delayedTurnStart: {
    promise: Promise<unknown>;
    resolve: (value: unknown) => void;
  } | null = null;
  let deferNextSteer = false;
  let delayedSteer: {
    promise: Promise<unknown>;
    resolve: (value: unknown) => void;
  } | null = null;
  let rateLimitsSnapshot: unknown = {
    rateLimits: {
      primary: { used_percent: 31, resets_at: 1779019200000 },
    },
    plan_type: 'pro',
  };
  let deferredRateLimitsRead: {
    promise: Promise<unknown>;
    resolve: (value: unknown) => void;
  } | null = null;
  let deferNextRateLimitsRead = false;
  let accountReadResult: unknown = { account: null };
  let threadReadResult: unknown = { thread: { id: 'thread-1', turns: [] } };
  let readGoal: () => unknown = () => ({ goal: null });
  let threadTurnsListResults: unknown[] = [];
  let collaborationModesResult: unknown;
  let rejectNextThreadResume: Error | null = null;
  let nextThreadResumeResult: unknown | null = null;
  let rejectNextThreadRead: Error | null = null;
  let rejectNextThreadRevert: Error | null = null;
  let threadRollbackHistory: { id: string }[] | undefined;
  let deferNextLoginStart = false;
  let rejectNextLoginStart: Error | null = null;
  let deferredLoginStart: {
    promise: Promise<unknown>;
    resolve: (value: unknown) => void;
  } | null = null;

  let heldApprovalReset: ReturnType<typeof createDeferred> | undefined;
  let holdApprovalResetAfterStart = false;

  const createDeferred = (): {
    promise: Promise<unknown>;
    resolve: (value: unknown) => void;
  } => {
    let resolve!: (value: unknown) => void;
    const promise = new Promise<unknown>((resolvePromise) => {
      resolve = resolvePromise;
    });
    return { promise, resolve };
  };

  const readPromptText = (params: unknown): string | null => {
    const record = params && typeof params === 'object' && !Array.isArray(params)
      ? params as Readonly<Record<string, unknown>>
      : null;
    const input = Array.isArray(record?.input) ? record.input : [];
    for (const item of input) {
      const itemRecord = item && typeof item === 'object' && !Array.isArray(item)
        ? item as Readonly<Record<string, unknown>>
        : null;
      if (typeof itemRecord?.text === 'string') return itemRecord.text;
    }
    return null;
  };

  return {
    handlers,
    exitHandlers,
    requestHandlers,
    cleanBackgroundTerminals,
    requests,
    reset() {
      handlers.clear();
      exitHandlers.clear();
      requestHandlers.clear();
      cleanBackgroundTerminals.mockReset();
      requests.length = 0;
      turnStartCount = 0;
      heldApprovalReset = undefined;
      holdApprovalResetAfterStart = false;
      deferEmptyStart = false;
      rejectNextSteer = null;
      rejectNextInterrupt = null;
      rejectNextTurnStart = null;
      rejectNextThreadStart = null;
      delayedTurnStartPrompt = null;
      delayedTurnStart = null;
      deferNextSteer = false;
      delayedSteer = null;
      rateLimitsSnapshot = {
        rateLimits: {
          primary: { used_percent: 31, resets_at: 1779019200000 },
        },
        plan_type: 'pro',
      };
      deferredRateLimitsRead = null;
      deferNextRateLimitsRead = false;
      accountReadResult = { account: null };
      threadReadResult = { thread: { id: 'thread-1', turns: [] } };
      readGoal = () => ({ goal: null });
      threadTurnsListResults = [];
      collaborationModesResult = {
        data: [{
          id: 'plan',
          name: 'Plan',
          mode: 'plan',
          model: 'gpt-5.4',
          reasoning_effort: 'high',
        }],
      };
      rejectNextThreadResume = null;
      nextThreadResumeResult = null;
      rejectNextThreadRead = null;
      rejectNextThreadRevert = null;
      threadRollbackHistory = undefined;
      deferNextLoginStart = false;
      rejectNextLoginStart = null;
      deferredLoginStart = null;
    },
    holdPostStartApprovalReset() { holdApprovalResetAfterStart = true; },
    releasePostStartApprovalReset() { heldApprovalReset?.resolve({}); },
    setGoalRead(read: () => unknown) {
      readGoal = read;
    },
    failNextSteer(error = new Error('Codex app-server steer failed')) {
      rejectNextSteer = error;
    },
    rejectNextInterruptAsAlreadyCompleted() {
      rejectNextInterrupt = createCodexAppServerRpcError({
        code: -32600, method: 'turn/interrupt', message: 'no active turn to interrupt',
      });
    },
    rejectNextInterruptWith(error: Error) {
      rejectNextInterrupt = error;
    },
    rejectNextTurnStart(failure: string | Error) {
      rejectNextTurnStart = typeof failure === 'string'
        ? new Error(failure)
        : failure;
    },
    rejectNextThreadStart(error: Error) {
      rejectNextThreadStart = error;
    },
    delayEmptyStart() {
      deferEmptyStart = true;
    },
    deferTurnStartForPrompt(prompt: string) {
      delayedTurnStartPrompt = prompt;
    },
    resolveDeferredTurnStart(turnId: string | null) {
      if (!delayedTurnStart) throw new Error('No deferred turn/start request is pending');
      delayedTurnStart.resolve({ turnId });
      delayedTurnStart = null;
      delayedTurnStartPrompt = null;
    },
    rejectDeferredTurnStart(error: Error) {
      if (!delayedTurnStart) throw new Error('No deferred turn/start request is pending');
      delayedTurnStart.resolve(Promise.reject(error));
      delayedTurnStart = null;
      delayedTurnStartPrompt = null;
    },
    deferNextSteer() {
      deferNextSteer = true;
    },
    resolveDeferredSteer() {
      if (!delayedSteer) throw new Error('No deferred turn/steer request is pending');
      delayedSteer.resolve({});
      delayedSteer = null;
    },
    setRateLimitsSnapshot(value: unknown) {
      rateLimitsSnapshot = value;
    },
    deferNextRateLimitsRead() {
      deferNextRateLimitsRead = true;
    },
    resolveDeferredRateLimitsRead(value: unknown) {
      if (!deferredRateLimitsRead) throw new Error('No deferred account/rateLimits/read request is pending');
      deferredRateLimitsRead.resolve(value);
      deferredRateLimitsRead = null;
    },
    setAccountReadResult(value: unknown) {
      accountReadResult = value;
    },
    setThreadReadResult(value: unknown) {
      threadReadResult = value;
    },
    setThreadRollbackHistory(turns: { id: string }[]) {
      threadRollbackHistory = turns;
      threadReadResult = { thread: { id: 'thread-1', turns } };
    },
    setThreadTurnsListResults(values: readonly unknown[]) {
      threadTurnsListResults = [...values];
    },
    setCollaborationModesResult(value: unknown) {
      collaborationModesResult = value;
    },
    rejectNextThreadResume(error: Error) {
      rejectNextThreadResume = error;
    },
    setNextThreadResumeResult(result: unknown) {
      nextThreadResumeResult = result;
    },
    rejectNextThreadRead(error: Error) {
      rejectNextThreadRead = error;
    },
    rejectNextThreadRevert(error: Error) {
      rejectNextThreadRevert = error;
    },
    deferNextLoginStart() {
      deferNextLoginStart = true;
    },
    rejectNextLoginStart(error: Error) {
      rejectNextLoginStart = error;
    },
    resolveDeferredLoginStart() {
      if (!deferredLoginStart) throw new Error('No deferred account/login/start request is pending');
      deferredLoginStart.resolve({ ok: true });
      deferredLoginStart = null;
    },
    async request(
      method: string,
      params?: unknown,
      options?: Readonly<{ timeoutMs?: number | null }>,
    ): Promise<unknown> {
      requests.push({ method, params, ...(options ? { options } : {}) });
      if (method === 'thread/goal/get') return readGoal();
      if (method === 'account/rateLimits/read') {
        if (deferNextRateLimitsRead) {
          deferNextRateLimitsRead = false;
          deferredRateLimitsRead = createDeferred();
          return await deferredRateLimitsRead.promise;
        }
        return rateLimitsSnapshot;
      }
      if (method === 'account/read') {
        return accountReadResult;
      }
      if (method === 'account/login/start') {
        if (rejectNextLoginStart) {
          const error = rejectNextLoginStart;
          rejectNextLoginStart = null;
          throw error;
        }
        if (deferNextLoginStart) {
          deferNextLoginStart = false;
          deferredLoginStart = createDeferred();
          return await deferredLoginStart.promise;
        }
        return { ok: true };
      }
      if (method === 'thread/start') {
        if (rejectNextThreadStart) {
          const error = rejectNextThreadStart;
          rejectNextThreadStart = null;
          throw error;
        }
        return { threadId: 'thread-1' };
      }
      if (method === 'thread/resume') {
        if (rejectNextThreadResume) {
          const error = rejectNextThreadResume;
          rejectNextThreadResume = null;
          throw error;
        }
        if (nextThreadResumeResult !== null) {
          const result = nextThreadResumeResult;
          nextThreadResumeResult = null;
          return result;
        }
        const record = params && typeof params === 'object'
          ? params as Readonly<Record<string, unknown>>
          : {};
        return { threadId: record.threadId ?? 'thread-resumed' };
      }
      if (method === 'thread/settings/update') {
        if (holdApprovalResetAfterStart && turnStartCount > 0) {
          heldApprovalReset = createDeferred();
          return await heldApprovalReset.promise;
        }
        return {};
      }
      if (method === 'thread/name/set') {
        return {};
      }
      if (method === 'thread/read') {
        if (rejectNextThreadRead) {
          const error = rejectNextThreadRead;
          rejectNextThreadRead = null;
          throw error;
        }
        return threadReadResult;
      }
      if (method === 'thread/turns/list') {
        return threadTurnsListResults.shift() ?? threadReadResult;
      }
      if (method === 'thread/compact/start') return {};
      if (method === 'thread/revert') {
        if (rejectNextThreadRevert) {
          const error = rejectNextThreadRevert;
          rejectNextThreadRevert = null;
          throw error;
        }
        return { thread: { id: 'thread-1', turns: [] } };
      }
      if (method === 'thread/rollback') {
        if (threadRollbackHistory && params && typeof params === 'object'
          && 'numTurns' in params && typeof params.numTurns === 'number') {
          threadRollbackHistory.splice(-params.numTurns);
        }
        return {};
      }
      if (method === 'experimentalFeature/list') {
        return {
          data: [{ name: 'realtime_conversation', enabled: true }],
          nextCursor: null,
        };
      }
      if (method === 'collaborationMode/list') {
        return collaborationModesResult;
      }
      if (method === 'model/list') {
        return { data: [{ id: 'gpt-5.4', name: 'GPT-5.4', isDefault: true }] };
      }
      if (method === 'thread/realtime/start' || method === 'thread/realtime/stop' || method === 'thread/realtime/appendText') {
        return {};
      }
      if (method === 'turn/start') {
        if (rejectNextTurnStart) {
          const error = rejectNextTurnStart;
          rejectNextTurnStart = null;
          throw error;
        }
        turnStartCount += 1;
        if ((deferEmptyStart && readPromptText(params) === null)
          || (delayedTurnStartPrompt !== null && readPromptText(params) === delayedTurnStartPrompt)) {
          deferEmptyStart = false;
          delayedTurnStart = createDeferred();
          return await delayedTurnStart.promise;
        }
        return {
          turnId: `turn-${turnStartCount}`,
          ...(readPromptText(params) === 'ordinary start' ? { model: 'gpt-5.5' } : {}),
        };
      }
      if (method === 'turn/steer') {
        if (rejectNextSteer) {
          const error = rejectNextSteer;
          rejectNextSteer = null;
          throw error;
        }
        if (deferNextSteer) {
          deferNextSteer = false;
          delayedSteer = createDeferred();
          return await delayedSteer.promise;
        }
        return {};
      }
      if (method === 'thread/backgroundTerminals/clean') return await cleanBackgroundTerminals(params);
      if (method === 'turn/interrupt') {
        if (rejectNextInterrupt) {
          const error = rejectNextInterrupt;
          rejectNextInterrupt = null;
          throw error;
        }
        return {};
      }
      throw new Error(`Unexpected Codex app-server request: ${method}`);
    },
    async notify(): Promise<void> {
      return undefined;
    },
    emitExit(result: Readonly<{ exitCode: number | null; signal: string | null; stdout: string; stderr: string }>) {
      for (const handler of [...exitHandlers]) handler(result);
    },
    onExit(handler: (result: Readonly<{ exitCode: number | null; signal: string | null; stdout: string; stderr: string }>) => void): () => void {
      exitHandlers.add(handler);
      return () => exitHandlers.delete(handler);
    },
    async invokeRequestHandler(method: string, params?: unknown): Promise<unknown> {
      const handler = requestHandlers.get(method);
      if (!handler) throw new Error(`Missing request handler for ${method}`);
      return await handler(params);
    },
    registerRequestHandler(method: string, handler: (params: unknown) => unknown | Promise<unknown>): () => void {
      requestHandlers.set(method, handler);
      return () => {
        requestHandlers.delete(method);
      };
    },
    registerNotificationHandler(method: string, handler: (params: unknown) => void | Promise<void>): () => void {
      handlers.set(method, handler);
      return () => {
        handlers.delete(method);
      };
    },
  };
});

vi.mock('./client.js', async () => {
  const { createCodexNativeEventFixture } = await import('./client.test-support.js');
  return {
  createCodexAppServerClient: vi.fn(async () => {
    const nativeReceipts = createCodexNativeEventFixture();
    clientState.registerNotificationHandler('thread/started', params => nativeReceipts.publish('thread/started', params));
    return {
    onNativeEvent: nativeReceipts.onNativeEvent,
    launchFeatures: {
      realtimeConversationAdvertised: true,
    },
    request: clientState.request,
    notify: clientState.notify,
    registerRequestHandler: clientState.registerRequestHandler,
    registerNotificationHandler(method: string, handler: (params: unknown) => void | Promise<void>) {
      return clientState.registerNotificationHandler(method, (params) => {
        nativeReceipts.publish(method, params);
        return handler(params);
      });
    },
    onExit: clientState.onExit,
    dispose: vi.fn(async () => undefined),
  }; }),
  isCodexAppServerOversizedJsonFrameError: vi.fn(() => false),
  resolveCodexHome: (env: Readonly<Record<string, string | undefined>>) => env.CODEX_HOME ?? '/home/test/.codex',
}; });

import {
  buildCodexAppServerSafeErrorIdentity,
  createCodexAppServerRuntime,
  startCodexAppServerRuntime,
  type CodexAppServerRuntimeHost,
  waitForCodexAppServerRuntimeTurnCompletion,
} from './runtime.js';
import {
  createCodexNativeAppServerExecutionRunConversationRuntime,
  createCodexNativeAppServerRuntimeHost,
  createCodexNativeAppServerSessionRuntime,
} from './native.js';
import {
  createCodexAppServerClient,
  isCodexAppServerOversizedJsonFrameError,
} from './client.js';
import { fetchCodexRateLimitResetCredits } from '../../auth/services/quota/rateLimitResetCreditsClient.js';
import { prepareCodexConnectedAccountLaunchEnvironment } from '../connectedAccountKeys.js';
import { computeCodexAccessTokenFingerprint } from './connectedServiceRuntimeIdentity.js';

const providerBindingMaterialization = {
  v: 1,
  kind: 'engineConfig',
  engineConfig: {
    v: 1,
    modelProvider: 'happier_0123456789abcdef0123456789abcdef',
    config: {
      model_reasoning_effort: 'none',
      'model_providers.happier_0123456789abcdef0123456789abcdef': {
        name: 'Happier provider',
        base_url: 'https://provider.example/v1',
        wire_api: 'responses',
        env_key: 'HAPPIER_CODEX_PROVIDER_API_KEY',
        requires_openai_auth: false,
        supports_websockets: false,
      },
    },
  },
} as const;

type CodexTestAccountUsageService = CodexAppServerRuntimeHost['accountUsage'];
type CodexTestLogger = Readonly<{
  debug(message: string, fields?: Readonly<Record<string, unknown>>): void;
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  error(message: string, fields?: Readonly<Record<string, unknown>>): void;
}>;
type CodexTestRuntimeAuthRefresh = (request: unknown) => Promise<unknown> | unknown;
type CodexTestContextOverrides = Readonly<{
  logger?: CodexTestLogger;
  runtimeFetch?: Pick<HttpService, 'request'>;
  writeStateField?: (request: unknown) => Promise<void>;
  auth?: Readonly<{ services: Readonly<{ refreshRuntimeAuth: CodexTestRuntimeAuthRefresh }> }>;
  sessions?: Readonly<{
    current: Readonly<{
      auth: Readonly<{ services: Readonly<{ refreshRuntimeAuth: CodexTestRuntimeAuthRefresh }> }>;
    }>;
  }>;
}>;

function createCodexTestContextFixture(params: Readonly<{
  sessionId?: string;
  overrides?: CodexTestContextOverrides;
  accountUsage?: CodexTestAccountUsageService;
}> = {}) {
  const sessionStateFieldWrites: unknown[] = [];
  const defaultRefreshRuntimeAuth: CodexTestRuntimeAuthRefresh = async () => ({
    status: 'unavailable' as const,
    reason: 'runtime_auth_selection_unavailable',
  });
  const refreshRuntimeAuth = params.overrides?.auth?.services.refreshRuntimeAuth
    ?? params.overrides?.sessions?.current.auth.services.refreshRuntimeAuth
    ?? defaultRefreshRuntimeAuth;
  const logger = params.overrides?.logger ?? {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  // The app-server client is mocked in this test file; no process method is reached.
  const exec = Object.freeze({}) as unknown as ExecService;
  const runtimeFetch: Pick<HttpService, 'request'> = {
    request: vi.fn(async () => ({
      status: 200,
      finalUrl: 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits',
      headers: {},
      body: new TextEncoder().encode('{}'),
    })),
  };
  return {
    context: {
      logger,
      env: { list: () => ({}) },
      exec,
      runtimeFetch: params.overrides?.runtimeFetch ?? runtimeFetch,
      accountUsage: params.accountUsage ?? createAccountUsageService({}),
      refreshRuntimeAuth,
      writeStateField: params.overrides?.writeStateField ?? (async (request: unknown) => {
        sessionStateFieldWrites.push(request);
      }),
      sessionId: params.sessionId ?? 'session-1',
    },
    records: { sessionStateFieldWrites },
  };
}

function createRuntime(overrides: Readonly<{
  ctx?: CodexTestContextOverrides;
  defaultApproval?: boolean;
  catalogHost?: Pick<CodexAppServerRuntimeHost, 'models' | 'modes'>;
  initialPermissionMode?: Parameters<typeof createCodexAppServerRuntime>[0]['initialPermissionMode'];
  accountUsage?: CodexTestAccountUsageService;
  happierSessionId?: string;
  processEnv?: Readonly<Record<string, string | undefined>>;
  initialModelId?: string;
  connectedAccountService?: Readonly<{ pluginId: string; localId: string }>;
  initialCollaborationModeId?: string;
  initialProviderBinding?: Parameters<typeof createCodexAppServerRuntime>[0]['initialProviderBinding'];
  initialProviderConnectionId?: string;
  publishGeneratedMedia?: (candidate: import('./media/generatedMedia.js').CodexGeneratedMediaCandidate) => Promise<void>;
  observeGoal?: (payload: unknown) => void | Promise<void>;
  observePlan?: Parameters<typeof createCodexAppServerRuntime>[0]['observePlan'];
  host?: CodexAppServerRuntimeHost;
  appServerEndpoint?: string;
  executionRunId?: string;
  mcpServers?: Parameters<typeof createCodexAppServerRuntime>[0]['mcpServers'];
}> = {}) {
  const fixture = createCodexTestContextFixture({
    sessionId: overrides.happierSessionId ?? 'session-1',
    overrides: overrides.ctx,
    accountUsage: overrides.accountUsage,
  });
  const ctx = fixture.context;
  const codexHome = overrides.processEnv?.CODEX_HOME;
  return createCodexAppServerRuntime({
    ...(overrides.mcpServers ? { mcpServers: overrides.mcpServers } : {}),
    appServerEndpoint: overrides.appServerEndpoint,
    host: overrides.host ?? {
      baseProcessEnv: ctx.env.list(),
      ...overrides.catalogHost,
      ...(codexHome ? {
        nativeHome: {
          root: codexHome,
          async readFiles(fileIds: readonly string[]) {
            const files: Record<string, Uint8Array> = {};
            for (const fileId of fileIds) {
              try {
                files[fileId] = new Uint8Array(await readFile(join(codexHome, fileId)));
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
              }
            }
            return files;
          },
        },
      } : {}),
      logger: ctx.logger,
      createClient: async (request) => await createCodexAppServerClient({
        exec: ctx.exec,
        cwd: request.cwd,
        processEnv: request.processEnv,
        configOverrides: request.configOverrides,
        disableUserMcpServers: request.disableUserMcpServers,
      }),
      fetchRateLimitResetCredits: async ({ accessToken, accountId }) => await fetchCodexRateLimitResetCredits({
        accessToken,
        accountId,
        runtimeFetch: ctx.runtimeFetch,
      }),
      accountUsage: ctx.accountUsage,
      setTitle: async (title) => await ctx.writeStateField({
        fieldId: 'display.title',
        value: title,
        reason: 'provider_update',
      }),
      refreshRuntimeAuth: async (request) => await ctx.refreshRuntimeAuth(request),
      ...(overrides.publishGeneratedMedia ? { publishGeneratedMedia: overrides.publishGeneratedMedia } : {}),
    },
    directory: '/workspace',
    ...(overrides.executionRunId
      ? { executionRunId: overrides.executionRunId }
      : { happierSessionId: overrides.happierSessionId ?? 'session-1' }),
    processEnv: overrides.processEnv,
    initialModelId: overrides.initialModelId,
    initialPermissionMode: overrides.initialPermissionMode,
    ...(overrides.defaultApproval ? { resolveCurrentPolicy: () => ({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' }) } : {}),
    connectedAccountService: overrides.connectedAccountService,
    initialCollaborationModeId: overrides.initialCollaborationModeId,
    initialProviderBinding: overrides.initialProviderBinding,
    initialProviderConnectionId: overrides.initialProviderConnectionId,
    ...(overrides.observeGoal ? { observeGoal: overrides.observeGoal } : {}),
    ...(overrides.observePlan ? { observePlan: overrides.observePlan } : {}),
  });
}

function buildJwt(payload: Record<string, unknown>): string {
  return [
    Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify(payload)).toString('base64url'),
    'signature',
  ].join('.');
}

function emitNotification(method: string, params: unknown): void {
  const handler = clientState.handlers.get(method);
  if (!handler) throw new Error(`Missing notification handler for ${method}`);
  void handler(params);
}

async function startActiveRealtimeAttachment(
  runtime: ReturnType<typeof createRuntime>,
) {
  const starting = runtime.realtimeConversation.start({
    transport: { kind: 'webrtc', offerSdp: 'offer' },
  });
  await waitForRequestCount('thread/realtime/start', 1);
  emitNotification('thread/realtime/started', {
    threadId: 'thread-1',
    realtimeSessionId: null,
    version: 'v3',
  });
  emitNotification('thread/realtime/sdp', {
    threadId: 'thread-1',
    sdp: 'answer',
  });
  const started = await starting;
  if (started.status !== 'started') {
    throw new Error(`Expected Codex realtime to start, received ${started.status}`);
  }
  return started.handle;
}

function buildConnectedCodexCredential(profileId = 'target') {
  return buildConnectedServiceCredentialRecord({
    now: 1000,
    serviceId: 'openai-codex',
    profileId,
    kind: 'oauth',
    expiresAt: 2000,
    oauth: {
      accessToken: 'target-access',
      refreshToken: 'target-refresh',
      idToken: 'target-id',
      scope: null,
      tokenType: null,
      providerAccountId: 'acct_target',
      providerEmail: 'target@example.test',
    },
  });
}

function asConnectedServiceAuthRuntime(runtime: ReturnType<typeof createRuntime>) {
  return runtime as typeof runtime & Readonly<{
    runtimeAuth: Readonly<{
      apply(request: unknown): Promise<unknown>;
      readIdentity(request: unknown): Promise<unknown>;
    }>;
  }>;
}

function failedCapacityTurn(
  turnId: string,
  message: string,
  additionalDetails?: string,
): unknown {
  return {
    threadId: 'thread-1',
    turnId,
    status: 'failed',
    turn: {
      id: turnId,
      status: 'failed',
      error: {
        message,
        ...(additionalDetails ? { additional_details: additionalDetails } : {}),
        codex_error_info: 'other',
      },
    },
  };
}

function completedTurn(turnId: string): unknown {
  return {
    threadId: 'thread-1',
    turnId,
    status: 'completed',
    turn: {
      id: turnId,
      status: 'completed',
    },
  };
}

function failedUsageLimitTurn(
  turnId: string,
  errorOverrides: Readonly<Record<string, unknown>> = {},
): unknown {
  return {
    threadId: 'thread-1',
    turnId,
    status: 'failed',
    turn: {
      id: turnId,
      status: 'failed',
      error: {
        message: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 8:41 PM.",
        codex_error_info: 'usage_limit_reached',
        resets_at: 1779019200000,
        rate_limits: {
          primary: { used_percent: 100, resets_at: 1779019200000 },
        },
        ...errorOverrides,
      },
    },
  };
}

async function waitForRequestCount(method: string, expectedCount: number): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    const count = clientState.requests.filter((request) => request.method === method).length;
    if (count >= expectedCount) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`Expected ${expectedCount} ${method} requests`);
}

async function waitForUsageRecordCount(records: unknown[], expectedCount: number): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    if (records.length >= expectedCount) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Expected ${expectedCount} provider-account usage records`);
}

async function waitForUsageRecordMatching(
  records: unknown[],
  predicate: (record: unknown) => boolean,
): Promise<unknown> {
  for (let index = 0; index < 20; index += 1) {
    const record = records.find(predicate);
    if (record) return record;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Expected matching provider-account usage record');
}

function createAccountUsageService(
  overrides: Partial<CodexTestAccountUsageService>,
): CodexTestAccountUsageService {
  return {
    resolveSourceContext: async () => null,
    recordSnapshot: async () => ({ status: 'recorded' }),
    adoptProvisionalRecord: async () => ({
      status: 'adopted',
      fromRecordId: 'paug_v1_from',
      toRecordId: 'paug_v1_to',
    }),
    ...overrides,
  };
}

describe('Codex app-server temporary recoverable turn failures', () => {
  beforeEach(() => {
    clientState.reset();
  });

  it('starts one thread lazily on the first prompt, publishes its identity, and admits once', async () => {
    const appServerRuntime = createRuntime();
    const runtime = createCodexNativeAppServerSessionRuntime(appServerRuntime, 'session-1');
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    expect(appServerRuntime.identity.read()).toEqual({ providerSessionId: null });
    expect(clientState.requests.filter(({ method }) => method === 'thread/start')).toEqual([]);

    await expect(runtime.send({
      inputIds: ['input-first'],
      input: { text: 'first prompt' },
      delivery: { kind: 'newTurn', turnId: 'turn-first' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(clientState.requests.filter(({ method }) => method === 'thread/start')).toHaveLength(1);
    expect(clientState.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
    expect(appServerRuntime.identity.read()).toEqual({ providerSessionId: 'thread-1' });
    expect(events.filter((event) => event.kind === 'provider-session-id')).toEqual([
      expect.objectContaining({
        kind: 'provider-session-id',
        providerSessionId: 'thread-1',
      }),
    ]);
    expect(events.filter((event) => event.kind === 'input-accepted')).toEqual([
      expect.objectContaining({
        kind: 'input-accepted',
        inputIds: ['input-first'],
      }),
    ]);
  });

  it('keeps an explicitly opened fresh thread provisional until the first provider turn is accepted', async () => {
    const appServerRuntime = createRuntime();
    const runtimeEvents: CodexAppServerEvent[] = [];
    appServerRuntime.events.subscribe((event) => runtimeEvents.push(event));

    await expect(startCodexAppServerRuntime(appServerRuntime)).resolves.toBe('thread-1');
    await expect(startCodexAppServerRuntime(appServerRuntime)).resolves.toBe('thread-1');

    expect(appServerRuntime.identity.read()).toEqual({ providerSessionId: null });
    expect(runtimeEvents.filter((event) => event.kind === 'session-id-publish')).toEqual([]);

    const runtime = createCodexNativeAppServerSessionRuntime(appServerRuntime, 'session-1');
    await expect(runtime.send({
      inputIds: ['input-first'],
      input: { text: 'first prompt' },
      delivery: { kind: 'newTurn', turnId: 'turn-first' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(appServerRuntime.identity.read()).toEqual({ providerSessionId: 'thread-1' });
    expect(runtimeEvents.filter((event) => event.kind === 'session-id-publish')).toEqual([
      expect.objectContaining({
        kind: 'session-id-publish',
        publishedSessionId: 'thread-1',
      }),
    ]);
  });

  it('sends startup developer instructions on thread/start', async () => {
    const runtime = createRuntime();

    await startCodexAppServerRuntime(runtime, {
      developerInstructions: 'Global Voice developer instructions.',
    });

    expect(clientState.requests.find((request) => request.method === 'thread/start'))
      .toMatchObject({
        method: 'thread/start',
        params: expect.objectContaining({
          developerInstructions: 'Global Voice developer instructions.',
        }),
      });
  });

  it.each([
    ['metadata-only', false, true],
    ['history import', true, false],
  ] as const)('requests a %s resume without duplicating provider turns', async (_label, importHistory, excludeTurns) => {
    const runtime = createRuntime();

    await startCodexAppServerRuntime(runtime, {
      resumeId: 'thread-existing',
      preserveRequestedThreadId: true,
      importHistory,
    });

    expect(clientState.requests.find((request) => request.method === 'thread/resume'))
      .toMatchObject({
        params: expect.objectContaining({ excludeTurns }),
      });
  });

  it('resumes the Codex thread in the runtime-selected working directory', async () => {
    const runtime = createRuntime();

    await startCodexAppServerRuntime(runtime, {
      resumeId: 'thread-existing',
      preserveRequestedThreadId: true,
    });

    expect(clientState.requests.find((request) => request.method === 'thread/resume'))
      .toMatchObject({
        params: expect.objectContaining({ cwd: '/workspace' }),
      });
  });

  it('retries native resume when Codex transiently cannot initialize its shared SQLite state runtime', async () => {
    vi.mocked(createCodexAppServerClient).mockRejectedValueOnce(new Error([
      'Codex app-server exited before completing the request',
      'failed to initialize sqlite state runtime under /home/test/.codex',
    ].join(': ')));
    const runtime = createRuntime();

    await expect(startCodexAppServerRuntime(runtime, {
      resumeId: 'thread-existing',
      preserveRequestedThreadId: true,
    })).resolves.toBe('thread-existing');

    expect(clientState.requests.filter((request) => request.method === 'thread/resume'))
      .toEqual([
        expect.objectContaining({
          params: expect.objectContaining({ threadId: 'thread-existing' }),
        }),
      ]);
    expect(runtime.identity.read()).toEqual({ providerSessionId: 'thread-existing' });
  });

  it('keeps thread/resume unbounded while bounding oversized-response recovery reads', async () => {
    const runtime = createRuntime();
    const oversizedResumeFailure = new Error('oversized resume response');
    clientState.rejectNextThreadResume(oversizedResumeFailure);
    vi.mocked(isCodexAppServerOversizedJsonFrameError).mockReturnValueOnce(true);

    await startCodexAppServerRuntime(runtime, {
      resumeId: 'thread-existing',
      preserveRequestedThreadId: true,
    });

    expect(clientState.requests.find((request) => request.method === 'thread/resume'))
      .toMatchObject({ options: { timeoutMs: null } });
    expect(clientState.requests.find((request) => request.method === 'thread/read'))
      .toMatchObject({ options: { timeoutMs: 120_000 } });
  });

  it('rejects a strict native resume that returns a different thread without publishing either id', async () => {
    const runtime = createRuntime();
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));
    clientState.setNextThreadResumeResult({ threadId: 'thread-other' });

    await expect(startCodexAppServerRuntime(runtime, {
      resumeId: 'thread-requested',
      strictNativeResumeIdentity: true,
    })).rejects.toMatchObject({
      name: 'CodexAppServerResumeIdentityMismatchError',
      happierNativeResumeIdentityMismatch: true,
    });

    expect(runtime.identity.read()).toEqual({ providerSessionId: null });
    expect(events.filter((event) => event.kind === 'session-id-publish')).toEqual([]);
  });

  it.each([
    {
      label: 'valid',
      errorName: 'CodexThreadReadFailure',
      errorCode: 'codex_thread_read_failed',
      expectedIdentity: {
        errorName: 'CodexThreadReadFailure',
        errorCode: 'codex_thread_read_failed',
      },
    },
    {
      label: 'provider-controlled',
      errorName: 'Error\nVOICE_PRIVATE_THREAD_READ_ERROR_NAME_SENTINEL',
      errorCode: 'provider code: VOICE_PRIVATE_THREAD_READ_ERROR_CODE_SENTINEL',
      expectedIdentity: {
        errorName: 'Error',
      },
    },
  ])('logs only bounded $label error identity when oversized resume fallback thread/read rejects', async ({
    errorName,
    errorCode,
    expectedIdentity,
  }) => {
    const threadReadSentinel = 'VOICE_PRIVATE_OVERSIZED_RESUME_THREAD_READ_SENTINEL';
    const oversizedResumeFailure = new Error('oversized resume response');
    const threadReadFailure = Object.assign(
      new Error(`Provider echoed ${threadReadSentinel}`),
      {
        name: errorName,
        code: errorCode,
      },
    );
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const runtime = createRuntime({ ctx: { logger } });
    clientState.rejectNextThreadResume(oversizedResumeFailure);
    clientState.rejectNextThreadRead(threadReadFailure);
    vi.mocked(isCodexAppServerOversizedJsonFrameError).mockReturnValueOnce(true);

    await expect(startCodexAppServerRuntime(runtime, {
      resumeId: 'thread-private',
      preserveRequestedThreadId: true,
    })).rejects.toBe(threadReadFailure);

    const failedReadLog = logger.debug.mock.calls.find(
      ([message]) => message === 'Failed lean Codex app-server thread metadata read after oversized resume response',
    );
    expect(logger.debug).toHaveBeenCalledWith(
      'Failed lean Codex app-server thread metadata read after oversized resume response',
      {
        threadId: 'thread-private',
        elapsedMs: expect.any(Number),
        ...expectedIdentity,
      },
    );
    expect(failedReadLog?.[1]).not.toHaveProperty('error');
    expect(String(
      (failedReadLog?.[1] as Readonly<{ error?: Error }> | undefined)?.error?.stack ?? '',
    )).not.toContain(threadReadSentinel);
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(threadReadSentinel);
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('VOICE_PRIVATE_THREAD_READ_ERROR_NAME_SENTINEL');
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('VOICE_PRIVATE_THREAD_READ_ERROR_CODE_SENTINEL');
  });

  it('publishes provider-generated media once through the runtime host and fences disposal', async () => {
    const publishGeneratedMedia = vi.fn(async () => undefined);
    const runtime = createRuntime({ publishGeneratedMedia });

    await runtime.send({ v: 1, text: 'generate an image' }, { turnId: 'codex-turn-media' });
    const notification = {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'image-1',
        type: 'imageGeneration',
        status: 'completed',
        result: 'iVBORw0KGgo=',
        revisedPrompt: null,
        savedPath: '/tmp/codex/generated.png',
      },
    };
    emitNotification('item/completed', notification);
    emitNotification('item/completed', notification);
    await Promise.resolve();

    expect(publishGeneratedMedia).toHaveBeenCalledTimes(1);
    expect(publishGeneratedMedia).toHaveBeenCalledWith(expect.objectContaining({
      itemId: 'image-1',
      source: {
        kind: 'local-file',
        path: '/tmp/codex/generated.png',
        fileNameHint: 'generated.png',
        restrictedRoot: '/tmp/codex',
      },
    }));

    const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    emitNotification('turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-1', status: 'completed', error: null, items: [], itemsView: 'notLoaded' },
    });
    await expect(completion).resolves.toBeUndefined();
    emitNotification('item/completed', {
      ...notification,
      item: { ...notification.item, id: 'late-image' },
    });
    expect(publishGeneratedMedia).toHaveBeenCalledTimes(2);
    expect(publishGeneratedMedia).toHaveBeenLastCalledWith(expect.objectContaining({ itemId: 'late-image' }));

    await runtime.send({ v: 1, text: 'continue' }, { turnId: 'codex-turn-next' });
    emitNotification('item/completed', { ...notification, turnId: 'turn-2' });
    expect(publishGeneratedMedia).toHaveBeenCalledTimes(2);

    await runtime.dispose();
    emitNotification('item/completed', {
      ...notification,
      item: { ...notification.item, id: 'image-after-dispose' },
    });
    await Promise.resolve();
    expect(publishGeneratedMedia).toHaveBeenCalledTimes(2);
  });

  it('attributes only actual request auth and reports unknown native attribution after an in-turn account switch', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-request-attribution-'));
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const runtime = createRuntime({ processEnv: { CODEX_HOME: codexHome }, initialModelId: 'gpt-5.4', connectedAccountService: service });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe(event => events.push(event));
    const apply = (profileId: string) => runtime.runtimeAuth.apply({ serviceId: service.localId,
      authGeneration: { credential: buildConnectedCodexCredential(profileId), credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        forcedWorkspaceId: 'acct_target', selection: { kind: 'profile', serviceId: service.localId, profileId } } });
    const usage = (turnId: string) => emitNotification('rawResponse/completed', { threadId: 'thread-1', turnId,
      responseId: `response-${events.length}`, usage: { totalTokens: 3, inputTokens: 2, outputTokens: 1 } });
    try {
      expect(await apply('account-a')).toMatchObject({ ok: true });
      await runtime.send({ v: 1, text: 'first' }, { turnId: 'host-first' });
      usage('turn-1');
      expect(events.filter(event => event.kind === 'usage-observed').at(-1)).toMatchObject({ attribution: {
        v: 1, turnId: 'host-first', source: { kind: 'native', connectedAccount: { service, accountId: 'account-a' } } } });
      expect(await apply('account-b')).toMatchObject({ ok: true });
      usage('turn-1');
      // A contradicted response identity publishes an explicit unknown native witness, never a launch-credential fallback.
      expect(events.filter(event => event.kind === 'usage-observed').at(-1)).toMatchObject({ attribution: {
        v: 1, turnId: 'host-first', source: { kind: 'native', connectedAccount: null } } });
      expect(await apply('account-a')).toMatchObject({ ok: true });
      usage('turn-1');
      // A contradicted response identity publishes an explicit unknown native witness, never a launch-credential fallback.
      expect(events.filter(event => event.kind === 'usage-observed').at(-1)).toMatchObject({ attribution: {
        v: 1, turnId: 'host-first', source: { kind: 'native', connectedAccount: null } } });
      const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
      emitNotification('turn/completed', completedTurn('turn-1'));
      await completion;
      expect(await apply('account-b')).toMatchObject({ ok: true });
      await runtime.send({ v: 1, text: 'next' }, { turnId: 'host-next' });
      usage('turn-2');
      expect(events.filter(event => event.kind === 'usage-observed').at(-1)).toMatchObject({ attribution: {
        v: 1, turnId: 'host-next', source: { kind: 'native', connectedAccount: { service, accountId: 'account-b' } } } });
    } finally { await runtime.dispose(); await rm(codexHome, { recursive: true, force: true }); }
  });

  it.each(['workspace', 'api key', 'provider', 'adopted answer', 'adopted answer cut twice', 'adopted review', 'adopted standalone compaction'] as const)(
    'handles a switched native attempt (%s)', async (mode) => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-retry-attribution-'));
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const apiKeyEnvironment = mode === 'api key' ? await prepareCodexConnectedAccountLaunchEnvironment({
      modelId: 'gpt-5.4', purposes: ['openai-api-key'],
      launchEnvironment: { values: { HAPPIER_CONNECTED_OPENAI_API_KEY: 'test-key' }, unset: [] },
    }) : undefined;
    const engine = apiKeyEnvironment?.materialization;
    const runtime = createRuntime({
      processEnv: { CODEX_HOME: codexHome, ...apiKeyEnvironment?.launchEnvironment?.values },
      initialModelId: 'gpt-5.4', connectedAccountService: service,
      ...(mode === 'provider' ? { initialProviderConnectionId: 'other-payer',
        initialProviderBinding: providerBindingMaterialization.engineConfig } : {}),
      ...(engine?.kind === 'engineConfig' ? { initialProviderBinding: engine.engineConfig } : {}),
    });
    clientState.setAccountReadResult({ account: { type: 'chatgpt', planType: 'team' } });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe(event => events.push(event));
    const apply = (profileId: string) => runtime.runtimeAuth.apply({ serviceId: service.localId,
      authGeneration: { credential: buildConnectedCodexCredential(profileId), credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        forcedWorkspaceId: 'acct_target', selection: { kind: 'profile', serviceId: service.localId, profileId } } });
    try {
      expect(await apply('account-a')).toMatchObject({ ok: true });
      const adopted = mode.startsWith('adopted ');
      if (adopted) {
        await startCodexAppServerRuntime(runtime);
        emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'adopted-1' } });
        emitNotification('item/started', { threadId: 'thread-1', turnId: 'adopted-1',
          item: mode === 'adopted review' ? { id: 'review', type: 'enteredReviewMode', review: 'Review changes' }
            : mode === 'adopted standalone compaction' ? { id: 'compact', type: 'contextCompaction' }
              : { id: 'message', type: 'agentMessage', text: '' } });
      } else {
        await runtime.send({ v: 1, text: 'answer cut by a pool switch' }, { turnId: 'host-turn' });
      }
      expect(await apply('account-b')).toMatchObject({ ok: true });
      emitNotification('turn/completed', failedCapacityTurn(adopted ? 'adopted-1' : 'turn-1', 'Fatal error: application network permission was revoked'));
      if (mode === 'adopted review' || mode === 'adopted standalone compaction') {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(clientState.requests.filter(({ method }) => method === 'turn/start')).toEqual([]);
        expect(runtime.isTurnInFlight()).toBe(false);
        return;
      }
      await waitForRequestCount('turn/start', adopted ? 1 : 2);
      if (adopted) {
        expect(clientState.requests.find(({ method }) => method === 'turn/start')).toMatchObject({
          params: { threadId: 'thread-1', input: [] },
        });
        emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        if (mode === 'adopted answer cut twice') {
          expect(await apply('account-c')).toMatchObject({ ok: true });
          emitNotification('turn/completed', failedCapacityTurn('turn-1', 'Fatal error: application network permission was revoked'));
          await waitForRequestCount('turn/start', 2);
          expect(clientState.requests.filter(({ method }) => method === 'turn/start')).toEqual([
            expect.objectContaining({ params: { threadId: 'thread-1', input: [] } }),
            expect.objectContaining({ params: { threadId: 'thread-1', input: [] } }),
          ]);
          emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-2' } });
          emitNotification('turn/completed', completedTurn('turn-2'));
        } else {
          emitNotification('turn/completed', completedTurn('turn-1'));
        }
        return;
      }
      emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-2' } });
      emitNotification('rawResponse/completed', { threadId: 'thread-1', turnId: 'turn-2',
        responseId: 'replacement-response', usage: { totalTokens: 3, inputTokens: 2, outputTokens: 1 } });
      expect(events.find(event => event.kind === 'usage-observed')).toMatchObject({
        turnId: 'host-turn', attribution: { source: mode === 'workspace'
          ? { kind: 'native', accountScope: 'workspace', connectedAccount: { service, accountId: 'account-b' } }
          : { kind: 'native', connectedAccount: null } },
      });
      emitNotification('turn/completed', completedTurn('turn-2'));
    } finally { await runtime.dispose(); await rm(codexHome, { recursive: true, force: true }); }
  });

  it('publishes app-server token usage through the canonical transcript seam', async () => {
    const runtime = createRuntime({ initialModelId: 'gpt-5.4' });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));
    await runtime.send({ v: 1, text: 'usage prompt' }, { turnId: 'codex-turn-1' });

    emitNotification('thread/tokenUsage/updated', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      tokenUsage: {
        total: { totalTokens: 20019, inputTokens: 20001, cachedInputTokens: 4480, outputTokens: 18, reasoningOutputTokens: 10 },
        last: { totalTokens: 319, inputTokens: 301, cachedInputTokens: 80, outputTokens: 18, reasoningOutputTokens: 10 },
        modelContextWindow: 258400,
      },
    });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'transcript-agent-message-committed',
      localId: 'codex:thread-1:turn-1',
      body: expect.objectContaining({
        type: 'token_count',
        id: 'codex:thread-1:turn-1',
        modelId: 'gpt-5.4',
        scope: 'session_cumulative',
        totalTokens: 20019,
        context_used_tokens: 319,
        context_window_tokens: 258400,
      }),
    }));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'usage-observed', turnId: 'codex-turn-1',
    }));
    emitNotification('thread/tokenUsage/updated', {
      threadId: 'another-thread', turnId: 'another-native-turn',
      tokenUsage: { total: { totalTokens: 3, inputTokens: 2, outputTokens: 1 } },
    });

    const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    emitNotification('turn/completed', completedTurn('turn-1'));
    await completion;
    emitNotification('thread/tokenUsage/updated', {
      threadId: 'thread-1', turnId: 'turn-1',
      tokenUsage: {
        total: { totalTokens: 20020, inputTokens: 20001, cachedInputTokens: 4480, outputTokens: 19, reasoningOutputTokens: 10 },
        last: { totalTokens: 320, inputTokens: 301, cachedInputTokens: 80, outputTokens: 19, reasoningOutputTokens: 10 },
        modelContextWindow: 258400,
      },
    });
    const usage = events.filter((event) => event.kind === 'usage-observed');
    expect(usage).toHaveLength(2);
    expect(usage[1]).not.toHaveProperty('turnId');
    await runtime.dispose();
  });

  it('keeps Provider-bound token usage but does not apply native Codex pricing', async () => {
    const runtime = createRuntime({
      initialModelId: 'gpt-5.4',
      initialProviderBinding: providerBindingMaterialization.engineConfig,
    });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));
    await runtime.send({ v: 1, text: 'provider usage prompt' }, { turnId: 'codex-turn-provider' });

    emitNotification('thread/tokenUsage/updated', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      tokenUsage: {
        total: {
          totalTokens: 20_019,
          inputTokens: 20_001,
          cachedInputTokens: 4_480,
          outputTokens: 18,
          reasoningOutputTokens: 10,
        },
        last: {
          totalTokens: 319,
          inputTokens: 301,
          cachedInputTokens: 80,
          outputTokens: 18,
          reasoningOutputTokens: 10,
        },
        modelContextWindow: 258_400,
      },
    });

    const usage = events.find((event) => event.kind === 'usage-observed');
    expect(usage).toMatchObject({
      kind: 'usage-observed',
      observationId: expect.stringMatching(/^codex-usage:[a-f0-9]{64}$/u),
      turnId: 'codex-turn-provider',
      source: 'codex-app-server-token-usage',
      scope: 'session_cumulative',
      modelId: 'gpt-5.4',
      tokens: {
        input: 20_001,
        output: 18,
        reasoning: 10,
        cacheRead: 4_480,
        cacheWrite: null,
        total: 20_019,
      },
      context: expect.objectContaining({
        modelId: 'gpt-5.4',
        usedTokens: 319,
        windowTokens: 258_400,
      }),
    });
    expect(usage).not.toHaveProperty('cost');
  });

  it('publishes a typed failed-turn issue when an accepted provider turn fails before assistant text', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send({ v: 1, text: 'provider failure prompt' }, { turnId: 'codex-turn-1' });
    emitNotification(
      'turn/completed',
      failedCapacityTurn('turn-1', 'Provider rejected the accepted turn before assistant text.'),
    );

    await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime))
      .rejects.toThrow('Codex app-server turn failed.');

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'turn-failed',
      sessionId: 'session-1',
      turnId: 'codex-turn-1',
      agentTurnId: 'turn-1',
      issue: expect.objectContaining({
        code: 'codex_app_server_turn_failed',
        agentId: 'codex',
        agentTurnId: 'turn-1',
        sanitizedPreview: 'Codex app-server turn failed.',
        source: 'agent_session_error',
      }),
    }));
  });

  it.each([
    ['structured context exhaustion', 'context_window_exceeded', 'Input rejected.', 'agent_context_window_exceeded'],
    ['structured usage exhaustion', 'usage_limit_exceeded', 'Provider usage exhausted.', 'usage_limit'],
    ['unclassified context prose', 'other', 'Codex ran out of room in the context window.', 'codex_app_server_turn_failed'],
    ['temporary provider capacity', 'other', 'Selected model is at capacity. Please try a different model.', 'codex_app_server_turn_failed'],
  ])('publishes the native failure fact for %s and admits a distinct next turn in the same session', async (
    _caseName, codexErrorInfo, message, expectedCode,
  ) => {
    const core = createRuntime();
    const runtime = createCodexNativeAppServerSessionRuntime(core, 'session-1');
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));
    try {
      await expect(runtime.send({
        inputIds: ['input-part-original'],
        input: { text: 'original evidence part' },
        delivery: { kind: 'newTurn', turnId: 'host-turn-original' },
      })).resolves.toEqual({ status: 'admitted' });
      emitNotification('turn/completed', {
        threadId: 'thread-1',
        turnId: 'turn-1',
        turn: {
          id: 'turn-1',
          status: 'failed',
          error: { message, codex_error_info: codexErrorInfo },
        },
      });
      await expect(waitForCodexAppServerRuntimeTurnCompletion(core))
        .rejects.toThrow('Codex app-server turn failed.');
      expect(events.filter((event) => event.kind === 'runtime-ended')).toHaveLength(0);
      expect(events.filter((event) => event.kind === 'turn-failed')).toEqual([
        expect.objectContaining({
          turnId: 'host-turn-original',
          agentTurnId: 'turn-1',
          diagnostic: expect.objectContaining({ code: expectedCode,
            ...(expectedCode === 'usage_limit' ? {
              message: 'Codex usage limit reached. Try another connected account or try again after your limit resets.',
            } : {}),
          }),
        }),
      ]);
      expect(clientState.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);

      await expect(runtime.send({
        inputIds: ['input-part-next'],
        input: { text: 'next distinct evidence part' },
        delivery: { kind: 'newTurn', turnId: 'host-turn-next' },
      })).resolves.toEqual({ status: 'admitted' });
      const nextCompletion = waitForCodexAppServerRuntimeTurnCompletion(core);
      emitNotification('turn/completed', completedTurn('turn-2'));
      await nextCompletion;
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'turn-complete',
        turnId: 'host-turn-next',
        agentTurnId: 'turn-2',
      }));
      expect(clientState.requests.filter(({ method }) => method === 'thread/start')).toHaveLength(1);
      expect(clientState.requests.filter(({ method }) => method === 'turn/start')).toEqual([
        expect.objectContaining({ params: expect.objectContaining({
          threadId: 'thread-1', input: [{ type: 'text', text: 'original evidence part' }],
        }) }),
        expect.objectContaining({ params: expect.objectContaining({
          threadId: 'thread-1', input: [{ type: 'text', text: 'next distinct evidence part' }],
        }) }),
      ]);
    } finally {
      await runtime.dispose();
    }
  });

  it('settles a native HTTP 403 as permission denied without publishing the provider response', async () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const runtime = createRuntime({ ctx: { logger } });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe(event => events.push(event));
    try {
      await runtime.send({ v: 1, text: 'prompt' }, { turnId: 'host-turn-http-refusal' });
      emitNotification('error', { threadId: 'thread-1', turnId: 'turn-1', willRetry: true, error: {
        message: 'Forbidden: private deployment restriction in the upstream response', additionalDetails: 'PRIVATE_PROMPT',
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } },
      } });
      expect(logger.debug).toHaveBeenCalledWith(
        'Codex app-server awaiting terminal notification after provider error', expect.objectContaining({
          failureReason: 'permission_denied', providerErrorCode: 'HttpConnectionFailed', httpStatus: 403, willRetry: true,
        }),
      );
      emitNotification('turn/completed', { threadId: 'thread-1', turn: {
        id: 'turn-1', status: 'failed', error: {
          message: 'Forbidden: private deployment restriction in the upstream response', additionalDetails: 'PRIVATE_PROMPT',
          codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } },
        },
      } });
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).rejects.toThrow('Codex app-server turn failed.');
      expect(logger.warn).toHaveBeenCalledWith('Codex app-server turn failed', expect.objectContaining({
        failureReason: 'permission_denied', providerErrorCode: 'HttpConnectionFailed', httpStatus: 403,
      }));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', issue: expect.objectContaining({
        code: 'codex_app_server_turn_failed', source: 'agent_session_error',
        failureCause: { phase: 'turn', failureReason: 'permission_denied',
          providerErrorCode: 'HttpConnectionFailed', httpStatus: 403, retryable: false },
      }) }));
      expect(JSON.stringify({ events, diagnostics: [...logger.debug.mock.calls, ...logger.warn.mock.calls] })).not.toContain('private deployment restriction');
    } finally { await runtime.dispose(); }
  });

  it.each([
    {
      version: '0.162.1',
      error: {
        message: 'unexpected status 404 Not Found: {"error":{"type":"invalid_request_error","code":"model_not_found"}}, url: http://127.0.0.1:42481/PRIVATE_ENDPOINT/responses',
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 404 } },
      },
      status: { httpStatus: 404 },
    },
    {
      version: '0.177.3 ChatGPT model entitlement',
      providerErrorCode: 'model_not_supported',
      providerErrorMessage: 'Model is not supported with this ChatGPT account.',
      error: {
        message: '{"error":{"code":"model_not_supported","message":"Model is not supported with this ChatGPT account."}}',
        codexErrorInfo: 'other', additionalDetails: null, misalignment: null,
      },
      status: {},
    },
    {
      version: '0.174.0 message-free',
      error: { message: 'model_not_found', codexErrorInfo: 'modelNotFound', additionalDetails: null, misalignment: null },
      status: {},
    },
    {
      version: '0.174.0 with provider message',
      error: { message: 'PRIVATE_FIXTURE_BODY', codexErrorInfo: 'modelNotFound', additionalDetails: null, misalignment: null },
      status: {},
    },
  ])('settles the native $version model refusal as Choose model', async ({ error, status, providerErrorCode = 'model_not_found', providerErrorMessage }) => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const runtime = createRuntime({ ctx: { logger } });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe(event => events.push(event));
    try {
      await runtime.send({ v: 1, text: 'prompt' }, { turnId: 'host-turn-model-refusal' });
      emitNotification('error', { threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error });
      emitNotification('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error } });
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).rejects.toThrow();
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', issue: expect.objectContaining({
        code: 'provider_model_not_found',
        failureCause: { code: 'provider_model_not_found', phase: 'turn', failureReason: 'model_selection_required',
          providerErrorCode, ...status, ...(providerErrorMessage ? { providerErrorMessage } : {}), retryable: false },
      }) }));
      expect(logger.warn).toHaveBeenCalledWith('Codex app-server turn failed', expect.objectContaining({
        failureReason: 'model_selection_required', providerErrorCode, ...status,
      }));
      expect(JSON.stringify({ events, diagnostics: [...logger.debug.mock.calls, ...logger.warn.mock.calls] })).not.toContain('PRIVATE_');
    } finally { await runtime.dispose(); }
  });

  it('reports the safe cause of a workspace routing 401 in the issue and daemon log', async () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const runtime = createRuntime({ ctx: { logger } });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));

    await runtime.send({ v: 1, text: 'provider failure prompt' }, { turnId: 'codex-turn-401' });
    const failure = failedCapacityTurn('turn-1', 'workspace routing discovery unauthorized (401)');
    emitNotification('error', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      error: { message: 'workspace routing discovery unauthorized (401)', codex_error_info: 'other' },
      willRetry: false,
    });
    emitNotification('turn/completed', failure);

    await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime))
      .rejects.toThrow('Codex app-server turn failed.');
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'turn-failed',
      issue: expect.objectContaining({
        source: 'auth_error',
        sanitizedPreview: 'Codex authentication failed (HTTP 401).',
      }),
    }));
    expect(logger.debug).toHaveBeenCalledWith(
      'Codex app-server awaiting terminal notification after provider error',
      expect.objectContaining({
        runtimeIssueSource: 'auth_error',
        providerErrorSummary: 'Codex workspace routing unauthorized (HTTP 401)',
      }),
    );
  });

  it('tells when a usage limit resets from the limits Codex reports before the error', async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3_600;
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));

    await runtime.send({ v: 1, text: 'limited prompt' }, { turnId: 'codex-turn-limited' });
    // Codex 0.180.0 (core/src/session/turn.rs): the refusal's limits first, then an error without a time.
    emitNotification('account/rateLimits/updated', { rateLimits: {
      limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
      secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: resetsAt + 86_400 },
    } });
    emitNotification('turn/completed', failedUsageLimitTurn('turn-1', {
      codex_error_info: 'usageLimitExceeded', resets_at: undefined, rate_limits: undefined,
    }));

    await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).rejects.toThrow();
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'turn-failed',
      runtimeAuthClassification: expect.objectContaining({ kind: 'usage_limit', resetsAtMs: resetsAt * 1000 }),
      issue: expect.objectContaining({ usageLimit: expect.objectContaining({ resetAtMs: resetsAt * 1000 }) }),
    }));
  });

  it.each(['single account', 'error reset', 'switched account', 'pool', 'native helper'] as const)(
    'uses only attributable native rate-limit evidence for a connected turn (%s)', async (scenario) => {
      const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-turn-reset-'));
      const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
      const serviceId = 'happier.agent.codex/openai-codex';
      const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
      const selection = scenario === 'pool'
        ? { kind: 'group', serviceId, activeProfileId: 'work', groupId: 'pool', generation: 1 }
        : { kind: 'profile', serviceId, profileId: 'work' };
      const runtime = createRuntime({
        connectedAccountService: service,
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{ ...selection, credentialRevision }]),
        },
      });
      const events: CodexAppServerEvent[] = [];
      runtime.events.subscribe(event => events.push(event));
      try {
        await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
          tokens: { access_token: 'fixture-work-access', account_id: 'acct_work' },
        }));
        clientState.setAccountReadResult({ account: { type: 'chatgpt', planType: 'plus', id: 'acct_work' } });
        await runtime.send({ v: 1, text: 'Finish the limited turn' }, { turnId: 'codex-turn-connected-reset' });
        const resetsAt = Math.floor(Date.now() / 1000) + 3600;
        const expectedReset = scenario === 'single account' || scenario === 'error reset' ? resetsAt * 1000 : null;
        if (scenario === 'native helper') {
          emitNotification('item/started', {
            threadId: 'thread-1', turnId: 'turn-1',
            item: { type: 'subAgentActivity', kind: 'started', agentThreadId: 'helper-thread' },
          });
          await clientState.handlers.get('turn/started')?.({
            threadId: 'helper-thread', turn: { id: 'helper-turn' },
          });
          expect(events).toContainEqual(expect.objectContaining({
            kind: 'tool-call', toolName: 'SubAgent', toolInput: expect.objectContaining({ threadId: 'helper-thread' }),
          }));
        }
        if (scenario !== 'error reset') {
          emitNotification('account/rateLimits/updated', { rateLimits: {
            limitId: 'codex',
            primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
            secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: resetsAt + 86_400 },
          } });
        }
        if (scenario === 'switched account') {
          clientState.setAccountReadResult({ account: { type: 'chatgpt', planType: 'plus', id: 'acct_target' } });
          await expect(runtime.runtimeAuth.apply({
            serviceId: service.localId,
            authGeneration: {
              credential: buildConnectedCodexCredential(), forcedWorkspaceId: 'acct_target', credentialRevision,
              selection: { kind: 'profile', serviceId: service.localId, profileId: 'target' },
            },
          })).resolves.toMatchObject({ ok: true, activeAccountId: 'acct_target' });
        }
        const error = {
          message: "You've hit your usage limit.",
          codexErrorInfo: 'usageLimitExceeded',
          ...(scenario === 'error reset' ? { resetsAtMs: resetsAt * 1000 } : {}),
        };
        if (scenario === 'native helper') {
          await clientState.handlers.get('error')?.({
            threadId: 'helper-thread', turnId: 'helper-turn', willRetry: false, error,
          });
          await clientState.handlers.get('turn/completed')?.({
            threadId: 'helper-thread', turn: { id: 'helper-turn', status: 'failed', error },
          });
        }
        emitNotification('error', { threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error });
        emitNotification('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error } });
        await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).rejects.toThrow('Codex app-server turn failed.');
        const failure = events.find(event => event.kind === 'turn-failed');
        expect(failure).toMatchObject({
          runtimeAuthClassification: {
            kind: 'usage_limit',
            resetsAtMs: expectedReset,
            ...(scenario === 'switched account' ? { profileId: null }
              : { profileId: 'work', sourceProviderAccountId: 'acct_work' }),
          },
          issue: { usageLimit: { resetAtMs: expectedReset } },
        });
        if (scenario === 'switched account') {
          expect(failure?.runtimeAuthClassification).not.toHaveProperty('sourceProviderAccountId');
        }
      } finally {
        await runtime.dispose();
        await rm(codexHome, { recursive: true, force: true });
      }
    },
  );

  it('gives the person the provider reason of a failed turn and keeps it out of the logs', async () => {
    const reason = 'Provider refused the request: echoed user transcript';
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const runtime = createRuntime({ ctx: { logger } });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe(event => events.push(event));
    try {
      await runtime.send({ v: 1, text: 'prompt' }, { turnId: 'host-turn-provider-reason' });
      const error = { message: reason, codexErrorInfo: 'badRequest', additionalDetails: null, misalignment: null };
      emitNotification('error', { threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error });
      emitNotification('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error } });
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).rejects.toThrow();
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', issue: expect.objectContaining({
        failureCause: expect.objectContaining({ providerErrorMessage: reason }),
      }) }));
      expect(logger.warn).toHaveBeenCalledWith('Codex app-server turn failed', expect.objectContaining({ phase: 'turn' }));
      expect(JSON.stringify(Object.values(logger).flatMap(log => log.mock.calls))).not.toContain('echoed user transcript');
    } finally { await runtime.dispose(); }
  });

  it('does not project provider-echoed transcript or startup content into failed-turn diagnostics', async () => {
    const providerMessageSentinel = 'VOICE_PRIVATE_MESSAGE_SENTINEL: user transcript';
    const providerAdditionalDetailsSentinel = 'VOICE_PRIVATE_DETAILS_SENTINEL: startup instructions';
    const hostilePlanTypeSentinel = 'VOICE_PRIVATE_PLAN_TYPE_SENTINEL';
    const hostileRateLimitsSentinel = 'VOICE_PRIVATE_RATE_LIMITS_SENTINEL';
    const safeFailurePreview = 'Codex app-server turn failed.';
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const runtime = createRuntime({ ctx: { logger } });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send({ v: 1, text: 'provider failure prompt' }, { turnId: 'codex-turn-private' });
    emitNotification(
      'turn/completed',
      failedUsageLimitTurn('turn-1', {
        message: `Provider echoed ${providerMessageSentinel}`,
        additional_details: `Provider additional details echoed ${providerAdditionalDetailsSentinel}`,
        retry_after_ms: 1_250,
        plan_type: hostilePlanTypeSentinel,
        rate_limits: {
          primary: {
            used_percent: 100,
            resets_at: 1779019200000,
            provider_note: hostileRateLimitsSentinel,
          },
        },
      }),
    );

    let rejection: unknown;
    try {
      await waitForCodexAppServerRuntimeTurnCompletion(runtime);
    } catch (error) {
      rejection = error;
    }
    await Promise.resolve();

    expect(rejection).toBeInstanceOf(Error);
    const failure = rejection as Error & { runtimeAuthClassification?: unknown };
    expect(failure.name).toBe('CodexAppServerTurnFailure');
    expect(failure.message).toBe(safeFailurePreview);
    expect(logger.warn.mock.calls.filter(([message]) => message === 'Codex app-server turn failed')).toEqual([
      ['Codex app-server turn failed', expect.objectContaining({ failureReason: 'usage_limit', providerStartAcknowledged: true })],
    ]);
    expect(failure.stack ?? '').not.toContain(providerMessageSentinel);
    expect(failure.stack ?? '').not.toContain(providerAdditionalDetailsSentinel);
    expect(failure.stack ?? '').not.toContain(hostilePlanTypeSentinel);
    expect(failure.runtimeAuthClassification).toMatchObject({
      kind: 'usage_limit',
      source: 'structured_provider_error',
      limitCategory: 'usage_limit',
      retryAfterMs: 1_250,
      resetsAtMs: 1779019200000,
    });
    expect(failure.runtimeAuthClassification).not.toHaveProperty('planType');
    expect(failure.runtimeAuthClassification).not.toHaveProperty('rateLimits');
    expect(events).toContainEqual({
      kind: 'turn-failed',
      sessionId: 'session-1',
      turnId: 'codex-turn-private',
      agentTurnId: 'turn-1',
      emittedAtMs: expect.any(Number),
      runtimeAuthClassification: expect.objectContaining({
        kind: 'usage_limit', limitCategory: 'usage_limit', source: 'structured_provider_error',
      }),
      issue: {
        v: 1,
        scope: 'primary_session',
        status: 'failed',
        code: 'usage_limit',
        source: 'usage_limit',
        occurredAt: expect.any(Number),
        agentId: 'codex',
        agentTurnId: 'turn-1',
        sanitizedPreview: 'Codex usage limit reached. Try another connected account or try again after your limit resets.',
        failureCause: { phase: 'turn', failureReason: 'usage_limit', retryable: false },
        // The provider's typed reset travels with the issue so the Session can say when the limit resets.
        usageLimit: { v: 1, resetAtMs: 1779019200000, retryAfterMs: 1_250, quotaScope: 'unknown', recoverability: 'wait',
          limitCategory: 'usage_limit' },
      },
    });
    expect(logger.debug).toHaveBeenCalledWith(
      'Codex app-server background turn completion failed',
      {
        errorName: 'CodexAppServerTurnFailure',
        runtimeIssueSource: 'usage_limit',
        runtimeAuthKind: 'usage_limit',
        runtimeAuthSource: 'structured_provider_error',
        runtimeAuthLimitCategory: 'usage_limit',
        runtimeAuthRetryAfterMs: 1_250,
        runtimeAuthResetsAtMs: 1779019200000,
      },
    );
    expect(JSON.stringify(events)).not.toContain(providerMessageSentinel);
    expect(JSON.stringify(events)).not.toContain(providerAdditionalDetailsSentinel);
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(providerMessageSentinel);
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(providerAdditionalDetailsSentinel);
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(hostilePlanTypeSentinel);
    expect(JSON.stringify(failure.runtimeAuthClassification)).not.toContain(hostileRateLimitsSentinel);
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(hostileRateLimitsSentinel);
  });

  it('publishes group-bound late usage-limit evidence before terminal without a competing recovery report', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-usage-limit-recovery-'));
    const settlementOrder: string[] = [];
    const evidenceRecords: AgentAccountUsageRecordSnapshotInput[] = [];
    const recoveryRequests: unknown[] = [];
    try {
      await mkdir(codexHome, { recursive: true });
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({
          tokens: {
            id_token: buildJwt({ email: 'team@example.test', exp: 4_102_444_800 }),
            access_token: 'team-access-token',
            account_id: 'acct_team',
          },
        }),
        'utf8',
      );
      clientState.setAccountReadResult({
        account: {
          id: 'acct_team',
          email: 'team@example.test',
        },
      });
      const runtime = createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 12,
          }]),
        },
        ctx: {
          auth: {
            services: {
              refreshRuntimeAuth: async (request: unknown) => {
                settlementOrder.push('recovery');
                recoveryRequests.push(request);
                return {
                  status: 'unavailable' as const,
                  reason: 'runtime_auth_selection_unavailable',
                };
              },
            },
          },
        },
        accountUsage: createAccountUsageService({
          resolveSourceContext: async () => ({
            serviceId: 'openai-codex',
            profileId: 'primary',
            bindingKind: 'group_member',
            groupId: 'team',
          }),
          recordSnapshot: async (input) => {
            if (input.policyDisposition === 'evidence_only') {
              settlementOrder.push('evidence');
              evidenceRecords.push(input);
            }
            return { status: 'recorded' };
          },
        }),
      });
      runtime.events.subscribe((event) => {
        if (event.kind === 'turn-failed') settlementOrder.push('terminal');
      });

      await runtime.send({ v: 1, text: 'late usage-limit prompt' }, { turnId: 'host-turn-1' });
      const previousReads = clientState.requests.filter(({ method }) => method === 'account/rateLimits/read').length;
      clientState.deferNextRateLimitsRead();
      emitNotification('turn/completed', failedUsageLimitTurn('turn-1'));
      let settled = false;
      const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime).catch(error => error).then(failure => {
        settled = true;
        return failure;
      });
      await vi.waitFor(() => expect(clientState.requests.filter(({ method }) => method === 'account/rateLimits/read').length)
        .toBeGreaterThan(previousReads));
      expect(settled).toBe(false);
      expect(settlementOrder).toEqual([]);
      clientState.resolveDeferredRateLimitsRead({
        ordinaryUsageAllowed: false,
        rateLimits: { primary: { used_percent: 20 } },
        plan_type: 'pro',
      });
      const failure = await completion;
      expect(failure).toBeInstanceOf(Error);
      await waitForUsageRecordMatching(
        evidenceRecords,
        (record) => (record as { policyDisposition?: unknown }).policyDisposition === 'evidence_only',
      );
      expect(recoveryRequests).toEqual([]);
      expect(settlementOrder).toEqual(['evidence', 'terminal']);
      expect(evidenceRecords[0]?.ordinaryUsageAllowed).toBe(false);
      expect(evidenceRecords[0]?.snapshot.meters.map(({ remainingPct }) => remainingPct)).toContain(80);
      expect(failure).toMatchObject({
        runtimeAuthClassification: expect.objectContaining({
          kind: 'usage_limit',
          limitCategory: 'usage_limit',
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: 'team',
          groupGeneration: 12,
          sourceProviderAccountId: 'acct_team',
          connectedServiceRecovery: 'available',
        }),
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('settles a quota-refused turn after one App Server quota read times out', async () => {
    const runtime = createRuntime();
    try {
      await runtime.send({ v: 1, text: 'usage-limited prompt' }, { turnId: 'host-turn-1' });
      const readCount = clientState.requests.filter(({ method }) => method === 'account/rateLimits/read').length;
      clientState.deferNextRateLimitsRead();
      emitNotification('turn/completed', failedUsageLimitTurn('turn-1'));
      const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
      const failure = expect(completion).rejects.toMatchObject({
        runtimeAuthClassification: expect.objectContaining({ kind: 'usage_limit' }),
      });

      await waitForRequestCount('account/rateLimits/read', readCount + 1);
      clientState.resolveDeferredRateLimitsRead(Promise.reject(new Error('JSON-RPC request timed out')));
      await failure;
      expect(clientState.requests.filter(({ method }) => method === 'account/rateLimits/read').slice(readCount))
        .toEqual([{ method: 'account/rateLimits/read', params: null }]);
    } finally {
      await runtime.dispose();
    }
  });

  it('retires a failed provider turn id so late activity cannot re-adopt it', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));

    await runtime.send({ v: 1, text: 'provider failure prompt' }, { turnId: 'codex-turn-1' });
    emitNotification('turn/completed', {
      threadId: 'thread-1',
      turn: {
        id: 'turn-1',
        status: 'failed',
        error: { message: 'Provider failed this turn.' },
      },
    });
    await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime))
      .rejects.toThrow('Codex app-server turn failed.');

    emitNotification('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: { id: 'late-item', type: 'commandExecution' },
    });

    expect(events.filter((event) => event.kind === 'turn-start')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'turn-failed')).toHaveLength(1);
    expect(runtime.isTurnInFlight()).toBe(false);
  });

  it('ignores official error notifications correlated to another thread or turn', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));

    await runtime.send({ v: 1, text: 'owned turn' }, { turnId: 'codex-turn-1' });
    emitNotification('error', {
      threadId: 'thread-other',
      turnId: 'turn-other',
      willRetry: false,
      error: { message: 'Failure from another turn.' },
    });
    emitNotification('error', {
      willRetry: false,
      error: { message: 'Malformed uncorrelated failure.' },
    });

    expect(runtime.isTurnInFlight()).toBe(true);
    emitNotification('turn/completed', completedTurn('turn-1'));
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);
    expect(events.filter((event) => event.kind === 'turn-failed')).toHaveLength(0);
    expect(events.filter((event) => event.kind === 'turn-complete')).toHaveLength(1);
  });

  it.each([false, true])('keeps the native turn authoritative after a nonterminal error (willRetry=%s)', async (willRetry) => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));

    await runtime.send({ v: 1, text: 'owned turn' }, { turnId: 'codex-turn-1' });
    emitNotification('error', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      willRetry,
      error: {
        message: 'Selected model is at capacity. Please try a different model.',
        codexErrorInfo: 'server_overloaded',
      },
    });
    emitNotification('item/agentMessage/delta', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'continued-after-error',
      delta: 'Continued after capacity warning',
    });

    expect(runtime.isTurnInFlight()).toBe(true);
    expect(runtime.canSteerPrompt()).toBe(true);
    expect(events.filter((event) => event.kind === 'turn-failed')).toHaveLength(0);

    await runtime.send(
      { v: 1, text: 'steer existing turn' },
      { deliverAs: 'steer', turnId: 'codex-turn-1' },
    );
    expect(clientState.requests.filter((request) => request.method === 'turn/start')).toHaveLength(1);
    expect(clientState.requests).toContainEqual({
      method: 'turn/steer',
      params: expect.objectContaining({
        expectedTurnId: 'turn-1',
      }),
    });

    emitNotification('turn/completed', completedTurn('turn-1'));
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);
  });

  it('propagates one sticky unexpected app-server exit and disposal cannot double-terminalize it', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));

    await runtime.send({ v: 1, text: 'exit during turn' }, { turnId: 'codex-turn-exit' });
    clientState.emitExit({
      exitCode: 17,
      signal: null,
      stdout: '',
      stderr: 'app-server crashed',
    });

    expect(runtime.isTurnInFlight()).toBe(false);
    expect(events.filter((event) => event.kind === 'turn-failed')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'session-ended')).toHaveLength(1);

    await runtime.dispose();
    clientState.emitExit({ exitCode: 17, signal: null, stdout: '', stderr: 'late replay' });
    expect(events.filter((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ))).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'session-ended')).toHaveLength(1);
  });

  it.each(['before', 'after'] as const)('reports that Codex ended %s the interrupted send failed, after the unknown input', async (order) => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(), 'session-1');
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    clientState.deferTurnStartForPrompt('exit while sending');
    const sending = runtime.send({ inputIds: ['input-exit'], input: { text: 'exit while sending' },
      delivery: { kind: 'newTurn', turnId: 'host-turn-exit' } });
    await vi.waitFor(() => expect(clientState.requests.some(request => request.method === 'turn/start')).toBe(true));
    const exit = () => clientState.emitExit({ exitCode: 17, signal: null, stdout: '', stderr: '' });
    if (order === 'before') exit();
    clientState.rejectDeferredTurnStart(new Error('Codex app-server connection closed'));
    await expect(sending).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'codex_send_outcome_unknown' } });
    if (order === 'after') exit();
    expect(events.filter(event => event.kind !== 'provider-session-id')).toEqual([
      expect.objectContaining({ kind: 'input-custody-unknown', inputIds: ['input-exit'] }),
      expect.objectContaining({ kind: 'runtime-ended', cause: 'providerEnded', retryable: false,
        diagnostic: expect.objectContaining({ code: 'codex_runtime_ended', message: 'codex_app_server_unexpected_exit' }) }),
    ]);
    await runtime.dispose();
  });

  it('ends unresolved tool rows from the active and previous turns when the app-server exits', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe(event => events.push(event));
    await runtime.send({ text: 'start command' }, { turnId: 'host-turn-1' });
    emitNotification('item/started', { threadId: 'thread-1', turnId: 'turn-1', item: {
      type: 'commandExecution', id: 'command-1', command: 'sleep 10', cwd: '/workspace',
      status: 'inProgress', commandActions: [], processId: null, aggregatedOutput: null,
      exitCode: null, durationMs: null,
    } });
    emitNotification('turn/completed', completedTurn('turn-1'));
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);
    expect(events.filter(event => event.kind === 'tool-result')).toEqual([]);

    await runtime.send({ text: 'start script' }, { turnId: 'host-turn-2' });
    // The recorded 0.162.1 code-mode call arrives before its separate output receipt.
    emitNotification('rawResponseItem/completed', { threadId: 'thread-1', turnId: 'turn-2', item: {
      type: 'custom_tool_call', status: 'completed', call_id: 'script-1', name: 'exec',
      input: 'const r = await tools.exec_command({cmd:"pwd"}); text(JSON.stringify(r));',
    } });
    clientState.emitExit({ exitCode: 17, signal: null, stdout: '', stderr: '' });
    expect(events.filter(event => event.kind === 'tool-result')).toEqual([
      expect.objectContaining({ turnId: 'host-turn-1', toolCallId: 'command-1', isError: true }),
      expect.objectContaining({ turnId: 'host-turn-2', toolCallId: 'script-1', isError: true }),
    ]);
    expect(events.map(event => event.kind).slice(-3)).toEqual(['tool-result', 'turn-failed', 'session-ended']);
    await runtime.dispose();
  });

  it('uses a fresh session turn id for each runtime instance when the host does not provide one', async () => {
    const firstRuntime = createRuntime({ happierSessionId: 'session-1' });
    const firstEvents: CodexAppServerEvent[] = [];
    firstRuntime.events.subscribe((event) => {
      firstEvents.push(event);
    });

    await firstRuntime.send({ v: 1, text: 'first quota failure prompt' });
    emitNotification('turn/completed', failedUsageLimitTurn('turn-1'));
    await expect(waitForCodexAppServerRuntimeTurnCompletion(firstRuntime))
      .rejects.toThrow('Codex app-server turn failed.');

    const secondRuntime = createRuntime({ happierSessionId: 'session-1' });
    const secondEvents: CodexAppServerEvent[] = [];
    secondRuntime.events.subscribe((event) => {
      secondEvents.push(event);
    });

    await secondRuntime.send({ v: 1, text: 'second quota failure prompt' });
    emitNotification('turn/completed', failedUsageLimitTurn('turn-2'));
    await expect(waitForCodexAppServerRuntimeTurnCompletion(secondRuntime))
      .rejects.toThrow('Codex app-server turn failed.');

    const firstFailedTurn = firstEvents.find((event) => event.kind === 'turn-failed');
    const secondFailedTurn = secondEvents.find((event) => event.kind === 'turn-failed');
    expect(firstFailedTurn).toMatchObject({
      kind: 'turn-failed',
      sessionId: 'session-1',
      agentTurnId: 'turn-1',
    });
    expect(secondFailedTurn).toMatchObject({
      kind: 'turn-failed',
      sessionId: 'session-1',
      agentTurnId: 'turn-2',
    });
    expect(firstFailedTurn?.turnId).toMatch(/^codex-turn-/);
    expect(secondFailedTurn?.turnId).toMatch(/^codex-turn-/);
    expect(secondFailedTurn?.turnId).not.toBe(firstFailedTurn?.turnId);
  });

  it('commits the native final assistant item before completing the turn', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send({ v: 1, text: 'late final prompt' });
    const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    emitNotification('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'item-late-final',
        type: 'message',
        role: 'assistant',
        text: 'Late final answer',
      },
    });
    emitNotification('turn/completed', completedTurn('turn-1'));

    await completion;

    const assistantCommitIndex = events.findIndex((event) => (
      event.kind === 'message-delta'
      && typeof event.delta === 'object'
      && event.delta !== null
      && (event.delta as Readonly<{ text?: unknown }>).text === 'Late final answer'
    ));
    const turnCompleteIndex = events.findIndex((event) => event.kind === 'turn-complete');
    expect(assistantCommitIndex).toBeGreaterThanOrEqual(0);
    expect(turnCompleteIndex).toBeGreaterThan(assistantCommitIndex);
  });

  it.each([
    ['turn-started first', false],
    ['assistant stream first', true],
  ])(
    'adopts an immediate provider-started successor after native completion (%s)',
    async (_notificationOrder, streamBeforeTurnStarted) => {
      const runtime = createRuntime();
      const events: CodexAppServerEvent[] = [];
      runtime.events.subscribe((event) => {
        events.push(event);
      });

      await runtime.send(
        { v: 1, text: 'initial goal turn' },
        { turnId: 'session-turn-initial' },
      );
      const initialCompletion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
      emitNotification('turn/completed', completedTurn('turn-1'));

      const emitSuccessorAssistantDelta = () => {
        emitNotification('item/agentMessage/delta', {
          threadId: 'thread-1',
          turnId: 'turn-native-goal-successor',
          itemId: 'item-native-goal-successor',
          delta: 'Native goal continuation',
        });
      };
      if (streamBeforeTurnStarted) emitSuccessorAssistantDelta();
      emitNotification('turn/started', {
        threadId: 'thread-1',
        turnId: 'turn-native-goal-successor',
      });
      if (!streamBeforeTurnStarted) emitSuccessorAssistantDelta();
      emitNotification('turn/completed', completedTurn('turn-native-goal-successor'));

      await initialCompletion;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (events.filter((event) => event.kind === 'turn-complete').length >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      const turnStarts = events.filter((event) => event.kind === 'turn-start');
      const turnCompletions = events.filter((event) => event.kind === 'turn-complete');
      expect(turnStarts).toHaveLength(2);
      expect(turnStarts[0]).toMatchObject({
        kind: 'turn-start',
        turnId: 'session-turn-initial',
        startedBy: 'user',
      });
      expect(turnStarts[1]).toMatchObject({
        kind: 'turn-start',
        agentTurnId: 'turn-native-goal-successor',
        startedBy: 'provider',
      });
      expect(turnCompletions).toHaveLength(2);
      expect(turnCompletions[0]).toMatchObject({
        kind: 'turn-complete',
        turnId: 'session-turn-initial',
        agentTurnId: 'turn-1',
      });
      expect(turnCompletions[1]).toMatchObject({
        kind: 'turn-complete',
        turnId: turnStarts[1]?.turnId,
        agentTurnId: 'turn-native-goal-successor',
      });
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'message-delta',
        delta: { text: 'Native goal continuation', thinking: false },
      }));
      expect(runtime.isTurnInFlight()).toBe(false);
    },
  );

  it('adopts same-thread stream activity when a native turn starts after the predecessor settled', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send(
      { v: 1, text: 'turn before delayed native continuation' },
      { turnId: 'session-turn-initial' },
    );
    const initialCompletion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    emitNotification('turn/completed', completedTurn('turn-1'));
    await initialCompletion;
    expect(runtime.isTurnInFlight()).toBe(false);

    emitNotification('item/agentMessage/delta', {
      threadId: 'thread-1',
      turnId: 'turn-native-stream-first-after-settle',
      itemId: 'item-native-stream-first-after-settle',
      delta: 'Stream arrived before native turn start',
    });
    emitNotification('turn/started', {
      threadId: 'thread-1',
      turnId: 'turn-native-stream-first-after-settle',
    });
    emitNotification('turn/completed', completedTurn('turn-native-stream-first-after-settle'));

    expect(events.filter((event) => event.kind === 'turn-start')).toHaveLength(2);
    expect(events.filter((event) => event.kind === 'turn-start')[1]).toMatchObject({
      kind: 'turn-start',
      agentTurnId: 'turn-native-stream-first-after-settle',
      startedBy: 'provider',
    });
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'message-delta',
      delta: { text: 'Stream arrived before native turn start', thinking: false },
    }));
    expect(events.filter((event) => event.kind === 'turn-complete')).toHaveLength(2);
    expect(runtime.isTurnInFlight()).toBe(false);
  });

  it('keeps raw developer and user input out of the assistant transcript', async () => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(), 'session-1');
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));
    await runtime.send({
      inputIds: ['input-1'],
      input: { text: 'Reply with exactly QA_HOST_R6_OK.' },
      delivery: { kind: 'newTurn', turnId: 'host-turn-1' },
    });

    // Codex 0.161 ResponseItem messages carry their native role; raw events also contain input.
    for (const role of ['system', 'developer', 'user']) {
      emitNotification('rawResponseItem/completed', {
        threadId: 'thread-1', turnId: 'turn-1',
        item: { id: `raw-${role}`, type: 'message', role,
          content: [{ type: 'input_text', text: `${role} input must stay private` }] },
      });
    }
    emitNotification('item/agentMessage/delta', {
      threadId: 'thread-1', turnId: 'turn-1', itemId: 'reply-1', delta: 'QA_HOST_R6_OK',
    });
    emitNotification('item/completed', {
      threadId: 'thread-1', turnId: 'turn-1',
      item: { id: 'reply-1', type: 'agentMessage', text: 'QA_HOST_R6_OK' },
    });
    emitNotification('turn/completed', completedTurn('turn-1'));
    await expect.poll(() => events.some((event) => event.kind === 'turn-complete')).toBe(true);

    expect(events.filter((event) => event.kind === 'message-delta').map((event) => event.text))
      .toEqual(['QA_HOST_R6_OK']);
    expect(events.filter((event) => event.kind === 'transcript-message-committed')).toEqual([]);

    await runtime.send({
      inputIds: ['input-2'], input: { text: 'next prompt' },
      delivery: { kind: 'newTurn', turnId: 'host-turn-2' },
    });
    emitNotification('rawResponseItem/completed', {
      threadId: 'thread-1', turnId: 'turn-2',
      item: { id: 'raw-reply-2', type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: 'A genuine raw assistant reply' }] },
    });
    emitNotification('turn/completed', completedTurn('turn-2'));
    await expect.poll(() => events.filter((event) => event.kind === 'turn-complete').length).toBe(2);
    expect(events.filter((event) => event.kind === 'message-delta').map((event) => event.text))
      .toEqual(['QA_HOST_R6_OK', 'A genuine raw assistant reply']);
    await runtime.dispose();
  });

  it('publishes raw-only native function calls and their results into the tool transcript', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send({ v: 1, text: 'inspect with tools' }, { turnId: 'codex-turn-1' });
    emitNotification('rawResponseItem/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'item-function-call-1',
        type: 'function_call',
        call_id: 'call-1',
        name: 'exec_command',
        arguments: '{"cmd":"pwd"}',
      },
    });
    emitNotification('rawResponseItem/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'item-function-result-1',
        type: 'function_call_output',
        call_id: 'call-1',
        output: '{"stdout":"/workspace\\n","exit_code":0}',
      },
    });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-call',
      turnId: 'codex-turn-1',
      toolCallId: 'call-1',
    }));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-result',
      turnId: 'codex-turn-1',
      toolCallId: 'call-1',
    }));
    emitNotification('item/started', { threadId: 'thread-1', turnId: 'turn-1',
      item: { type: 'commandExecution', id: 'call-1', command: 'pwd' } });
    emitNotification('item/completed', { threadId: 'thread-1', turnId: 'turn-1',
      item: { type: 'commandExecution', id: 'call-1', command: 'pwd', output: '/workspace\n', exitCode: 0 } });
    expect(events.filter((event) => event.kind === 'tool-call')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'tool-result')).toHaveLength(1);
    await runtime.dispose();
  });

  it('settles native completion immediately and retains late tool outcomes across a successor turn', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe(event => events.push(event));
    await runtime.send({ text: 'inspect with a raw native tool' }, { turnId: 'host-turn-1' });
    emitNotification('rawResponseItem/completed', { threadId: 'thread-1', turnId: 'turn-1', item: {
      type: 'function_call', call_id: 'late-raw-call', name: 'exec_command', arguments: '{"cmd":"pwd"}',
    } });
    emitNotification('item/started', { threadId: 'thread-1', turnId: 'turn-1', item: {
      type: 'commandExecution', id: 'late-typed-call', command: 'exit 1',
    } });
    emitNotification('turn/completed', completedTurn('turn-1'));
    expect(events.filter(event => event.kind === 'turn-complete')).toHaveLength(1);
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);
    await runtime.send({ text: 'continue independently' }, { turnId: 'host-turn-2' });
    const late = { threadId: 'thread-1', turnId: 'turn-1', item: {
      type: 'function_call_output', call_id: 'late-raw-call', output: '{"stdout":"/workspace"}',
    } };
    emitNotification('rawResponseItem/completed', { ...late, threadId: 'foreign-thread' });
    emitNotification('rawResponseItem/completed', { ...late, item: { ...late.item, call_id: 'unknown-call' } });
    emitNotification('rawResponseItem/completed', late);
    emitNotification('rawResponseItem/completed', late);
    const lateFailure = { threadId: 'thread-1', turnId: 'turn-1', item: {
      type: 'commandExecution', id: 'late-typed-call', command: 'exit 1',
      status: 'failed', aggregatedOutput: 'command failed', exitCode: 1, durationMs: 120,
    } };
    emitNotification('item/completed', lateFailure);
    emitNotification('item/completed', lateFailure);
    expect(events.filter(event => event.kind === 'tool-result')).toEqual([
      expect.objectContaining({ turnId: 'host-turn-1', toolCallId: 'late-raw-call', output: { stdout: '/workspace' } }),
      expect.objectContaining({ turnId: 'host-turn-1', toolCallId: 'late-typed-call', isError: true,
        output: expect.objectContaining({ stdout: 'command failed', exitCode: 1, durationMs: 120 }) }),
    ]);
    expect(events.filter(event => event.kind === 'turn-start')).toHaveLength(2);
    expect(events.filter(event => event.kind === 'turn-complete')).toHaveLength(1);
    expect(runtime.isTurnInFlight()).toBe(true);
    emitNotification('turn/completed', completedTurn('turn-2'));
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);
    expect(events.filter(event => event.kind === 'turn-complete')).toHaveLength(2);
    expect(runtime.isTurnInFlight()).toBe(false);
    await runtime.dispose();
  });

  it('publishes the captured Codex 0.162.1 code-mode exec call and error result exactly once', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));
    await runtime.send({ v: 1, text: 'execute pwd' }, { turnId: 'codex-turn-1' });
    // nl1 native capture: plain-native-stream.json, thread 01a14c10-f1e9-7610-85e3-7ccb4b15de8a.
    // Correlation ids alone are rebound to this transport fixture's admitted turn.
    const callId = 'call_05549126603d410aa7c87203edded7aa';
    const item = {
      type: 'custom_tool_call', id: 'ctc_0c52db4d85e61039016ad3fc2889ec81918f3a156ec4635a81',
      status: 'completed', call_id: callId, name: 'exec',
      input: 'const r = await tools.exec_command({cmd:"pwd", max_output_tokens:1000});\ntext(JSON.stringify(r));\n',
      internal_chat_message_metadata_passthrough: { turn_id: 'turn-1', create_time: 1792277544.5442138 },
    };
    const output = [
      { type: 'input_text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\n' },
      { type: 'input_text', text: '{"chunk_id":"34b657","wall_time_seconds":0,"exit_code":101,"original_token_count":74,"output":"\\nthread \'main\' (1453173) panicked at linux-sandbox/src/launcher.rs:60:13:\\nbubblewrap is unavailable: no system bwrap was found on PATH and no bundled codex-resources/bwrap binary was found next to the Codex executable\\nnote: run with `RUST_BACKTRACE=1` environment variable to display a backtrace\\n"}' },
    ];
    const result = { type: 'custom_tool_call_output', id: 'ctco_01a14c10-ff7f-78b1-82ba-7f0e8c706b09',
      call_id: callId, output,
      internal_chat_message_metadata_passthrough: { turn_id: 'turn-1', create_time: 1792277544.831558 } };
    for (const value of [item, result, item, result]) emitNotification('rawResponseItem/completed', {
      threadId: 'thread-1', turnId: 'turn-1', item: value,
    });
    emitNotification('turn/completed', completedTurn('turn-1'));
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);
    expect(events.filter((event) => event.kind === 'tool-call')).toEqual([
      expect.objectContaining({ kind: 'tool-call', turnId: 'codex-turn-1', toolCallId: callId, toolName: 'Script',
        toolInput: { code: item.input, language: 'javascript', origin: 'native' } }),
    ]);
    expect(events.filter((event) => event.kind === 'tool-result')).toEqual([
      expect.objectContaining({ kind: 'tool-result', turnId: 'codex-turn-1', toolCallId: callId, output: { output } }),
    ]);
    await runtime.dispose();
  });

  it('does not publish orphan output or output from a hidden raw call', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send({ v: 1, text: 'inspect without leaking internal outputs' }, { turnId: 'codex-turn-1' });
    emitNotification('rawResponseItem/completed', {
      threadId: 'thread-1', turnId: 'turn-1',
      item: { type: 'function_call', call_id: 'hidden-call-1', name: 'update_plan', arguments: '{}' },
    });
    emitNotification('rawResponseItem/completed', {
      threadId: 'thread-1', turnId: 'turn-1',
      item: { type: 'function_call_output', call_id: 'hidden-call-1', output: '{"status":"internal-only"}' },
    });
    emitNotification('rawResponseItem/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'item-orphan-result-1',
        type: 'function_call_output',
        call_id: 'orphan-call-1',
        output: '{"status":"internal-only"}',
      },
    });

    expect(events).not.toContainEqual(expect.objectContaining({
      kind: 'tool-result',
      turnId: 'codex-turn-1',
      toolCallId: 'orphan-call-1',
    }));
    expect(events.filter((event) => event.kind === 'tool-call' || event.kind === 'tool-result')).toEqual([]);
    await runtime.dispose();
  });

  it('publishes raw-only namespaced MCP calls correlated through native metadata', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send({ v: 1, text: 'inspect with rollout-shaped tools' }, { turnId: 'codex-turn-1' });
    emitNotification('rawResponseItem/completed', {
      item: {
        id: 'item-function-call-1',
        type: 'function_call',
        call_id: 'call-1',
        name: 'js',
        namespace: 'mcp__node_repl',
        arguments: '{"code":"nodeRepl.write(1)"}',
        internal_chat_message_metadata_passthrough: {
          turn_id: 'turn-1',
        },
      },
    });
    emitNotification('rawResponseItem/completed', {
      item: {
        type: 'function_call_output',
        call_id: 'call-1',
        output: 'Wall time: 0.0127 seconds\nOutput:\n1',
        internal_chat_message_metadata_passthrough: {
          turn_id: 'turn-1',
        },
      },
    });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-call',
      turnId: 'codex-turn-1',
      toolCallId: 'call-1',
      toolName: 'mcp__node_repl__js',
    }));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-result',
      turnId: 'codex-turn-1',
      toolCallId: 'call-1',
    }));
    await runtime.dispose();
  });

  it('publishes completed app-server function-call items as canonical runtime tool events', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send({ v: 1, text: 'inspect with completed item tools' }, { turnId: 'codex-turn-1' });
    emitNotification('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'item-function-call-1',
        type: 'function_call',
        call_id: 'call-1',
        name: 'exec_command',
        arguments: '{"cmd":"pwd"}',
      },
    });
    emitNotification('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'item-function-result-1',
        type: 'function_call_output',
        call_id: 'call-1',
        output: '{"stdout":"/workspace\\n","exit_code":0}',
      },
    });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-call',
      sessionId: 'session-1',
      turnId: 'codex-turn-1',
      toolCallId: 'call-1',
      toolName: 'Bash',
      toolInput: expect.objectContaining({ cmd: 'pwd' }),
    }));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-result',
      sessionId: 'session-1',
      turnId: 'codex-turn-1',
      toolCallId: 'call-1',
      output: { stdout: '/workspace\n', exit_code: 0 },
    }));
  });

  it('publishes streamed assistant text before app-server tool events without a duplicate committed final', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send({ v: 1, text: 'inspect with narrated tools' }, { turnId: 'codex-turn-1' });
    emitNotification('item/agentMessage/delta', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'assistant-item-1',
        type: 'message',
        role: 'assistant',
      },
      delta: 'I will inspect the repository first.',
    });
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'message-delta',
      turnId: 'codex-turn-1',
      delta: {
        text: 'I will inspect the repository first.',
        thinking: false,
      },
    }));
    emitNotification('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'item-function-call-1',
        type: 'function_call',
        call_id: 'call-1',
        name: 'exec_command',
        arguments: '{"cmd":"pwd"}',
      },
    });

    const assistantCommitIndex = events.findIndex((event) => (
      event.kind === 'message-delta'
      && typeof event.delta === 'object'
      && event.delta !== null
      && (event.delta as Readonly<{ text?: unknown }>).text === 'I will inspect the repository first.'
    ));
    const toolCallIndex = events.findIndex((event) => event.kind === 'tool-call');

    expect(assistantCommitIndex).toBeGreaterThanOrEqual(0);
    expect(toolCallIndex).toBeGreaterThan(assistantCommitIndex);
    expect(events).not.toContainEqual(expect.objectContaining({
      kind: 'transcript-agent-message-committed',
      body: { type: 'message', message: 'I will inspect the repository first.' },
    }));
  });

  it('keeps native attachment bookkeeping out of the display title while accepting real thread names', async () => {
    const fixture = createCodexTestContextFixture({ sessionId: 'session-1' });
    const runtime = createRuntime({
      ctx: { writeStateField: fixture.context.writeStateField },
    });

    await startCodexAppServerRuntime(runtime);
    emitNotification('thread/name/updated', {
      threadId: 'thread-1',
      threadName: 'Happier session session-1',
    });
    expect(fixture.records.sessionStateFieldWrites).toEqual([]);
    emitNotification('thread/name/updated', {
      threadId: 'thread-1',
      threadName: 'Inspect repository',
    });

    expect(fixture.records.sessionStateFieldWrites).toContainEqual({
      fieldId: 'display.title',
      value: 'Inspect repository',
      reason: 'provider_update',
    });
  });

  it('mirrors successful Happier title tool results back to the Codex native thread name', async () => {
    const runtime = createRuntime({ mcpServers: { happier: { command: 'happier-mcp', args: [] } } });

    await runtime.send({ v: 1, text: 'set a title' }, { turnId: 'codex-turn-1' });
    emitNotification('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'title_1',
        type: 'mcpToolCall',
        server: 'happier',
        tool: 'change_title',
        arguments: { title: 'Inspect repository' },
      },
    });
    emitNotification('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'title_1',
        type: 'mcpToolCall',
        result: { Ok: { success: true, title: 'Inspect repository' } },
      },
    });

    expect(clientState.requests).toContainEqual({
      method: 'thread/name/set',
      params: { threadId: 'thread-1', name: 'Inspect repository' },
    });
  });

  it('mirrors a successful raw-only Happier title call through the same native title owner', async () => {
    const runtime = createRuntime();

    await runtime.send({ v: 1, text: 'set a title from raw rollout events' }, { turnId: 'codex-turn-1' });
    emitNotification('rawResponseItem/completed', {
      item: {
        id: 'title_1',
        type: 'function_call',
        call_id: 'call-title-1',
        name: 'change_title',
        namespace: 'mcp__happier',
        arguments: '{"title":"Inspect repository"}',
        internal_chat_message_metadata_passthrough: {
          turn_id: 'turn-1',
        },
      },
    });
    emitNotification('rawResponseItem/completed', {
      item: {
        id: 'title_1_output',
        type: 'function_call_output',
        call_id: 'call-title-1',
        output: 'Wall time: 0.0043 seconds\nOutput:\n[{"type":"text","text":"{\\"success\\":true,\\"title\\":\\"Inspect repository\\"}"}]',
        internal_chat_message_metadata_passthrough: {
          turn_id: 'turn-1',
        },
      },
    });

    expect(clientState.requests).toContainEqual({
      method: 'thread/name/set', params: { threadId: 'thread-1', name: 'Inspect repository' },
    });
    await runtime.dispose();
  });

  it('does not mirror failed Happier title tool results back to the Codex native thread name', async () => {
    const runtime = createRuntime({ mcpServers: { happier: { command: 'happier-mcp', args: [] } } });

    await runtime.send({ v: 1, text: 'try to set a title' }, { turnId: 'codex-turn-1' });
    emitNotification('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'title_1',
        type: 'mcpToolCall',
        server: 'happier',
        tool: 'change_title',
        arguments: { title: 'Rejected title' },
      },
    });
    emitNotification('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'title_1',
        type: 'mcpToolCall',
        result: { Err: 'user rejected MCP tool call' },
      },
    });
    emitNotification('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'title_2',
        type: 'mcpToolCall',
        server: 'happier',
        tool: 'change_title',
        arguments: { title: 'Failed title' },
      },
    });
    emitNotification('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'title_2',
        type: 'mcpToolCall',
        result: { Ok: { success: false, error: 'not updated' } },
      },
    });
    emitNotification('rawResponseItem/completed', {
      item: {
        id: 'title_3',
        type: 'function_call',
        call_id: 'call-title-3',
        name: 'change_title',
        namespace: 'mcp__happier',
        arguments: '{"title":"Raw rejected title"}',
        internal_chat_message_metadata_passthrough: {
          turn_id: 'turn-1',
        },
      },
    });
    emitNotification('rawResponseItem/completed', {
      item: {
        id: 'title_3_output',
        type: 'function_call_output',
        call_id: 'call-title-3',
        output: 'Wall time: 0.0043 seconds\nOutput:\n[{"type":"text","text":"user rejected MCP tool call"}]',
        internal_chat_message_metadata_passthrough: {
          turn_id: 'turn-1',
        },
      },
    });

    expect(clientState.requests.some((request) => request.method === 'thread/name/set')).toBe(false);
  });

  it('ignores completed notifications when no Codex turn is pending', async () => {
    const runtime = createRuntime();

    await runtime.send({ v: 1, text: 'first prompt' });
    const firstCompletion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    emitNotification('turn/completed', completedTurn('turn-1'));
    await firstCompletion;

    emitNotification('turn/completed', completedTurn('stale-turn'));
    await runtime.send({ v: 1, text: 'second prompt' });

    expect(runtime.canSteerPrompt()).toBe(true);

    const secondCompletion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    emitNotification('turn/completed', completedTurn('turn-2'));
    await secondCompletion;
  });

  it('ignores an unknown mismatched terminal id until the owned provider turn completes', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });
    await runtime.send(
      { v: 1, text: 'thread-less drift' },
      { turnId: 'session-turn-owned' },
    );
    const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    emitNotification('turn/completed', {
      turn: { id: 'turn-unknown', status: 'completed' },
      status: 'completed',
    });
    expect(runtime.isTurnInFlight()).toBe(true);
    emitNotification('item/agentMessage/delta', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'item-owned-after-mismatch',
      delta: 'Still owned by the active turn',
    });
    emitNotification('turn/completed', completedTurn('turn-1'));

    await completion;
    expect(events.filter((event) => event.kind === 'turn-start')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'turn-complete')).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'message-delta',
      delta: { text: 'Still owned by the active turn', thinking: false },
    }));
    expect(runtime.isTurnInFlight()).toBe(false);
  });

  it('does not let a terminal id claim a pending turn before turn start is acknowledged', async () => {
    const runtime = createRuntime();
    clientState.deferTurnStartForPrompt('delayed provider turn');

    const send = runtime.send(
      { v: 1, text: 'delayed provider turn' },
      { turnId: 'session-turn-delayed' },
    );
    await waitForRequestCount('turn/start', 1);
    emitNotification('turn/completed', {
      threadId: 'thread-1',
      turnId: 'turn-unknown-before-start-response',
      status: 'completed',
      turn: {
        id: 'turn-unknown-before-start-response',
        status: 'completed',
      },
    });

    expect(runtime.isTurnInFlight()).toBe(true);

    clientState.resolveDeferredTurnStart('turn-delayed-owned');
    await send;
    emitNotification('turn/completed', completedTurn('turn-delayed-owned'));
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);
    expect(runtime.isTurnInFlight()).toBe(false);
  });

  it.each(['completed', 'interrupted'] as const)('publishes the settled %s provider turn checkpoint without requiring a host transcript sequence', async (status) => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => {
      events.push(event);
    });

    await runtime.send(
      { v: 1, text: 'checkpoint this completed turn' },
      { turnId: 'host-turn-checkpoint' },
    );
    const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    emitNotification('turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-1', status },
    });
    await completion;

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'turn-rollback-boundary-observed',
      turnId: 'host-turn-checkpoint',
      agentTurnId: 'turn-1',
      providerCheckpoint: 'turn-1',
    }));
    expect(events).not.toContainEqual(expect.objectContaining({
      kind: 'turn-rollback-boundary-observed',
      startUserMessageSeq: expect.any(Number),
    }));
  });

  it('reconciles native rollback against the live app-server thread rather than local turn state', async () => {
    const runtime = createRuntime();
    await runtime.send({ v: 1, text: 'completed before uncertain rollback' }, {
      turnId: 'host-turn-1',
      userMessageSeq: 7,
    });
    const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    emitNotification('turn/completed', completedTurn('turn-1'));
    await completion;

    const request = {
      operationId: 'rollback-1',
      providerSessionId: 'thread-1',
      target: { kind: 'beforeTurn', turnId: 'host-turn-1' },
      affectedTurns: [{ turnId: 'host-turn-1', providerCheckpoint: 'turn-1' }],
      runtimeIncarnationId: 'runtime-1',
    } satisfies AgentSessionConversationRollbackRequest;

    clientState.setThreadReadResult({ data: [], nextCursor: null });
    await expect(runtime.reconcileNativeConversationRollback(request)).resolves.toEqual({
      status: 'applied',
    });

    clientState.setThreadReadResult({ data: [{ id: 'turn-1', status: 'completed' }], nextCursor: null });
    await expect(runtime.reconcileNativeConversationRollback(request)).resolves.toEqual({
      status: 'notApplied',
    });
    clientState.setThreadTurnsListResults([
      { data: [{ id: 'unrelated-turn', status: 'completed' }], nextCursor: 'page-2' },
      { data: [{ id: 'turn-1', status: 'completed' }], nextCursor: null },
    ]);
    await expect(runtime.reconcileNativeConversationRollback(request)).resolves.toEqual({
      status: 'notApplied',
    });
    expect(clientState.requests.filter(({ method }) => method === 'thread/turns/list')).toEqual([
      { method: 'thread/turns/list', params: { threadId: 'thread-1', limit: 100 } },
      { method: 'thread/turns/list', params: { threadId: 'thread-1', limit: 100 } },
      { method: 'thread/turns/list', params: { threadId: 'thread-1', limit: 100 } },
      { method: 'thread/turns/list', params: { threadId: 'thread-1', limit: 100, cursor: 'page-2' } },
    ]);
  });

  it('reverts before the first affected provider checkpoint and falls back only when the method is absent', async () => {
    const runtime = createRuntime();
    await startCodexAppServerRuntime(runtime);
    const request = {
      operationId: 'rollback-exact',
      providerSessionId: 'thread-1',
      target: { kind: 'beforeTurn', turnId: 'host-turn-1' },
      affectedTurns: [
        { turnId: 'host-turn-1', providerCheckpoint: 'provider-turn-1' },
        { turnId: 'host-turn-2', providerCheckpoint: 'provider-turn-2' },
      ],
      runtimeIncarnationId: 'runtime-1',
    } satisfies AgentSessionConversationRollbackRequest;

    await expect(runtime.rollbackNativeConversation(request)).resolves.toEqual({ status: 'applied' });
    expect(clientState.requests).toContainEqual({
      method: 'thread/revert',
      params: { threadId: 'thread-1', beforeTurnId: 'provider-turn-1' },
    });

    const unavailable = createCodexAppServerRpcError({ method: 'thread/revert', code: -32601 });
    unavailable.name = 'JsonRpcApplicationError';
    clientState.rejectNextThreadRevert(unavailable);
    await expect(runtime.rollbackNativeConversation(request)).resolves.toEqual({ status: 'applied' });
    expect(clientState.requests.at(-1)).toEqual({
      method: 'thread/rollback',
      params: { threadId: 'thread-1', numTurns: 2 },
    });

    const rollbackCallCount = clientState.requests.filter(({ method }) => method === 'thread/rollback').length;
    clientState.rejectNextThreadRevert(new Error('transport timed out'));
    await expect(runtime.rollbackNativeConversation(request)).resolves.toEqual({
      status: 'outcomeUnknown',
      diagnostic: { code: 'codex_rollback_outcome_unknown', severity: 'error' },
    });
    expect(clientState.requests.filter(({ method }) => method === 'thread/rollback')).toHaveLength(rollbackCallCount);
  });

  it('joins assistant phases by item ID and projects each arriving delta once before typed failure', async () => {
    const runtime = createRuntime({ executionRunId: 'run-phases' });
    const native = createCodexNativeAppServerExecutionRunConversationRuntime(runtime, 'run-phases');
    const events: AgentExecutionRunConversationEventV1[] = [];
    native.watch(event => events.push(event));
    const turn = { threadId: 'thread-1', turnId: 'turn-1' };
    const startItem = (id: string, phase: string | null) => emitNotification('item/started', {
      ...turn, item: { type: 'agentMessage', id, text: '', phase },
    });
    const delta = (itemId: string, text: string) => emitNotification('item/agentMessage/delta', { ...turn, itemId, delta: text });
    try {
      await expect(native.send({ inputIds: ['input'], input: { text: 'reply' },
        delivery: { kind: 'newTurn', turnId: 'host-turn' },
      })).resolves.toMatchObject({ status: 'admitted' });
      startItem('progress', 'commentary');
      delta('progress', 'Checking.');
      startItem('partial', 'partial_answer');
      delta('partial', 'Part.');
      startItem('answer', 'final_answer');
      delta('progress', ' Still checking.');
      for (let index = 0; index < 64; index++) {
        const before = events.length;
        delta('answer', String(index));
        expect(events.length - before).toBe(1);
      }
      startItem('legacy', null);
      delta('legacy', 'Unknown phase.');
      emitNotification('turn/completed', failedUsageLimitTurn(turn.turnId));
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).rejects.toBeInstanceOf(Error);
      const output = events.filter(event => event.kind === 'message-delta');
      expect(output).toHaveLength(68);
      expect(output.slice(0, 3)).toEqual([
        expect.objectContaining({ text: 'Checking.', phase: 'commentary' }),
        expect.objectContaining({ text: 'Part.', phase: 'partial_answer' }),
        expect.objectContaining({ text: ' Still checking.', phase: 'commentary' }),
      ]);
      expect(output.slice(3, -1)).toEqual(Array.from({ length: 64 }, (_, index) =>
        expect.objectContaining({ text: String(index), phase: 'final_answer' })));
      expect(output.at(-1)).not.toHaveProperty('phase');
      expect(events.at(-1)).toMatchObject({ kind: 'turn-failed', diagnostic: { code: 'usage_limit' } });
    } finally { await native.dispose(); }
  });

  it('enforces each detached input permission intent at the native turn boundary', async () => {
    const runtime = createRuntime({ executionRunId: 'run-policy' });
    await runtime.updateConfig?.({ permissionMode: 'yolo' });
    const native = createCodexNativeAppServerExecutionRunConversationRuntime(runtime, 'run-policy');
    try {
      for (const [index, intent] of (['plan', 'read-only'] as const).entries()) {
        await expect(native.send({ inputIds: [`policy-input-${index}`], input: { text: 'inspect only' },
          delivery: { kind: 'newTurn', turnId: `policy-turn-${index}` },
        }, { permissionIntent: intent })).resolves.toMatchObject({ status: 'admitted' });
        expect(clientState.requests.filter(request => request.method === 'turn/start').at(-1)).toMatchObject(
          intent === 'read-only' ? { params: { permissions: ':read-only' } }
            : { params: { approvalPolicy: 'untrusted' } },
        );
        emitNotification('turn/completed', completedTurn(`turn-${index + 1}`));
        await waitForCodexAppServerRuntimeTurnCompletion(runtime);
      }
    } finally { await native.dispose(); }
  });

  it.each(['session', 'execution_run'] as const)('publishes canonical $0 capacity evidence without a competing recovery report or prompt replay', async (scope) => {
    const refreshRuntimeAuth = vi.fn(async () => ({
      status: 'unavailable' as const,
      reason: 'runtime_auth_selection_unavailable',
    }));
    const runtime = createRuntime({
      ...(scope === 'execution_run' ? { executionRunId: 'run-1' } : {}),
      ctx: {
        auth: {
          services: {
            refreshRuntimeAuth,
          },
        },
      },
    });
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));
    const native = scope === 'session'
      ? createCodexNativeAppServerSessionRuntime(runtime, 'session-1')
      : createCodexNativeAppServerExecutionRunConversationRuntime(runtime, 'run-1');
    const canonicalEvents: Array<AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1> = [];
    native.watch((event: AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1) => canonicalEvents.push(event));

    await native.send({ inputIds: ['capacity-input'], input: { text: 'original prompt' },
      delivery: { kind: 'newTurn', turnId: 'capacity-turn' } });
    emitNotification(
      'turn/completed',
      failedCapacityTurn('turn-1', 'ORIGINAL_CAPACITY_FAILURE: Selected model is at capacity. Please try a different model.'),
    );

    const waitForCompletion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    expect(clientState.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'turn-failed')).toHaveLength(1);

    let rejection: unknown;
    try {
      await waitForCompletion;
    } catch (error) {
      rejection = error;
    }
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toBe('Codex app-server turn failed.');
    expect((rejection as Error & { runtimeAuthClassification?: unknown }).runtimeAuthClassification)
      .toMatchObject({
        kind: 'capacity',
        limitCategory: 'capacity',
        quotaScope: 'provider',
      });
    expect(refreshRuntimeAuth).not.toHaveBeenCalled();
    expect(canonicalEvents.filter(event => event.kind === 'runtime-ended')).toHaveLength(0);
    expect(canonicalEvents).toContainEqual(expect.objectContaining({
      kind: 'turn-failed', diagnostic: expect.objectContaining({
        details: expect.objectContaining({ runtimeAuthClassification: expect.objectContaining({
          kind: 'capacity', limitCategory: 'capacity', quotaScope: 'provider',
        }) }),
      }),
    }));
    await native.dispose();
  });

  it.each([
    { scope: 'session', method: 'turn/start' },
    { scope: 'execution_run', method: 'turn/start' },
    { scope: 'execution_run', method: 'thread/start' },
  ] as const)('rejects an unaccepted model-entitlement start with exact sanitized member evidence ($scope, $method)', async ({ scope, method }) => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-model-entitlement-'));
    const privateSentinel = 'PRIVATE_PROVIDER_MODEL_ERROR_DETAIL';
    let native: ReturnType<typeof createCodexNativeAppServerSessionRuntime> | ReturnType<typeof createCodexNativeAppServerExecutionRunConversationRuntime> | undefined;
    try {
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
        tokens: {
          id_token: buildJwt({ email: 'member@example.test', exp: 4_102_444_800 }),
          access_token: 'fake-model-entitlement-access-token',
          account_id: 'acct-model-member',
        },
      }));
      const runtime = createRuntime({
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group', serviceId: 'openai-codex', groupId: 'happier',
            activeProfileId: 'ineligible-member', generation: 12,
            credentialRevision: 'csr_0123456789abcdefghijkl',
          }]),
        },
        initialModelId: 'gpt-6.1-sol',
      });
      const rejection = createCodexAppServerRpcError({
        method, code: -32000,
        message: `model 'gpt-6.1-sol' is not enabled in rustponsesapi (Bearer ${privateSentinel})`,
        data: { plan_type: privateSentinel, rate_limits: { provider_note: privateSentinel } },
      });
      if (method === 'thread/start') clientState.rejectNextThreadStart(rejection);
      else clientState.rejectNextTurnStart(rejection);
      native = scope === 'session'
        ? createCodexNativeAppServerSessionRuntime(runtime, 'session-1')
        : createCodexNativeAppServerExecutionRunConversationRuntime(runtime, 'run-1');
      const events: Array<AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1> = [];
      native.watch((event: AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1) => events.push(event));
      const result = await native.send({
        inputIds: ['input-1'], input: { text: 'original input' },
        delivery: { kind: 'newTurn', turnId: 'host-turn-1' },
      });
      const diagnostic = {
        code: 'connected_service_model_start_rejected', severity: 'error',
        message: 'The connected account cannot start the requested model.',
        details: { providerErrorCode: -32000, method, messageClass: 'JsonRpcApplicationError', failureCause: {
          ...(method === 'thread/start' ? { code: 'agent_startup_rpc_rejected' } : {}),
          phase: method === 'thread/start' ? 'thread_open' : 'turn_start', failureReason: 'plan', providerErrorCode: -32000,
          // The vendor's own text may echo the person's input, so only the refused model is named.
          providerErrorMessage: "The connected account cannot use model 'gpt-6.1-sol'.",
          retryable: false,
        }, runtimeAuthClassification: {
          kind: 'plan', limitCategory: 'plan_invalid', serviceId: 'openai-codex',
          profileId: 'ineligible-member', groupId: 'happier',
          groupGeneration: 12, expectedCredentialRevision: 'csr_0123456789abcdefghijkl',
          sourceProviderAccountId: 'acct-model-member', sourceAccountLabel: 'member@example.test',
          failingAccessTokenFingerprint: computeCodexAccessTokenFingerprint('fake-model-entitlement-access-token'),
          quotaScope: 'model', providerLimitId: 'gpt-6.1-sol',
          source: 'structured_provider_error', connectedServiceRecovery: 'available',
          resetsAtMs: null, retryAfterMs: null,
        } },
      };
      expect(result).toEqual({ status: 'rejected', retryable: false, diagnostic });
      expect(events).toEqual([expect.objectContaining({
        kind: 'input-rejected', inputIds: ['input-1'], retryable: false, diagnostic,
      })]);
      expect(JSON.stringify([result, events])).not.toContain(privateSentinel);
      expect(JSON.stringify([result, events])).not.toContain('fake-model-entitlement-access-token');
      expect(clientState.requests.filter(({ method: requestMethod }) => requestMethod === 'turn/start'))
        .toHaveLength(method === 'thread/start' ? 0 : 1);
    } finally {
      await native?.dispose();
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it.each([
    { title: 'unanswered failure', error: new Error("model 'gpt-6.1-sol' is not enabled in rustponsesapi"), status: 'unavailable' },
    { title: 'answered usage-limit refusal', error: createCodexAppServerRpcError({
      method: 'turn/start', code: -32000, message: 'Usage limit exceeded; Bearer usage-limit-secret-fixture',
      data: { codexErrorInfo: 'UsageLimitExceeded' },
    }), status: 'rejected' },
  ] as const)('distinguishes definite refusal from unknown custody for $title', async ({ error, status }) => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const runtime = createRuntime({ ctx: { logger } });
    clientState.rejectNextTurnStart(error);
    const native = createCodexNativeAppServerExecutionRunConversationRuntime(runtime, 'run-1');
    const events: AgentExecutionRunConversationEventV1[] = [];
    native.watch((event) => events.push(event));
    try {
      const result = await native.send({
        inputIds: ['input-1'], input: { text: 'original input' },
        delivery: { kind: 'newTurn', turnId: 'host-turn-1' },
      });
      if (status === 'rejected') {
        expect(result).toMatchObject({ status, retryable: false, diagnostic: {
          code: 'provider_request_rejected',
          details: {
            providerErrorCode: -32000, method: 'turn/start', messageClass: 'JsonRpcApplicationError',
            failureCause: {
              phase: 'turn_start', failureReason: 'usage_limit', providerErrorCode: -32000,
              providerErrorMessage: 'Codex rejected turn/start (JSON-RPC -32000).',
            },
          },
        } });
        expect(events).toEqual([expect.objectContaining({
          kind: 'input-rejected', inputIds: ['input-1'], retryable: false, diagnostic: result.diagnostic,
        })]);
      } else {
        expect(result).toMatchObject({ status, diagnostic: { code: 'codex_send_outcome_unknown' } });
        expect(events.some((event) => event.kind === 'input-custody-unknown')).toBe(true);
        expect(events.some((event) => event.kind === 'input-rejected')).toBe(false);
      }
      expect(logger.warn.mock.calls.filter(([message]) => message === 'Codex app-server turn failed')).toEqual([
        ['Codex app-server turn failed', {
          causeCode: status === 'rejected' ? 'usage_limit' : 'codex_app_server_turn_failed', phase: 'turn_start',
          failureReason: error.name === 'JsonRpcApplicationError' ? 'usage_limit' : 'plan',
          retryable: false,
          ...(error.name === 'JsonRpcApplicationError' ? { providerErrorCode: -32000 } : {}),
          providerStartAcknowledged: false,
        }],
      ]);
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(error.message);
      expect(JSON.stringify([result, events, logger.warn.mock.calls])).not.toContain('usage-limit-secret-fixture');
    } finally { await native.dispose(); }
  });

  it.each(['unidentified_output', 'terminal'] as const)('keeps custody unknown when %s precedes a model-entitlement RPC rejection', async (activity) => {
    clientState.deferTurnStartForPrompt('original input');
    const runtime = createRuntime();
    const native = createCodexNativeAppServerExecutionRunConversationRuntime(runtime, 'run-1');
    const events: AgentExecutionRunConversationEventV1[] = [];
    native.watch((event) => events.push(event));
    try {
      const send = native.send({
        inputIds: ['input-1'], input: { text: 'original input' },
        delivery: { kind: 'newTurn', turnId: 'host-turn-1' },
      });
      await waitForRequestCount('turn/start', 1);
      if (activity === 'terminal') {
        emitNotification('turn/completed', completedTurn('provider-turn-1'));
      } else {
        emitNotification('item/agentMessage/delta', {
          threadId: 'thread-1', itemId: 'item-1', delta: 'Partial output',
        });
      }
      clientState.rejectDeferredTurnStart(createCodexAppServerRpcError({
        method: 'turn/start', code: -32000,
        message: "model 'gpt-6.1-sol' is not enabled in rustponsesapi",
      }));
      await expect(send).resolves.toMatchObject({
        status: 'unavailable', diagnostic: { code: 'codex_send_outcome_unknown' },
      });
      expect(events.filter(event => ['input-accepted', 'message-delta', 'turn-start', 'turn-complete', 'turn-failed'].includes(event.kind)))
        .toEqual([]);
      expect(events.some((event) => event.kind === 'input-rejected')).toBe(false);
    } finally { await native.dispose(); }
  });

  it('surfaces a pre-ack terminal capacity failure without resubmitting the input', async () => {
    clientState.deferTurnStartForPrompt('recoverable before acceptance');
    const runtime = createRuntime();

    const send = runtime.send(
      { v: 1, text: 'recoverable before acceptance' },
      {
        localInputId: ' local-recoverable-before-acceptance ',
        userMessageSeq: 91,
      },
    );
    await waitForRequestCount('turn/start', 1);
    emitNotification(
      'turn/completed',
      failedCapacityTurn('turn-1', 'Selected model is at capacity. Please try a different model.'),
    );
    clientState.resolveDeferredTurnStart('turn-1');
    await send;

    const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
    await expect(completion).rejects.toMatchObject({
      runtimeAuthClassification: expect.objectContaining({ kind: 'capacity' }),
    });

    expect(clientState.requests.filter((request) => request.method === 'turn/start')).toHaveLength(1);
    expect(clientState.requests.filter((request) => request.method === 'turn/start').at(-1)).toMatchObject({
      params: expect.objectContaining({
        input: [{ type: 'text', text: expect.any(String) }],
      }),
    });
  });

  it('routes app-server config options by id instead of treating speed as reasoning effort', async () => {
    const runtime = createRuntime();

    await runtime.updateConfig?.({
      configOption: {
        id: 'service_tier',
        value: 'fast',
      },
    });
    await runtime.send({ v: 1, text: 'fast prompt' });

    const fastTurnStart = clientState.requests.find((request) => request.method === 'turn/start');
    expect(fastTurnStart).toMatchObject({
      method: 'turn/start',
      params: expect.objectContaining({
        serviceTier: 'fast',
      }),
    });
    expect(fastTurnStart?.params).not.toEqual(expect.objectContaining({
      effort: expect.anything(),
    }));

    clientState.reset();
    const legacySpeedRuntime = createRuntime();
    await legacySpeedRuntime.updateConfig?.({
      configOption: {
        id: 'speed',
        value: 'fast',
      },
    });
    await legacySpeedRuntime.send({ v: 1, text: 'legacy fast prompt' });

    const legacySpeedTurnStart = clientState.requests.find((request) => request.method === 'turn/start');
    expect(legacySpeedTurnStart).toMatchObject({
      method: 'turn/start',
      params: expect.objectContaining({
        serviceTier: 'fast',
      }),
    });
    expect(legacySpeedTurnStart?.params).not.toEqual(expect.objectContaining({
      effort: 'fast',
    }));

    clientState.reset();
    const reasoningRuntime = createRuntime();
    await reasoningRuntime.updateConfig?.({
      configOption: {
        id: 'reasoning_effort',
        value: 'high',
      },
    });
    await reasoningRuntime.send({ v: 1, text: 'deep prompt' });

    expect(clientState.requests.find((request) => request.method === 'turn/start')).toMatchObject({
      method: 'turn/start',
      params: expect.objectContaining({
        effort: 'high',
      }),
    });
  });

  it.each([
    ['reply', false, false], ['activity', false, false], ['reply', true, false],
    ['activity', true, false], ['activity', true, true],
  ] as const)('preserves ordinary native start events (%s, default approval %s, early terminal %s)', async (first, approval, earlyTerminal) => {
    const trace: unknown[] = [];
    const runtime = createRuntime({
      initialCollaborationModeId: approval ? 'default' : 'plan', initialPermissionMode: 'default', initialModelId: 'gpt-5.4', defaultApproval: approval,
      catalogHost: {
        models: { bind: source => source.subscribe(snapshot => { trace.push(['model', snapshot.currentModelId]); }) },
        modes: { bind: source => source.subscribe(snapshot => { trace.push(['mode', snapshot.currentModeId]); }) },
      },
    });
    runtime.events.subscribe(event => trace.push(Object.fromEntries(
      Object.entries(event).filter(([key]) => key !== 'emittedAtMs'),
    )));
    if (first === 'activity') clientState.deferTurnStartForPrompt('ordinary start');
    if (approval) clientState.holdPostStartApprovalReset();
    const sent = runtime.send({ v: 1, text: 'ordinary start', structuredInput: {
      v: 1, skillMentions: [{ id: 'review', name: 'review', path: '/skills/review/SKILL.md' }],
    } }, { turnId: 'ordinary-host-turn', followsSessionPolicy: approval });
    try {
      await waitForRequestCount('turn/start', 1);
      const activity = () => emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
      if (first === 'activity') activity();
      if (earlyTerminal) emitNotification('turn/completed', completedTurn('turn-1'));
      if (approval) {
        try {
          await waitForRequestCount('thread/settings/update', 2);
          if (first === 'reply') activity();
          if (!earlyTerminal) emitNotification('turn/completed', completedTurn('turn-1'));
        } finally { clientState.releasePostStartApprovalReset(); }
      }
      await sent;
      if (!approval) emitNotification('turn/completed', completedTurn('turn-1'));
      await waitForCodexAppServerRuntimeTurnCompletion(runtime);
      const sessionId = 'session-1';
      const turnId = 'ordinary-host-turn';
      const agentTurnId = 'turn-1';
      const identity = [
        { kind: 'session-id-publish', publishedSessionId: 'thread-1', source: 'codex-app-server', sessionId },
        { kind: 'turn-agent-id-observed', turnId, agentTurnId, sessionId },
      ];
      const terminal = [
        { kind: 'turn-complete', turnId, agentTurnId, sessionId },
        { kind: 'turn-rollback-boundary-observed', turnId, agentTurnId, providerCheckpoint: 'turn-1', sessionId },
      ];
      const skill = { kind: 'skill-usage', turnId, agentTurnId, sessionId, skills: [{ name: 'review', path: '/skills/review/SKILL.md' }] };
      expect(trace).toEqual([
        ['mode', undefined], ['mode', 'default'], ['model', 'gpt-5.4'],
        { kind: 'turn-start', turnId, startedBy: 'user', sessionId },
        ...(approval
          ? [...identity, ...terminal, ...(first === 'reply' ? [['model', 'gpt-5.5']] : []), skill]
          : first === 'reply'
            ? [['mode', 'plan'], ['model', 'gpt-5.5'], ...identity, skill, ...terminal]
            : [...identity, ['mode', 'plan'], skill, ...terminal]),
      ]);
    } finally { await runtime.dispose(); }
  });

  it('uses the ordinary legacy undo without reading history', async () => {
    const runtime = createRuntime();
    try {
      await runtime.send({ v: 1, text: 'ordinary undo' }, { turnId: 'ordinary-undo' });
      emitNotification('turn/completed', completedTurn('turn-1'));
      await waitForCodexAppServerRuntimeTurnCompletion(runtime);
      const unavailable = createCodexAppServerRpcError({ method: 'thread/revert', code: -32601 });
      unavailable.name = 'JsonRpcApplicationError';
      clientState.rejectNextThreadRevert(unavailable);
      clientState.rejectNextThreadRead(new Error('history unavailable'));
      await expect(runtime.rollbackNativeConversation({
        operationId: 'undo-ordinary', providerSessionId: 'thread-1', runtimeIncarnationId: 'runtime-1',
        target: { kind: 'beforeTurn', turnId: 'ordinary-undo' },
        affectedTurns: [{ turnId: 'ordinary-undo', providerCheckpoint: 'turn-1' }],
      })).resolves.toEqual({ status: 'applied' });
      expect(clientState.requests.at(-1)).toEqual({ method: 'thread/rollback', params: { threadId: 'thread-1', numTurns: 1 } });
    } finally { await runtime.dispose(); }
  });

  it('applies a discovered collaboration mode to the next turn request', async () => {
    const runtime = createRuntime();

    await runtime.updateConfig?.({ collaborationModeId: 'plan' } as never);
    await runtime.updateConfig?.({ collaborationModeId: 'plan' } as never);
    await runtime.send({ v: 1, text: 'plan the work' });

    expect(clientState.requests.filter((request) => request.method === 'collaborationMode/list')).toHaveLength(1);
    expect(clientState.requests.filter((request) => request.method === 'model/list')).toHaveLength(0);
    expect(clientState.requests.find((request) => request.method === 'turn/start')).toMatchObject({
      params: expect.objectContaining({
        collaborationMode: {
          mode: 'plan',
          settings: {
            model: 'gpt-5.4',
            reasoning_effort: 'high',
            developer_instructions: null,
          },
        },
      }),
    });
  });

  it('uses the provider default collaboration mode without probing catalogs on the first turn', async () => {
    const runtime = createRuntime({ initialCollaborationModeId: 'default' });

    await runtime.send({ v: 1, text: 'use the provider default' });

    expect(clientState.requests.filter((request) => request.method === 'collaborationMode/list')).toHaveLength(0);
    expect(clientState.requests.filter((request) => request.method === 'model/list')).toHaveLength(0);
    expect(clientState.requests.find((request) => request.method === 'turn/start')?.params)
      .not.toEqual(expect.objectContaining({ collaborationMode: expect.anything() }));
  });
  it('refuses changing the workspace ceiling while an admitted turn still owns its sandbox', async () => {
    const runtime = createRuntime();
    await runtime.send({ v: 1, text: 'continue working' });
    await expect(runtime.updateConfig?.({ workspaceWrites: 'deny' })).rejects.toMatchObject({ code: 'role_policy_restart_required' });
  });
  it('installs a deny ceiling during an already read-only turn and retains it for later permission intents', async () => {
    const runtime = createRuntime();
    await runtime.updateConfig?.({ permissionMode: 'read-only' });
    await runtime.send({ v: 1, text: 'inspect the workspace' });
    expect(clientState.requests.find(request => request.method === 'turn/start')?.params)
      .toMatchObject({ permissions: ':read-only' });

    await expect(runtime.updateConfig?.({ workspaceWrites: 'deny' })).resolves.toBeUndefined();
    expect(runtime.isTurnInFlight()).toBe(true);
    await runtime.updateConfig?.({ permissionMode: 'yolo' });
    emitNotification('turn/completed', completedTurn('turn-1'));
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);
    await runtime.send({ v: 1, text: 'keep inspecting under the role ceiling' });

    const turnStarts = clientState.requests.filter(request => request.method === 'turn/start');
    expect(turnStarts).toHaveLength(2);
    expect(turnStarts[1]?.params).toMatchObject({ permissions: ':read-only' });
    expect(clientState.requests.some(request => request.method === 'turn/interrupt')).toBe(false);
  });
  it('keeps the admitted writable sandbox authoritative when a read-only intent is queued for the next turn', async () => {
    const runtime = createRuntime();
    await runtime.updateConfig?.({ permissionMode: 'default' });
    await runtime.send({ v: 1, text: 'continue working in the admitted writable sandbox' });
    expect(clientState.requests.find(request => request.method === 'turn/start')?.params)
      .toMatchObject({ approvalPolicy: 'untrusted' });
    await runtime.updateConfig?.({ permissionMode: 'read-only' });

    await expect(runtime.updateConfig?.({ workspaceWrites: 'deny' })).rejects.toMatchObject({ code: 'role_policy_restart_required' });
    expect(runtime.isTurnInFlight()).toBe(true);
  });
  it('emits native automatic context compaction without ending the active turn', async () => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(), 'session-1');
    const observed: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => observed.push(event));
    await runtime.send({ inputIds: ['input-compaction'], input: { text: 'work' }, delivery: { kind: 'newTurn', turnId: 'host-turn-compaction' } });
    emitNotification('item/completed', { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'contextCompaction', id: 'compact-item-1' } });
    expect(observed).toContainEqual(expect.objectContaining({ kind: 'context-compaction', compactionId: 'compact-item-1', phase: 'completed', trigger: 'unknown', turnId: 'host-turn-compaction' }));
    expect(observed.filter((event) => event.kind === 'turn-complete')).toHaveLength(0);
  });

  it('uses a model from the same config update without probing the model catalog', async () => {
    clientState.setCollaborationModesResult({
      data: [{ id: 'plan', name: 'Plan', mode: 'plan', model: null }],
    });
    const runtime = createRuntime();

    await runtime.updateConfig?.({ collaborationModeId: 'plan', modelId: 'gpt-configured' } as never);
    await runtime.send({ v: 1, text: 'plan with the configured model' });

    expect(clientState.requests.filter((request) => request.method === 'collaborationMode/list')).toHaveLength(1);
    expect(clientState.requests.filter((request) => request.method === 'model/list')).toHaveLength(0);
    expect(clientState.requests.find((request) => request.method === 'turn/start')?.params).toEqual(
      expect.objectContaining({
        model: 'gpt-configured',
        collaborationMode: expect.objectContaining({
          settings: expect.objectContaining({ model: 'gpt-configured' }),
        }),
      }),
    );
  });

  it('rejects an unavailable collaboration mode instead of silently applying it', async () => {
    const runtime = createRuntime();

    await expect(runtime.updateConfig?.({ collaborationModeId: 'missing' } as never))
      .rejects.toThrow('Codex collaboration mode is unavailable.');
    expect(clientState.requests.filter((request) => request.method === 'collaborationMode/list')).toHaveLength(1);
    expect(clientState.requests.filter((request) => request.method === 'model/list')).toHaveLength(0);
  });

  it('replaces and clears the plan for the active thread only', async () => {
    const plans: Parameters<WorkStatePublisher['publish']>[0][] = [];
    const observePlan = createSessionTaskSnapshotPublisher({
      async publish(snapshot) {
        plans.push(snapshot);
        return { status: 'applied', sourceSequence: snapshot.sourceSequence, revision: String(snapshot.sourceSequence) };
      },
    }, { kind: 'todo', origin: 'vendor' });
    const runtime = createRuntime({ observePlan });
    await startCodexAppServerRuntime(runtime);
    const plan = [{ step: 'Run checks', status: 'inProgress' }];
    try {
      emitNotification('turn/plan/updated', { threadId: 'thread-other', turnId: 'turn-1', plan });
      emitNotification('turn/plan/updated', { threadId: 'thread-1', turnId: 'turn-1', plan });
      emitNotification('turn/plan/updated', { threadId: 'thread-1', turnId: 'turn-1', plan });
      emitNotification('turn/plan/updated', { threadId: 'thread-1', turnId: 'turn-1', plan: [] });
      expect(plans.map(snapshot => snapshot.items)).toEqual([
        [expect.objectContaining({ kind: 'todo', origin: 'vendor', title: 'Run checks', status: 'active' })],
        [],
      ]);
    } finally {
      await runtime.dispose();
    }
  });

  it('observes goal updates and clears for the active thread only', async () => {
    const observations: unknown[] = [];
    const runtime = createRuntime({
      observeGoal: async (observation: unknown) => { observations.push(observation); },
    });
    await startCodexAppServerRuntime(runtime);

    emitNotification('thread/goal/updated', {
      threadId: 'thread-other',
      goal: { id: 'ignored', objective: 'Wrong thread', status: 'active', updatedAt: 1 },
    });
    emitNotification('thread/goal/updated', {
      threadId: 'thread-1',
      goal: { id: 'goal-1', objective: 'Ship it', status: 'active', updatedAt: 2 },
    });
    emitNotification('thread/goal/cleared', { threadId: 'thread-1' });
    await vi.waitFor(() => expect(observations).toEqual([
      { kind: 'present', goal: { id: 'goal-1', objective: 'Ship it', status: 'active', updatedAt: 2 } },
      { kind: 'absent' },
    ]));
  });

  it.each(['absent', 'malformed', 'unavailable'] as const)(
    'reconciles initial Goal absence with the %s native read and retains later clears', async outcome => {
      const observations: unknown[] = [];
      let firstRead = true;
      clientState.setGoalRead(() => {
        if (firstRead) {
          firstRead = false;
          emitNotification('thread/goal/cleared', { threadId: 'thread-existing' });
        }
        if (outcome === 'unavailable') throw new Error('Native read unavailable');
        return outcome === 'absent' ? { goal: null } : {};
      });
      const runtime = createRuntime({ observeGoal: observation => { observations.push(observation); } });
      try {
        await startCodexAppServerRuntime(runtime, { resumeId: 'thread-existing' });
        expect(observations).toEqual(outcome === 'absent' ? [{ kind: 'absent' }] : []);
        emitNotification('thread/goal/cleared', { threadId: 'thread-existing' });
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(observations).toEqual(outcome === 'absent' ? [{ kind: 'absent' }, { kind: 'absent' }] : []);
        clientState.setGoalRead(() => ({ goal: null }));
        emitNotification('thread/goal/cleared', { threadId: 'thread-existing' });
        await vi.waitFor(() => expect(observations).toHaveLength(outcome === 'absent' ? 3 : 1));
      } finally { await runtime.dispose(); }
    },
  );

  it('accepts a genuine native clear while the initial Goal publication awaits the host', async () => {
    const goal = { threadId: 'thread-existing', objective: 'Retained B', status: 'paused', updatedAt: 2 };
    clientState.setGoalRead(() => ({ goal }));
    const observations: unknown[] = [];
    let release!: () => void;
    let entered!: () => void;
    const pendingPublication = new Promise<void>(resolve => { release = resolve; });
    const publishing = new Promise<void>(resolve => { entered = resolve; });
    const runtime = createRuntime({ observeGoal: async observation => {
      observations.push(observation);
      if (observations.length === 1) { entered(); await pendingPublication; }
    } });
    const starting = startCodexAppServerRuntime(runtime, { resumeId: 'thread-existing' });
    try {
      await publishing;
      clientState.setGoalRead(() => ({ goal: null }));
      emitNotification('thread/goal/cleared', { threadId: 'thread-existing' });
      await vi.waitFor(() => expect(observations).toEqual([{ kind: 'present', goal }, { kind: 'absent' }]));
    } finally { release(); await starting; await runtime.dispose(); }
  });

  it('keeps a provider-bound non-reasoning model authoritative over later reasoning requests', async () => {
    const runtime = createRuntime({
      initialModelId: 'non-reasoning-model',
      initialProviderBinding: providerBindingMaterialization.engineConfig,
    });

    await runtime.updateConfig?.({
      configOption: {
        id: 'reasoning_effort',
        value: 'high',
      },
    });
    await runtime.send({ v: 1, text: 'safe prompt' });

    expect(clientState.requests.find((request) => request.method === 'thread/start')).toMatchObject({
      method: 'thread/start',
      params: expect.objectContaining({
        config: expect.objectContaining({
          model_reasoning_effort: 'none',
        }),
      }),
    });
    expect(clientState.requests.find((request) => request.method === 'turn/start')).toMatchObject({
      method: 'turn/start',
      params: expect.objectContaining({
        effort: 'none',
      }),
    });
  });

  it.each([
    {
      label: 'model',
      initialUpdate: null,
      updateWhileAttached: { modelId: 'gpt-5.4' },
      updateAfterStop: { modelId: 'gpt-5.5' },
    },
    {
      label: 'permission',
      initialUpdate: { permissionMode: 'read-only' },
      updateWhileAttached: { permissionMode: 'safe-yolo' },
      updateAfterStop: { permissionMode: 'yolo' },
    },
  ])('retains the materialized empty thread across $label config changes after realtime stops', async ({
    initialUpdate,
    updateWhileAttached,
    updateAfterStop,
  }) => {
    const runtime = createRuntime();
    if (initialUpdate) await runtime.updateConfig?.(initialUpdate);
    await startCodexAppServerRuntime(runtime);
    await expect(runtime.prepareProviderCliAttach()).resolves.toBe('thread-1');
    const realtimeHandle = await startActiveRealtimeAttachment(runtime);

    await runtime.updateConfig?.(updateWhileAttached);

    expect(runtime.identity.read()).toEqual({ providerSessionId: 'thread-1' });

    await expect(realtimeHandle.stop()).resolves.toEqual({ status: 'stopped' });
    await runtime.updateConfig?.(updateAfterStop);

    expect(runtime.identity.read()).toEqual({ providerSessionId: 'thread-1' });
    await expect(runtime.prepareProviderCliAttach()).resolves.toBe('thread-1');
    expect(clientState.requests.filter((request) => request.method === 'thread/start')).toHaveLength(1);
    await runtime.dispose();
  });

  it.each([
    { label: 'model', initialUpdate: null, update: { modelId: 'gpt-5.4' } },
    { label: 'permission', initialUpdate: { permissionMode: 'read-only' }, update: { permissionMode: 'yolo' } },
  ])('reinitializes an unpublished empty thread for a $label config change', async ({ initialUpdate, update }) => {
    const runtime = createRuntime();
    if (initialUpdate) await runtime.updateConfig?.(initialUpdate);
    await startCodexAppServerRuntime(runtime);
    expect(runtime.identity.read()).toEqual({ providerSessionId: null });

    await runtime.updateConfig?.(update);
    expect(runtime.identity.read()).toEqual({ providerSessionId: null });
    await expect(runtime.prepareProviderCliAttach()).resolves.toBe('thread-1');

    expect(runtime.identity.read()).toEqual({ providerSessionId: 'thread-1' });
    expect(clientState.requests.filter((request) => request.method === 'thread/start')).toHaveLength(2);
    await runtime.dispose();
  });

  it('does not adopt a provisional usage record after a stable-first Codex auth-store read', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-usage-'));
    const records: unknown[] = [];
    const adoptions: unknown[] = [];
    try {
      await mkdir(codexHome, { recursive: true });
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({ tokens: { id_token: { chatgpt_account_id: 'acct_plugin_native' } } }),
      );

      const runtime = createRuntime({
        processEnv: { CODEX_HOME: codexHome },
        accountUsage: createAccountUsageService({
            recordSnapshot: async (input: unknown) => {
              records.push(input);
              return { status: 'recorded' };
            },
            adoptProvisionalRecord: async (input: unknown) => {
              adoptions.push(input);
              return { status: 'adopted' };
            },
          }),
      });

      await startCodexAppServerRuntime(runtime);
      await waitForUsageRecordCount(records, 1);

      expect(records[0]).toMatchObject({
        snapshot: {
          providerId: 'openai-codex',
          accountSubject: {
            kind: 'providerSubject',
            id: 'acct_plugin_native',
          },
          meters: [
            expect.objectContaining({
              utilizationPct: 31,
            }),
          ],
        },
      });
      expect(adoptions).toHaveLength(0);
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('adopts one recorded provisional usage record once a later Codex auth-store read becomes stable', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-usage-adoption-'));
    const records: unknown[] = [];
    const adoptions: unknown[] = [];
    let resolveAdoption!: () => void;
    const adoptionRecorded = new Promise<void>((resolve) => { resolveAdoption = resolve; });
    try {
      const runtime = createRuntime({
        processEnv: { CODEX_HOME: codexHome },
        accountUsage: createAccountUsageService({
          recordSnapshot: async (input: unknown) => {
            records.push(input);
            return { status: 'recorded' };
          },
          adoptProvisionalRecord: async (input: unknown) => {
            adoptions.push(input);
            resolveAdoption();
            return { status: 'adopted' };
          },
        }),
      });

      await startCodexAppServerRuntime(runtime);
      await waitForUsageRecordCount(records, 1);
      expect(records[0]).toMatchObject({
        snapshot: { accountSubject: { kind: 'provisionalLocalSubject' } },
      });

      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({ tokens: { id_token: { chatgpt_account_id: 'acct_adopted' } } }),
      );
      emitNotification('account/rateLimits/updated', {
        rateLimits: { primary: { used_percent: 42, resets_at: 1779019200000 } },
      });
      await adoptionRecorded;

      expect(records.at(-1)).toMatchObject({
        snapshot: { accountSubject: { kind: 'providerSubject', id: 'acct_adopted' } },
      });
      const provisionalSnapshot = (records[0] as Readonly<{
        snapshot: AgentAccountUsageSnapshot;
      }>).snapshot;
      expect(adoptions).toHaveLength(1);
      expect(adoptions[0]).toMatchObject({
        adoption: {
          fromRecordId: buildAgentAccountUsageRecordId(provisionalSnapshot.recordKey),
          proof: { kind: 'id_token_account_id', issuer: 'chatgpt' },
          stableRecordKey: {
            providerId: 'openai-codex',
            accountSubjectId: 'acct_adopted',
            subjectKind: 'account',
            quotaScope: 'account',
          },
        },
      });

      emitNotification('account/rateLimits/updated', {
        rateLimits: { primary: { used_percent: 43, resets_at: 1779019200000 } },
      });
      await waitForUsageRecordCount(records, 3);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(adoptions).toHaveLength(1);
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('does not adopt a provisional usage record that the host did not record', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-usage-unavailable-'));
    const records: unknown[] = [];
    const adoptions: unknown[] = [];
    try {
      const runtime = createRuntime({
        processEnv: { CODEX_HOME: codexHome },
        accountUsage: createAccountUsageService({
          recordSnapshot: async (input: unknown) => {
            records.push(input);
            return records.length === 1
              ? { status: 'unavailable', reason: 'daemon_unavailable' }
              : { status: 'recorded' };
          },
          adoptProvisionalRecord: async (input: unknown) => {
            adoptions.push(input);
            return { status: 'adopted' };
          },
        }),
      });

      await startCodexAppServerRuntime(runtime);
      await waitForUsageRecordCount(records, 1);
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({ tokens: { id_token: { chatgpt_account_id: 'acct_unavailable' } } }),
      );
      emitNotification('account/rateLimits/updated', {
        rateLimits: { primary: { used_percent: 42, resets_at: 1779019200000 } },
      });
      await waitForUsageRecordCount(records, 2);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(adoptions).toHaveLength(0);
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it.each([1, 2])('keeps chat1 free after %i live pool changes and late quota from a native helper', async (changes) => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-pool-quota-'));
    const store = createProviderAccountUsageStore();
    const records: AgentAccountUsageRecordSnapshotInput[] = [];
    const adoptions: Array<{ fromRecordId: string; toRecordId: string }> = [];
    const events: CodexAppServerEvent[] = [];
    const quota = (used: number) => ({
      rateLimits: { primary: { used_percent: used, resets_at: Date.now() + 60_000 } },
    });
    const usage = (profile: string) => store.listSnapshots().find(
      snapshot => snapshot.accountSubject.id === `acct_${profile}`,
    )?.meters[0]?.utilizationPct;
    const runtime = createRuntime({
      processEnv: { CODEX_HOME: codexHome },
      accountUsage: createAccountUsageService({
        async recordSnapshot(input) {
          const snapshot = canonicalizeAgentAccountUsageSnapshot(input.snapshot);
          if (!snapshot) return { status: 'rejected', reason: 'invalid_snapshot' };
          store.recordSnapshot(snapshot, { live: true });
          records.push(input);
          return { status: 'recorded' };
        },
        async adoptProvisionalRecord({ adoption }) {
          const result = store.prepareAdoption(ProviderAccountUsageAdoptionV1Schema.parse({
            providerId: adoption.stableRecordKey.providerId,
            ...adoption,
          })).commit();
          adoptions.push(result);
          return result;
        },
      }),
    });
    runtime.events.subscribe(event => events.push(event));
    const switchTo = async (profileId: string, generation: number, used: number) => {
      const accountId = `acct_${profileId}`;
      clientState.setAccountReadResult({ account: { id: accountId, email: `${profileId}@example.test` } });
      clientState.setRateLimitsSnapshot(quota(used));
      const selection = { kind: 'group', serviceId: 'openai-codex', groupId: 'pool', activeProfileId: profileId, generation };
      await expect(asConnectedServiceAuthRuntime(runtime).runtimeAuth.apply({
        serviceId: 'openai-codex',
        reason: 'manual',
        authGeneration: {
          credential: buildConnectedServiceCredentialRecord({
            now: 1_000, serviceId: 'openai-codex', profileId, kind: 'oauth', expiresAt: 2_000,
            oauth: {
              accessToken: `${profileId}-access`, refreshToken: `${profileId}-refresh`,
              idToken: `${profileId}-id`, scope: null, tokenType: null,
              providerAccountId: accountId, providerEmail: `${profileId}@example.test`,
            },
          }),
          forcedWorkspaceId: accountId,
          selection,
        },
      })).resolves.toMatchObject({ ok: true, activeAccountId: accountId });
      await vi.waitFor(() => expect(usage(profileId)).toBe(used));
    };

    try {
      await startCodexAppServerRuntime(runtime);
      await waitForUsageRecordCount(records, 1);
      expect(records[0]?.snapshot.accountSubject.kind).toBe('provisionalLocalSubject');
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
        tokens: { id_token: { chatgpt_account_id: 'acct_chat1' } },
      }));
      emitNotification('account/rateLimits/updated', quota(5));
      await vi.waitFor(() => expect(adoptions).toHaveLength(1));
      await switchTo('chat1', 1, 5);
      if (changes === 2) {
        await switchTo('chat2', 2, 100);
      } else {
        const first = store.listSnapshots().find(snapshot => snapshot.accountSubject.id === 'acct_chat1')!;
        const recordKey = { ...first.recordKey, accountSubjectId: 'acct_chat2' };
        const exhausted = canonicalizeAgentAccountUsageSnapshot({
          ...first, recordKey, accountSubject: { kind: 'providerSubject', id: 'acct_chat2' },
          meters: first.meters.map(meter => ({ ...meter, utilizationPct: 100 })),
        });
        expect(exhausted).not.toBeNull();
        store.recordSnapshot(exhausted!);
      }

      await runtime.send({ v: 1, text: 'Lead works with a native helper' }, { turnId: 'lead-before-change' });
      emitNotification('item/started', {
        threadId: 'thread-1', turnId: 'turn-1',
        item: { type: 'subAgentActivity', kind: 'started', agentThreadId: 'helper-thread' },
      });
      await clientState.handlers.get('turn/started')?.({
        threadId: 'helper-thread', turn: { id: 'helper-turn' },
      });
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'tool-call', toolName: 'SubAgent', toolInput: expect.objectContaining({ threadId: 'helper-thread' }),
      }));

      await clientState.handlers.get('turn/completed')?.({
        threadId: 'helper-thread', turn: { id: 'helper-turn', status: 'failed', error: { message: 'Usage limit reached' } },
      });
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'tool-result', output: expect.objectContaining({ threadId: 'helper-thread', status: 'failed' }),
      }));

      await switchTo('chat3', changes + 1, 12);
      emitNotification('turn/completed', completedTurn('turn-1'));
      await waitForCodexAppServerRuntimeTurnCompletion(runtime);
      await runtime.send({ v: 1, text: 'Lead now answers with chat3' }, { turnId: 'lead-after-change' });

      emitNotification('account/rateLimits/updated', quota(97)); // Late quota update from the finished helper.
      await waitForUsageRecordMatching(records, record => (
        (record as AgentAccountUsageRecordSnapshotInput).snapshot.meters[0]?.utilizationPct === 97
      ));
      clientState.setRateLimitsSnapshot(quota(100));
      emitNotification('account/rateLimits/updated', quota(100)); // Codex emits this just before chat3's refusal.
      emitNotification('turn/completed', failedUsageLimitTurn('turn-2'));
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).rejects.toMatchObject({
        runtimeAuthClassification: {
          kind: 'usage_limit', profileId: 'chat3', sourceProviderAccountId: 'acct_chat3',
        },
      });
      expect(usage('chat2')).toBe(100);
      expect(usage('chat3')).toBe(100);
      expect(usage('chat1')).toBe(5);
      expect(adoptions).toHaveLength(1);
    } finally {
      await runtime.dispose();
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('does not adopt a provisional usage record after a stable-first applied group read', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-usage-group-'));
    const records: unknown[] = [];
    const adoptions: unknown[] = [];
    try {
      await mkdir(codexHome, { recursive: true });
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({
          tokens: {
            id_token: buildJwt({ email: 'group@example.test', exp: 4_102_444_800 }),
            access_token: 'group-access-token',
            account_id: 'acct_plugin_group',
          },
        }),
      );

      const runtime = createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'primary-group',
            activeProfileId: 'backup',
            generation: 17,
          }]),
        },
        accountUsage: createAccountUsageService({
            resolveSourceContext: async () => ({
              serviceId: 'openai-codex',
              profileId: 'backup',
              bindingKind: 'group_member',
              groupId: 'primary-group',
            }),
            recordSnapshot: async (input: unknown) => {
              records.push(input);
              return { status: 'recorded' };
            },
            adoptProvisionalRecord: async (input: unknown) => {
              adoptions.push(input);
              return { status: 'adopted' };
            },
          }),
      });

      await startCodexAppServerRuntime(runtime);
      await waitForUsageRecordCount(records, 1);

      expect(records[0]).toMatchObject({
        source: {
          serviceId: 'openai-codex',
        },
        snapshot: {
          providerId: 'openai-codex',
          accountSubject: {
            kind: 'providerSubject',
            id: 'acct_plugin_group',
          },
        },
      });
      expect((records[0] as { source?: unknown }).source).toEqual({
        serviceId: 'openai-codex',
        expectedProfileId: 'backup',
      });
      expect(records[0]).not.toHaveProperty('appliedIdentity');
      expect(adoptions).toHaveLength(0);
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('does not attribute delayed quota bytes to a connected-service identity applied after the provider read began', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-quota-epoch-'));
    const records: unknown[] = [];
    try {
      await mkdir(codexHome, { recursive: true });
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({
          tokens: {
            id_token: buildJwt({ email: 'old@example.test', exp: 4_102_444_800 }),
            access_token: 'old-access-token',
            account_id: 'acct_old',
          },
        }),
      );
      clientState.deferNextRateLimitsRead();
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'primary-group',
            activeProfileId: 'old-profile',
            generation: 17,
          }]),
        },
        accountUsage: createAccountUsageService({
          recordSnapshot: async (input: unknown) => {
            records.push(input);
            return { status: 'recorded' };
          },
        }),
      }));

      await startCodexAppServerRuntime(runtime);
      await waitForRequestCount('account/rateLimits/read', 1);
      await expect(runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        reason: 'manual',
        expected: {
          profileId: 'target',
          groupId: 'primary-group',
          generation: 18,
        },
        authGeneration: {
          credential: buildConnectedCodexCredential('target'),
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'primary-group',
            activeProfileId: 'target',
            generation: 18,
          },
        },
      })).resolves.toMatchObject({ ok: true, activeAccountId: 'acct_target' });

      clientState.resolveDeferredRateLimitsRead({
        rateLimits: {
          primary: { used_percent: 73, resets_at: 1779019200000 },
        },
        plan_type: 'pro',
      });
      const delayedRecord = await waitForUsageRecordMatching(records, (record) => (
        (record as { snapshot?: { meters?: Array<{ utilizationPct?: unknown }> } }).snapshot?.meters?.[0]?.utilizationPct === 73
      ));

      expect(delayedRecord).not.toHaveProperty('source');
      expect(delayedRecord).not.toHaveProperty('appliedIdentity');
      expect(delayedRecord).toMatchObject({
        snapshot: {
          accountSubject: { kind: 'provisionalLocalSubject' },
        },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('withdraws credential attribution after an in-turn auth transition without blocking a later prompt', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-turn-credential-epoch-'));
    try {
      await mkdir(codexHome, { recursive: true });
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({
          tokens: {
            id_token: buildJwt({ email: 'same@example.test', exp: 4_102_444_800 }),
            access_token: 'old-access-token',
            account_id: 'acct_same',
          },
        }),
      );
      const runtime = createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'profile',
            serviceId: 'openai-codex',
            profileId: 'same-profile',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          }]),
        },
        ctx: {
          auth: {
            services: {
              refreshRuntimeAuth: async () => ({
                status: 'refreshed',
                result: {
                  accessToken: 'new-access-token',
                  chatgptAccountId: 'acct_same',
                  chatgptPlanType: 'plus',
                  credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
                },
              }),
            },
          },
        },
      });

      await runtime.send({ v: 1, text: 'credential epoch prompt' }, { turnId: 'codex-turn-credential-epoch' });
      await clientState.invokeRequestHandler('account/chatgptAuthTokens/refresh', {
        chatgptPlanType: 'plus',
      });
      emitNotification('turn/completed', failedUsageLimitTurn('turn-1'));

      let failure: unknown;
      try {
        await waitForCodexAppServerRuntimeTurnCompletion(runtime);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      const classification = (failure as Error & { runtimeAuthClassification?: unknown }).runtimeAuthClassification;
      expect(classification).toMatchObject({ kind: 'usage_limit' });
      expect(classification).not.toHaveProperty('sourceProviderAccountId');
      expect(classification).not.toHaveProperty('failingAccessTokenFingerprint');
      await expect(runtime.send({ v: 1, text: 'new explicit prompt' }, { turnId: 'later-turn' }))
        .resolves.toEqual({ status: 'accepted' });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('keeps provider-started turn failure identity provisional when no local request can correlate it', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-provider-started-epoch-'));
    try {
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
        tokens: {
          id_token: buildJwt({ email: 'provider-started@example.test', exp: 4_102_444_800 }),
          access_token: 'provider-started-access',
          account_id: 'acct_provider_started',
        },
      }));
      const runtime = createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'profile',
            serviceId: 'openai-codex',
            profileId: 'provider-started-profile',
          }]),
        },
      });

      await startCodexAppServerRuntime(runtime);
      emitNotification('turn/started', { threadId: 'thread-1', turnId: 'provider-turn-1' });
      emitNotification('turn/completed', failedUsageLimitTurn('provider-turn-1'));

      let failure: unknown;
      try {
        await waitForCodexAppServerRuntimeTurnCompletion(runtime);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      const classification = (failure as Error & { runtimeAuthClassification?: unknown }).runtimeAuthClassification;
      expect(classification).not.toHaveProperty('sourceProviderAccountId');
      expect(classification).not.toHaveProperty('failingAccessTokenFingerprint');
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('keeps usage-limit quota evidence provisional when live account and auth-store identity disagree', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-usage-limit-group-'));
    const records: unknown[] = [];
    try {
      await mkdir(codexHome, { recursive: true });
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({ tokens: { id_token: { chatgpt_account_id: 'acct_stale_auth_store' } } }),
      );
      clientState.setRateLimitsSnapshot({
        rateLimits: {
          primary: { used_percent: 100, resets_at: 1779019200000 },
        },
        plan_type: 'pro',
      });
      clientState.setAccountReadResult({
        account: {
          id: 'acct_live_exhausted',
          email: 'team@example.test',
        },
      });

      const runtime = createRuntime({
        processEnv: { CODEX_HOME: codexHome },
        accountUsage: createAccountUsageService({
          recordSnapshot: async (input: unknown) => {
            records.push(input);
            return { status: 'recorded' };
          },
        }),
      });

      await runtime.send({ v: 1, text: 'use the current account' });
      emitNotification('turn/completed', failedUsageLimitTurn('turn-1'));
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime))
        .rejects.toThrow('Codex app-server turn failed.');
      const liveAccountRecord = await waitForUsageRecordMatching(records, (record) => (
        (record as { snapshot?: { accountSubject?: { kind?: unknown } } }).snapshot?.accountSubject?.kind
          === 'provisionalLocalSubject'
      ));

      expect(clientState.requests.some((request) => request.method === 'account/read')).toBe(true);
      expect(liveAccountRecord).toMatchObject({
        snapshot: {
          providerId: 'openai-codex',
          accountSubject: {
            kind: 'provisionalLocalSubject',
          },
          accountLabel: null,
          meters: [
            expect.objectContaining({
              utilizationPct: 100,
            }),
          ],
        },
      });
      expect(liveAccountRecord).not.toHaveProperty('source');
      expect(liveAccountRecord).not.toHaveProperty('appliedIdentity');
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('records plugin-native app-server rate-limit notifications as isolated provisional subjects when stable identity is missing', async () => {
    const records: unknown[] = [];
    const runtime = createRuntime({
      happierSessionId: 'session-provisional',
      processEnv: { CODEX_HOME: '/missing/codex-home' },
      accountUsage: createAccountUsageService({
          recordSnapshot: async (input: unknown) => {
            records.push(input);
            return { status: 'recorded' };
          },
        }),
    });

    await startCodexAppServerRuntime(runtime);
    emitNotification('account/rateLimits/updated', {
      rateLimits: {
        primary: { used_percent: 64, resets_at: 1779019200000 },
      },
      account: { email: 'label-only@example.test' },
    });
    await waitForUsageRecordCount(records, 2);

    expect(records.at(-1)).toMatchObject({
      snapshot: {
        providerId: 'openai-codex',
        accountSubject: {
          kind: 'provisionalLocalSubject',
        },
        accountLabel: 'label-only@example.test',
        meters: [
          expect.objectContaining({
            utilizationPct: 64,
          }),
        ],
      },
    });
  });

  it('keeps uncorrelated rate-limit notifications provisional for connected-service sessions', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-notification-epoch-'));
    const records: unknown[] = [];
    try {
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
        tokens: {
          id_token: buildJwt({ email: 'notification@example.test', exp: 4_102_444_800 }),
          access_token: 'notification-access',
          account_id: 'acct_notification',
        },
      }));
      const runtime = createRuntime({
        initialModelId: 'gpt-5.4',
        happierSessionId: 'session-connected-notification',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'notification-group',
            activeProfileId: 'notification-profile',
            generation: 9,
          }]),
        },
        accountUsage: createAccountUsageService({
          recordSnapshot: async (input: unknown) => {
            records.push(input);
            return { status: 'recorded' };
          },
        }),
      });

      await startCodexAppServerRuntime(runtime);
      await waitForUsageRecordCount(records, 1);
      emitNotification('account/rateLimits/updated', {
        rateLimits: {
          primary: { used_percent: 64, resets_at: 1779019200000 },
        },
      });
      const notificationRecord = await waitForUsageRecordMatching(records, (record) => (
        (record as { snapshot?: { meters?: Array<{ utilizationPct?: unknown }> } }).snapshot?.meters?.[0]?.utilizationPct === 64
      ));

      expect(notificationRecord).not.toHaveProperty('source');
      expect(notificationRecord).not.toHaveProperty('appliedIdentity');
      expect(notificationRecord).toMatchObject({
        snapshot: { accountSubject: { kind: 'provisionalLocalSubject' } },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('does not join a mismatched live quota account to the frozen applied group identity', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-quota-live-identity-'));
    const records: unknown[] = [];
    try {
      await mkdir(codexHome, { recursive: true });
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({
          tokens: {
            id_token: buildJwt({ email: 'seeded@example.test', exp: 4_102_444_800 }),
            access_token: buildJwt({ exp: 4_102_444_800 }),
            account_id: 'acct_seeded_stale',
          },
        }),
        'utf8',
      );
      clientState.setAccountReadResult({
        account: {
          id: 'acct_live_codex',
          email: 'live@example.test',
        },
      });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'target',
            fallbackProfileId: 'backup',
            generation: 12,
          }]),
        },
        accountUsage: createAccountUsageService({
            recordSnapshot: async (input: unknown) => {
              records.push(input);
              return { status: 'recorded' };
            },
          }),
      }));

      await runtime.send({ v: 1, text: 'quota failure prompt' }, { turnId: 'codex-turn-1' });
      emitNotification('turn/completed', failedUsageLimitTurn('turn-1'));
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime))
        .rejects.toThrow('Codex app-server turn failed.');
      const mismatchRecord = await waitForUsageRecordMatching(records, (record) => (
        Boolean(record)
        && typeof record === 'object'
        && !Array.isArray(record)
        && (record as Readonly<{ snapshot?: { accountSubject?: { kind?: unknown } } }>).snapshot?.accountSubject?.kind
          === 'provisionalLocalSubject'
      ));
      expect(mismatchRecord).not.toHaveProperty('source');
      expect(mismatchRecord).not.toHaveProperty('appliedIdentity');
      expect(mismatchRecord).toHaveProperty('policyDisposition', 'evidence_only');

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
        expected: {
          profileId: 'target',
          groupId: 'team',
          generation: 12,
        },
      })).resolves.toEqual({
        ok: false,
        errorCode: 'runtime_identity_probe_unavailable',
        error: 'runtime_identity_probe_unavailable',
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('records the access material actually injected during native initialization rather than an earlier home read', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-current-startup-'));
    const selection = { kind: 'group', serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'current', generation: 14 };
    const launchAuth = JSON.stringify({ tokens: { access_token: 'launch-access', account_id: 'acct_launch' } });
    try {
      await writeFile(join(codexHome, 'auth.json'), launchAuth);
      vi.mocked(createCodexAppServerClient).mockImplementationOnce(async () => {
        await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ tokens: {
          access_token: 'current-access', account_id: 'acct_current',
        } }));
        const { createCodexNativeEventFixture } = await import('./client.test-support.js');
        const nativeReceipts = createCodexNativeEventFixture();
        return { request: clientState.request, notify: clientState.notify,
          launchFeatures: { realtimeConversationAdvertised: false },
          onNativeEvent: nativeReceipts.onNativeEvent,
          registerRequestHandler: clientState.registerRequestHandler,
          registerNotificationHandler(method, handler) {
            return clientState.registerNotificationHandler(method, (params) => {
              nativeReceipts.publish(method, params);
              return handler(params);
            });
          },
          onExit: clientState.onExit, dispose: async () => undefined };
      });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            ...selection,
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          }]),
        },
      }));
      await startCodexAppServerRuntime(runtime);
      expect(clientState.requests.filter(({ method }) => method === 'account/login/start')).toEqual([{
        method: 'account/login/start', params: {
          type: 'chatgptAuthTokens', accessToken: 'current-access', chatgptAccountId: 'acct_current',
        },
      }]);
      await expect(runtime.runtimeAuth.readIdentity({ serviceId: 'openai-codex' })).resolves.toMatchObject({
        ok: true, identity: { providerAccountId: 'acct_current' },
        runtime: { profileId: 'current', groupId: 'team', generation: 14 },
      });
      expect(JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'))).toMatchObject({ tokens: { account_id: 'acct_current' } });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('reads native reset credits without requesting connected-account refresh', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-native-credits-'));
    const requests: unknown[] = [];
    const refreshRuntimeAuth = vi.fn(async () => {
      throw new Error('runtime_auth_selection_unavailable');
    });
    const runtime = createRuntime({
      processEnv: { CODEX_HOME: codexHome },
      ctx: {
        auth: { services: { refreshRuntimeAuth } },
        runtimeFetch: { request: async (request) => {
          requests.push(request);
          return { status: 200, finalUrl: 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits', headers: {},
            body: new TextEncoder().encode('{}') };
        } },
      },
    });
    try {
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ tokens: {
        access_token: 'native-access', account_id: 'native-account',
      } }));
      await startCodexAppServerRuntime(runtime);
      await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
      expect(requests).toEqual(expect.arrayContaining([expect.objectContaining({ headers: expect.objectContaining({
        Authorization: 'Bearer native-access', 'ChatGPT-Account-Id': 'native-account',
      }) })]));
      expect(refreshRuntimeAuth).not.toHaveBeenCalled();
    } finally {
      await runtime.dispose();
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('uses the applied current account for reset credits without rereading launch auth or refreshing per observation', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-current-credits-'));
    const requests: unknown[] = [];
    const refreshRuntimeAuth = vi.fn(async () => ({ status: 'refreshed', result: {
      accessToken: 'refreshed-target-access', chatgptAccountId: 'acct_target',
      credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
    } }));
    try {
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ tokens: {
        access_token: 'launch-access', account_id: 'acct_launch',
      } }));
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: { CODEX_HOME: codexHome, HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
          kind: 'profile', serviceId: 'openai-codex', profileId: 'launch', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        }]) },
        ctx: {
          auth: { services: { refreshRuntimeAuth } },
          runtimeFetch: { request: async (request) => {
            requests.push(request);
            return { status: 200, finalUrl: 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits', headers: {}, body: new TextEncoder().encode('{}') };
          } },
        },
      }));
      await startCodexAppServerRuntime(runtime);
      await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
      requests.length = 0;
      const refreshCount = refreshRuntimeAuth.mock.calls.length;
      await expect(runtime.runtimeAuth.apply({ serviceId: 'openai-codex', authGeneration: {
        credential: buildConnectedCodexCredential('target'),
        credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
        selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'target' },
      } })).resolves.toMatchObject({ ok: true });
      await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
      expect(requests).toEqual(expect.arrayContaining([expect.objectContaining({ headers: expect.objectContaining({
        Authorization: 'Bearer target-access', 'ChatGPT-Account-Id': 'acct_target',
      }) })]));
      expect(refreshRuntimeAuth.mock.calls.length).toBe(refreshCount);
      await expect(clientState.invokeRequestHandler('account/chatgptAuthTokens/refresh', {})).resolves.toMatchObject({
        accessToken: 'refreshed-target-access', chatgptAccountId: 'acct_target',
      });
      requests.length = 0;
      const settledRefreshCount = refreshRuntimeAuth.mock.calls.length;
      emitNotification('account/rateLimits/updated', { rateLimits: { primary: { used_percent: 42 } } });
      await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
      expect(requests).toEqual(expect.arrayContaining([expect.objectContaining({ headers: expect.objectContaining({
        Authorization: 'Bearer refreshed-target-access', 'ChatGPT-Account-Id': 'acct_target',
      }) })]));
      expect(refreshRuntimeAuth.mock.calls.length).toBe(settledRefreshCount);
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('applies connected-service auth through the running app-server client after an idle usage-limit failure and refreshes the new selection', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-live-auth-'));
    const refreshRequests: unknown[] = [];
    let returnPendingAttemptOnce = true;
    try {
      await mkdir(codexHome, { recursive: true });
      clientState.setAccountReadResult({
        account: {
          id: 'acct_target',
          email: 'target@example.test',
        },
      });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: { CODEX_HOME: codexHome },
        ctx: {
          auth: {
            services: {
              refreshRuntimeAuth: async (request: unknown) => {
                refreshRequests.push(request);
                if (returnPendingAttemptOnce) {
                  returnPendingAttemptOnce = false;
                  return {
                    status: 'pending',
                    refreshAttemptId: (request as { refreshAttemptId: string }).refreshAttemptId,
                  };
                }
                return {
                  status: 'refreshed',
                  result: {
                    accessToken: 'fresh-target-access',
                    chatgptAccountId: 'acct_target',
                    chatgptPlanType: 'plus',
                    credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
                  },
                };
              },
            },
          },
        },
      }));
      const credential = buildConnectedCodexCredential('target');
      await runtime.send({ v: 1, text: 'exhausted account turn' }, { turnId: 'exhausted-turn' });
      emitNotification('turn/completed', failedUsageLimitTurn('turn-1'));
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).rejects.toMatchObject({
        runtimeAuthClassification: { kind: 'usage_limit' },
      });
      const selection = {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'team',
        activeProfileId: 'target',
        fallbackProfileId: 'backup',
        generation: 12,
      };

      const appliedAuth = await runtime.runtimeAuth.apply({
        serviceId: 'happier.agent.codex/openai-codex',
        reason: 'usage_limit',
        expected: {
          profileId: 'target',
          groupId: 'team',
          generation: 12,
        },
        authGeneration: {
          credential,
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          forcedWorkspaceId: 'acct_target',
          selection,
        },
      });
      expect(appliedAuth).toEqual({
        ok: true,
        appliedVia: 'direct_live_hot_auth',
        activeAccountId: 'acct_target',
        verification: {
          activeAccountId: 'acct_target',
          providerAccountId: 'acct_target',
          proofStrength: 'exact',
          source: 'applied_credential',
          generationApplication: {
            serviceId: CODEX_OPENAI_CONNECTED_ACCOUNT_SERVICE_KEY,
            groupId: 'team',
            profileId: 'target',
            generation: 12,
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
            credentialFingerprint: expect.stringMatching(/^sha256:[a-f0-9]{8}$/u),
          },
        },
      });

      expect(clientState.requests).toContainEqual({
        method: 'account/login/start',
        params: {
          type: 'chatgptAuthTokens',
          accessToken: 'target-access',
          chatgptAccountId: 'acct_target',
        },
      });
      await runtime.send({ v: 1, text: 'healthy account turn' }, { turnId: 'healthy-turn' });
      emitNotification('turn/completed', completedTurn('turn-2'));
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).resolves.toBeUndefined();
      await expect(runtime.runtimeAuth.readIdentity({ serviceId: 'happier.agent.codex/openai-codex' }))
        .resolves.toMatchObject({ ok: true, identity: { providerAccountId: 'acct_target' }, runtime: { inProviderTurn: false } });
      await expect(readFile(join(codexHome, 'auth.json'), 'utf8'))
        .rejects.toMatchObject({ code: 'ENOENT' });

      await expect(clientState.invokeRequestHandler('account/chatgptAuthTokens/refresh', {
        chatgptPlanType: 'plus',
      })).resolves.toEqual({
        accessToken: 'fresh-target-access',
        chatgptAccountId: 'acct_target',
        chatgptPlanType: 'plus',
      });
      expect(refreshRequests).toEqual([
        expect.objectContaining({
          serviceId: 'openai-codex',
          refreshAttemptId: expect.any(String),
          expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        }),
        expect.objectContaining({
          serviceId: 'openai-codex',
          refreshAttemptId: expect.any(String),
          selection,
          planType: 'plus',
          failingAccessTokenFingerprint: 'sha256:203e5112',
          expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          reason: 'chatgpt_auth_tokens_refresh',
        }),
      ]);
      expect(refreshRequests.every((request) => !Object.prototype.hasOwnProperty.call(request, 'agentId')))
        .toBe(true);
      expect((refreshRequests[1] as { refreshAttemptId: string }).refreshAttemptId)
        .toBe((refreshRequests[0] as { refreshAttemptId: string }).refreshAttemptId);

      await expect(clientState.invokeRequestHandler('account/chatgptAuthTokens/refresh', {
        chatgptPlanType: 'plus',
      })).resolves.toEqual({
        accessToken: 'fresh-target-access',
        chatgptAccountId: 'acct_target',
        chatgptPlanType: 'plus',
      });
      expect(refreshRequests[2]).toEqual(expect.objectContaining({
        expectedCredentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
      }));
      expect((refreshRequests[2] as { refreshAttemptId: string }).refreshAttemptId)
        .not.toBe((refreshRequests[0] as { refreshAttemptId: string }).refreshAttemptId);
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it.each([
    { exp: 4_102_444_800, resumeId: undefined },
    { exp: 1, resumeId: 'thread-resumed' },
  ])('refreshes ChatGPT auth tokens with the spawn-time connected-service selection before live apply ($resumeId)', async ({ exp, resumeId }) => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-spawn-refresh-'));
    const refreshRequests: unknown[] = [];
    try {
      await mkdir(codexHome, { recursive: true });
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({
          auth_mode: 'chatgptAuthTokens',
          tokens: {
            id_token: buildJwt({ email: 'target@example.test', exp }),
            access_token: buildJwt({ exp }),
            account_id: 'acct_target',
          },
        }),
        'utf8',
      );
      const runtime = createRuntime({
        ...(resumeId ? {} : { initialModelId: 'gpt-5.4' }),
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group',
            serviceId: 'happier.agent.codex/openai-codex',
            groupId: 'team',
            activeProfileId: 'target',
            fallbackProfileId: 'backup',
            generation: 12,
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          }]),
        },
        ctx: {
          auth: {
            services: {
              refreshRuntimeAuth: async (request: unknown) => {
                refreshRequests.push(request);
                return {
                  result: {
                    accessToken: 'fresh-target-access',
                    chatgptAccountId: 'acct_target',
                    chatgptPlanType: 'plus',
                    credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
                  },
                };
              },
            },
          },
        },
      });

      await startCodexAppServerRuntime(runtime, { resumeId });
      if (resumeId) {
        const resume = clientState.requests.find(({ method }) => method === 'thread/resume');
        expect(resume?.params).toMatchObject({ threadId: resumeId });
        expect(resume?.params).not.toHaveProperty('model');
      }

      expect(clientState.requests).toContainEqual({
        method: 'account/login/start',
        params: {
          type: 'chatgptAuthTokens',
          accessToken: buildJwt({ exp }),
          chatgptAccountId: 'acct_target',
        },
      });
      expect(clientState.requests.findIndex(({ method }) => method === 'account/login/start'))
        .toBeLessThan(clientState.requests.findIndex(({ method }) => method === (resumeId ? 'thread/resume' : 'thread/start')));
      expect(refreshRequests).toEqual([]);

      await expect(clientState.invokeRequestHandler('account/chatgptAuthTokens/refresh', {
        chatgptPlanType: 'plus',
      })).resolves.toEqual({
        accessToken: 'fresh-target-access',
        chatgptAccountId: 'acct_target',
        chatgptPlanType: 'plus',
      });
      expect(refreshRequests).toEqual([expect.objectContaining({
        serviceId: 'openai-codex',
        selection: {
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'target',
          fallbackProfileId: 'backup',
          generation: 12,
        },
        planType: 'plus',
      })]);
      expect(refreshRequests[0]).not.toHaveProperty('agentId');
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it.each([
    { what: 'ended', reason: 'connected_service_credential_reconnect_required', classification: {
      kind: 'refresh_failed', profileId: 'target', groupId: 'team', groupGeneration: 12,
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    } },
    { what: 'could not be renewed for now', reason: 'connected_service_credential_refresh_unavailable', classification: null },
    { what: 'could not reach the renewal service', reason: 'connected_service_daemon_auth_bridge_unavailable', classification: null },
    { what: 'was refused by the provider', reason: 'connected_service_session_refresh_forbidden', classification: {
      kind: 'auth_expired', profileId: 'target', groupId: null, providerAccessWithdrawn: true,
      connectedServiceRecovery: 'unavailable', expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    } },
    { what: 'cannot be refreshed for an unknown reason', reason: 'connected_service_session_refresh_forbidden', classification: null },
  ])('retains the renewal reason when sign-in $what and Codex ends with HTTP 403', async ({ what, reason, classification }) => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-refused-renewal-'));
    try {
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
        auth_mode: 'chatgptAuthTokens', tokens: { access_token: buildJwt({ exp: 4_102_444_800 }), account_id: 'acct_target' },
      }), 'utf8');
      const forbidden = reason === 'connected_service_session_refresh_forbidden';
      const unavailable = forbidden || reason === 'connected_service_daemon_auth_bridge_unavailable';
      let replyReason: string = reason;
      const runtime = createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: { CODEX_HOME: codexHome, HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
          serviceId: 'happier.agent.codex/openai-codex', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          ...(forbidden ? { kind: 'profile', profileId: 'target' }
            : { kind: 'group', groupId: 'team', activeProfileId: 'target', fallbackProfileId: 'backup', generation: 12 }),
        }]) },
        ctx: { auth: { services: { refreshRuntimeAuth: async () => ({
          status: unavailable ? 'unavailable' : 'failed', reason: replyReason,
        }) } } },
      });
      await runtime.send({ v: 1, text: 'refused turn' }, { turnId: 'refused-turn' });
      const askForRenewal = () => clientState.invokeRequestHandler('account/chatgptAuthTokens/refresh',
        forbidden && classification === null ? {} : { reason: 'unauthorized' });
      await expect(askForRenewal()).rejects.toThrow();
      const error = {
        message: 'auth refresh request failed: code=-32000',
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } },
      };
      emitNotification('error', { threadId: 'thread-1', turnId: 'turn-1', willRetry: true, error });
      if (reason === 'connected_service_credential_reconnect_required') {
        replyReason = 'connected_service_credential_refresh_unavailable';
      }
      await expect(askForRenewal()).rejects.toThrow();
      emitNotification('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error } });
      const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
      await expect(completion).rejects.toHaveProperty(
        'runtimeAuthClassification', classification === null ? null : expect.objectContaining(classification),
      );
      await expect(completion).rejects.toHaveProperty('runtimeIssueV1.failureCause.code', reason);
      if (classification === null) {
        await expect(completion).rejects.toHaveProperty('runtimeIssueV1.source', 'agent_session_error');
      }
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('keeps the refused pool member when native Codex ends on workspace routing', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-routing-refusal-'));
    const expectedCredentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const classification = {
      kind: 'refresh_failed', limitCategory: 'auth_invalid', source: 'structured_provider_error',
      serviceId: 'openai-codex', profileId: 'target', groupId: 'team', groupGeneration: 12, expectedCredentialRevision,
    };
    try {
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
        auth_mode: 'chatgptAuthTokens', tokens: { access_token: buildJwt({ exp: 4_102_444_800 }), account_id: 'acct_target' },
      }), 'utf8');
      const runtime = createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: { CODEX_HOME: codexHome, HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
          kind: 'group', serviceId: 'happier.agent.codex/openai-codex', groupId: 'team',
          activeProfileId: 'target', fallbackProfileId: 'backup', generation: 12, credentialRevision: expectedCredentialRevision,
        }]) },
        ctx: { auth: { services: { refreshRuntimeAuth: async () => ({
          status: 'failed', reason: 'connected_service_credential_reconnect_required',
        }) } } },
      });
      await runtime.send({ text: 'refused turn' }, { turnId: 'refused-turn' });
      await expect(clientState.invokeRequestHandler('account/chatgptAuthTokens/refresh', { reason: 'unauthorized' })).rejects.toThrow();
      const error = { message: 'workspace routing discovery unauthorized (401)', codexErrorInfo: 'other' };
      emitNotification('error', { threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error });
      emitNotification('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error } });
      await expect(waitForCodexAppServerRuntimeTurnCompletion(runtime)).rejects.toMatchObject({
        runtimeAuthClassification: classification,
        details: { failureCause: { code: 'connected_service_credential_reconnect_required', failureReason: 'refresh_failed' } },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('returns typed unsupported without opening a thread when Codex rejects external authentication', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-external-auth-unsupported-'));
    try {
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
        auth_mode: 'chatgptAuthTokens',
        tokens: { access_token: buildJwt({ exp: 1 }), account_id: 'acct_target' },
      }), 'utf8');
      const runtime = createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'profile', serviceId: 'happier.agent.codex/openai-codex', profileId: 'target',
          }]),
        },
      });
      clientState.rejectNextLoginStart(Object.assign(new Error('Method not found'), { code: -32601 }));
      await expect(startCodexAppServerRuntime(runtime)).rejects.toMatchObject({
        code: 'codex_refresh_free_auth_unsupported', reason: 'experimental_api_unavailable',
      });
      expect(clientState.requests.some(({ method }) => method === 'thread/start')).toBe(false);
      // A rejected initialization must not leave a usable half-authenticated client.
      await expect(startCodexAppServerRuntime(runtime)).resolves.toBe('thread-1');
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('opens and refreshes a connected detached Run through its native host without a Session handle', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-detached-auth-'));
    const controller = new AbortController();
    const refreshRequests: unknown[] = [];
    let runtime: ReturnType<typeof createRuntime> | undefined;
    try {
      await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
        auth_mode: 'chatgptAuthTokens',
        tokens: { access_token: buildJwt({ exp: 4_102_444_800 }), account_id: 'acct_target' },
      }));
      const processEnv = {
        CODEX_HOME: codexHome,
        HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
          kind: 'profile', serviceId: 'happier.agent.codex/openai-codex', profileId: 'target',
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        }]),
      };
      // Supplies only the native host's consumed services. The actual runtime and auth codec
      // run below; the existing app-server client fixture represents the process/RPC boundary.
      const context = {
        signal: controller.signal,
        services: { logger: { debug: vi.fn(), warn: vi.fn() }, interactions: {} },
        executionRun: { id: 'detached-run', services: {
          nativeHome: { root: codexHome, readFiles: async () => ({ 'auth.json': new Uint8Array(await readFile(join(codexHome, 'auth.json'))) }) },
          auth: { services: { refreshRuntimeAuth: async (request: unknown) => {
            refreshRequests.push(request);
            // The daemon's settled credential is authoritative; the launch file stays unchanged.
            return { status: 'refreshed', result: {
              credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
              accessToken: 'synthetic-refreshed', providerAccountId: 'acct_target',
            } };
          } } },
        } },
      } as unknown as AgentExecutionRunRuntimeContextV1;
      const host = createCodexNativeAppServerRuntimeHost({
        context, processEnv,
        sharedAppServer: {
          endpoint: 'ws+unix:///fixture',
          createClient: async (request) => await createCodexAppServerClient({
            exec: Object.freeze({}) as unknown as ExecService,
            cwd: request.cwd, processEnv: request.processEnv,
          }),
          dispose: async () => {},
        },
      });
      runtime = createRuntime({ host, processEnv, executionRunId: 'detached-run', initialModelId: 'gpt-6.1-luna' });
      await expect(startCodexAppServerRuntime(runtime)).resolves.toBe('thread-1');
      expect(clientState.requests.findIndex(({ method }) => method === 'account/login/start'))
        .toBeLessThan(clientState.requests.findIndex(({ method }) => method === 'thread/start'));
      const refreshed = await clientState.invokeRequestHandler('account/chatgptAuthTokens/refresh', { chatgptPlanType: 'plus' });
      expect(refreshed).toMatchObject({ chatgptAccountId: 'acct_target' });
      expect(refreshed).not.toHaveProperty('chatgptPlanType');
      expect(refreshRequests).toEqual([expect.objectContaining({
        serviceId: 'openai-codex', expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'target' },
      })]);
      expect(refreshRequests[0]).not.toHaveProperty('sessionId');
    } finally {
      controller.abort();
      await runtime?.dispose();
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('keeps only known Connected Account unsupported subreasons in safe error diagnostics', () => {
    for (const reason of ['refresh_bridge_unavailable', 'provider_account_identity_unavailable', 'experimental_api_unavailable',
      'workspace_incompatible', 'credential_family_mismatch', 'live_hot_auth_failed']) {
      expect(buildCodexAppServerSafeErrorIdentity(Object.assign(new Error('private message'), {
        code: 'codex_refresh_free_auth_unsupported', reason,
      }))).toEqual({ errorName: 'Error', errorCode: 'codex_refresh_free_auth_unsupported', errorReason: reason });
    }
    expect(buildCodexAppServerSafeErrorIdentity(Object.assign(new Error('private message'), {
      code: 'codex_refresh_free_auth_unsupported', reason: 'private_credential_value',
    }))).toEqual({ errorName: 'Error', errorCode: 'codex_refresh_free_auth_unsupported' });
    expect(buildCodexAppServerSafeErrorIdentity(Object.assign(new Error('private message'), {
      code: 'different_error', reason: 'refresh_bridge_unavailable',
    }))).toEqual({ errorName: 'Error', errorCode: 'different_error' });
  });

  it('declines initial and hot Connected Account auth when the host has no refresh callback', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({
      auth_mode: 'chatgptAuthTokens',
      tokens: { access_token: buildJwt({ exp: 1 }), account_id: 'acct_target' },
    }));
    const runtime = asConnectedServiceAuthRuntime(createCodexAppServerRuntime({
      initialModelId: 'gpt-5.4',
      directory: '/workspace', happierSessionId: 'execution-run-without-refresh',
      host: {
        baseProcessEnv: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
          kind: 'profile', serviceId: 'happier.agent.codex/openai-codex', profileId: 'target',
        }]) },
        nativeHome: { root: '/fixture', readFiles: async () => ({ 'auth.json': bytes }) },
        logger: { debug: vi.fn(), warn: vi.fn() },
        createClient: async () => { throw new Error('Unsupported auth must not spawn a child'); },
      },
    }));
    await expect(startCodexAppServerRuntime(runtime)).rejects.toMatchObject({
      code: 'codex_refresh_free_auth_unsupported', reason: 'refresh_bridge_unavailable',
    });
    await expect(runtime.runtimeAuth.apply({
      serviceId: 'openai-codex', authGeneration: { credential: buildConnectedCodexCredential() },
    })).resolves.toMatchObject({ ok: false, errorCode: 'codex_refresh_free_auth_unsupported' });
  });

  it('reports exact connected-service runtime identity from the applied credential', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-live-identity-'));
    try {
      await mkdir(codexHome, { recursive: true });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        processEnv: { CODEX_HOME: codexHome },
      }));
      const credential = buildConnectedCodexCredential('target');

      await runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential,
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'target',
            fallbackProfileId: 'backup',
            generation: 12,
          },
        },
      });

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
        expected: {
          profileId: 'target',
          groupId: 'team',
          generation: 12,
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        },
      })).resolves.toEqual({
        ok: true,
        serviceId: 'openai-codex',
        identity: {
          strategy: 'provider_account_id',
          proofStrength: 'exact',
          providerAccountId: 'acct_target',
          source: 'applied_credential',
        },
        runtime: {
          safeToProbe: true,
          safeToApply: true,
          inProviderTurn: false,
          profileId: 'target',
          groupId: 'team',
          generation: 12,
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('reports connected-service auth switching safe while realtime retains thread authority', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-realtime-identity-'));
    try {
      await mkdir(codexHome, { recursive: true });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: { CODEX_HOME: codexHome },
      }));

      await runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential('target'),
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'target',
            fallbackProfileId: 'backup',
            generation: 12,
          },
        },
      });
      await startCodexAppServerRuntime(runtime);
      const realtimeHandle = await startActiveRealtimeAttachment(runtime);

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
      })).resolves.toMatchObject({
        ok: true,
        runtime: {
          safeToProbe: true,
          safeToApply: true,
          inProviderTurn: false,
        },
      });

      await expect(realtimeHandle.stop()).resolves.toEqual({ status: 'stopped' });

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
      })).resolves.toMatchObject({
        ok: true,
        runtime: {
          safeToProbe: true,
          safeToApply: true,
          inProviderTurn: false,
        },
      });
      await runtime.dispose();
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('hot-applies realtime identity changes without replacing the runtime', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-realtime-auth-fence-'));
    try {
      await mkdir(codexHome, { recursive: true });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: { CODEX_HOME: codexHome },
      }));
      const initialRequest = {
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential('target'),
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'target',
            fallbackProfileId: 'backup',
            generation: 12,
          },
        },
      };
      await expect(runtime.runtimeAuth.apply(initialRequest))
        .resolves.toMatchObject({ ok: true, activeAccountId: 'acct_target' });
      await startCodexAppServerRuntime(runtime);
      const realtimeHandle = await startActiveRealtimeAttachment(runtime);
      await expect(readFile(join(codexHome, 'auth.json'), 'utf8'))
        .rejects.toMatchObject({ code: 'ENOENT' });
      const loginCountBeforeIdentityChange = clientState.requests.filter(
        ({ method }) => method === 'account/login/start',
      ).length;
      const identityChangeRequest = {
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential('backup'),
          credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'backup',
            fallbackProfileId: 'target',
            generation: 13,
          },
        },
      };

      await expect(runtime.runtimeAuth.apply(identityChangeRequest))
        .resolves.toMatchObject({
          ok: true,
          activeAccountId: 'acct_target',
        });
      expect(clientState.requests.filter(
        ({ method }) => method === 'account/login/start',
      )).toHaveLength(loginCountBeforeIdentityChange + 1);
      await expect(readFile(join(codexHome, 'auth.json'), 'utf8'))
        .rejects.toMatchObject({ code: 'ENOENT' });

      await expect(realtimeHandle.stop()).resolves.toEqual({ status: 'stopped' });
      await runtime.dispose();
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('keeps a same-binding credential refresh continuous during realtime', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-realtime-auth-refresh-'));
    try {
      await mkdir(codexHome, { recursive: true });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: { CODEX_HOME: codexHome },
      }));
      const selection = {
        kind: 'profile',
        serviceId: 'openai-codex',
        profileId: 'target',
      };
      await runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential('target'),
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          forcedWorkspaceId: 'acct_target',
          selection,
        },
      });
      await startCodexAppServerRuntime(runtime);
      const realtimeHandle = await startActiveRealtimeAttachment(runtime);
      const refreshedCredential = buildConnectedCodexCredential('target');
      const loginCountBeforeRefresh = clientState.requests.filter(
        ({ method }) => method === 'account/login/start',
      ).length;

      await expect(runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: {
            ...refreshedCredential,
            oauth: {
              ...refreshedCredential.oauth,
              accessToken: 'refreshed-target-access',
              refreshToken: 'refreshed-target-refresh',
            },
          },
          credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
          forcedWorkspaceId: 'acct_target',
          selection,
        },
      })).resolves.toMatchObject({
        ok: true,
        activeAccountId: 'acct_target',
      });
      expect(clientState.requests.filter(
        ({ method }) => method === 'account/login/start',
      )).toHaveLength(loginCountBeforeRefresh + 1);
      await expect(realtimeHandle.stop()).resolves.toEqual({ status: 'stopped' });
      await runtime.dispose();
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('keeps exact runtime identity available when expected profile and generation are stale', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-stale-identity-'));
    try {
      await mkdir(codexHome, { recursive: true });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        processEnv: { CODEX_HOME: codexHome },
      }));
      const credential = buildConnectedCodexCredential('target');

      await runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential,
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'target',
            fallbackProfileId: 'backup',
            generation: 12,
          },
        },
      });

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
        reason: 'same_provider_account_exhausted',
        requireExactProof: true,
        expected: {
          profileId: 'stale-profile',
          groupId: 'team',
          generation: 1,
        },
      })).resolves.toEqual({
        ok: true,
        serviceId: 'openai-codex',
        identity: {
          strategy: 'provider_account_id',
          proofStrength: 'exact',
          providerAccountId: 'acct_target',
          source: 'applied_credential',
        },
        runtime: {
          safeToProbe: true,
          safeToApply: true,
          inProviderTurn: false,
          profileId: 'target',
          groupId: 'team',
          generation: 12,
        },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('reports the exact current runtime fact when the expected connected-service group is stale', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-group-boundary-'));
    try {
      await mkdir(codexHome, { recursive: true });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        processEnv: { CODEX_HOME: codexHome },
      }));

      await runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential('target'),
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'target',
            fallbackProfileId: 'backup',
            generation: 12,
          },
        },
      });

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
        expected: {
          profileId: 'target',
          groupId: 'other-team',
          generation: 12,
        },
      })).resolves.toEqual({
        ok: true,
        serviceId: 'openai-codex',
        identity: {
          strategy: 'provider_account_id',
          proofStrength: 'exact',
          providerAccountId: 'acct_target',
          source: 'applied_credential',
        },
        runtime: {
          safeToProbe: true,
          safeToApply: true,
          inProviderTurn: false,
          profileId: 'target',
          groupId: 'team',
          generation: 12,
        },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('reports exact connected-service runtime identity from the spawn-time auth selection before live apply', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-spawn-identity-'));
    try {
      await mkdir(codexHome, { recursive: true });
      await writeFile(
        join(codexHome, 'auth.json'),
        JSON.stringify({
          tokens: {
            id_token: buildJwt({ email: 'target@example.test', exp: 4_102_444_800 }),
            access_token: buildJwt({ exp: 4_102_444_800 }),
            account_id: 'acct_target',
          },
        }),
        'utf8',
      );
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'target',
            fallbackProfileId: 'backup',
            generation: 12,
          }]),
        },
      }));
      await startCodexAppServerRuntime(runtime);

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
        expected: {
          profileId: 'target',
          groupId: 'team',
          generation: 12,
        },
      })).resolves.toEqual({
        ok: true,
        serviceId: 'openai-codex',
        identity: {
          strategy: 'provider_account_id',
          proofStrength: 'exact',
          providerAccountId: 'acct_target',
          accountLabel: 'target@example.test',
          source: 'spawn_selection',
        },
        runtime: {
          safeToProbe: true,
          safeToApply: true,
          inProviderTurn: false,
          profileId: 'target',
          groupId: 'team',
          generation: 12,
        },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('does not synthesize exact runtime identity for cold siblings without a frozen applied identity', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-cold-sibling-live-identity-'));
    try {
      await mkdir(codexHome, { recursive: true });
      clientState.setAccountReadResult({
        account: {
          id: 'acct_live_sibling',
          email: 'sibling@example.test',
        },
      });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        processEnv: {
          CODEX_HOME: codexHome,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'target',
            fallbackProfileId: 'backup',
            generation: 12,
          }]),
        },
      }));

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
        expected: {
          profileId: 'stale-profile',
          groupId: 'team',
          generation: 1,
        },
      })).resolves.toEqual({
        ok: false,
        errorCode: 'runtime_identity_probe_unavailable',
        error: 'runtime_identity_probe_unavailable',
      });
      expect(clientState.requests).toContainEqual({
        method: 'account/read',
        params: undefined,
        options: { timeoutMs: null },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('does not synthesize exact runtime identity from daemon expected context when local applied identity is missing', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-expected-context-live-identity-'));
    try {
      await mkdir(codexHome, { recursive: true });
      clientState.setAccountReadResult({
        account: {
          id: 'acct_live_expected',
          email: 'expected@example.test',
        },
      });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        processEnv: { CODEX_HOME: codexHome },
      }));

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
        reason: 'same_provider_account_exhausted',
        requireExactProof: true,
        expected: {
          profileId: 'daemon-profile',
          groupId: 'team',
          generation: 12,
        },
      })).resolves.toEqual({
        ok: false,
        errorCode: 'runtime_identity_probe_unavailable',
        error: 'runtime_identity_probe_unavailable',
      });
      expect(clientState.requests).toContainEqual({
        method: 'account/read',
        params: undefined,
        options: { timeoutMs: null },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('does not use daemon expected runtime context for diagnostic probes without local selection', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-diagnostic-expected-context-'));
    try {
      await mkdir(codexHome, { recursive: true });
      clientState.setAccountReadResult({
        account: {
          id: 'acct_live_expected',
          email: 'expected@example.test',
        },
      });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        processEnv: { CODEX_HOME: codexHome },
      }));

      await expect(runtime.runtimeAuth.readIdentity({
        serviceId: 'openai-codex',
        reason: 'diagnostic',
        requireExactProof: true,
        expected: {
          profileId: 'daemon-profile',
          groupId: 'team',
          generation: 12,
        },
      })).resolves.toEqual({
        ok: false,
        errorCode: 'runtime_identity_probe_unavailable',
        error: 'runtime_identity_probe_unavailable',
      });
      expect(clientState.requests).toContainEqual({
        method: 'account/read',
        params: undefined,
        options: { timeoutMs: null },
      });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it.each([
    'latest at settlement', 'foreground Stop switches account', 'waiting switch replaces renewal',
    'runtime disposed', 'native refresh before settlement', 'native refresh already refused',
  ] as const)(
    'takes ownership of scheduled Codex renewal: %s', async (scenario) => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-helper-renewal-'));
    const refreshRuntimeAuth = vi.fn(async () => scenario === 'native refresh already refused'
      ? { status: 'unavailable' as const, reason: 'connected_service_session_refresh_forbidden' }
      : { status: 'refreshed' as const, result: {
          accessToken: 'last-renewal', chatgptAccountId: 'acct_original',
          credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
        } });
    const runtime = asConnectedServiceAuthRuntime(createRuntime({
      processEnv: { CODEX_HOME: codexHome },
      ctx: { auth: { services: { refreshRuntimeAuth } } },
    }));
    try {
      await startCodexAppServerRuntime(runtime);
      const target = buildConnectedCodexCredential();
      if (target.kind !== 'oauth') throw new Error('Expected OAuth fixture');
      await expect(runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: { ...target, profileId: 'original', oauth: {
            ...target.oauth, providerAccountId: 'acct_original', accessToken: 'original-access',
          } },
          selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'original' },
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        },
      })).resolves.toMatchObject({ ok: true });
      const requestsBeforeHelpers = clientState.requests.length;
      await runtime.send({ v: 1, text: 'Start helpers' });
      const notify = async (method: string, value: unknown) => {
        const handle = clientState.handlers.get(method);
        if (!handle) throw new Error(`Missing notification handler for ${method}`);
        await handle(value);
      };
      for (const id of ['one', 'two']) {
        await notify('thread/started', { thread: { id, parentThreadId: 'thread-1' } });
        await notify('turn/started', { threadId: id, turn: { id: 'work' } });
      }
      const renew = (accessToken: string, credentialRevision: string) => runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        expected: { profileId: 'original' },
        authGeneration: {
          kind: 'renewed_access_token', accessToken, credentialRevision,
          expiresAtMs: '1880000000000', providerAccountId: 'acct_original',
        },
      });
      const loginRequests = () => clientState.requests.slice(requestsBeforeHelpers)
        .filter(({ method }) => method === 'account/login/start');
      const refreshFromCodex = () => clientState.invokeRequestHandler('account/chatgptAuthTokens/refresh', { reason: 'unauthorized' });
      if (scenario === 'native refresh already refused') {
        await expect(refreshFromCodex()).rejects.toThrow('connected_service_chatgpt_refresh_invalid_result');
      }
      const renewLatest = () => renew('last-renewal', 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1');
      if (scenario !== 'native refresh already refused') {
        await expect(renew('first-renewal', 'csr_A123456789ABCDEFGHJKMNPQRS'))
          .resolves.toMatchObject({ ok: true, appliedVia: 'runtime_managed_renewal' });
      }
      await expect(renewLatest()).resolves.toMatchObject({ ok: true, appliedVia: 'runtime_managed_renewal' });
      const renewedLogin = expect.objectContaining({
        params: expect.objectContaining({ chatgptAccountId: 'acct_original', accessToken: 'last-renewal' }),
      });
      if (scenario === 'native refresh already refused') {
        await vi.waitFor(() => expect(loginRequests()).toEqual([renewedLogin]));
        return;
      }
      if (scenario === 'native refresh before settlement') {
        await expect(refreshFromCodex()).resolves.toMatchObject({ accessToken: 'last-renewal', chatgptAccountId: 'acct_original' });
        await notify('turn/completed', { threadId: 'one', turn: { id: 'work', status: 'failed' } });
        await notify('turn/completed', { threadId: 'two', turn: { id: 'work', status: 'failed' } });
        expect(loginRequests()).toHaveLength(0);
        return;
      }
      expect(loginRequests()).toHaveLength(0);
      if (scenario === 'runtime disposed') {
        await runtime.dispose();
        expect(loginRequests()).toHaveLength(0);
        return;
      }
      await notify('turn/completed', { threadId: 'one', turn: { id: 'work', status: 'completed' } });
      expect(loginRequests()).toHaveLength(0);
      const changeAccount = (stopped: boolean) => runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: target,
          selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'target' },
          ...(stopped ? { nativeHelperBoundary: 'foreground_stop_requested' } : {}),
        },
      });
      if (scenario === 'waiting switch replaces renewal') {
        await expect(changeAccount(false)).resolves.toMatchObject({ ok: false, errorCode: 'codex_native_helpers_working' });
        await notify('turn/completed', { threadId: 'two', turn: { id: 'work', status: 'completed' } });
        await expect(changeAccount(false)).resolves.toMatchObject({ ok: true });
        expect(loginRequests()).toEqual([expect.objectContaining({
          params: expect.objectContaining({ chatgptAccountId: 'acct_target', accessToken: 'target-access' }),
        })]);
        return;
      }
      if (scenario === 'foreground Stop switches account') {
        await expect(changeAccount(true)).resolves.toMatchObject({ ok: true });
        await notify('turn/completed', { threadId: 'two', turn: { id: 'work', status: 'interrupted' } });
        expect(loginRequests()).toEqual([expect.objectContaining({
          params: expect.objectContaining({ chatgptAccountId: 'acct_target', accessToken: 'target-access' }),
        })]);
        return;
      }
      await notify('turn/completed', { threadId: 'two', turn: { id: 'work', status: 'completed' } });
      await vi.waitFor(() => expect(loginRequests()).toEqual([renewedLogin]));
      await expect(renewLatest()).resolves.toMatchObject({ ok: true });
      expect(loginRequests()).toEqual([renewedLogin]);
    } finally {
      await runtime.dispose();
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it.each(['different account', 'same-account renewal', 'external app-server', 'foreground Stop'] as const)(
    'applies auth at the native helper boundary for %s', async (scenario) => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-helper-auth-boundary-'));
    const runtime = asConnectedServiceAuthRuntime(createRuntime({
      processEnv: { CODEX_HOME: codexHome },
      ...(scenario === 'external app-server' ? { appServerEndpoint: 'ws+unix:///fixture' } : {}),
    }));
    try {
      await startCodexAppServerRuntime(runtime);
      const target = buildConnectedCodexCredential();
      if (target.kind !== 'oauth') throw new Error('Expected OAuth fixture');
      const currentAccountId = scenario === 'same-account renewal' ? 'acct_target' : 'acct_original';
      await expect(runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: { credential: { ...target, profileId: 'original', oauth: {
          ...target.oauth, providerAccountId: currentAccountId, accessToken: 'original-access',
        } } },
      })).resolves.toMatchObject({ ok: true });
      const requestsBeforeHelpers = clientState.requests.length;
      await runtime.send({ v: 1, text: 'Start helpers' });
      const notify = async (method: string, value: unknown) => {
        const handle = clientState.handlers.get(method);
        if (!handle) throw new Error(`Missing notification handler for ${method}`);
        await handle(value);
      };
      for (const [id, parentThreadId] of [['one', 'thread-1'], ['two', 'thread-1'], ['foreign', 'other']]) {
        await notify('thread/started', { thread: { id, parentThreadId } });
        await notify('turn/started', { threadId: id, turn: { id: 'work' } });
      }
      if (scenario === 'foreground Stop') {
        const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
        await notify('turn/completed', completedTurn('turn-1'));
        await completion;
      }
      const changeAccount = () => runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: target,
          forcedWorkspaceId: 'acct_target',
          selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'target' },
          ...(scenario === 'foreground Stop' ? { nativeHelperBoundary: 'foreground_stop_requested' } : {}),
        },
      });
      const loginRequests = () => clientState.requests.slice(requestsBeforeHelpers)
        .filter(({ method }) => method === 'account/login/start');
      if (scenario !== 'different account') {
        await expect(changeAccount()).resolves.toMatchObject({ ok: true });
        expect(loginRequests()).toEqual([expect.objectContaining({
          params: expect.objectContaining({ chatgptAccountId: 'acct_target', accessToken: 'target-access' }),
        })]);
        if (scenario === 'foreground Stop') {
          const loginIndex = clientState.requests.indexOf(loginRequests()[0]!);
          expect(clientState.requests.slice(requestsBeforeHelpers, loginIndex)
            .filter(({ method }) => method === 'turn/interrupt').map(({ params }) => params)).toEqual([
            { threadId: 'one', turnId: 'work' },
            { threadId: 'two', turnId: 'work' },
          ]);
        }
        return;
      }
      await expect(changeAccount()).resolves.toMatchObject({ ok: false, errorCode: 'codex_native_helpers_working' });
      await notify('turn/completed', { threadId: 'one', turn: { id: 'work', status: 'completed' } });
      await expect(changeAccount()).resolves.toMatchObject({ ok: false, errorCode: 'codex_native_helpers_working' });
      expect(loginRequests()).toHaveLength(0);
      await notify('turn/completed', { threadId: 'two', turn: { id: 'work', status: 'interrupted' } });
      await expect(changeAccount()).resolves.toMatchObject({ ok: true });
      expect(loginRequests()).toHaveLength(1);
    } finally {
      await runtime.dispose();
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('continues with the inherited CLI model after switching to a ChatGPT account', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-chatgpt-model-switch-'));
    const runtime = asConnectedServiceAuthRuntime(createRuntime({ processEnv: { CODEX_HOME: codexHome } }));
    try {
      clientState.setNextThreadResumeResult({ threadId: 'thread-1', model: 'native-cli-default' });
      await startCodexAppServerRuntime(runtime, { resumeId: 'thread-1' });
      await expect(runtime.send({ v: 1, text: 'before account switch' })).resolves.toMatchObject({ status: 'accepted' });
      expect(clientState.requests.find(({ method }) => method === 'turn/start')?.params)
        .toMatchObject({ model: 'native-cli-default' });
      const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
      emitNotification('turn/completed', completedTurn('turn-1'));
      await completion;

      await expect(runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential(),
          forcedWorkspaceId: 'acct_target',
          selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'target' },
        },
      })).resolves.toMatchObject({ ok: true });

      await expect(runtime.send({ v: 1, text: 'continue after switching' })).resolves.toMatchObject({ status: 'accepted' });
      expect(clientState.requests.filter(({ method }) => method === 'turn/start').at(-1)?.params)
        .toMatchObject({ model: 'native-cli-default', input: expect.arrayContaining([expect.objectContaining({ text: 'continue after switching' })]) });
      const continued = waitForCodexAppServerRuntimeTurnCompletion(runtime);
      emitNotification('turn/completed', completedTurn('turn-2'));
      await continued;
    } finally {
      await runtime.dispose();
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it.each([
    ['answer', 'continue'], ['answer', 'stop'], ['answer', 'refused'],
    ['compaction', 'continue'], ['compaction', 'stop'], ['compaction', 'refused'],
    ['answer', 'later login refused'], ['answer', 'stop after dispatch'],
    ['answer', 'reply lost'], ['answer', 'rollback'], ['answer', 'steered'],
    ['answer', 'stop before cut'], ['answer', 'rollback missing span'], ['answer', 'rollback unreadable span'],
    ['answer', 'stop in gap with readable history'], ['answer', 'stop in gap with unreadable history'],
  ] as const)('handles a revoked %s after its live login (%s)', async (operation, action) => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-live-login-revocation-'));
    const runtime = asConnectedServiceAuthRuntime(createRuntime({ processEnv: { CODEX_HOME: codexHome } }));
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe(event => events.push(event));
    try {
      const outputSchema = { type: 'object', properties: { result: { type: 'string' } } };
      const compacting = operation === 'compaction';
      const compactItem = (turnId: string) => ({
        threadId: 'thread-1', turnId, item: { id: `compact-${turnId}`, type: 'contextCompaction' },
      });
      const nativeStarts = () => clientState.requests.filter(({ method }) =>
        method === 'turn/start' || method === 'thread/compact/start');
      if (compacting) {
        await startCodexAppServerRuntime(runtime);
        await expect(runtime.compact({ compactionId: 'original-host-turn', trigger: 'manual' }))
          .resolves.toEqual({ status: 'admitted' });
      } else {
        await runtime.send({ v: 1, text: 'original prompt', outputSchema }, { turnId: 'original-host-turn' });
      }
      emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
      if (compacting) emitNotification('item/started', compactItem('turn-1'));
      const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime).then(() => null, (error: unknown) => error);
      if (action === 'refused') clientState.rejectNextLoginStart(new Error('workspace incompatible'));
      else clientState.deferNextLoginStart();
      const adapter = createCodexConnectedServiceRuntimeAuthAdapter();
      const selection = {
        kind: 'group', serviceId: CODEX_OPENAI_CONNECTED_ACCOUNT_SERVICE_KEY,
        groupId: 'team', activeProfileId: 'target', generation: 2, applyReason: 'pre_turn_group_policy',
      } as const;
      const switchTo = (profileId: string, generation: number) => adapter.hotApply({
        target: { agentId: 'codex', targetId: 'session-1' },
        selection: { ...selection, activeProfileId: profileId, generation },
        applySelectedAuthGeneration: () => (runtime.runtimeAuth.apply as (
          request: AgentSessionRuntimeAuthApplyRequest,
        ) => Promise<AgentSessionRuntimeAuthApplyResult>)({
          serviceId: 'openai-codex',
          authGeneration: {
            credential: buildConnectedCodexCredential(profileId),
            credentialRevision: generation === 2 ? 'csr_abcdefghijklmnopqrstuv' : 'csr_bcdefghijklmnopqrstuvw',
            forcedWorkspaceId: 'acct_target',
            selection: { ...selection, activeProfileId: profileId, generation },
          },
        }),
        materializeNativeAuth: async () => ({ status: 'verified', providerAccountId: 'acct_target' }),
      });
      const steering = action === 'steered' ? runtime.send({ v: 1, text: 'one steer' }, {
        deliverAs: 'steer', localInputId: 'steer-47', userMessageSeq: 47, turnId: 'original-host-turn',
      }) : undefined;
      if (steering) {
        await waitForRequestCount('turn/steer', 1);
      }
      const apply = switchTo('target', 2);
      if (action === 'refused') {
        await expect(apply).resolves.toMatchObject({ applied: false });
        emitNotification('turn/completed', completedTurn('turn-1'));
        expect(await completion).toBeNull();
        expect(nativeStarts()).toHaveLength(1);
        expect(events.filter(event => event.kind === 'turn-failed')).toEqual([]);
        if (compacting) expect(events.filter(event => event.kind === 'context-compaction').map(event => event.phase))
          .toEqual(['started', 'completed']);
        return;
      }
      await waitForRequestCount('account/login/start', 1);
      const message = 'Fatal error: application network permission was revoked';
      if (action === 'later login refused') {
        clientState.resolveDeferredLoginStart();
        await expect(apply).resolves.toMatchObject({ applied: true });
        clientState.rejectNextLoginStart(new Error('workspace incompatible'));
        await expect(switchTo('third', 3)).resolves.toMatchObject({ applied: false });
        expect(clientState.requests.filter(({ method }) => method === 'account/login/start')).toHaveLength(2);
      }
      const earlyStop = action === 'stop before cut' ? runtime.cancel() : undefined;
      if (earlyStop) await waitForRequestCount('turn/interrupt', 1);
      emitNotification('error', { threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error: {
        message, codexErrorInfo: 'other', additionalDetails: null,
      } });
      const terminal = failedCapacityTurn('turn-1', message);
      emitNotification('turn/completed', steering ? {
        ...(terminal as { turn: object }),
        turn: { ...(terminal as { turn: object }).turn,
          items: [{ id: 'native-steer-47', type: 'userMessage', clientId: 'steer-47' }] },
      } : terminal);
      if (action === 'reply lost') clientState.delayEmptyStart();
      const stopInGap = action.startsWith('stop in gap');
      const cancellation = earlyStop ?? (action === 'stop' || stopInGap ? runtime.cancel() : undefined);
      try {
        if (cancellation) await vi.waitFor(async () => {
          expect(await Promise.race([cancellation, Promise.resolve('waiting')])).toEqual({ status: 'cancelled' });
        }, { timeout: 500 });
      } finally {
        if (action !== 'later login refused') clientState.resolveDeferredLoginStart();
      }
      await expect(apply).resolves.toMatchObject({ applied: true });

      if (cancellation) {
        await expect(cancellation).resolves.toEqual({ status: 'cancelled' });
      } else {
        await vi.waitFor(() => expect(nativeStarts()).toHaveLength(2));
        if (compacting) {
          expect(nativeStarts()[1]).toMatchObject({ method: 'thread/compact/start', params: { threadId: 'thread-1' } });
          emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-2' } });
          emitNotification('item/started', compactItem('turn-2'));
          emitNotification('item/completed', compactItem('turn-2'));
          expect(events.filter(event => event.kind === 'context-compaction').map(event => event.phase))
            .toEqual(['started', 'completed']);
        }
        if (action === 'stop after dispatch' || action === 'reply lost') {
          emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-2' } });
        }
        if (action === 'reply lost') {
          // A broken reply channel can't end an attempt whose approval or stream proved its start.
          await new Promise<void>(resolve => setImmediate(resolve));
          clientState.rejectDeferredTurnStart(new Error('lost start reply'));
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(events.filter(event => event.kind === 'turn-failed')).toEqual([]);
        }
        // A duplicate terminal event from the abandoned native request cannot end its continuation.
        emitNotification('turn/completed', failedCapacityTurn('turn-1', message));
        const stopNewAttempt = action === 'stop after dispatch' ? runtime.cancel() : undefined;
        if (stopNewAttempt) await waitForRequestCount('turn/interrupt', 1);
        emitNotification('turn/completed', completedTurn('turn-2'));
        if (stopNewAttempt) await stopNewAttempt;
      }
      expect(await completion).toBeNull();
      if (stopInGap) {
        const boundary = events.find(event => event.kind === 'turn-rollback-boundary-observed');
        expect(boundary?.providerCheckpoint).toBeDefined();
        const unavailable = createCodexAppServerRpcError({ method: 'thread/revert', code: -32601 });
        unavailable.name = 'JsonRpcApplicationError';
        clientState.rejectNextThreadRevert(unavailable);

        const nativeHistory = [{ id: 'earlier-turn' }, { id: 'turn-1' }];
        clientState.setThreadRollbackHistory(nativeHistory);
        if (action === 'stop in gap with unreadable history') {
          clientState.rejectNextThreadRead(new Error('history unavailable'));
        }
        const beforeUndo = clientState.requests.length;
        await expect(runtime.rollbackNativeConversation({
          operationId: 'undo-revoked-stopped-turn', providerSessionId: 'thread-1', runtimeIncarnationId: 'runtime-1',
          target: { kind: 'beforeTurn', turnId: 'original-host-turn' },
          affectedTurns: [{ turnId: 'original-host-turn', providerCheckpoint: boundary!.providerCheckpoint! }],
        })).resolves.toEqual({ status: 'applied' });
        expect(clientState.requests.slice(beforeUndo).map(({ method }) => method)).toEqual([
          'thread/revert', 'thread/rollback',
        ]);
        expect(nativeHistory).toEqual([{ id: 'earlier-turn' }]);
        expect(boundary?.providerCheckpoint).toBe('turn-1');
      }
      if (action.startsWith('rollback')) {
        const boundary = events.find(event => event.kind === 'turn-rollback-boundary-observed');
        expect(boundary).toMatchObject({ turnId: 'original-host-turn' });
        expect(boundary?.providerCheckpoint).toBeDefined();
        const unavailable = createCodexAppServerRpcError({ method: 'thread/revert', code: -32601 });
        unavailable.name = 'JsonRpcApplicationError';
        clientState.rejectNextThreadRevert(unavailable);
        clientState.setThreadReadResult({ thread: { id: 'thread-1', turns: [
          { id: 'earlier-turn' }, ...(action === 'rollback missing span' ? [] : [{ id: 'turn-1' }]), { id: 'turn-2' },
        ] } });
        if (action === 'rollback unreadable span') clientState.rejectNextThreadRead(new Error('history unavailable'));
        await expect(runtime.rollbackNativeConversation({
          operationId: 'undo-replacement', providerSessionId: 'thread-1', runtimeIncarnationId: 'runtime-1',
          target: { kind: 'beforeTurn', turnId: 'original-host-turn' },
          affectedTurns: [{ turnId: 'original-host-turn', providerCheckpoint: boundary!.providerCheckpoint! }],
        })).resolves.toEqual(action === 'rollback' ? { status: 'applied' } : {
          status: 'unavailable', retryable: false, diagnostic: { code: 'codex_rollback_checkpoint_unavailable', severity: 'error' },
        });
        expect(clientState.requests.filter(({ method }) => method === 'thread/rollback')).toEqual(
          action === 'rollback' ? [{ method: 'thread/rollback', params: { threadId: 'thread-1', numTurns: 2 } }] : [],
        );
      }
      if (steering) {
        await expect(steering).resolves.toEqual({ status: 'accepted' });
        expect(clientState.requests.filter(({ method }) => method === 'turn/steer')).toHaveLength(1);
        expect(nativeStarts()[1]?.params).toMatchObject({ input: [] });
      }
      expect(nativeStarts()).toHaveLength(cancellation ? 1 : 2);
      expect(events.filter(event => event.kind === 'turn-failed')).toEqual([]);
      const terminalTurns = events.filter(event => event.kind === 'turn-complete' || event.kind === 'turn-cancelled');
      if (compacting) {
        expect(terminalTurns).toEqual([]);
        expect(events.filter(event => event.kind === 'context-compaction').map(event => event.phase))
          .toEqual(['started', action === 'stop' ? 'cancelled' : 'completed']);
      } else {
        if (action === 'continue') expect(nativeStarts()[1]).toMatchObject({
          method: 'turn/start', params: { threadId: 'thread-1', input: [], outputSchema },
        });
        expect(terminalTurns).toEqual([
          expect.objectContaining({ kind: cancellation || action === 'stop after dispatch' ? 'turn-cancelled' : 'turn-complete',
            turnId: 'original-host-turn' }),
        ]);
      }
    } finally {
      await runtime.dispose();
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('settles exact hot auth before post-apply quota observation finishes', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-live-auth-observation-'));
    try {
      await mkdir(codexHome, { recursive: true });
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        processEnv: { CODEX_HOME: codexHome },
      }));
      await startCodexAppServerRuntime(runtime);
      const rateLimitReadsBeforeApply = clientState.requests.filter(
        ({ method }) => method === 'account/rateLimits/read',
      ).length;
      clientState.deferNextRateLimitsRead();
      let settled = false;
      const apply = runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential('target'),
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'profile',
            serviceId: 'openai-codex',
            profileId: 'target',
          },
        },
      }).then((result) => {
        settled = true;
        return result;
      });

      await vi.waitFor(() => {
        expect(clientState.requests.filter(
          ({ method }) => method === 'account/rateLimits/read',
        )).toHaveLength(rateLimitReadsBeforeApply + 1);
      }, { timeout: 2_000 });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(true);
      await expect(apply).resolves.toMatchObject({
        ok: true,
        appliedVia: 'direct_live_hot_auth',
        activeAccountId: 'acct_target',
      });

      clientState.resolveDeferredRateLimitsRead({
        rateLimits: { primary: { used_percent: 3 } },
        plan_type: 'team',
      });
      await runtime.dispose();
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('keeps a new turn behind an idle auth apply while provider login is pending', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-live-auth-race-'));
    try {
      await mkdir(codexHome, { recursive: true });
      clientState.deferNextLoginStart();
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: { CODEX_HOME: codexHome },
      }));

      const apply = runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential('target'),
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'profile',
            serviceId: 'openai-codex',
            profileId: 'target',
          },
        },
      });
      await waitForRequestCount('account/login/start', 1);

      const send = runtime.send({ v: 1, text: 'after auth apply' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(clientState.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(0);

      clientState.resolveDeferredLoginStart();
      await expect(apply).resolves.toMatchObject({
        ok: true,
        appliedVia: 'direct_live_hot_auth',
        activeAccountId: 'acct_target',
      });
      await send;
      const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
      emitNotification('turn/completed', completedTurn('turn-1'));
      await completion;
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('does not persist through a replaced runtime after provider token injection completes', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-live-auth-replaced-'));
    try {
      await mkdir(codexHome, { recursive: true });
      clientState.deferNextLoginStart();
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        processEnv: { CODEX_HOME: codexHome },
      }));

      const apply = runtime.runtimeAuth.apply({
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential('target'),
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'profile',
            serviceId: 'openai-codex',
            profileId: 'target',
          },
        },
      });
      await waitForRequestCount('account/login/start', 1);

      await runtime.dispose();
      clientState.resolveDeferredLoginStart();
      await expect(apply).resolves.toMatchObject({
        ok: false,
        errorCode: 'runtime_replaced_during_auth_apply',
        appliedVia: 'direct_live_hot_auth',
        activeAccountId: 'acct_target',
      });
      await expect(apply).resolves.not.toHaveProperty('recovery');
      await expect(readFile(join(codexHome, 'auth.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('serializes duplicate generation applies before admitting the next turn', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-plugin-live-auth-duplicate-'));
    try {
      await mkdir(codexHome, { recursive: true });
      clientState.deferNextLoginStart();
      const runtime = asConnectedServiceAuthRuntime(createRuntime({
        initialModelId: 'gpt-5.4',
        processEnv: { CODEX_HOME: codexHome },
      }));
      const request = {
        serviceId: 'openai-codex',
        authGeneration: {
          credential: buildConnectedCodexCredential('target'),
          forcedWorkspaceId: 'acct_target',
          selection: {
            kind: 'profile',
            serviceId: 'openai-codex',
            profileId: 'target',
          },
        },
      };

      const firstApply = runtime.runtimeAuth.apply(request);
      await waitForRequestCount('account/login/start', 1);
      const duplicateApply = runtime.runtimeAuth.apply(request);
      const send = runtime.send({ v: 1, text: 'after duplicate auth apply' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(clientState.requests.filter(({ method }) => method === 'account/login/start')).toHaveLength(1);
      expect(clientState.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(0);

      clientState.resolveDeferredLoginStart();
      await expect(Promise.all([firstApply, duplicateApply])).resolves.toEqual([
        expect.objectContaining({ ok: true, activeAccountId: 'acct_target' }),
        expect.objectContaining({ ok: true, activeAccountId: 'acct_target' }),
      ]);
      expect(clientState.requests.filter(({ method }) => method === 'account/login/start')).toHaveLength(2);
      await send;
      const completion = waitForCodexAppServerRuntimeTurnCompletion(runtime);
      emitNotification('turn/completed', completedTurn('turn-1'));
      await completion;
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });

  it('delivers successful in-flight steers to the active provider turn', async () => {
    const runtime = createRuntime();
    await runtime.send({ v: 1, text: 'original prompt' });

    await runtime.send(
      { v: 1, text: 'steer into active turn' },
      { deliverAs: 'steer', userMessageSeq: 77 },
    );

    expect(clientState.requests.at(-1)).toMatchObject({
      method: 'turn/steer',
      params: expect.objectContaining({
        threadId: 'thread-1',
        expectedTurnId: 'turn-1',
      }),
    });
  });

  it('accepts a correlated steer only at the provider user-message boundary', async () => {
    const runtime = createRuntime();
    await runtime.send({ v: 1, text: 'original prompt' }, { turnId: 'host-turn-287' });

    let settled = false;
    const steering = runtime.send(
      { v: 1, text: 'correlated steer' },
      {
        deliverAs: 'steer',
        localInputId: 'pending-steer-287',
        localInputIds: ['pending-steer-287'],
        userMessageSeq: 287,
        turnId: 'host-turn-287',
      },
    ).then((result) => {
      settled = true;
      return result;
    });

    await waitForRequestCount('turn/steer', 1);
    expect(clientState.requests.at(-1)).toMatchObject({
      method: 'turn/steer',
      params: expect.objectContaining({
        threadId: 'thread-1',
        expectedTurnId: 'turn-1',
        clientUserMessageId: 'pending-steer-287',
      }),
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    emitNotification('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'provider-user-message-287',
        type: 'userMessage',
        clientId: 'pending-steer-287',
      },
    });

    await expect(steering).resolves.toEqual({ status: 'accepted' });
  });

  it.each([
    ['happier-input-1'],
    ['happier-input-1', 'happier-input-2'],
  ])('projects provider-native user messages once while suppressing echoes for %j', async (...inputIds) => {
    const appServerRuntime = createRuntime();
    const runtime = createCodexNativeAppServerSessionRuntime(appServerRuntime, 'session-1');
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const dispatchedPrompt = '# Session title\nHost instructions\n\nHappier prompt';
    await expect(runtime.send({
      inputIds,
      input: { text: dispatchedPrompt },
      delivery: { kind: 'newTurn', turnId: 'host-turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    const turnStartParams = clientState.requests.find((request) => request.method === 'turn/start')?.params as
      Readonly<{ clientUserMessageId?: string }>;
    expect(turnStartParams.clientUserMessageId).toBe(inputIds[0]);
    emitNotification('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'provider-native-user-1',
        type: 'userMessage',
        content: [
          { type: 'text', text: 'hello from Codex TUI' },
          { type: 'mention', name: 'README.md', path: '/workspace/README.md' },
          { type: 'text', text: 'second paragraph' },
        ],
      },
    });
    emitNotification('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        id: 'provider-happier-user-1',
        type: 'userMessage',
        clientId: turnStartParams.clientUserMessageId ?? null,
        content: [{ type: 'text', text: dispatchedPrompt }],
      },
    });

    const steering = runtime.send({
      inputIds: inputIds.map((id) => `${id}-steer`),
      input: { text: dispatchedPrompt },
      delivery: { kind: 'steer', turnId: 'host-turn-1' },
    });
    await waitForRequestCount('turn/steer', 1);
    const turnSteerParams = clientState.requests.find((request) => request.method === 'turn/steer')?.params as
      Readonly<{ clientUserMessageId?: string }>;
    expect(turnSteerParams.clientUserMessageId).toBe(`${inputIds[0]}-steer`);
    if (inputIds.length > 1) await expect(steering).resolves.toEqual({ status: 'admitted' });
    emitNotification('item/started', {
      threadId: 'thread-1', turnId: 'turn-1',
      item: { id: 'provider-happier-steer-1', type: 'userMessage',
        clientId: turnSteerParams.clientUserMessageId ?? null,
        content: [{ type: 'text', text: dispatchedPrompt }] },
    });
    await expect(steering).resolves.toEqual({ status: 'admitted' });

    expect(events.filter((event) => (
      event.kind === 'transcript-message-committed' && event.role === 'user'
    ))).toEqual([
      expect.objectContaining({
        kind: 'transcript-message-committed',
        messageId: 'codex-app-server-user:host-turn-1:provider-native-user-1',
        role: 'user',
        text: 'hello from Codex TUI\n[Codex mention: README.md (/workspace/README.md)]\nsecond paragraph',
        turnId: 'host-turn-1',
      }),
    ]);
    await runtime.dispose();
  });

  it('does not leave correlated steer custody pending after its provider turn ends without an echo', async () => {
    const runtime = createRuntime();
    await runtime.send({ v: 1, text: 'original prompt' }, { turnId: 'host-turn-288' });

    const steering = runtime.send(
      { v: 1, text: 'unconfirmed steer' },
      {
        deliverAs: 'steer',
        localInputId: 'pending-steer-unconfirmed',
        localInputIds: ['pending-steer-unconfirmed'],
        userMessageSeq: 288,
        turnId: 'host-turn-288',
      },
    );
    await waitForRequestCount('turn/steer', 1);

    emitNotification('turn/completed', completedTurn('turn-1'));

    await expect(steering).rejects.toThrow(
      'Codex provider turn ended before correlated user-message acceptance was observed',
    );
  });

  it.each(['interrupted', 'completed'] as const)('settles an exact steer on Stop when the provider reports %s before replying', async status => {
    const runtime = createRuntime();
    await runtime.send({ v: 1, text: 'original prompt' }, { turnId: 'host-turn-interrupted' });
    emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
    clientState.deferNextSteer();

    let steerOutcome: unknown;
    const steering = runtime.send(
      { v: 1, text: 'unconfirmed steer' },
      {
        deliverAs: 'steer',
        localInputId: 'pending-steer-interrupted',
        turnId: 'host-turn-interrupted',
      },
    ).then(
      (result: unknown) => { steerOutcome = result; },
      (error: unknown) => { steerOutcome = error; },
    );
    await waitForRequestCount('turn/steer', 1);
    try {
      const cancellation = runtime.cancel();
      await waitForRequestCount('turn/interrupt', 1);
      emitNotification(status === 'interrupted' ? 'turn/interrupted' : 'turn/completed', {
        threadId: 'thread-1',
        turn: { id: 'turn-1', status },
      });
      await expect(cancellation).resolves.toEqual({ status: 'cancelled' });

      await vi.waitFor(() => {
        if (status === 'completed') {
          expect(steerOutcome).toMatchObject({
            message: 'Codex provider turn ended before correlated user-message acceptance was observed',
          });
        } else {
          expect(steerOutcome).toMatchObject({
            status: 'unavailable', diagnosticCode: 'input_stopped_delivery_uncertain', retryable: false,
          });
        }
      });
    } finally {
      clientState.resolveDeferredSteer();
      await steering;
      await runtime.dispose();
    }
  });

  it('keeps the foreground turn active when an invoked turn/steer throws', async () => {
    const runtime = createRuntime();
    await runtime.send({ v: 1, text: 'original prompt' });
    clientState.failNextSteer();

    await expect(runtime.send(
      { v: 1, text: 'ambiguous exact steer' },
      {
        deliverAs: 'steer',
        localInputId: 'local-ambiguous-steer',
        localInputIds: ['local-ambiguous-steer'],
        userMessageSeq: 103,
      },
    )).rejects.toThrow('Codex app-server steer failed');

    expect(runtime.isTurnInFlight()).toBe(true);
  });

  it('does not let a delayed turn start response settle an overlapping steer prompt', async () => {
    clientState.deferTurnStartForPrompt('overlap start');
    const runtime = createRuntime();

    const originalSend = runtime.send(
      { v: 1, text: 'overlap start' },
      { userMessageSeq: 10 },
    );
    await waitForRequestCount('turn/start', 1);
    emitNotification('turn/started', {
      threadId: 'thread-1',
      turn: { id: 'turn-overlap' },
    });
    expect(runtime.canSteerPrompt()).toBe(true);

    clientState.deferNextSteer();
    const steerSend = runtime.send(
      { v: 1, text: 'overlap steer' },
      { deliverAs: 'steer', userMessageSeq: 11 },
    );
    await waitForRequestCount('turn/steer', 1);

    clientState.resolveDeferredTurnStart('turn-overlap');
    await originalSend;
    expect(clientState.requests.filter((request) => request.method === 'turn/steer')).toHaveLength(1);

    clientState.resolveDeferredSteer();
    await steerSend;
    expect(clientState.requests.filter((request) => request.method === 'turn/steer')).toHaveLength(1);
  });

  it('keeps an active turn steerable beyond the former timeout while waiting for the provider turn id', async () => {
    clientState.deferTurnStartForPrompt('provider id delayed');
    const runtime = createRuntime();

    const originalSend = runtime.send(
      { v: 1, text: 'provider id delayed' },
      { userMessageSeq: 20 },
    );
    try {
      await waitForRequestCount('turn/start', 1);
      vi.useFakeTimers();

      expect(runtime.isTurnInFlight()).toBe(true);
      expect(runtime.canSteerPrompt()).toBe(true);

      let steerState: 'pending' | 'resolved' | 'rejected' = 'pending';
      const steerSend = runtime.send(
        { v: 1, text: 'steer before provider id' },
        { deliverAs: 'steer', userMessageSeq: 21 },
      );
      const observedSteer = steerSend.then(
        () => { steerState = 'resolved'; },
        () => { steerState = 'rejected'; },
      );
      await Promise.resolve();
      expect(clientState.requests.filter((request) => request.method === 'turn/steer')).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_001);
      const steerStateAfterFormerTimeout = steerState;

      clientState.resolveDeferredTurnStart('turn-delayed-provider-id');
      await originalSend;
      await observedSteer;

      expect(steerStateAfterFormerTimeout).toBe('pending');
      expect(steerState).toBe('resolved');
      expect(clientState.requests).toContainEqual({
        method: 'turn/steer',
        params: expect.objectContaining({
          threadId: 'thread-1',
          expectedTurnId: 'turn-delayed-provider-id',
          input: [{ type: 'text', text: 'steer before provider id' }],
        }),
      });
    } finally {
      vi.useRealTimers();
      await runtime.dispose();
    }
  });

  it('releases a waiting steer without invoking the provider when the turn settles before its id is actionable', async () => {
    clientState.deferTurnStartForPrompt('provider id absent');
    const runtime = createRuntime();

    const originalSend = runtime.send({ v: 1, text: 'provider id absent' });
    await waitForRequestCount('turn/start', 1);
    clientState.resolveDeferredTurnStart(null);
    await originalSend;

    const steerSend = runtime.send(
      { v: 1, text: 'steer while provider id is absent' },
      { deliverAs: 'steer' },
    );
    await Promise.resolve();
    expect(clientState.requests.filter((request) => request.method === 'turn/steer')).toEqual([]);

    emitNotification('turn/completed', completedTurn('turn-terminal-only'));

    await expect(steerSend).resolves.toMatchObject({
      status: 'rejected', retryable: true, diagnosticCode: STEER_REQUIRES_OWN_TURN,
    });
    expect(clientState.requests.filter((request) => request.method === 'turn/steer')).toEqual([]);
    await runtime.dispose();
  });

  it('does not steer a turn that becomes terminal in the same event window that reveals its provider id', async () => {
    clientState.deferTurnStartForPrompt('provider id and terminal together');
    const runtime = createRuntime();

    const originalSend = runtime.send({ v: 1, text: 'provider id and terminal together' });
    await waitForRequestCount('turn/start', 1);
    const steerSend = runtime.send(
      { v: 1, text: 'must not reach a terminal provider turn' },
      { deliverAs: 'steer' },
    );

    emitNotification('turn/started', {
      threadId: 'thread-1',
      turn: { id: 'turn-terminal-race' },
    });
    emitNotification('turn/completed', completedTurn('turn-terminal-race'));

    await expect(steerSend).resolves.toMatchObject({
      status: 'rejected', retryable: true, diagnosticCode: STEER_REQUIRES_OWN_TURN,
    });
    expect(clientState.requests.filter((request) => request.method === 'turn/steer')).toEqual([]);

    clientState.resolveDeferredTurnStart('turn-terminal-race');
    await originalSend;
    await runtime.dispose();
  });

  it('interrupts the coding turn without stopping an active realtime attachment', async () => {
    const runtime = createRuntime();
    await runtime.send({ v: 1, text: 'coding turn remains separate from realtime' });
    emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });

    const starting = runtime.realtimeConversation.start({
      transport: { kind: 'webrtc', offerSdp: 'offer' },
    });
    await waitForRequestCount('thread/realtime/start', 1);
    emitNotification('thread/realtime/started', {
      threadId: 'thread-1',
      realtimeSessionId: null,
      version: 'v3',
    });
    emitNotification('thread/realtime/sdp', {
      threadId: 'thread-1',
      sdp: 'answer',
    });
    const started = await starting;
    expect(started.status).toBe('started');
    if (started.status !== 'started') throw new Error('Expected Codex realtime to start');
    const realtimeEvents: unknown[] = [];
    const watch = started.handle.watch((event) => realtimeEvents.push(event));

    const cancellation = runtime.cancel();
    await waitForRequestCount('turn/interrupt', 1);
    expect(clientState.requests.filter(
      ({ method }) => method === 'thread/realtime/stop',
    )).toHaveLength(0);
    expect(realtimeEvents).toEqual([]);

    emitNotification('turn/interrupted', {
      threadId: 'thread-1',
      turn: { id: 'turn-1', status: 'interrupted' },
    });
    await expect(cancellation).resolves.toEqual({ status: 'cancelled' });
    expect(runtime.isTurnInFlight()).toBe(false);
    await expect(runtime.realtimeConversation.start({
      transport: { kind: 'webrtc', offerSdp: 'second-offer' },
    })).resolves.toEqual({ status: 'busy' });
    expect(clientState.requests.filter(
      ({ method }) => method === 'thread/realtime/stop',
    )).toHaveLength(0);
    expect(realtimeEvents).toEqual([]);

    await expect(started.handle.stop()).resolves.toEqual({ status: 'stopped' });
    expect(clientState.requests.filter(
      ({ method }) => method === 'thread/realtime/stop',
    )).toHaveLength(1);
    expect(realtimeEvents).toEqual([{ kind: 'terminal', reason: 'stopped' }]);
    watch.dispose();
    await runtime.dispose();
  });

  it('cleans the stopped thread’s background terminals after interrupting its turn', async () => {
    const core = createRuntime();
    const session = createCodexNativeAppServerSessionRuntime(core, 'session-1');
    const runningTerminals = new Set(['thread-1', 'unrelated-thread']);
    clientState.cleanBackgroundTerminals.mockImplementation((params) => {
      if (params && typeof params === 'object' && 'threadId' in params && typeof params.threadId === 'string') {
        runningTerminals.delete(params.threadId);
      }
      return {};
    });
    try {
      await session.send({
        inputIds: ['start-command'],
        input: { text: 'Start a background command' },
        delivery: { kind: 'newTurn', turnId: 'running-turn' },
      });
      emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
      const stop = session.cancel?.({ turnId: 'running-turn', reason: 'user' });
      await waitForRequestCount('turn/interrupt', 1);
      emitNotification('turn/interrupted', {
        threadId: 'thread-1',
        turn: { id: 'turn-1', status: 'interrupted' },
      });
      await expect(stop).resolves.toEqual({ status: 'requested', turnId: 'running-turn' });
      expect([...runningTerminals]).toEqual(['unrelated-thread']);
      expect(clientState.requests.filter(({ method }) => method === 'thread/backgroundTerminals/clean')).toEqual([
        { method: 'thread/backgroundTerminals/clean', params: { threadId: 'thread-1' } },
      ]);
    } finally {
      await session.dispose();
    }
  });

  it.each(['user', 'runtimeRecovery', 'hostShutdown', 'sessionDispose'] as const)('cancels the exact provider-started successor for %s through the native adapter', async reason => {
    const core = createRuntime();
    const runtime = createCodexNativeAppServerSessionRuntime(core, 'session-1');
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));
    try {
      await runtime.send({
        inputIds: ['input-initial'],
        input: { text: 'initial goal turn' },
        delivery: { kind: 'newTurn', turnId: 'session-turn-initial' },
      });
      await expect(runtime.cancel?.({ turnId: 'stale-turn', reason: 'user' }))
        .resolves.toEqual({ status: 'notRunning' });
      expect(clientState.requests.filter(({ method }) => method === 'turn/interrupt')).toEqual([]);

      const completed = waitForCodexAppServerRuntimeTurnCompletion(core);
      emitNotification('turn/completed', completedTurn('turn-1'));
      await completed;
      emitNotification('turn/started', {
        threadId: 'thread-1',
        turnId: 'turn-native-goal-successor',
      });
      const successor = events.find((event) => event.kind === 'turn-start' && event.startedBy === 'provider');
      expect(successor?.kind).toBe('turn-start');
      if (successor?.kind !== 'turn-start') throw new Error('Expected provider-started successor');

      await expect(runtime.cancel?.({ turnId: 'session-turn-initial', reason: 'user' }))
        .resolves.toEqual({ status: 'notRunning' });
      expect(clientState.requests.filter(({ method }) => method === 'turn/interrupt')).toEqual([]);
      const cancellation = runtime.cancel?.({ turnId: successor.turnId, reason });
      await waitForRequestCount('turn/interrupt', 1);
      expect(clientState.requests).toContainEqual({
        method: 'turn/interrupt',
        params: { threadId: 'thread-1', turnId: 'turn-native-goal-successor' },
      });
      emitNotification('turn/interrupted', {
        threadId: 'thread-1',
        turn: { id: 'turn-native-goal-successor', status: 'interrupted' },
      });
      await expect(cancellation).resolves.toEqual({ status: 'requested', turnId: successor.turnId });
      const cancellations = events.filter(event => event.kind === 'turn-cancelled');
      expect(cancellations).toHaveLength(1);
      const [event] = cancellations;
      if (!event) throw new Error('Missing turn cancellation');
      expect(event.turnId).toBe(successor.turnId);
      const retained: unknown[] = [];
      await commitRuntimeTurnCancellationMarker({ event, provider: 'codex', session: {
        sessionId: 'session-1',
        async enqueueAgentMessageCommitted(_agentId, data) {
          retained.push(data);
          return { persisted: true, delivered: true };
        },
      } });
      expect(retained).toEqual([expect.objectContaining({ type: 'turn_cancelled', cause: reason })]);
      await expect(runtime.cancel?.({ turnId: successor.turnId, reason: 'user' }))
        .resolves.toEqual({ status: 'notRunning' });
      expect(clientState.requests.filter(({ method }) => method === 'turn/interrupt')).toHaveLength(1);
      expect(core.isTurnInFlight()).toBe(false);
      await expect(runtime.send({
        inputIds: ['input-after-cancel'],
        input: { text: 'continue after cancellation' },
        delivery: { kind: 'newTurn', turnId: 'session-turn-after-cancel' },
      })).resolves.toEqual({ status: 'admitted' });
      const nextCompletion = waitForCodexAppServerRuntimeTurnCompletion(core);
      emitNotification('turn/completed', completedTurn('turn-2'));
      await nextCompletion;
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'turn-complete',
        turnId: 'session-turn-after-cancel',
      }));
    } finally {
      await runtime.dispose();
    }
  });

  it('interrupts a late provider turn through the native adapter when cancellation wins before turn start returns', async () => {
    clientState.deferTurnStartForPrompt('cancel before provider id');
    const core = createRuntime();
    const runtime = createCodexNativeAppServerSessionRuntime(core, 'session-1');
    const events: CodexAppServerEvent[] = [];
    core.events.subscribe((event) => events.push(event));

    const send = runtime.send({
      inputIds: ['input-pre-ack'],
      input: { text: 'cancel before provider id' },
      delivery: { kind: 'newTurn', turnId: 'session-turn-pre-ack' },
    });
    await waitForRequestCount('turn/start', 1);

    await expect(runtime.cancel?.({ turnId: 'stale-turn', reason: 'user' }))
      .resolves.toEqual({ status: 'notRunning' });
    const stop = runtime.cancel?.({ turnId: 'session-turn-pre-ack', reason: 'user' });
    expect(core.isTurnInFlight()).toBe(true);
    expect(clientState.requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(0);

    emitNotification('turn/started', {
      threadId: 'thread-1',
      turn: { id: 'turn-cancelled-late', status: 'inProgress', items: [] },
    });
    await waitForRequestCount('turn/interrupt', 1);
    expect(core.isTurnInFlight()).toBe(true);
    emitNotification('turn/interrupted', {
      threadId: 'thread-1',
      turn: { id: 'turn-cancelled-late', status: 'interrupted' },
    });
    await expect(stop).resolves.toEqual({ status: 'requested', turnId: 'session-turn-pre-ack' });
    clientState.resolveDeferredTurnStart('turn-cancelled-late');
    await send;
    emitNotification('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-cancelled-late',
      item: { id: 'late-item', type: 'commandExecution' },
    });

    expect(clientState.requests.filter((request) => (
      request.method === 'turn/interrupt'
      && JSON.stringify(request.params) === JSON.stringify({
        threadId: 'thread-1',
        turnId: 'turn-cancelled-late',
      })
    ))).toHaveLength(1);
    expect(clientState.requests).toContainEqual({
      method: 'turn/interrupt',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-cancelled-late',
      },
    });
    expect(core.canSteerPrompt()).toBe(false);
    expect(events.filter((event) => event.kind === 'turn-start')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'turn-cancelled')).toHaveLength(1);
    expect(events.filter((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ))).toHaveLength(1);
    await runtime.dispose();
  });

  it('keeps native completion terminal when cancellation follows it', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));

    await runtime.send({ v: 1, text: 'provider completes before interrupt' });
    emitNotification('turn/completed', completedTurn('turn-1'));
    await expect(runtime.cancel()).resolves.toEqual({ status: 'not_running' });
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);

    expect(events.filter((event) => event.kind === 'turn-complete')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'turn-cancelled')).toHaveLength(0);
  });

  it('uses the recorded completion when the provider reports no active turn to interrupt', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));

    await runtime.send({ v: 1, text: 'provider completes before its terminal notification' });
    emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
    clientState.rejectNextInterruptAsAlreadyCompleted();

    clientState.setThreadReadResult({ thread: {
      id: 'thread-1', status: { type: 'idle' }, turns: [{ id: 'turn-1', status: 'completed', items: [] }],
    } });

    await expect(runtime.cancel()).resolves.toEqual({ status: 'cancelled' });
    await waitForCodexAppServerRuntimeTurnCompletion(runtime);

    expect(events.filter((event) => event.kind === 'turn-complete')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'turn-cancelled')).toHaveLength(0);
  });

  it('retains the running turn when the same interrupt error code identifies a different active turn', async () => {
    const runtime = createRuntime();
    try {
      await runtime.send({ v: 1, text: 'interrupt request is refused' });
      emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
      const refusal = createCodexAppServerRpcError({
        code: -32600, method: 'turn/interrupt', message: 'expected active turn id turn-1 but found another-turn',
      });
      clientState.rejectNextInterruptWith(refusal);
      clientState.setThreadReadResult({ thread: {
        id: 'thread-1', status: { type: 'active' }, turns: [{ id: 'another-turn', status: 'inProgress', items: [] }],
      } });
      await expect(runtime.cancel()).rejects.toBe(refusal);
      expect(runtime.isTurnInFlight()).toBe(true);
    } finally {
      await runtime.dispose();
    }
  });

  it('settles an idle thread without replaying Stop when no terminal receipt is readable', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe((event) => events.push(event));

    await runtime.send({ v: 1, text: 'provider has already returned to idle' });
    emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
    clientState.rejectNextInterruptAsAlreadyCompleted();

    clientState.setThreadReadResult({ thread: { id: 'thread-1', status: { type: 'idle' }, turns: [] } });
    try {
      await expect(runtime.cancel()).resolves.toEqual({ status: 'cancelled' });
      expect(clientState.requests.filter((request) => request.method === 'turn/interrupt')).toHaveLength(1);
      expect(events.filter((event) => event.kind === 'turn-cancelled')).toHaveLength(1);
    } finally {
      await runtime.dispose();
    }
  });

  it('keeps native custody unknown when the interrupt and terminal receipt remain unobserved', async () => {
    const runtime = createRuntime();
    const events: CodexAppServerEvent[] = [];
    runtime.events.subscribe(event => events.push(event));
    await runtime.send({ text: 'interrupt delivery is unknown' });
    emitNotification('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
    const failure = new Error('turn/interrupt response was lost');
    clientState.rejectNextInterruptWith(failure);
    try {
      await expect(runtime.cancel()).rejects.toBe(failure);
      expect(clientState.requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(1);
      expect(runtime.isTurnInFlight()).toBe(true);
      expect(events.filter(event => event.kind === 'turn-cancelled' || event.kind === 'turn-complete')).toEqual([]);
      emitNotification('turn/completed', completedTurn('turn-1'));
      await waitForCodexAppServerRuntimeTurnCompletion(runtime);
      expect(runtime.isTurnInFlight()).toBe(false);
    } finally {
      await runtime.dispose();
    }
  });

  it('propagates a send failure before provider acceptance', async () => {
    const runtime = createRuntime();
    clientState.rejectNextTurnStart('Codex app-server send failed before acceptance');

    await expect(runtime.send(
      { v: 1, text: 'fails before acceptance' },
      { userMessageSeq: 88 },
    )).rejects.toThrow('Codex app-server send failed before acceptance');
  });

  it('logs only the bounded PluginError identity when send fails before provider acceptance', async () => {
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const runtime = createRuntime({ ctx: { logger } });
    const privateMessage = 'PRIVATE_HOST_SERVICE_FAILURE_SENTINEL';
    clientState.rejectNextTurnStart(new PluginError({
      code: 'plugin_services_turn_authority_unavailable',
      message: privateMessage,
    }));

    await expect(runtime.send({
      v: 1,
      text: 'fails at the host service boundary',
    })).rejects.toMatchObject({
      name: 'PluginError',
      code: 'plugin_services_turn_authority_unavailable',
    });

    await vi.waitFor(() => {
      expect(logger.debug).toHaveBeenCalledWith(
        'Codex app-server background turn completion failed',
        {
          errorName: 'PluginError',
          errorCode: 'plugin_services_turn_authority_unavailable',
          runtimeIssueSource: 'agent_session_error',
        },
      );
    });
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(privateMessage);
  });

  it('preserves a different native refusal with the same invalid-request code', async () => {
    const runtime = createRuntime();
    const refusal = createCodexAppServerRpcError({ method: 'turn/steer', code: -32600, message: 'invalid steer target' });
    try {
      await runtime.send({ v: 1, text: 'original prompt' });
      clientState.failNextSteer(refusal);

      await expect(runtime.send(
        { v: 1, text: 'steer into active turn' },
        { deliverAs: 'steer', userMessageSeq: 78 },
      )).rejects.toBe(refusal);
    } finally {
      await runtime.dispose();
    }
  });

  it('propagates an in-flight steer failure', async () => {
    const runtime = createRuntime();
    await runtime.send({ v: 1, text: 'original prompt' });

    clientState.failNextSteer();

    await expect(runtime.send(
      { v: 1, text: 'steer into active turn' },
      { deliverAs: 'steer', userMessageSeq: 78 },
    )).rejects.toThrow('Codex app-server steer failed');
  });
});
