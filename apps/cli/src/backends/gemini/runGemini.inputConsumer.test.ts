import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type { AcpTurnOutcome } from '@/agent/acp/backend/turn/_types';
import type {
  DrainPendingOptions,
  DrainPendingResult,
  MessageBatch,
} from '@/agent/runtime/sessionInput/types';
import type { SessionProviderInputConsumerOptions } from '@/agent/runtime/sessionInput/SessionProviderInputConsumer';
import type { SessionProviderInputConsumer } from '@/agent/runtime/sessionInput/types';
import type { MaterializeNextPendingResult } from '@/api/session/sessionClientPort';
import type { RuntimeActivitySnapshotTail } from '@/api/session/mutations/createSessionMutationOutbox';
import { resetConnectedServiceRuntimeAuthFailureReportDedupeForTests } from '@/daemon/connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import type { Credentials } from '@/persistence';
import { FakePermissionSession } from '@/testkit/backends/permissionHandler';

import type { GeminiMode } from './types';

type PermissionHandlerFactory = typeof import('@/agent/permissions/createProviderEnforcedPermissionHandler').createProviderEnforcedPermissionHandler;
type PermissionHandlerFixture = Pick<ReturnType<PermissionHandlerFactory>, 'updateSession' | 'abortPendingRequestsAndFlush' | 'setPermissionMode' | 'reset'>;

type GeminiInputConsumer = {
  waitForNextInput: (opts: { abortSignal: AbortSignal }) => Promise<MessageBatch<GeminiMode, string> | null>;
  drainPending: (opts?: DrainPendingOptions) => Promise<DrainPendingResult>;
  runProviderInputDispatch: <Value>(opts: Readonly<{
    abortSignal: AbortSignal;
    dispatch: () => Promise<Value>;
  }>) => Promise<Readonly<{ status: 'dispatched'; value: Value }> | Readonly<{ status: 'cancelled' }>>;
  closeProviderInputAdmissionAndWaitForDispatches: () => Promise<void>;
};

type FakeSession = {
  sessionId: string;
  rpcHandlerManager: { registerHandler: ReturnType<typeof vi.fn> };
  onUserMessage: ReturnType<typeof vi.fn>;
  getMetadataSnapshot: ReturnType<typeof vi.fn>;
  fetchLatestUserPermissionIntentFromTranscript: ReturnType<typeof vi.fn>;
  keepAlive: ReturnType<typeof vi.fn>;
  waitForMetadataUpdate: ReturnType<typeof vi.fn>;
  waitForPendingEligibilityUpdate: ReturnType<typeof vi.fn>;
  materializeNextPendingMessageSafely: ReturnType<typeof vi.fn>;
  readRuntimeActivitySnapshotTail?: ReturnType<typeof vi.fn>;
  popPendingMessage: ReturnType<typeof vi.fn>;
  shouldAttemptPendingMaterialization: ReturnType<typeof vi.fn>;
  reconcilePendingQueueState: ReturnType<typeof vi.fn>;
  getLastObservedMessageSeq: ReturnType<typeof vi.fn>;
  beginTurnAssistantTextSnapshot: ReturnType<typeof vi.fn>;
  bindProviderInputOutcomeProducer: ReturnType<typeof vi.fn>;
  blockPendingMessageDelivery: ReturnType<typeof vi.fn>;
  sendAgentMessage: ReturnType<typeof vi.fn>;
  sendSessionEvent: ReturnType<typeof vi.fn>;
  updateMetadata: ReturnType<typeof vi.fn>;
  sendSessionDeath: ReturnType<typeof vi.fn>;
  flush: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};

type MessageBufferRecord = { message: string; type: string };

const {
  abortPendingAcpPermissionRequestsMock,
  createGeminiBackendInstanceMock,
  createGeminiTerminalUiMock,
  createProviderEnforcedPermissionHandlerMock,
  createSessionProviderInputConsumerMock,
  createStreamedTranscriptWriterMock,
  drainPendingMock,
  emitReadyIfIdleMock,
  ensureGeminiAcpSessionMock,
  fakeBackend,
  getFakeSession,
  messageBufferRecords,
  notifyDaemonConnectedServiceRuntimeAuthFailureMock,
  providerInputOutcomeObserverMock,
  recordSessionTurnCompletedMock,
  resolveGeminiQueuedPromptWithReplaySeedMock,
  resolveGeminiSystemPromptTextMock,
  sendGeminiPromptWithRetryMock,
  setFakeSession,
  surfacePrimarySessionRuntimeIssueMock,
  waitForNextInputMock,
} = vi.hoisted(() => {
  let fakeSession: FakeSession | null = null;
  const messageBufferRecords: MessageBufferRecord[] = [];

  const fakeBackend = {
    onMessage: vi.fn(),
    startSession: vi.fn(async () => ({ sessionId: 'gemini-acp-session-1' })),
    cancel: vi.fn(async () => undefined),
    sendPromptWithEvidence: vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const })),
    waitForResponseComplete: vi.fn<() => Promise<AcpTurnOutcome>>(),
    dispose: vi.fn(async () => undefined),
  };

  return {
    abortPendingAcpPermissionRequestsMock: vi.fn(async () => undefined),
    createGeminiBackendInstanceMock: vi.fn(async () => ({
      backend: fakeBackend,
      model: 'gemini-2.5-pro',
      modelSource: 'explicit',
    })),
    createGeminiTerminalUiMock: vi.fn((_opts: Parameters<typeof import('./runtime/createGeminiTerminalUi').createGeminiTerminalUi>[0]) => ({
      mount: vi.fn(),
      unmount: vi.fn(async () => undefined),
      updateDisplayedModel: vi.fn(),
      getDisplayedModel: vi.fn(() => 'gemini-2.5-pro'),
    })),
    createProviderEnforcedPermissionHandlerMock: vi.fn<(...params: Parameters<PermissionHandlerFactory>) => PermissionHandlerFixture>(() => ({
      updateSession: vi.fn(),
      abortPendingRequestsAndFlush: vi.fn(async () => undefined),
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    })),
    createSessionProviderInputConsumerMock: vi.fn<
      (opts: SessionProviderInputConsumerOptions<GeminiMode, string>) => GeminiInputConsumer
    >(),
    createStreamedTranscriptWriterMock: vi.fn((_opts: Parameters<typeof import('@/api/session/streamedTranscriptWriter').createStreamedTranscriptWriter>[0]): {
      flushAll: (opts: { reason: 'tool-call-boundary' | 'turn-end' | 'abort'; interruptedReason?: string }) => Promise<unknown>;
      setCommitProvenance: ReturnType<typeof import('@/api/session/streamedTranscriptWriter').createStreamedTranscriptWriter>['setCommitProvenance'];
    } => ({
      flushAll: vi.fn(async () => undefined),
      setCommitProvenance: vi.fn(),
    })),
    drainPendingMock: vi.fn<(opts?: DrainPendingOptions) => Promise<DrainPendingResult>>(),
    emitReadyIfIdleMock: vi.fn(),
    ensureGeminiAcpSessionMock: vi.fn(async () => ({
      acpSessionId: 'gemini-acp-session-1',
      storedResumeId: null,
      startedFreshSession: true,
    })),
    fakeBackend,
    getFakeSession: () => {
      if (!fakeSession) {
        throw new Error('Expected fake Gemini session to be configured');
      }
      return fakeSession;
    },
    messageBufferRecords,
    notifyDaemonConnectedServiceRuntimeAuthFailureMock: vi.fn(),
    providerInputOutcomeObserverMock: vi.fn(),
    recordSessionTurnCompletedMock: vi.fn(async () => undefined),
    resolveGeminiQueuedPromptWithReplaySeedMock: vi.fn<
      (opts: Parameters<typeof import('./runtime/resolveGeminiQueuedPromptWithReplaySeed').resolveGeminiQueuedPromptWithReplaySeed>[0]) => Promise<{
        text: string;
        didBootstrap: boolean;
        seedApplied?: boolean;
        settleReplaySeedOnProviderAcceptance?: () => Promise<unknown>;
      }>
    >(async (opts) => ({
      text: opts.text,
      didBootstrap: opts.didBootstrap || true,
    })),
    resolveGeminiSystemPromptTextMock: vi.fn(async () => 'fresh system prompt'),
    sendGeminiPromptWithRetryMock: vi.fn<
      (opts: Parameters<typeof import('./runtime/sendGeminiPromptWithRetry').sendGeminiPromptWithRetry>[0]) => Promise<AcpTurnOutcome | void>
    >(async () => ({
      kind: 'completed',
      stopReason: 'end_turn',
    })),
    setFakeSession: (session: FakeSession) => {
      fakeSession = session;
    },
    surfacePrimarySessionRuntimeIssueMock: vi.fn(async () => undefined),
    waitForNextInputMock: vi.fn<
      (opts: { abortSignal: AbortSignal }) => Promise<MessageBatch<GeminiMode, string> | null>
    >(),
  };
});

vi.mock('@/agent/runtime/sessionInput/SessionProviderInputConsumer', () => ({
  createSessionProviderInputConsumer: createSessionProviderInputConsumerMock,
}));

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonConnectedServiceRuntimeAuthFailure: notifyDaemonConnectedServiceRuntimeAuthFailureMock,
}));

vi.mock('@/agent/runtime/initializeBackendApiContext', () => ({
  initializeBackendApiContext: vi.fn(async () => ({
    api: {
      push: vi.fn(() => ({ sendToAllDevices: vi.fn(async () => undefined) })),
    },
    machineId: 'machine-1',
  })),
}));

vi.mock('@/agent/runtime/initializeBackendRunSession', () => ({
  initializeBackendRunSession: vi.fn(async () => ({
    session: getFakeSession(),
    reconnectionHandle: null,
  })),
}));

vi.mock('@/agent/runtime/session/errors/surfacePrimarySessionRuntimeIssue', () => ({
  recordSessionTurnCompleted: recordSessionTurnCompletedMock,
  surfacePrimarySessionRuntimeIssue: surfacePrimarySessionRuntimeIssueMock,
}));

vi.mock('@/agent/acp/backend/permissions/acpPermissionFinalization', () => ({
  abortPendingAcpPermissionRequests: abortPendingAcpPermissionRequestsMock,
}));

vi.mock('@/agent/permissions/createProviderEnforcedPermissionHandler', () => ({
  createProviderEnforcedPermissionHandler: createProviderEnforcedPermissionHandlerMock,
}));

vi.mock('@/agent/runtime/createSessionMetadata', () => ({
  createSessionMetadata: vi.fn(() => ({
    state: {},
    metadata: { path: '/tmp/gemini-test' },
  })),
}));

vi.mock('@/daemon/startDaemon', () => ({
  initialMachineMetadata: {},
}));

vi.mock('@/configuration', () => ({
  configuration: {
    startupPermissionSeedTranscriptTake: 5,
    sessionKeepAliveIdleMs: 10_000,
    sessionKeepAliveThinkingMs: 2_000,
    // Required transitively by the connected-services runtime-auth producer import in runGemini:
    // resolveExistingSessionAttachContext constructs its concurrency gate at import time. 0 = unlimited.
    daemonReattachCatchUpConcurrency: 0,
  },
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: vi.fn(),
    infoFile: vi.fn(),
    debugLargeJson: vi.fn(),
    warn: vi.fn(),
    warnFile: vi.fn(),
    infoDeveloper: vi.fn(),
    getLogPath: vi.fn(() => '/tmp/happier-gemini-test.log'),
  },
}));

vi.mock('@/ui/tty/resolveHasTTY', () => ({
  resolveHasTTY: vi.fn(() => false),
}));

vi.mock('@/ui/ink/messageBuffer', () => {
  function MessageBuffer(this: { addMessage: (message: string, type: string) => void; clear: () => void; removeLastMessage: () => void }) {
    this.addMessage = vi.fn((message: string, type: string) => {
      messageBufferRecords.push({ message, type });
    });
    this.removeLastMessage = vi.fn();
    this.clear = vi.fn();
  }

  return { MessageBuffer };
});

vi.mock('@/agent/runtime/emitReadyIfIdle', () => ({
  emitReadyIfIdle: emitReadyIfIdleMock,
}));

vi.mock('@/agent/runtime/sendReadyWithPushNotification', () => ({
  sendReadyWithPushNotification: vi.fn(),
}));

vi.mock('@/agent/runtime/readyNotificationContext', () => ({
  getSessionNotificationTitle: vi.fn(() => 'Gemini test session'),
}));

vi.mock('@/agent/runtime/readyNotificationAssistantText', () => ({
  resolveReadyNotificationAssistantText: vi.fn(() => null),
}));

let lastResolveRunnerMcpServersParams: any = null;
vi.mock('@/mcp/runtime/resolveRunnerMcpServers', () => ({
  resolveRunnerMcpServers: vi.fn(async (params: any) => {
    lastResolveRunnerMcpServersParams = params;
    return {
    happierMcpServer: { stop: vi.fn() },
    mcpServers: [],
    };
  }),
}));

vi.mock('@/rpc/handlers/killSession', () => ({
  registerKillSessionHandler: vi.fn(),
}));

vi.mock('@/integrations/caffeinate', () => ({
  stopCaffeinate: vi.fn(),
}));

vi.mock('@/api/offline/serverConnectionErrors', () => ({
  connectionState: { setBackend: vi.fn() },
}));

vi.mock('@/api/session/createCurrentSessionTranscriptPort', () => ({
  createCurrentSessionTranscriptPort: vi.fn(() => ({})),
}));

vi.mock('@/api/session/streamedTranscriptWriter', () => ({
  createStreamedTranscriptWriter: createStreamedTranscriptWriterMock,
}));

vi.mock('@/api/session/sessionWritesBestEffort', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/session/sessionWritesBestEffort')>(),
  updateMetadataBestEffort: vi.fn(async () => undefined),
}));

vi.mock('@/backends/gemini/utils/formatGeminiErrorForUi', () => ({
  formatGeminiErrorForUi: vi.fn(() => 'Gemini failed'),
}));

vi.mock('@/agent/runtime/createStartupMetadataOverrides', () => ({
  createStartupMetadataOverrides: vi.fn(() => ({})),
}));

vi.mock('@/agent/runtime/runnerTerminationHandlers', () => ({
  registerRunnerTerminationHandlers: vi.fn(() => ({
    requestTermination: vi.fn(),
    whenTerminated: Promise.resolve(),
    dispose: vi.fn(),
  })),
}));

vi.mock('@/agent/runtime/runtimeOverridesSynchronizer', () => ({
  initializeRuntimeOverridesSynchronizer: vi.fn(async () => ({
    syncFromMetadata: vi.fn(),
    seedFromSession: vi.fn(async () => undefined),
  })),
}));

vi.mock('@/settings/permissions/permissionModeSeed', () => ({
  resolvePermissionModeSeedForAgentStart: vi.fn(() => ({ mode: 'default' })),
}));

vi.mock('@/settings/notifications/notificationsPolicy', () => ({
  shouldSendReadyPushNotification: vi.fn(() => false),
}));

vi.mock('@/agent/runtime/resolveAttachedRunRuntimeContext', () => ({
  resolveAttachedRunRuntimeContext: vi.fn(() => ({
    runtimeDirectory: '/tmp/gemini-test',
    sessionMetadataSnapshot: null,
    resolvedMetadata: { path: '/tmp/gemini-test' },
  })),
}));

vi.mock('@/backends/gemini/utils/diffProcessor', () => ({
  GeminiDiffProcessor: class {
    reset(): void {}
    completeTurn(): void {}
  },
}));

vi.mock('@/backends/gemini/utils/config', () => ({
  readGeminiLocalConfig: vi.fn(() => ({ model: null })),
  saveGeminiModelToConfig: vi.fn(),
  getInitialGeminiModel: vi.fn(() => 'gemini-2.5-pro'),
}));

vi.mock('@/backends/gemini/runtime/createGeminiBackendInstance', () => ({
  createGeminiBackendInstance: createGeminiBackendInstanceMock,
}));

vi.mock('@/backends/gemini/runtime/ensureGeminiAcpSession', () => ({
  ensureGeminiAcpSession: ensureGeminiAcpSessionMock,
}));

vi.mock('@/backends/gemini/runtime/freshSessionSystemPromptState', () => ({
  resolveShouldPrependAppendSystemPromptOnNextFreshSessionPrompt: vi.fn(() => true),
}));

vi.mock('@/backends/gemini/runtime/sendGeminiPromptWithRetry', () => ({
  sendGeminiPromptWithRetry: sendGeminiPromptWithRetryMock,
}));

vi.mock('@/backends/gemini/runtime/createGeminiTerminalUi', () => ({
  createGeminiTerminalUi: createGeminiTerminalUiMock,
}));

vi.mock('@/backends/gemini/runtime/resolveGeminiQueuedPromptWithReplaySeed', () => ({
  resolveGeminiQueuedPromptWithReplaySeed: resolveGeminiQueuedPromptWithReplaySeedMock,
}));

vi.mock('@/backends/gemini/prompting/resolveGeminiSystemPromptText', () => ({
  resolveGeminiSystemPromptText: resolveGeminiSystemPromptTextMock,
}));

vi.mock('@/features/featureDecisionService', () => ({
  resolveCliFeatureDecision: vi.fn(() => ({ state: 'disabled' })),
}));

vi.mock('@/cloud/connectedServices/resolveConnectedServiceCredentials', () => ({
  resolveConnectedServiceCredentials: vi.fn(async () => new Map()),
}));

vi.mock('@/cloud/decodeJwtPayload', () => ({
  decodeJwtPayload: vi.fn(() => null),
}));

function createFakeSession(): FakeSession {
  return {
    sessionId: 'session-1',
    rpcHandlerManager: { registerHandler: vi.fn() },
    onUserMessage: vi.fn(),
    getMetadataSnapshot: vi.fn(() => ({ path: '/tmp/gemini-test' })),
    fetchLatestUserPermissionIntentFromTranscript: vi.fn(async () => null),
    keepAlive: vi.fn(),
    waitForMetadataUpdate: vi.fn(async () => false),
    waitForPendingEligibilityUpdate: vi.fn(async () => false),
    materializeNextPendingMessageSafely: vi.fn(
      async (): Promise<MaterializeNextPendingResult> => ({ type: 'no_pending' }),
    ),
    popPendingMessage: vi.fn(async () => {
      throw new Error('Gemini must drain pending through the input consumer');
    }),
    shouldAttemptPendingMaterialization: vi.fn(() => true),
    reconcilePendingQueueState: vi.fn(async () => false),
    getLastObservedMessageSeq: vi.fn(() => 10),
    beginTurnAssistantTextSnapshot: vi.fn(() => 'turn-token-1'),
    bindProviderInputOutcomeProducer: vi.fn(() => providerInputOutcomeObserverMock),
    blockPendingMessageDelivery: vi.fn(async () => true),
    sendAgentMessage: vi.fn(),
    sendSessionEvent: vi.fn(),
    updateMetadata: vi.fn(async () => undefined),
    sendSessionDeath: vi.fn(),
    flush: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  };
}

describe('runGemini input consumer migration', () => {
  const credentials: Credentials = {
    token: 'test-token',
    encryption: { type: 'legacy', secret: new Uint8Array([1]) },
  };

  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    resetConnectedServiceRuntimeAuthFailureReportDedupeForTests();
    messageBufferRecords.length = 0;
    lastResolveRunnerMcpServersParams = null;

    const session = createFakeSession();
    setFakeSession(session);

    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'queued prompt text',
        mode: {
          permissionMode: 'safe-yolo',
          model: 'gemini-2.5-pro',
          originalUserMessage: 'visible user text',
          appendSystemPrompt: 'custom system addendum',
          localId: 'local-1',
          replaySeedAllowed: false,
        },
        isolate: false,
        hash: 'mode-hash-1',
      })
      .mockResolvedValueOnce(null);

    drainPendingMock.mockResolvedValue({ materialized: 0, stoppedReason: 'no_pending' });
    createSessionProviderInputConsumerMock.mockReturnValue({
      waitForNextInput: waitForNextInputMock,
      drainPending: drainPendingMock,
      runProviderInputDispatch: vi.fn(async ({ abortSignal, dispatch }) =>
        abortSignal.aborted
          ? { status: 'cancelled' as const }
          : { status: 'dispatched' as const, value: await dispatch() }),
      closeProviderInputAdmissionAndWaitForDispatches: vi.fn(async () => undefined),
    });
  });

  const example = [
    'Here is the XML example:',
    '',
    '```xml',
    '<options>',
    '<option>SQLite</option>',
    '<option>PostgreSQL</option>',
    '</options>',
    '```',
  ].join('\n');

  const choices = '<OPTIONS><option> Continue </option><option>Stop</option></OPTIONS>';
  const formattedChoices = '\n<options>\n    <option>Continue</option>\n    <option>Stop</option>\n</options>';
  const quotedExample = example.split('\n').map(line => `> ${line}`.trimEnd()).join('\n');
  const listExample = `1. Example:\n\n${example.split('\n').slice(2).map(line => `    ${line}`).join('\n')}`;
  const indentedExample = '    <options><option>Literal</option></options>';

  it.each([
    { name: 'literal XML', example, response: example, message: example, options: undefined },
    {
      name: 'literal XML followed by inline choices',
      example,
      response: example + '\n' + choices,
      message: example + formattedChoices,
      options: ['Continue', 'Stop'],
    },
    ...[
      { name: 'a quoted XML fence', example: quotedExample },
      { name: 'an XML fence in a list', example: listExample },
      { name: 'an indented XML example at the start', example: indentedExample },
    ].map(({ name, example }) => ({
      name,
      example,
      response: example + '\n\n' + choices,
      message: example + formattedChoices,
      options: ['Continue', 'Stop'],
    })),
  ])('preserves $name and keeps restored history outside the next agent message', async ({ example, response, message, options }) => {
    const { sendGeminiPromptWithRetry } = await vi.importActual<typeof import('./runtime/sendGeminiPromptWithRetry')>(
      './runtime/sendGeminiPromptWithRetry',
    );
    sendGeminiPromptWithRetryMock.mockImplementationOnce(sendGeminiPromptWithRetry);
    fakeBackend.waitForResponseComplete.mockImplementationOnce(async () => {
      const onMessage = fakeBackend.onMessage.mock.calls[0]![0];
      onMessage({ type: 'model-output', textDelta: response });
      return { kind: 'completed', stopReason: 'end_turn' };
    });
    const actual = await vi.importActual<typeof import('./runtime/resolveGeminiQueuedPromptWithReplaySeed')>(
      './runtime/resolveGeminiQueuedPromptWithReplaySeed',
    );
    resolveGeminiQueuedPromptWithReplaySeedMock
      .mockImplementationOnce(actual.resolveGeminiQueuedPromptWithReplaySeed)
      .mockImplementationOnce(actual.resolveGeminiQueuedPromptWithReplaySeed);
    const session = getFakeSession();
    const receive = async (text: string, meta: Record<string, unknown>) => {
      const handler = session.onUserMessage.mock.calls[0]?.[0];
      if (!handler) throw new Error('Expected the session input handler');
      await handler({ content: { text }, meta, localId: `local-${text}` });
      return createSessionProviderInputConsumerMock.mock.calls[0]![0].messageQueue.waitForMessagesAndGetAsString();
    };
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockImplementationOnce(() => receive('previous human request', { model: 'gemini-2.5-pro' }))
      .mockImplementationOnce(() => receive('review this change', {
        model: 'gemini-2.5-flash',
        happierProvenanceV1: { v: 1, kind: 'happierSession', sourceSessionId: 'history-test-sender', via: 'mcp' },
      }))
      .mockResolvedValueOnce(null);
    const { runGemini } = await import('./runGemini');
    await runGemini({ credentials });
    const output = session.sendAgentMessage.mock.calls.find(([provider, payload]) =>
      provider === 'gemini' && payload.type === 'message',
    )?.[1];
    expect.soft(output?.message).toBe(message);
    expect.soft(output?.options).toEqual(options);
    const prompt = sendGeminiPromptWithRetryMock.mock.calls[1]?.[0].prompt;
    expect.soft(prompt).toContain('Assistant: ' + example);
    expect.soft(prompt).not.toMatch(/<option>.*Continue/i);
    expect(prompt).toBeDefined();
    const frame = prompt!.match(/<happier_session_message v="1">\n([\s\S]*?)\n<\/happier_session_message>/)?.[1];
    expect(frame).toBeDefined();
    const body = frame!.split('\n').find(line => line.startsWith('message='));
    expect(JSON.parse(body!.slice('message='.length))).toBe('review this change');
    expect(frame).toContain('source_session_id="history-test-sender"');
    expect(frame).not.toContain('previous human request');
    expect(prompt!.indexOf('previous human request')).toBeLessThan(prompt!.indexOf('<happier_session_message'));
  });

  it('suppresses failed-turn raw fallback when the daemon handled a superseded source tuple', async () => {
    vi.stubEnv('HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON', JSON.stringify([{
      kind: 'group',
      serviceId: 'gemini',
      groupId: 'gemini-main',
      activeProfileId: 'leeroy',
      fallbackProfileId: 'backup',
      generation: 2,
      credentialRevision: 'csr_abcdefghijklmnopqrstuv',
    }]));
    notifyDaemonConnectedServiceRuntimeAuthFailureMock.mockResolvedValue({
      ok: true,
      result: {
        status: 'recovery_superseded',
        reason: 'source_tuple_mismatch',
        serviceId: 'gemini',
        groupId: 'gemini-main',
        profileId: 'leeroy',
      },
    });
    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock.mockResolvedValueOnce({
      kind: 'failed',
      error: new Error('RESOURCE_EXHAUSTED: RAW_PROVIDER_ERROR'),
    });
    const session = getFakeSession();
    const { runGemini } = await import('./runGemini');

    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    expect(session.sendSessionEvent).toHaveBeenCalledWith({
      type: 'message',
      message: 'Connected-service account already updated; the old turn was interrupted.',
    });
    expect(surfacePrimarySessionRuntimeIssueMock).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'gemini', cause: 'status_error', error: expect.objectContaining({ runtimeAuthClassification: expect.objectContaining({ kind: 'usage_limit' }) }),
    }));
  });

  it('uses a slower heartbeat cadence while idle and the foreground cadence during an active turn', async () => {
    vi.useFakeTimers();
    const session = createFakeSession();
    setFakeSession(session);

    let releaseIdleWait!: (message: MessageBatch<GeminiMode, string>) => void;
    const idleWait = new Promise<MessageBatch<GeminiMode, string>>((resolve) => {
      releaseIdleWait = resolve;
    });
    const activeMessage: MessageBatch<GeminiMode, string> = {
      message: 'active prompt',
      mode: {
        permissionMode: 'safe-yolo',
        model: 'gemini-2.5-pro',
        originalUserMessage: 'active prompt',
        appendSystemPrompt: null,
        localId: 'local-active-heartbeat',
        replaySeedAllowed: true,
      },
      isolate: false,
      hash: 'mode-hash-active',
    };
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockImplementationOnce(async () => await idleWait)
      .mockResolvedValueOnce(null);

    let finishActiveTurn!: (outcome: AcpTurnOutcome) => void;
    const activeTurn = new Promise<AcpTurnOutcome>((resolve) => {
      finishActiveTurn = resolve;
    });
    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock.mockImplementationOnce(async () => await activeTurn);

    const { runGemini } = await import('./runGemini');
    const runPromise = runGemini({ credentials });

    try {
      for (let attempt = 0; attempt < 20 && session.keepAlive.mock.calls.length === 0; attempt += 1) {
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(session.keepAlive.mock.calls).toEqual([[false, 'remote']]);

      await vi.advanceTimersByTimeAsync(2_000);
      const idleHeartbeatCalls = session.keepAlive.mock.calls.map((call) => [...call]);
      expect(idleHeartbeatCalls).toEqual([[false, 'remote']]);

      await vi.advanceTimersByTimeAsync(7_999);
      expect(session.keepAlive).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(session.keepAlive).toHaveBeenCalledTimes(2);
      expect(session.keepAlive).toHaveBeenLastCalledWith(false, 'remote');

      releaseIdleWait(activeMessage);
      for (
        let attempt = 0;
        attempt < 40 && !session.keepAlive.mock.calls.some(([thinking]) => thinking === true);
        attempt += 1
      ) {
        await vi.advanceTimersByTimeAsync(0);
      }
      const activeStartCallCount = session.keepAlive.mock.calls.length;
      expect(session.keepAlive).toHaveBeenLastCalledWith(true, 'remote');

      await vi.advanceTimersByTimeAsync(1_999);
      expect(session.keepAlive).toHaveBeenCalledTimes(activeStartCallCount);
      await vi.advanceTimersByTimeAsync(1);
      expect(session.keepAlive).toHaveBeenCalledTimes(activeStartCallCount + 1);
      expect(session.keepAlive).toHaveBeenLastCalledWith(true, 'remote');
    } finally {
      releaseIdleWait(activeMessage);
      finishActiveTurn({ kind: 'completed', stopReason: 'end_turn' });
      try {
        await runPromise;
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('uses the exact materialized Gemini provider email without resolving an ambient default profile', async () => {
    vi.stubEnv('HAPPIER_GEMINI_CONNECTED_SERVICE_PROVIDER_EMAIL', 'selected-account@example.com');
    const { resolveConnectedServiceCredentials } = await import('@/cloud/connectedServices/resolveConnectedServiceCredentials');
    const { runGemini } = await import('./runGemini');

    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    expect(createGeminiBackendInstanceMock).toHaveBeenCalledWith(expect.objectContaining({
      currentUserEmail: 'selected-account@example.com',
    }));
    expect(resolveConnectedServiceCredentials).not.toHaveBeenCalled();
  });

  it('routes Gemini waits and post-turn drains through the session provider input consumer', async () => {
    getFakeSession().getMetadataSnapshot.mockReturnValue({
      path: '/tmp/gemini-test',
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          gemini: {
            source: 'connected',
            selection: 'group',
            profileId: 'primary',
            groupId: 'team',
          },
        },
      },
    });
    const { runGemini } = await import('./runGemini');

    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    const { logger } = await import('@/ui/logger');
    expect(JSON.stringify(vi.mocked(logger.debug).mock.calls)).not.toContain('queued prompt text');

    expect(createSessionProviderInputConsumerMock).toHaveBeenCalledTimes(1);

    const firstConsumerCall = createSessionProviderInputConsumerMock.mock.calls[0];
    if (!firstConsumerCall) {
      throw new Error('Expected Gemini to create a session provider input consumer');
    }
    const [consumerOptions] = firstConsumerCall;
    expect(consumerOptions.onMetadataUpdate).toEqual(expect.any(Function));
    expect(consumerOptions.session.materializeNextPendingMessageSafely).toEqual(expect.any(Function));
    expect(consumerOptions.session.waitForPendingEligibilityUpdate).toEqual(expect.any(Function));
    expect(consumerOptions).not.toHaveProperty('initialProviderInputAdmissions');

    const actualConsumerModule = await vi.importActual<
      typeof import('@/agent/runtime/sessionInput/SessionProviderInputConsumer')
    >('@/agent/runtime/sessionInput/SessionProviderInputConsumer');
    const actualConsumer = actualConsumerModule.createSessionProviderInputConsumer(consumerOptions);
    consumerOptions.messageQueue.push('normally admitted Gemini prompt', {
      permissionMode: 'safe-yolo',
      model: 'gemini-2.5-pro',
      originalUserMessage: 'normally admitted Gemini prompt',
      appendSystemPrompt: null,
      localId: 'local-startup-blocked',
      replaySeedAllowed: true,
    });
    const admissionAbort = new AbortController();
    await expect(actualConsumer.waitForNextInput({ abortSignal: admissionAbort.signal })).resolves.toEqual(expect.objectContaining({
      message: 'normally admitted Gemini prompt',
    }));

    expect(waitForNextInputMock).toHaveBeenCalledTimes(2);
    expect(drainPendingMock).toHaveBeenCalledTimes(1);
    expect(drainPendingMock.mock.calls[0]?.[0]).toMatchObject({
      reason: 'gemini-turn-complete',
      logPrefix: '[Gemini]',
    });
    expect(consumerOptions.session).not.toHaveProperty('popPendingMessage');
    expect(getFakeSession().popPendingMessage).not.toHaveBeenCalled();

    expect(createGeminiBackendInstanceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        permissionMode: 'safe-yolo',
        model: 'gemini-2.5-pro',
      }),
    );
    expect(ensureGeminiAcpSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        currentPromptText: 'queued prompt text',
      }),
    );
    expect(resolveGeminiQueuedPromptWithReplaySeedMock).toHaveBeenCalledWith(
      expect.objectContaining({
        localId: 'local-1',
        replaySeedAllowed: false,
      }),
    );
    expect(resolveGeminiSystemPromptTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        baseOverride: 'custom system addendum',
      }),
    );
    expect(messageBufferRecords).toContainEqual({ message: 'visible user text', type: 'user' });
    expect(sendGeminiPromptWithRetryMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        prompt: expect.stringContaining('queued prompt text'),
      }),
    );
    expect(sendGeminiPromptWithRetryMock.mock.calls[0]?.[0]).not.toHaveProperty('waitForResponseTimeoutMs');
    expect(emitReadyIfIdleMock).toHaveBeenCalledTimes(1);
  });

  it('delivers a first prompt that arrives before the idle activity state is known', async () => {
    const { runGemini } = await import('./runGemini');
    await runGemini({ credentials });
    const [consumerOptions] = createSessionProviderInputConsumerMock.mock.calls[0]!;
    const committedIdle: RuntimeActivitySnapshotTail = {
      sequence: 1,
      custody: null,
      settlement: {
        identity: { mutationKey: 'activity-1', admissionOrder: 1 },
        desiredValue: { state: 'idle', activeCount: 0 },
        result: 'applied',
        committedProjection: { state: 'idle', activeCount: 0, observedAt: 1, revision: 7 },
        committedRevision: 7,
      },
    };
    const session = getFakeSession();
    session.readRuntimeActivitySnapshotTail = vi.fn(() => committedIdle);
    session.waitForPendingEligibilityUpdate.mockImplementation(() => new Promise<boolean>(() => {}));
    session.waitForMetadataUpdate.mockImplementation(() => new Promise<boolean>(() => {}));
    session.materializeNextPendingMessageSafely.mockImplementation(
      async (opts?: { expectedRuntimeActivityRevision?: number }): Promise<MaterializeNextPendingResult> => {
        if (opts?.expectedRuntimeActivityRevision !== 7) return { type: 'deferred', reason: 'runtime_activity_unknown' };
        consumerOptions.messageQueue.push('first prompt', {
          permissionMode: 'default', originalUserMessage: 'first prompt', appendSystemPrompt: null,
          localId: 'first', replaySeedAllowed: true,
        });
        return { type: 'materialized', localId: 'first', seq: null, content: null };
      },
    );
    const { createSessionProviderInputConsumer } = await vi.importActual<
      typeof import('@/agent/runtime/sessionInput/SessionProviderInputConsumer')
    >('@/agent/runtime/sessionInput/SessionProviderInputConsumer');

    await expect(createSessionProviderInputConsumer(consumerOptions).waitForNextInput({
      abortSignal: AbortSignal.timeout(2_000),
    })).resolves.toMatchObject({ message: 'first prompt' });
  });

  it('exposes the current Gemini permission mode to the Happier MCP bridge', async () => {
    const { resolvePermissionModeSeedForAgentStart } = await import('@/settings/permissions/permissionModeSeed');
    vi.mocked(resolvePermissionModeSeedForAgentStart).mockReturnValueOnce({ mode: 'yolo', source: 'explicit' });
    const { runGemini } = await import('./runGemini');

    await expect(runGemini({ credentials, permissionMode: 'yolo' })).resolves.toBeUndefined();

    expect(lastResolveRunnerMcpServersParams?.session?.getPermissionMode?.()).toBe('yolo');
  });

  it('binds Gemini ACP as the exact provider-outcome producer', async () => {
    const session = createFakeSession();
    setFakeSession(session);
    waitForNextInputMock.mockReset();
    waitForNextInputMock.mockResolvedValueOnce(null);

    const { runGemini } = await import('./runGemini');

    await runGemini({ credentials });

    expect(session.bindProviderInputOutcomeProducer).toHaveBeenCalledTimes(1);
    expect(session.bindProviderInputOutcomeProducer).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'gemini',
      mode: 'acp',
      matchesCurrentSession: expect.any(Function),
    }));
  });

  it('confirms consumed pending rows when Gemini reports provider prompt acceptance', async () => {
    const session = createFakeSession();
    setFakeSession(session);
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'queued prompt text',
        mode: {
          permissionMode: 'safe-yolo',
          model: 'gemini-2.5-pro',
          originalUserMessage: 'visible user text',
          appendSystemPrompt: null,
          localId: 'local-accepted',
          replaySeedAllowed: true,
        },
        isolate: false,
        hash: 'mode-hash-1',
        maxUserMessageSeq: 42,
        userMessageLocalIds: ['local-accepted'],
        providerAcceptancePending: true,
      })
      .mockResolvedValueOnce(null);

    let resolvePrompt!: (outcome: AcpTurnOutcome) => void;
    const promptCompletion = new Promise<AcpTurnOutcome>((resolve) => {
      resolvePrompt = resolve;
    });
    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock.mockImplementationOnce(async (params) => {
      params.onProviderPromptAccepted?.();
      return await promptCompletion;
    });

    const { runGemini } = await import('./runGemini');

    const runPromise = runGemini({ credentials });
    try {
      await vi.waitFor(() => {
        expect(providerInputOutcomeObserverMock).toHaveBeenCalledTimes(1);
      });
      expect(session.bindProviderInputOutcomeProducer).toHaveBeenCalledWith(expect.objectContaining({
        providerId: 'gemini',
        mode: 'acp',
        matchesCurrentSession: expect.any(Function),
      }));
      expect(providerInputOutcomeObserverMock).toHaveBeenCalledWith({
        kind: 'accepted',
        localId: 'local-accepted',
        appliedModelId: 'gemini-2.5-pro',
      });
      expect(createStreamedTranscriptWriterMock.mock.results[0]?.value.setCommitProvenance).toHaveBeenCalledWith({
        kind: 'non_dependent',
        source: 'external',
      });
      expect(session.blockPendingMessageDelivery).not.toHaveBeenCalled();
    } finally {
      resolvePrompt({ kind: 'completed', stopReason: 'end_turn' });
      await runPromise;
    }
  });

  it('reports possible provider effect when the Gemini prompt response is lost', async () => {
    const session = createFakeSession();
    setFakeSession(session);
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'queued prompt text',
        mode: {
          permissionMode: 'safe-yolo',
          model: 'gemini-2.5-pro',
          originalUserMessage: 'visible user text',
          appendSystemPrompt: null,
          localId: 'local-rejected',
          replaySeedAllowed: true,
        },
        isolate: false,
        hash: 'mode-hash-1',
        maxUserMessageSeq: null,
        userMessageLocalIds: ['local-rejected'],
        providerAcceptancePending: true,
      })
      .mockResolvedValueOnce(null);

    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock.mockImplementationOnce(async (params) => {
      params.onProviderPromptAttemptStarted?.();
      params.onProviderPromptEffectMayHaveOccurred?.();
      throw new Error('Gemini prompt response was lost');
    });

    const { runGemini } = await import('./runGemini');

    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    expect(providerInputOutcomeObserverMock).toHaveBeenCalledWith({
      kind: 'effect_may_have_occurred',
      localId: 'local-rejected',
    });
    expect(session.blockPendingMessageDelivery).not.toHaveBeenCalled();
  });

  it('reports an exact pre-effect rejection when Gemini fails before invoking session/prompt', async () => {
    const session = createFakeSession();
    setFakeSession(session);
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'queued prompt text',
        mode: {
          permissionMode: 'safe-yolo',
          model: 'gemini-2.5-pro',
          originalUserMessage: 'visible user text',
          appendSystemPrompt: null,
          localId: 'local-runtime-unavailable',
          replaySeedAllowed: true,
        },
        isolate: false,
        hash: 'mode-hash-1',
        maxUserMessageSeq: 51,
        userMessageLocalIds: ['local-runtime-unavailable'],
        providerAcceptancePending: true,
      })
      .mockResolvedValueOnce(null);
    ensureGeminiAcpSessionMock.mockRejectedValueOnce(new Error('Gemini runtime unavailable'));

    const { runGemini } = await import('./runGemini');

    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    expect(sendGeminiPromptWithRetryMock).not.toHaveBeenCalled();
    expect(providerInputOutcomeObserverMock).toHaveBeenCalledWith({
      kind: 'rejected_before_effect',
      localId: 'local-runtime-unavailable',
      reason: 'runtime_disposed_before_delivery',
    });
  });

  it('stops the active Gemini provider and controller when cancellation journal admission fails', async () => {
    let state: import('@/api/types').AgentState = { requests: {}, completedRequests: {} };
    const session = Object.assign(createFakeSession(), {
      getAgentStateSnapshot: () => state,
      updateAgentState: async (updater: (current: import('@/api/types').AgentState) => import('@/api/types').AgentState) => { state = updater(state); },
      updateAgentStateRequestSettlement: async () => { throw Object.assign(new Error('journal disk full'), { code: 'ENOSPC' }); },
    });
    setFakeSession(session);
    const actualFactory = await vi.importActual<{ createProviderEnforcedPermissionHandler: PermissionHandlerFactory }>('@/agent/permissions/createProviderEnforcedPermissionHandler');
    let handler: ReturnType<PermissionHandlerFactory> | undefined;
    createProviderEnforcedPermissionHandlerMock.mockImplementationOnce((params) => {
      handler = actualFactory.createProviderEnforcedPermissionHandler(params);
      return handler;
    });
    let stoppedSignal: AbortSignal | undefined;
    sendGeminiPromptWithRetryMock.mockImplementationOnce(async () => {
      if (!handler) throw new Error('Expected real Gemini permission handler');
      const consumer = createSessionProviderInputConsumerMock.mock.results[0]!.value;
      stoppedSignal = vi.mocked(consumer.runProviderInputDispatch).mock.calls.at(-1)?.[0].abortSignal;
      const pending = handler.handleToolCall('gemini-stop', 'AskUserQuestion', {
        questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }],
      });
      const rejected = expect(pending).rejects.toThrow('Aborted by user');
      const abort = session.rpcHandlerManager.registerHandler.mock.calls.find(([name]) => name === 'abort')?.[1] as (() => Promise<void>) | undefined;
      if (!abort) throw new Error('Expected Gemini Stop RPC');
      await abort();
      await rejected;
      return { kind: 'aborted', stopReason: 'cancelled' };
    });
    const { runGemini } = await import('./runGemini');
    await runGemini({ credentials });
    expect(stoppedSignal?.aborted).toBe(true);
    expect(fakeBackend.cancel).toHaveBeenCalledWith('gemini-acp-session-1');
    expect(state.requests?.['gemini-stop']).toBeDefined();
    expect(state.completedRequests?.['gemini-stop']).toBeUndefined();
  });

  it.each([
    { cancelOutcome: 'completed', overlapping: false, shutdown: false, transportFails: false },
    { cancelOutcome: 'completed', overlapping: true, shutdown: false, transportFails: false },
    { cancelOutcome: 'failed', overlapping: true, shutdown: false, transportFails: false },
    { cancelOutcome: 'completed', overlapping: true, shutdown: true, transportFails: false },
    { cancelOutcome: 'completed', overlapping: true, shutdown: false, transportFails: true },
  ] as const)('parks Gemini input until Stop cancellation has $cancelOutcome (overlapping: $overlapping, shutdown: $shutdown, transportFails: $transportFails)', async ({ cancelOutcome, overlapping, shutdown, transportFails }) => {
    const actualConsumerModule = await vi.importActual<
      typeof import('@/agent/runtime/sessionInput/SessionProviderInputConsumer')
    >('@/agent/runtime/sessionInput/SessionProviderInputConsumer');
    const actualPromptModule = await vi.importActual<typeof import('./runtime/sendGeminiPromptWithRetry')>(
      './runtime/sendGeminiPromptWithRetry',
    );
    const actualPermissions = await vi.importActual<
      typeof import('@/agent/permissions/createProviderEnforcedPermissionHandler')
    >('@/agent/permissions/createProviderEnforcedPermissionHandler');
    const actualTranscript = await vi.importActual<typeof import('@/api/session/streamedTranscriptWriter')>(
      '@/api/session/streamedTranscriptWriter',
    );
    const actualTranscriptPort = await vi.importActual<typeof import('@/api/session/createCurrentSessionTranscriptPort')>(
      '@/api/session/createCurrentSessionTranscriptPort',
    );
    const { createCurrentSessionTranscriptPort } = await import('@/api/session/createCurrentSessionTranscriptPort');
    vi.mocked(createCurrentSessionTranscriptPort).mockImplementationOnce(actualTranscriptPort.createCurrentSessionTranscriptPort);
    createProviderEnforcedPermissionHandlerMock.mockImplementationOnce(actualPermissions.createProviderEnforcedPermissionHandler);
    let transcriptWriter!: ReturnType<typeof actualTranscript.createStreamedTranscriptWriter>;
    createStreamedTranscriptWriterMock.mockImplementationOnce((options) => {
      transcriptWriter = actualTranscript.createStreamedTranscriptWriter(options);
      return transcriptWriter;
    });
    const permissionSession = new FakePermissionSession();
    // Session state writes and transcript commits are the server transport boundary.
    const session = Object.assign(getFakeSession(), {
      getAgentStateSnapshot: permissionSession.getAgentStateSnapshot.bind(permissionSession),
      updateAgentState: permissionSession.updateAgentState.bind(permissionSession),
      sendAgentMessageCommitted: vi.fn(async () => undefined),
    });
    const mode: GeminiMode = {
      permissionMode: 'safe-yolo',
      model: 'gemini-2.5-pro',
      originalUserMessage: 'active prompt',
      appendSystemPrompt: null,
      localId: 'local-stop-active',
      replaySeedAllowed: true,
    };
    let consumerOptions!: SessionProviderInputConsumerOptions<GeminiMode, string>;
    let inputWait!: MockInstance<SessionProviderInputConsumer<GeminiMode, string>['waitForNextInput']>;
    let actualConsumer!: GeminiInputConsumer;
    createSessionProviderInputConsumerMock.mockImplementationOnce((options) => {
      consumerOptions = options;
      const consumer = actualConsumerModule.createSessionProviderInputConsumer(options);
      actualConsumer = consumer;
      inputWait = vi.spyOn(consumer, 'waitForNextInput');
      options.messageQueue.push('active prompt', mode);
      return consumer;
    });
    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock.mockImplementation(actualPromptModule.sendGeminiPromptWithRetry);

    let finishResponse!: (outcome: AcpTurnOutcome) => void;
    const response = new Promise<AcpTurnOutcome>((resolve) => { finishResponse = resolve; });
    let responseStarted!: () => void;
    const responseReady = new Promise<void>((resolve) => { responseStarted = resolve; });
    fakeBackend.waitForResponseComplete.mockImplementationOnce(() => {
        responseStarted();
        return response;
      });
    if (!shutdown) fakeBackend.waitForResponseComplete.mockImplementationOnce(async () => {
        void actualConsumer.closeProviderInputAdmissionAndWaitForDispatches();
        return { kind: 'completed', stopReason: 'end_turn' };
      });
    let releaseCancel!: () => void;
    const cancellation = new Promise<void>((resolve) => { releaseCancel = resolve; });
    let cancelStarted!: () => void;
    const cancellationStarted = new Promise<void>((resolve) => { cancelStarted = resolve; });
    // ACP settles the active response before its external cancellation finishes.
    fakeBackend.cancel.mockImplementationOnce(async () => {
      finishResponse({ kind: 'aborted', stopReason: 'cancelled' });
      cancelStarted();
      await cancellation;
      if (cancelOutcome === 'failed') throw new Error('cancel failed');
    });

    const { runGemini } = await import('./runGemini');
    const runPromise = runGemini({ credentials });
    await Promise.race([responseReady, runPromise]);
    const abortHandler = session.rpcHandlerManager.registerHandler.mock.calls.find(
      ([name]) => name === 'abort',
    )?.[1] as () => Promise<boolean>;
    if (transportFails) {
      session.flush.mockRejectedValueOnce(new Error('session flush transport unavailable'));
      session.sendAgentMessageCommitted.mockRejectedValue(new Error('transcript commit transport unavailable'));
      transcriptWriter.appendThinkingDelta('thinking interrupted by Stop');
    }
    const firstStop = abortHandler();
    const overlappingStop = overlapping ? abortHandler() : firstStop;
    const exitRequest = shutdown ? createGeminiTerminalUiMock.mock.calls[0]?.[0].onExit() : undefined;
    await cancellationStarted;
    if (!shutdown) consumerOptions.messageQueue.push('follow-up prompt', { ...mode, localId: 'local-after-stop' });
    // Let the response unwind without depending on timers, which the defective loop starves.
    for (let microtask = 0; microtask < 200; microtask += 1) await Promise.resolve();
    const inputWaitsDuringCancellation = inputWait.mock.calls.length - 1;
    const sentBeforeCancellationSettled = fakeBackend.sendPromptWithEvidence.mock.calls.length;
    const disposedBeforeCancellationSettled = fakeBackend.dispose.mock.calls.length;
    releaseCancel();
    const stopResults = await Promise.all([firstStop, overlappingStop]);
    await exitRequest;
    await runPromise;

    expect(inputWaitsDuringCancellation).toBe(0);
    expect(sentBeforeCancellationSettled).toBe(1);
    expect(disposedBeforeCancellationSettled).toBe(0);
    expect(stopResults).toEqual([cancelOutcome === 'completed', cancelOutcome === 'completed']);
    expect(fakeBackend.cancel).toHaveBeenCalledTimes(1);
    if (!shutdown) expect(fakeBackend.sendPromptWithEvidence).toHaveBeenLastCalledWith(
      'gemini-acp-session-1', expect.stringContaining('follow-up prompt'),
    );
    expect(await abortHandler()).toBe(false);
    expect(session.close).toHaveBeenCalled();
    expect(fakeBackend.dispose).toHaveBeenCalled();
    if (transportFails) {
      expect(session.sendAgentMessageCommitted).toHaveBeenCalledWith(
        'gemini', { type: 'thinking', text: 'thinking interrupted by Stop' },
        expect.objectContaining({ meta: expect.objectContaining({
          happierStreamSegmentV1: expect.objectContaining({ segmentKind: 'thinking', segmentState: 'interrupted' }),
        }) }),
      );
      const { logger } = await import('@/ui/logger');
      expect(logger.infoFile).toHaveBeenCalledWith(
        expect.any(String), expect.objectContaining({ kind: 'thinking', state: 'interrupted', textLength: 28 }),
      );
    }
  });

  it.each(['online', 'reconnected'] as const)('stops an admission and a later Gemini turn after %s startup', async (connection) => {
    const initialSession = createFakeSession();
    const session = connection === 'online' ? initialSession : createFakeSession();
    setFakeSession(initialSession);
    const stop = async (): Promise<unknown> => {
      const handler = session.rpcHandlerManager.registerHandler.mock.calls.find(([name]) => name === 'abort')?.[1];
      if (!handler) throw new Error('Expected Gemini Stop RPC');
      return handler();
    };
    const { initializeBackendRunSession } = await import('@/agent/runtime/initializeBackendRunSession');
    vi.mocked(initializeBackendRunSession).mockImplementationOnce(async ({ onSessionSwap }) => ({
      session: initialSession as unknown as import('@/api/session/sessionClient').ApiSessionClient,
      reconnectionHandle: null,
      reportedSessionId: connection === 'online' ? session.sessionId : null,
      attachedToExistingSession: false,
      hasPendingFirstInput: true,
      commitPendingFirstInputAfterRuntimeReady: async (signal, options) => {
        if (connection === 'reconnected') {
          await onSessionSwap?.(session as unknown as import('@/api/session/sessionClient').ApiSessionClient);
        }
        expect(await stop()).toBe(true);
        expect(options?.stopSignal.aborted).toBe(true);
        expect(signal?.aborted).toBe(false);
      },
    }));
    waitForNextInputMock.mockReset().mockResolvedValueOnce({
      message: 'Later prompt',
      mode: { permissionMode: 'safe-yolo', model: 'gemini-2.5-pro', originalUserMessage: 'Later prompt',
        appendSystemPrompt: null, localId: 'later-input', replaySeedAllowed: true },
      isolate: false,
      hash: 'later-mode',
    }).mockResolvedValueOnce(null);
    sendGeminiPromptWithRetryMock.mockImplementationOnce(async () => {
      expect(await stop()).toBe(true);
      return { kind: 'aborted', stopReason: 'cancelled' };
    });
    const { runGemini } = await import('./runGemini');
    await runGemini({ credentials });
    expect(fakeBackend.cancel).toHaveBeenCalledWith('gemini-acp-session-1');
    expect(await stop()).toBe(false);
  });

  it('ignores stale abort requests after a cancelled Gemini turn so later pending input can run', async () => {
    const firstMode: GeminiMode = {
      permissionMode: 'safe-yolo',
      model: 'gemini-2.5-pro',
      originalUserMessage: 'cancelled visible text',
      appendSystemPrompt: null,
      localId: 'local-cancelled',
      replaySeedAllowed: true,
    };
    const secondMode: GeminiMode = {
      ...firstMode,
      originalUserMessage: 'follow-up visible text',
      localId: 'local-follow-up',
    };

    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'cancelled prompt text',
        mode: firstMode,
        isolate: false,
        hash: 'mode-hash-1',
      })
      .mockImplementationOnce(async () => {
        const abortHandler = getFakeSession().rpcHandlerManager.registerHandler.mock.calls.find(
          ([name]) => name === 'abort',
        )?.[1] as (() => Promise<void>) | undefined;
        if (!abortHandler) {
          throw new Error('Expected Gemini abort handler to be registered');
        }
        await abortHandler();
        return {
          message: 'follow-up prompt text',
          mode: secondMode,
          isolate: false,
          hash: 'mode-hash-1',
        };
      })
      .mockResolvedValueOnce(null);

    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock
      .mockResolvedValueOnce({ kind: 'aborted', stopReason: 'cancelled' })
      .mockResolvedValueOnce({ kind: 'completed', stopReason: 'end_turn' });

    const { runGemini } = await import('./runGemini');

    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    expect(sendGeminiPromptWithRetryMock).toHaveBeenCalledTimes(2);
    expect(sendGeminiPromptWithRetryMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ prompt: expect.stringContaining('cancelled prompt text') }),
    );
    expect(sendGeminiPromptWithRetryMock.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ prompt: expect.stringContaining('follow-up prompt text') }),
    );
    expect(surfacePrimarySessionRuntimeIssueMock).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'cancelled', provider: 'gemini' }),
    );
    expect(fakeBackend.cancel).not.toHaveBeenCalled();
  });

  it.each(['steer_now', 'steer_if_active'] as const)('handles %s without interrupting the active Gemini turn', async (kind) => {
    const session = createFakeSession();
    setFakeSession(session);
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'initial active prompt',
        mode: {
          permissionMode: 'safe-yolo',
          model: 'gemini-2.5-pro',
          originalUserMessage: 'initial active prompt',
          appendSystemPrompt: null,
          localId: 'local-initial-active',
          replaySeedAllowed: true,
        },
        isolate: false,
        hash: 'mode-hash-1',
      })
      .mockImplementationOnce(async () => {
        const queue = createSessionProviderInputConsumerMock.mock.calls[0]?.[0].messageQueue;
        if (kind === 'steer_if_active') {
          expect(queue?.size()).toBe(0);
          return null;
        }
        expect(queue?.size()).toBe(1);
        return queue ? await queue.waitForMessagesAndGetAsString() : null;
      })
      .mockResolvedValueOnce(null);

    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock.mockImplementationOnce(async () => {
      const onUserMessage = session.onUserMessage.mock.calls[0]?.[0] as
        | ((message: unknown, info: unknown) => void)
        | undefined;
      if (!onUserMessage) {
        throw new Error('Expected Gemini onUserMessage handler to be registered');
      }
      onUserMessage({
        content: { text: 'exact active steer' },
        meta: {},
        localId: 'local-gemini-steer',
      }, {
        seq: 52,
        pendingProviderAction: 'steer',
        pendingRequestedAction: { v: 1, kind },
        providerAcceptancePending: true,
      });
      return { kind: 'completed', stopReason: 'end_turn' };
    });

    const { runGemini } = await import('./runGemini');
    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    if (kind === 'steer_if_active') {
      expect(providerInputOutcomeObserverMock).toHaveBeenCalledWith({
        kind: 'rejected_before_effect', localId: 'local-gemini-steer', reason: 'steering_unavailable',
      });
      expect(fakeBackend.cancel).not.toHaveBeenCalled();
      return;
    }
    expect(sendGeminiPromptWithRetryMock.mock.calls[1]?.[0]).toMatchObject({
      prompt: expect.stringContaining('exact active steer'),
    });
    expect(fakeBackend.cancel).not.toHaveBeenCalled();
    expect(providerInputOutcomeObserverMock).not.toHaveBeenCalledWith(expect.objectContaining({
      kind: 'rejected_before_effect', localId: 'local-gemini-steer',
    }));
    expect(session.blockPendingMessageDelivery).not.toHaveBeenCalled();
  });

  it('reports an exact interrupt-and-send input as rejected when cancellation fails before enqueue', async () => {
    const session = createFakeSession();
    setFakeSession(session);
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'initial active prompt',
        mode: {
          permissionMode: 'safe-yolo',
          model: 'gemini-2.5-pro',
          originalUserMessage: 'initial active prompt',
          appendSystemPrompt: null,
          localId: 'local-initial-active',
          replaySeedAllowed: true,
        },
        isolate: false,
        hash: 'mode-hash-1',
      })
      .mockResolvedValueOnce(null);
    fakeBackend.cancel.mockRejectedValueOnce(new Error('cancel failed'));

    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock.mockImplementationOnce(async () => {
      const onUserMessage = session.onUserMessage.mock.calls[0]?.[0] as
        | ((message: unknown, info: unknown) => void)
        | undefined;
      if (!onUserMessage) {
        throw new Error('Expected Gemini onUserMessage handler to be registered');
      }
      onUserMessage({
        content: { text: 'exact failed interrupt message' },
        meta: {},
        localId: 'local-gemini-failed-interrupt',
      }, {
        seq: 54,
        pendingProviderAction: 'interrupt_and_send',
        providerAcceptancePending: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { kind: 'aborted', stopReason: 'cancelled' };
    });

    const { runGemini } = await import('./runGemini');
    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    expect(providerInputOutcomeObserverMock).toHaveBeenCalledWith({
      kind: 'rejected_before_effect',
      localId: 'local-gemini-failed-interrupt',
      reason: 'provider_rejected_before_acceptance',
    });
    expect(session.blockPendingMessageDelivery).not.toHaveBeenCalled();
  });

  it('cancels the active Gemini turn before admitting an exact interrupt-and-send message', async () => {
    const session = createFakeSession();
    setFakeSession(session);
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'initial active prompt',
        mode: {
          permissionMode: 'safe-yolo',
          model: 'gemini-2.5-pro',
          originalUserMessage: 'initial active prompt',
          appendSystemPrompt: null,
          localId: 'local-initial-active',
          replaySeedAllowed: true,
        },
        isolate: false,
        hash: 'mode-hash-1',
      })
      .mockImplementationOnce(async () => {
        const consumerOptions = createSessionProviderInputConsumerMock.mock.calls[0]?.[0];
        const batch = await consumerOptions?.messageQueue.waitForMessagesAndGetAsString();
        return batch ?? null;
      })
      .mockResolvedValueOnce(null);

    let releaseCancel!: () => void;
    const cancelSettled = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    fakeBackend.cancel.mockImplementationOnce(async () => {
      await cancelSettled;
    });

    let queuedBeforeCancelSettled = false;
    let handoffSettledBeforeCancel = false;
    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock
      .mockImplementationOnce(async () => {
        const onUserMessage = session.onUserMessage.mock.calls[0]?.[0] as
          | ((message: unknown, info: unknown) => void)
          | undefined;
        if (!onUserMessage) {
          throw new Error('Expected Gemini onUserMessage handler to be registered');
        }
        const handoff = onUserMessage({
          content: { text: 'exact Gemini interrupt message' },
          meta: {},
          localId: 'local-gemini-exact-interrupt',
        }, {
          seq: 51,
          pendingProviderAction: 'interrupt_and_send',
          providerAcceptancePending: true,
        });
        let handoffSettled = false;
        const observedHandoff = Promise.resolve(handoff).then(() => {
          handoffSettled = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        const consumerOptions = createSessionProviderInputConsumerMock.mock.calls[0]?.[0];
        queuedBeforeCancelSettled = (consumerOptions?.messageQueue.size() ?? 0) > 0;
        handoffSettledBeforeCancel = handoffSettled;
        releaseCancel();
        await observedHandoff;
        return { kind: 'aborted', stopReason: 'cancelled' };
      })
      .mockResolvedValueOnce({ kind: 'completed', stopReason: 'end_turn' });

    const { runGemini } = await import('./runGemini');
    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    expect(fakeBackend.cancel).toHaveBeenCalledTimes(1);
    expect(queuedBeforeCancelSettled).toBe(false);
    expect(handoffSettledBeforeCancel).toBe(false);
    expect(sendGeminiPromptWithRetryMock).toHaveBeenCalledTimes(2);
    expect(sendGeminiPromptWithRetryMock.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ prompt: expect.stringContaining('exact Gemini interrupt message') }),
    );
    expect(session.blockPendingMessageDelivery).not.toHaveBeenCalled();
  });
  it('retires the replay seed once Gemini accepted the prompt even when that turn then aborts', async () => {
    setFakeSession(createFakeSession());

    const seedPrefix = '<<replay-seed-carry-over>>\n';
    const settlements: Array<ReturnType<typeof vi.fn>> = [];
    let seedLive = true;
    // Mirrors the real owner: a live seed is prefixed onto the prompt and retires only when
    // its own settlement runs, so a re-prefixed follow-up is the observable double-delivery.
    const resolveWithLiveSeed = async (opts: { text: string; didBootstrap: boolean }) => {
      if (!seedLive) return { text: opts.text, didBootstrap: true, seedApplied: false };
      const settle = vi.fn(async () => {
        seedLive = false;
      });
      settlements.push(settle);
      return {
        text: `${seedPrefix}${opts.text}`,
        didBootstrap: true,
        seedApplied: true,
        settleReplaySeedOnProviderAcceptance: settle,
      };
    };
    resolveGeminiQueuedPromptWithReplaySeedMock
      .mockImplementationOnce(resolveWithLiveSeed)
      .mockImplementationOnce(resolveWithLiveSeed);

    const mode: GeminiMode = {
      permissionMode: 'safe-yolo',
      model: 'gemini-2.5-pro',
      originalUserMessage: 'seeded visible text',
      appendSystemPrompt: null,
      localId: 'local-seeded',
      replaySeedAllowed: true,
    };
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'seeded prompt text',
        mode,
        isolate: false,
        hash: 'mode-hash-1',
        userMessageLocalIds: ['local-seeded'],
        providerAcceptancePending: true,
      })
      .mockResolvedValueOnce({
        message: 'follow-up prompt text',
        mode: { ...mode, localId: 'local-follow-up' },
        isolate: false,
        hash: 'mode-hash-1',
        userMessageLocalIds: ['local-follow-up'],
        providerAcceptancePending: true,
      })
      .mockResolvedValueOnce(null);

    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock
      .mockImplementationOnce(async (params) => {
        params.onProviderPromptAttemptStarted?.();
        // Gemini accepted the seeded prompt; the turn is aborted only afterwards.
        params.onProviderPromptAccepted?.();
        const abortError = new Error('Aborted by user');
        abortError.name = 'AbortError';
        throw abortError;
      })
      .mockImplementationOnce(async (params) => {
        params.onProviderPromptAccepted?.();
        return { kind: 'completed', stopReason: 'end_turn' };
      });

    const { runGemini } = await import('./runGemini');
    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    expect(settlements).toHaveLength(1);
    expect(settlements[0]).toHaveBeenCalledTimes(1);
    expect(sendGeminiPromptWithRetryMock).toHaveBeenCalledTimes(2);
    expect(sendGeminiPromptWithRetryMock.mock.calls[0]?.[0]?.prompt).toContain(seedPrefix);
    expect(sendGeminiPromptWithRetryMock.mock.calls[1]?.[0]?.prompt).not.toContain(seedPrefix);
  });

  it('keeps the replay seed live when the Gemini send fails before confirming delivery', async () => {
    setFakeSession(createFakeSession());

    const seedPrefix = '<<replay-seed-carry-over>>\n';
    const settlements: Array<ReturnType<typeof vi.fn>> = [];
    let seedLive = true;
    // Mirrors the real owner: a live seed is prefixed onto the prompt and retires only when
    // its own settlement runs, so a re-prefixed follow-up is the observable double-delivery.
    const resolveWithLiveSeed = async (opts: { text: string; didBootstrap: boolean }) => {
      if (!seedLive) return { text: opts.text, didBootstrap: true, seedApplied: false };
      const settle = vi.fn(async () => {
        seedLive = false;
      });
      settlements.push(settle);
      return {
        text: `${seedPrefix}${opts.text}`,
        didBootstrap: true,
        seedApplied: true,
        settleReplaySeedOnProviderAcceptance: settle,
      };
    };
    resolveGeminiQueuedPromptWithReplaySeedMock
      .mockImplementationOnce(resolveWithLiveSeed)
      .mockImplementationOnce(resolveWithLiveSeed);

    const mode: GeminiMode = {
      permissionMode: 'safe-yolo',
      model: 'gemini-2.5-pro',
      originalUserMessage: 'seeded visible text',
      appendSystemPrompt: null,
      localId: 'local-undelivered',
      replaySeedAllowed: true,
    };
    waitForNextInputMock.mockReset();
    waitForNextInputMock
      .mockResolvedValueOnce({
        message: 'seeded prompt text',
        mode,
        isolate: false,
        hash: 'mode-hash-1',
        userMessageLocalIds: ['local-undelivered'],
        providerAcceptancePending: true,
      })
      .mockResolvedValueOnce({
        message: 'retry prompt text',
        mode: { ...mode, localId: 'local-retry' },
        isolate: false,
        hash: 'mode-hash-1',
        userMessageLocalIds: ['local-retry'],
        providerAcceptancePending: true,
      })
      .mockResolvedValueOnce(null);

    sendGeminiPromptWithRetryMock.mockReset();
    sendGeminiPromptWithRetryMock
      .mockImplementationOnce(async () => {
        // No acceptance signal: delivery is unproven, so the seed must survive.
        throw new Error('gemini session/prompt failed');
      })
      .mockImplementationOnce(async (params) => {
        params.onProviderPromptAccepted?.();
        return { kind: 'completed', stopReason: 'end_turn' };
      });

    const { runGemini } = await import('./runGemini');
    await expect(runGemini({ credentials })).resolves.toBeUndefined();

    expect(settlements).toHaveLength(2);
    expect(settlements[0]).not.toHaveBeenCalled();
    expect(settlements[1]).toHaveBeenCalledTimes(1);
    expect(sendGeminiPromptWithRetryMock).toHaveBeenCalledTimes(2);
    expect(sendGeminiPromptWithRetryMock.mock.calls[1]?.[0]?.prompt).toContain(seedPrefix);
  });
});
