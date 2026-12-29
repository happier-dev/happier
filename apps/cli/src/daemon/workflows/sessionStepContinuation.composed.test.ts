import { EventEmitter } from 'node:events';
import { applyDaemonUsageLimitRecoveryMutation } from '../connectedServices/usageLimitRecovery/applyDaemonUsageLimitRecoveryMutation';
import { createSessionInputUsageLimitRecovery } from '../connectedServices/usageLimitRecovery/sessionInputUsageLimitRecovery';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import {
  accountSettingsParse, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountScopedCryptoMaterialSnapshotV1, prepareWorkflowRunDataKeyV1, type AvailableAutomationAccountEncryptionV1,
} from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import {
  openWorkflowCheckpointStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { encodeBase64, encrypt } from '@/api/encryption';
import { continueSessionAfterUsageLimitReset } from '../connectedServices/continuation/continueSessionAfterUsageLimitReset';
import { routeSessionUsageLimitRecoveryCheckNow } from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryControlRouter';
import { SessionMessageContentSchema, UserMessageSchema } from '@/api/types';
import type { enqueuePendingQueueV2MessageViaHttp } from '@/api/session/pendingQueueV2Transport';
import { createSessionUsageLimitRecoveryRuntime } from '@/session/usageLimitRecoveryControls/createSessionUsageLimitRecoveryRuntime';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { readRuntimeAuthRecoveryTranscriptLine } from '../connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryProjection';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createRuntimeAuthRecoverySchedulerForDaemon } from '../connectedServices/runtimeAuth/createRuntimeAuthRecoverySchedulerForDaemon';
import type { ConnectedServiceRuntimeFailureClassification } from '../connectedServices/runtimeAuth/types';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { cancelSessionInput } from '@/session/services/cancelSessionInput';
import { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';
import { DurableWorkflowCoordinatorStore } from './production';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createEncryptedWorkflowRunKeyCensusFixture, createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { createWorkflowSessionStepExecutor } from './sessionStepExecutor';
import { observeWorkflowSessionInputResult, type ReadWorkflowSessionInputContinuation } from './stepExecution';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

const socketBoundary = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/api/session/sockets', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/session/sockets')>(),
  createSessionScopedSocket: socketBoundary.create,
  createSessionScopedSocketConnection: () => {
    const socket = socketBoundary.create();
    return { socket, transport: createSocketTransportAdapter(socket) };
  },
}));

afterEach(() => vi.restoreAllMocks());

const sessionId = 'c' + 'a'.repeat(24);
const recoverySecret = new Uint8Array(32).fill(7);
const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget }, blocks: [
  { kind: 'step', id: 'first', document: { text: 'Do the first job', references: [], attachments: [] },
    input: [], result: { kind: 'text' } },
  { kind: 'step', id: 'second', document: { text: 'Use the first answer', references: [], attachments: [] },
    input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }], result: { kind: 'text' } },
] };
const quota = SessionRuntimeIssueV1Schema.parse({
  v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 10,
  usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'switch_account' },
});

const classification: ConnectedServiceRuntimeFailureClassification = {
  kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex', groupId: 'pool', profileId: 'first',
  resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error',
};

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const rootRecordId = 'b95e5f04-4eaf-4e84-9582-fcd175cd5902';
const accountId = 'account-1';
const authorization = { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } as const;

async function createPersistedWorkflow(encrypted: boolean, definition: WorkflowDefinitionV1) {
  const { machineId } = workspace;
  const plainCensus = createPlainWorkflowRunKeyCensusFixture({ runId, accountId });
  const randomBytes = (length: number) => new Uint8Array(length).fill(5);
  const material = encrypted ? createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret: recoverySecret, contentRoot: deriveAccountContentRootV2(recoverySecret) },
  }) : undefined;
  const accountEncryption: AvailableAutomationAccountEncryptionV1 = material
    ? { kind: 'available', witness: { mode: 'e2ee', version: 1,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, material }
    : { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
  const census = material ? await createEncryptedWorkflowRunKeyCensusFixture({
    runId, accountId, witness: accountEncryption.witness, recoverySecret, randomBytes,
  }) : plainCensus;
  const { runCrypto, recipientKeyEnvelopes } = await prepareWorkflowRunDataKeyV1({
    accountId, encryption: accountEncryption, census, randomBytes,
  });
  const crypto = runCrypto.mode === 'plain' ? runCrypto : { ...runCrypto, randomBytes };
  const ownerEnvelope = recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
  const checkpointBinding = { v: 1, purpose: 'checkpoint', accountId, runId } as const;
  const seal = serializeWorkflowStoredContentEnvelopeV1;
  const home = createWorkflowRunStorageTestkit({ runId, machineId, accountId, origin: { kind: 'direct' },
    keyCensus: { ...census, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope },
    acceptedEnvelope: seal(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...crypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: { definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0,
        metadata: null, frozenChildren: {}, source: { kind: 'inline' }, inputs: {}, machineId,
        executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, authorization,
        workspaceTarget: { project: workspace },
        materializedLeaves: definition.blocks.map(block => ({ sourceKey: '$root', blockId: block.id,
          kind: 'step', authoredWorkspace: { kind: 'inherit' }, selection: definition.defaults,
          executionTarget: { kind: 'session' } })),
      },
    })),
  });
  await home.execute({ operation: 'initialize', runId, expectedRevision: 0, rootLifecycle: 'running',
    checkpointEnvelope: seal(sealWorkflowCheckpointStoredEnvelopeV1({ ...crypto, binding: checkpointBinding,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '1',
        frontier: { nextBlockOrdinal: 0, paused: false } },
    })),
    rootInvocation: { id: rootRecordId, contentEnvelope: seal(sealWorkflowProgressStoredEnvelopeV1({ ...crypto,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootRecordId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: rootRecordId },
    })) },
  });
  const reopen = async () => {
    const opened = openWorkflowCheckpointStoredEnvelopeV1({ ...crypto, binding: checkpointBinding,
      envelope: parseWorkflowStoredContentEnvelopeV1(home.checkpointEnvelope()) });
    if (opened.kind !== 'available') throw new Error('Expected the persisted Workflow checkpoint');
    return await DurableWorkflowCoordinatorStore.load({ accountId, runId, rootRecordId, machineId, parentAttempt: 0,
      storage: home, encryption: { witness: accountEncryption.witness, runCrypto }, checkpoint: opened.content,
      revision: home.run().revision, definition, authoredDefinition: definition });
  };
  return { home, reopen, accountEncryption };
}

async function createWorkflow({
  local = true, failFirst = true, durable = false, encrypted = false, refuseBeforeAcceptance = false,
  timeoutMs = 0, restrictedGuest = false, nested = false, hasPool = local, initialIssue = quota,
  continuedStatus = 'completed' as 'completed' | 'in_progress',
} = {}) {
  const authored = timeoutMs ? { ...definition, blocks: definition.blocks.map(block =>
    block.kind === 'step' && block.id === 'first' ? { ...block, timeoutMs } : block) } : definition;
  const activeServerDir = await mkdtemp(join(tmpdir(), 'workflow-pool-'));
  const processSource = {};
  let waitingForReport = Promise.withResolvers<string>();
  const open = () => createRuntimeAuthRecoverySchedulerForDaemon({
    activeServerDir, nowMs: () => 1_000,
    readInputReportSource: candidate => hasPool && candidate === sessionId ? processSource : null,
    subscribeInputReportSource: candidate => {
      waitingForReport.resolve(candidate);
      return () => {};
    },
    recover: async () => ({ status: 'pool_used_up' }),
  });
  let scheduler = open();
  onTestFinished(async () => {
    scheduler.dispose();
    await rm(activeServerDir, { recursive: true, force: true });
  });
  const store = createInMemoryWorkflowCoordinatorStore();
  const persisted = durable ? await createPersistedWorkflow(encrypted, authored) : undefined;
  const credentials = { token: restrictedGuest ? 'restricted-guest' : 'token', encryption: encrypted ? { type: 'legacy' as const, secret: recoverySecret } : null };
  const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
  let nativeMetadata = createTestMetadata({ flavor: 'codex', machineId: workspace.machineId, path: workspace.directory });
  let nativeIssue: typeof quota | undefined;
  let nativeContinuationId: string | undefined;
  let nativeRunnerRunning = !hasPool;
  const nativeChanges = new EventEmitter();
  const nativeRawSession = () => createSessionRecordFixture({
    id: sessionId, active: nativeRunnerRunning, encryptionMode: 'plain', metadata: JSON.stringify(nativeMetadata),
    latestTurnId: nativeIssue?.agentTurnId ?? 'turn-1', latestTurnStatus: 'failed', lastRuntimeIssue: nativeIssue,
  });
  const nativeRunner = hasPool ? undefined : createSessionUsageLimitRecoveryRuntime({
    sessionId, currentMachineId: workspace.machineId, getMetadata: () => nativeMetadata,
    updateMetadata: async update => {
      nativeMetadata = update(nativeMetadata);
      nativeChanges.emit('updated');
    },
    readContext: async () => ({ credentials, rawSession: nativeRawSession(), mode: 'plain', ctx: null, metadata: nativeMetadata }),
    runRequest: async operation => await operation(),
    isFeatureEnabled: async () => true,
    getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }),
    readNativeReadiness: async () => ({ ok: true, status: 'ready' }),
  });
  onTestFinished(() => nativeRunner?.dispose());
  const sockets = new Set<EventEmitter>();
  const sent: { localId: string; text: string }[] = [];
  const stopped: string[] = [];
  const inputs = new Map<string, { seq: number; status: 'completed' | 'failed' | 'in_progress' | 'cancelled';
    text: string; createdAt: number; issue?: typeof quota }>();
  let reading = Promise.withResolvers<string>();
  const awaitingFirstRelease = (id: string) => refuseBeforeAcceptance && id === sent[0]?.localId
    && inputs.get(id)?.status === 'failed' && !inputs.get(id)?.issue;
  const questions: string[] = [];
  const addInput = (localId: string, status: 'completed' | 'failed' | 'in_progress', text = '') => {
    const previous = inputs.get(localId);
    const seq = previous?.seq ?? inputs.size * 5 + 1;
    const createdAt = previous && !awaitingFirstRelease(localId) ? previous.createdAt : timeoutMs ? Date.now() : seq;
    inputs.set(localId, { seq, status, text, createdAt });
    return createdAt;
  };
  const reportFailure = async (inputLocalId: string, profileId = 'first',
    groupId = classification.groupId) => {
    const issue = inputs.get(inputLocalId)?.issue ?? quota;
    const rejectedInput = awaitingFirstRelease(inputLocalId) ? { localId: inputLocalId, occurredAt: issue.occurredAt } : undefined;
    const report = await scheduler.beginClassifiedFailure({
      sessionId, inputLocalId, reportId: `${inputLocalId}:${issue.occurredAt}`,
      classification: { ...classification, profileId, groupId, ...(rejectedInput ? { rejectedInput }
        : { runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(issue) }),
      },
      usageLimitContinuation: groupId === classification.groupId
        && (inputLocalId !== sent[0].localId || inputs.get(inputLocalId)?.issue !== undefined),
    });
    if (!report.attemptId) throw new Error('Expected the pool recovery to be admitted');
    return report.attemptId;
  };
  const reserveContinuation = async (inputLocalId: string, localId: string, existingAttemptId?: string) => {
    const profileId = inputLocalId === sent[0].localId && !inputs.get(inputLocalId)?.issue ? 'first' : 'second';
    const attemptId = existingAttemptId ?? await reportFailure(inputLocalId, profileId);
    expect(await scheduler.recordInputContinuation({ sessionId, attemptId, localId })).toBe(true);
    return async (status: Parameters<typeof addInput>[1], text?: string) => {
      const createdAt = addInput(localId, status, text);
      await scheduler.markAwaitingProviderOutcomeProofByKey({ sessionId, serviceId: classification.serviceId,
        profileId, groupId: classification.groupId, expectedAttemptId: attemptId, result: { status: 'continuation_enqueued' } });
      return createdAt;
    };
  };
  const admitContinuation = async (inputLocalId: string, localId: string, status: Parameters<typeof addInput>[1], text?: string) =>
    await (await reserveContinuation(inputLocalId, localId))(status, text);
  const settleRecovery = async (inputLocalId: string, preservePoolWait: boolean,
    profileId = classification.profileId, groupId = classification.groupId) => {
    const expectedAttemptId = await reportFailure(inputLocalId, profileId, groupId);
    await scheduler.settleResultByKey({ sessionId, serviceId: classification.serviceId,
      profileId, groupId, expectedAttemptId,
      result: { status: 'pool_used_up' }, classificationResetsAtMs: null,
      classificationFailureKind: 'usage_limit', preservePoolWait });
    return expectedAttemptId;
  };
  socketBoundary.create.mockImplementation(() => {
    const socket = Object.assign(new EventEmitter(), {
      connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
    });
    sockets.add(socket);
    return socket;
  });
  const finishInput = (localId: string, text: string) => {
    addInput(localId, 'completed', text);
    for (const socket of sockets) socket.emit('connect');
  };
  const failAcceptedInput = (localId: string) => {
    const input = inputs.get(localId)!;
    input.status = 'failed';
    input.issue = { ...quota, occurredAt: quota.occurredAt + 1 };
    for (const socket of sockets) socket.emit('connect');
  };
  const stageNativeMutation: Parameters<typeof routeSessionUsageLimitRecoveryCheckNow>[0]['stageUsageLimitRecoveryMutation'] =
    async mutation => {
      nativeMetadata = createTestMetadata({ ...applyDaemonUsageLimitRecoveryMutation(nativeMetadata, mutation) });
      nativeChanges.emit('updated');
    };
  const recovery = createSessionInputUsageLimitRecovery({
    pool: {
      readInputContinuation: input => scheduler.readInputContinuation(input),
      cancelExact: input => scheduler.cancelExact(input),
    },
    withSession: async (id, operation) => {
      expect(id).toBe(sessionId);
      return await operation({
        credentials,
        mutationCustody: { stage: ({ mutation }) => stageNativeMutation(mutation) },
        stopRunningWait: async (_, identity) => {
          if (!nativeRunnerRunning || !nativeRunner) throw new Error('The runner has exited');
          return (await nativeRunner.controls.cancelUsageLimitWaitResume({ sessionId, ...identity })).ok;
        },
      });
    },
    subscribe: (_, notify) => {
      nativeChanges.on('updated', notify);
      return () => { nativeChanges.off('updated', notify); };
    },
  });
  const queuedStops: string[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const path = new URL(url).pathname;
    if (nativeRunner && path === `/v2/sessions/${sessionId}/pending`) {
      const pending = body as Parameters<typeof enqueuePendingQueueV2MessageViaHttp>[0]['body'];
      if (!('content' in pending)) throw new Error('Expected the authored continuation');
      const content = SessionMessageContentSchema.parse(pending.content);
      if (content.t !== 'plain') throw new Error('Expected a plain Pending continuation');
      UserMessageSchema.parse(content.v);
      nativeContinuationId = pending.localId;
      if (nativeRunnerRunning) addInput(pending.localId, continuedStatus, 'answer after the native reset');
      return { status: 200, data: { didWrite: true, terminal: false } };
    }
    const localId = path.match(/\/pending\/([^/]+)\/delivery\/block$/)?.[1];
    if (!localId) throw new Error(`Unexpected Home write: ${url}`);
    const exactId = decodeURIComponent(localId);
    if (refuseBeforeAcceptance && awaitingFirstRelease(exactId) && body.runtimeIssueV1?.occurredAt === quota.occurredAt) {
      queuedStops.push(exactId);
      return { data: { ok: true } };
    }
    throw Object.assign(new Error('not-found'), { isAxiosError: true, response: { status: 404, data: { error: 'not-found' } } });
  });
  const cancelSession: typeof cancelSessionInput = async request => {
    if (request.failureIssue) return await cancelSessionInput(request, recovery.cancel);
    const { localId } = request;
    stopped.push(localId);
    const input = inputs.get(localId);
    if (input?.status !== 'in_progress') return { kind: 'turn_cancel_refused', status: 'notRunning', code: 'notRunning' } as const;
    input.status = 'cancelled';
    return { kind: 'turn_cancel_requested' } as const;
  };
  const encryptForAccount = (value: unknown) => encodeBase64(encrypt(recoverySecret, 'legacy', value));
  const message = (seq: number, localId: string | null, value: unknown, createdAt = seq) => ({
    id: `row-${seq}`, seq, localId, createdAt, updatedAt: createdAt,
    content: encrypted ? { t: 'encrypted', c: encryptForAccount(value) } : { t: 'plain', v: value },
  });
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/v1/account/encryption/currentness') return await readCurrentness();
    if (pathname === `/v2/sessions/${sessionId}`) {
      if (nativeRunner) return { status: 200, data: { session: nativeRawSession() } };
      const metadata = { machineId: local ? workspace.machineId : 'other-machine', path: workspace.directory };
      return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, encryptionMode: encrypted ? 'e2ee' : 'plain',
        metadata: encrypted ? encryptForAccount(metadata) : JSON.stringify(metadata), active: true,
      }) } };
    }
    if (pathname.endsWith('/reply')) {
      const id = decodeURIComponent(pathname.split('/').at(-2)!);
      // Home refuses the enrolled guest's exact Reply read once a different input is materialized.
      if (config?.headers?.Authorization === 'Bearer restricted-guest' && id !== sent[0]?.localId && inputs.has(id)) {
        throw new axios.AxiosError('Forbidden', 'ERR_BAD_REQUEST', undefined, undefined, {
          status: 403, statusText: 'Forbidden', data: { error: 'credential_scope_denied' }, headers: {}, config: { headers: new axios.AxiosHeaders() },
        });
      }
      if (!refuseBeforeAcceptance || id !== sent[0]?.localId) return { status: 200, data: { v: 1, status: 'none' } };
      const input = inputs.get(id)!;
      return { status: 200, data: { v: 1, status: 'available',
        progress: { v: 1, mode: 'wait', disposition: 'observing',
          ...(awaitingFirstRelease(id) ? { outcome: { kind: 'failed', runtimeIssueV1: quota } }
            : { acceptedTurnId: `turn-${input.seq}`, ...(input.status === 'completed'
              ? { outcome: { kind: 'answer', result: { sessionId, messageId: `row-${input.seq + 2}` } } }
              : input.issue ? { outcome: { kind: 'failed', runtimeIssueV1: input.issue } } : {}) }),
        },
      } };
    }
    if (pathname.endsWith('/pending')) return { status: 200, data: { pending: sent.filter(({ localId }) => awaitingFirstRelease(localId))
      .map(({ localId }) => ({ localId, status: 'queued', requestedAction: { v: 1, kind: 'enqueue' },
        deliveryState: 'blocked', deliveryBlockedReason: 'provider_rejected_before_acceptance',
        deliveryStatus: { status: 'blocked', reason: 'provider_rejected_before_acceptance', runtimeIssueV1: quota } })) } };
    if (pathname.includes('/messages/by-local-id/')) {
      const localId = decodeURIComponent(pathname.split('/').at(-1)!);
      const input = inputs.get(localId);
      const includesRetainedInput = config?.params?.include === SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1;
      if (!input && localId === nativeContinuationId && includesRetainedInput) {
        // Pending is admitted before the new runner materializes its input.
        queueMicrotask(() => addInput(localId, continuedStatus, 'answer after the native reset'));
        return { status: 200, data: { message: message(0, localId,
          { role: 'user', content: { type: 'text', text: 'Continue' } }, Date.now()) } };
      }
      if (!input && nativeRunner) throw Object.assign(new Error('Message not found'), {
        isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
      });
      if (!input) throw new Error(`Unexpected input read: ${localId}`);
      if (awaitingFirstRelease(localId)) return { status: 200, data: { message: null } };
      if (input.status === 'in_progress' && !includesRetainedInput) reading.resolve(localId);
      return { status: 200, data: { message: message(input.seq, localId, { role: 'user', content: { type: 'text', text: 'Work' } }, input.createdAt) } };
    }
    if (pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 100,
      ...(nativeRunner ? { latestTurnId: nativeIssue?.agentTurnId ?? 'turn-1' } : {}),
      turns: [...inputs].filter(([id]) => !awaitingFirstRelease(id)).map(([, { seq, status, issue }]) => ({
        turnId: `turn-${seq}`, status, startedAt: seq, updatedAt: seq + 2,
        ...(status === 'failed' ? { lastRuntimeIssue: issue ?? initialIssue } : {}),
        transcriptAnchors: { startUserMessageSeq: seq, userMessageSeqs: [seq], startSeqInclusive: seq,
          ...(status === 'in_progress' ? {} : { endSeqInclusive: seq + 2 }),
          ...(status === 'completed' ? { finalAssistantMessageSeq: seq + 2 } : {}) },
      })),
    } };
    if (pathname.endsWith('/messages')) return { status: 200, data: { hasMore: false,
      messages: [...inputs].flatMap(([localId, { seq, status, text, createdAt }]) => [
        ...(nativeRunner ? [{ ...message(seq, localId, { role: 'user', content: { type: 'text', text: 'Work' } }, createdAt),
          messageRole: 'user' }] : []),
        message(seq + 1, null, { role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
          type: 'token_count', scope: 'turn_delta', source: 'provider_result', tokens: { input: seq, output: 2 },
        } } }),
        ...(status === 'completed' ? [message(seq + 2, null, { role: 'agent', content: { type: 'text', text } })] : []),
      ]).filter(row => {
        const requestedMessageId = searchParams.get('messageId');
        return requestedMessageId ? row.id === requestedMessageId
          : row.seq > Number(searchParams.get('afterSeq') ?? 0)
            && (searchParams.get('role') !== 'user' || 'messageRole' in row);
      }),
    } };
    throw new Error(`Unexpected Home read: ${url}`);
  });
  const run = async (onQuestion?: (inputLocalId: string) => void | Promise<void>, signal?: AbortSignal) => {
    const readInputContinuation: ReadWorkflowSessionInputContinuation = async input => {
      questions.push(input.inputLocalId);
      if (onQuestion) await onQuestion(input.inputLocalId);
      return await recovery.readInputContinuation(input);
    };
    const executeStep = createWorkflowSessionStepExecutor({
      credentials,
      readInputContinuation,
      prepareConversation: async () => ({ kind: 'workflow_session_conversation',
        existing: { ...workspace, machineId: local ? workspace.machineId : 'other-machine', sessionId, agentTarget } }),
      materializeConversation: async () => ({ sessionId, machineAdmissionTransport: async () => {
        throw new Error('The test supplies the Session admission response');
      } }),
      sessionInput: {
        enqueue: async request => {
          const localId = deriveWorkflowSessionInputLocalIdV2(request.workflow);
          addInput(localId, failFirst && sent.length === 0 ? 'failed' : 'completed', 'second answer');
          sent.push({ localId, text: request.text });
          return { status: 'accepted', localId };
        },
        observe: observeWorkflowSessionInputResult,
        cancel: cancelSession,
      },
    });
    const coordinator = createTestWorkflowCoordinator({
      store: persisted ? await persisted.reopen() : store,
      ...(persisted ? { rootInvocationRecordId: rootRecordId } : {}),
      resolveWorkspace: async () => ({ ok: true, workspace, publishWithAdmission: true }), executeStep,
    });
    const executionTarget = { kind: 'session' } as const;
    const child = { kind: 'workflow', id: 'nested', workflowRef: 'builtin:pool-child', input: {} } as const;
    return coordinator.run({ runId: durable ? runId : 'workflow-pool-run',
      definition: nested ? { ...authored, blocks: [child] } : authored, inputs: {}, executionTarget, authorization,
      ...(nested ? { frozenChildren: { [child.workflowRef]: authored },
        materializedLeaves: [
          { sourceKey: '$root', blockId: child.id, kind: 'workflow', authoredWorkspace: { kind: 'inherit' },
            selection: authored.defaults, executionTarget, childRef: child.workflowRef },
          ...authored.blocks.map(block => ({ sourceKey: child.workflowRef, blockId: block.id, kind: 'step' as const,
            authoredWorkspace: { kind: 'inherit' as const }, selection: authored.defaults, executionTarget })),
        ] } : {}),
      ...(signal ? { signal } : {}) });
  };
  const restart = () => {
    scheduler.dispose();
    reading = Promise.withResolvers<string>();
    waitingForReport = Promise.withResolvers<string>();
    scheduler = open();
  };
  const createRecovery = () => {
    if (!persisted) throw new Error('Expected persisted Workflow storage');
    const { home, accountEncryption } = persisted;
    const dependencies = { credentials, machineId: workspace.machineId, cancelSession,
      readInputContinuation: recovery.readInputContinuation,
      actionExecutor: { execute: async () => { throw new Error('Unexpected Action'); } },
    };
    return createWorkflowRunRecoveryReader({ accountId, machineId: workspace.machineId,
      storage: { execute: (operation, options) => operation.operation === 'recovery.list'
        ? Promise.resolve({ candidates: [{ run: home.run(), parentAttempt: 0 }] }) : home.execute(operation, options) },
      resolveAccountEncryption: async () => accountEncryption,
      reconcileInvocation: createWorkflowInvocationRecoveryObserver(dependencies),
    });
  };
  return { persisted, createRecovery, queuedStops, finishInput, failAcceptedInput, addInput, admitContinuation, reserveContinuation, settleRecovery, restart,
    armSingleAccountWait: async (issue: typeof quota) => {
      nativeIssue = issue;
      await nativeRunner!.observeFailure(issue);
    },
    readSingleAccountWait: () => nativeMetadata.sessionUsageLimitRecoveryV1,
    get continuedLocalId() { return nativeContinuationId; },
    checkSingleAccountQuota: async () => {
      if (nativeRunnerRunning) return await nativeRunner!.controls.checkUsageLimitRecoveryNow({ sessionId });
      return await routeSessionUsageLimitRecoveryCheckNow({
        credentials, token: credentials.token, sessionId, request: { sessionId },
        rawSession: nativeRawSession(), metadata: nativeMetadata, mode: 'plain', ctx: null,
        currentMachineId: workspace.machineId,
        callLiveSessionRpc: async () => { throw new Error('The runner has exited'); },
        resolveAdapter: async () => ({ checkNow: async () => ({ ok: true, status: 'ready' }) }),
        readCurrentUsageLimitRecovery: () => nativeMetadata.sessionUsageLimitRecoveryV1 ?? null,
        stageUsageLimitRecoveryMutation: stageNativeMutation,
        resumeInactiveSessionWhenReady: async ({ rawSession, readiness }) => {
          const recovery = nativeMetadata.sessionUsageLimitRecoveryV1;
          if (!recovery) throw new Error('Expected the retained native wait');
          return await continueSessionAfterUsageLimitReset({
            credentials, sessionId, rawSession, metadata: nativeMetadata, recovery, readiness, nowMs: Date.now(),
            isCurrent: () => nativeMetadata.sessionUsageLimitRecoveryV1?.armedAtMs === recovery.armedAtMs,
          });
        },
      });
    },
    stopSingleAccountRunner: () => { nativeRunner?.dispose(); nativeRunnerRunning = false; },
    cancelRecovery: (attemptId: string) => scheduler.cancelExact({ sessionId, attemptId }),
    readRecovery: (inputLocalId: string) => scheduler.readInputContinuation({
      sessionId, inputLocalId, failureOccurredAt: (inputs.get(inputLocalId)?.issue ?? quota).occurredAt,
      signal: AbortSignal.timeout(1_000),
    }).catch(error => { throw new Error(`Could not read the recovery for ${inputLocalId}`, { cause: error }); }),
    readRecoveryHistory: async () => {
      const outcomes: { attemptId: string; reason: string | null }[] = [];
      await scheduler.drainPendingVisibleEvents(async delivery => {
        outcomes.push({ attemptId: delivery.attemptId, reason: readRuntimeAuthRecoveryTranscriptLine(delivery)?.reason ?? null });
      }, sessionId);
      return outcomes;
    },
    recordContinuation: (attemptId: string, localId: string) => scheduler.recordInputContinuation({ sessionId, attemptId, localId }),
    suppressContinuation: (attemptId: string) => scheduler.recordInputContinuation({
      sessionId, attemptId, localId: 'suppressed', endedReason: 'suppressed_newer_user_input',
    }),
    questions, get reading() { return reading.promise; }, get waitingForReport() { return waitingForReport.promise; }, run, sent, stopped, store };
}

it.each(['cancel', 'deadline', 'restarted', 'other step'] as const)(
  'settles only the matching single-account wait on Workflow %s', async end => {
  const occurredAt = Date.now();
  const resetAtMs = occurredAt + 3_600_000;
  const issue = SessionRuntimeIssueV1Schema.parse({
    ...quota, agentId: 'codex', agentTurnId: 'turn-1', occurredAt,
    usageLimit: { ...quota.usageLimit, recoverability: 'wait', resetAtMs },
  });
  const world = await createWorkflow({ hasPool: false, initialIssue: issue, timeoutMs: end === 'deadline' ? 800 : 60_000,
    durable: true });
  const restart = new AbortController();
  const stop = new AbortController();
  onTestFinished(() => { restart.abort(); stop.abort(); vi.restoreAllMocks(); });
  await world.armSingleAccountWait(issue);
  expect(world.readSingleAccountWait()).toMatchObject({ status: 'waiting', nextCheckAtMs: resetAtMs });
  const { home, reopen } = world.persisted!;
  const running = world.run(undefined, end === 'restarted' ? restart.signal : stop.signal);
  await vi.waitFor(async () => {
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId);
    expect(first).toBeDefined();
    await expect((await reopen()).readByLogicalInvocation(first!.index.id)).resolves.toMatchObject({
      reason: 'usage_limit_recovery_waiting',
    });
  });
  if (end === 'restarted') {
    restart.abort();
    await expect(running).rejects.toThrow('runtime_interrupted');
    world.restart();
    world.stopSingleAccountRunner();
    const recover = world.createRecovery();
    await recover('startup');
    home.requestControl('cancel_requested');
    await recover('control');
    await vi.waitFor(() => expect(home.run().state).toBe('cancelled'));
  } else if (end === 'deadline') {
    await expect(running).resolves.toMatchObject({ reason: 'workflow_step_timeout' });
  } else {
    if (end === 'other step') {
      // The one Session slot now carries the later failure of another step.
      await world.armSingleAccountWait({ ...issue, occurredAt: occurredAt + 1, agentTurnId: 'other-step-turn' });
    }
    stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    await expect(running).resolves.toMatchObject({ state: 'cancelled' });
  }
  expect(world.readSingleAccountWait()).toMatchObject(end === 'other step'
    ? { status: 'waiting', nextCheckAtMs: resetAtMs }
    : { status: 'cancelled', nextCheckAtMs: null });
  expect(world.sent).toHaveLength(1);
});

it.each([
  ['live runner', 'answer'], ['exited runner', 'answer'], ['live runner', 'cancel'], ['live runner', 'deadline'],
] as const)('follows a single-account reset with the %s until %s', async (runner, outcome) => {
  const occurredAt = Date.now();
  const issue = SessionRuntimeIssueV1Schema.parse({
    ...quota, agentId: 'codex', occurredAt, ...(runner === 'live runner' ? { agentTurnId: 'turn-1' } : {}),
    usageLimit: { ...quota.usageLimit, recoverability: 'wait', resetAtMs: occurredAt + 3_600_000 },
  });
  const world = await createWorkflow({ hasPool: false, initialIssue: issue, timeoutMs: outcome === 'deadline' ? 1_500 : 60_000,
    durable: true, continuedStatus: outcome === 'answer' ? 'completed' : 'in_progress' });
  const stop = new AbortController();
  await world.armSingleAccountWait(issue);
  const { home, reopen } = world.persisted!;
  const running = world.run(undefined, stop.signal);
  onTestFinished(async () => {
    stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    await running.catch(() => {});
    vi.restoreAllMocks();
  });
  await vi.waitFor(async () => {
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId);
    expect(first).toBeDefined();
    await expect((await reopen()).readByLogicalInvocation(first!.index.id)).resolves.toMatchObject({
      reason: 'usage_limit_recovery_waiting',
    });
  });
  if (runner === 'exited runner') world.stopSingleAccountRunner();
  await world.checkSingleAccountQuota();
  expect(world.readSingleAccountWait()).toMatchObject({ status: 'cancelled' });
  expect(world.continuedLocalId).toBeDefined();
  if (outcome === 'answer') {
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
    expect(world.sent[1].text).toContain('answer after the native reset');
  } else {
    if (outcome === 'cancel') {
      expect(await Promise.race([world.reading, running])).toBe(world.continuedLocalId);
      stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      await expect(running).resolves.toMatchObject({ state: 'cancelled' });
    } else {
      await expect(running).resolves.toMatchObject({ reason: 'workflow_step_timeout' });
    }
    expect(world.stopped).toEqual([world.continuedLocalId]);
  }
});

it('passes the answer to the next Workflow step after two account switches', async () => {
  const world = await createWorkflow();
  const running = world.run(async inputLocalId => {
    if (inputLocalId === world.sent[0]?.localId) {
      await world.admitContinuation(inputLocalId, 'continued-1', 'failed');
    } else {
      expect(inputLocalId).toBe('continued-1');
      await world.admitContinuation(inputLocalId, 'continued-2', 'completed', 'answer after switching accounts');
    }
  });
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.questions).toEqual([world.sent[0].localId, 'continued-1']);
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1].text).toContain('answer after switching accounts');
  expect(world.store.list().find(row => row.blockId === 'first')).toMatchObject({
    execution: { kind: 'session', sessionId, localInputId: world.sent[0].localId },
    lifecycle: 'completed', usage: { inputTokens: 18, outputTokens: 6 },
  });
});

it.each(['none', 'ended'] as const)('settles the first input when recovery answers %s', async kind => {
  const world = await createWorkflow({ local: kind !== 'none' });
  await expect(world.run(kind === 'none' ? undefined : inputLocalId =>
    world.settleRecovery(inputLocalId, false))).resolves.toMatchObject({ state: 'interrupted' });
  expect(world.questions).toEqual([world.sent[0].localId]);
  expect(world.store.list().find(row => row.blockId === 'first')).toMatchObject(kind === 'ended'
    ? { lifecycle: 'failed', reason: 'pool_used_up' }
    : { lifecycle: 'needs_attention', reason: 'session_input_failed' });
  expect(world.sent).toHaveLength(1);
});

it('keeps the step running during a quota reset and then uses the continuation', async () => {
  const world = await createWorkflow();
  const waiting = Promise.withResolvers<void>();
  let attemptId: string;
  const running = world.run(async localId => {
    if (attemptId) {
      waiting.resolve();
      return;
    }
    attemptId = await world.settleRecovery(localId, true);
  });
  expect(await Promise.race([waiting.promise, running])).toBeUndefined();
  expect(world.store.list().find(row => row.blockId === 'first')).toMatchObject({
    lifecycle: 'running', reason: 'usage_limit_recovery_waiting', runtimeIssueV1: { source: 'usage_limit' },
  });
  const admit = await world.reserveContinuation(world.sent[0].localId, 'after-reset', attemptId!);
  await admit('completed', 'answer after reset');
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent[1].text).toContain('answer after reset');
});

it('publishes the recovery owner’s reason when a scheduled wait is cancelled', async () => {
  const world = await createWorkflow({ durable: true });
  const waiting = Promise.withResolvers<string>();
  let attemptId: string;
  const running = world.run(async localId => {
    if (attemptId) {
      waiting.resolve(attemptId);
      return;
    }
    attemptId = await world.settleRecovery(localId, true);
  });
  const id = await Promise.race([waiting.promise, running]);
  expect(typeof id).toBe('string');
  const { home, reopen } = world.persisted!;
  const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
  await expect((await reopen()).readByLogicalInvocation(first.index.id)).resolves.toMatchObject({
    lifecycle: 'running', reason: 'usage_limit_recovery_waiting',
  });
  if (typeof id !== 'string') throw new Error('Expected the waiting recovery attempt');
  await world.cancelRecovery(id);
  await expect(running).resolves.toMatchObject({ state: 'interrupted', reason: 'usage_limit_recovery_cancelled' });
  await expect((await reopen()).readByLogicalInvocation(first.index.id)).resolves.toMatchObject({
    lifecycle: 'failed', reason: 'usage_limit_recovery_cancelled',
  });
  expect(world.sent).toHaveLength(1);
});

it('leaves a person’s newer Session input outside the Workflow when the pool suppresses continuation', async () => {
  const world = await createWorkflow();
  const waiting = Promise.withResolvers<string>();
  let attemptId: string;
  const running = world.run(async localId => {
    if (attemptId) {
      waiting.resolve(attemptId);
      return;
    }
    attemptId = await world.settleRecovery(localId, true);
  });
  const result = await Promise.race([waiting.promise, running]);
  if (typeof result !== 'string') throw new Error('Expected the waiting recovery attempt');
  world.addInput('person-input', 'completed', 'answer to the person');
  expect(await world.suppressContinuation(result)).toBe(true);
  await expect(running).resolves.toMatchObject({ state: 'interrupted', reason: 'suppressed_newer_user_input' });
  expect(world.sent).toHaveLength(1);
});

it('stops only its own refused input when a nested Workflow is cancelled in a shared Session', async () => {
  const world = await createWorkflow({ nested: true, refuseBeforeAcceptance: true });
  const stop = new AbortController();
  onTestFinished(() => stop.abort());
  const waiting = Promise.withResolvers<string>();
  let attemptId: string;
  const running = world.run(async localId => {
    if (attemptId) {
      waiting.resolve(attemptId);
      return;
    }
    attemptId = await world.settleRecovery(localId, true);
  }, stop.signal);
  const result = await Promise.race([waiting.promise, running]);
  if (typeof result !== 'string') throw new Error('Expected the waiting recovery attempt');
  const firstInput = world.sent[0].localId;
  expect(await world.readRecovery(firstInput)).toEqual({ kind: 'waiting' });
  world.addInput('other-step-input', 'failed');
  const otherAttempt = await world.settleRecovery('other-step-input', true, 'second', 'other-group');
  expect(await world.readRecovery('other-step-input')).toEqual({ kind: 'waiting' });
  stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
  await expect(running).resolves.toMatchObject({ state: 'cancelled' });
  expect(await world.readRecovery(firstInput)).toEqual({ kind: 'ended', reason: 'usage_limit_recovery_cancelled' });
  expect(await world.recordContinuation(result, 'after-stop')).toBe(false);
  expect(await world.readRecoveryHistory()).toContainEqual({ attemptId: result, reason: 'usage_limit_recovery_cancelled' });
  expect(await world.readRecovery('other-step-input')).toEqual({ kind: 'waiting' });
  expect(await world.recordContinuation(otherAttempt, 'other-step-continues')).toBe(true);
  expect(world.store.list().find(row => row.blockId === 'first')?.result).toBeUndefined();
  expect(world.sent).toHaveLength(1);
});

it('takes the new turn of a released input without adding a deadline to an untimed step', async () => {
  const world = await createWorkflow({ refuseBeforeAcceptance: true, durable: true });
  const stop = new AbortController();
  onTestFinished(() => stop.abort());
  const running = world.run(async id => {
    await world.admitContinuation(id, id, 'in_progress');
  }, stop.signal);
  expect(await Promise.race([world.reading, running])).toBe(world.sent[0]?.localId);
  const localId = world.sent[0].localId;
  world.finishInput(localId, 'answer from the newly accepted turn');
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.questions).toEqual([localId]);
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1].text).toContain('answer from the newly accepted turn');
  const { home, reopen } = world.persisted!;
  const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
  const settled = await (await reopen()).readByLogicalInvocation(first.index.id);
  expect(settled?.observationDeadline).toBeUndefined();
});

it.each(['question', 'continuation'] as const)('stops the current input while the %s is open', async phase => {
  const world = await createWorkflow();
  const stop = new AbortController();
  const running = world.run(phase === 'question' ? undefined : inputLocalId =>
    world.admitContinuation(inputLocalId, 'continued-1', 'in_progress'), stop.signal);
  const open = phase === 'question' ? world.waitingForReport : world.reading;
  expect(await Promise.race([open, running])).toBe(phase === 'question' ? sessionId : 'continued-1');
  stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
  await expect(running).resolves.toMatchObject({ state: 'cancelled' });
  expect(world.stopped).toEqual(phase === 'question' ? [] : ['continued-1']);
  expect(world.sent).toHaveLength(1);
});

it('reclaims the stored first input and follows its continuation without resending', async () => {
  const world = await createWorkflow();
  const interruption = new AbortController();
  const running = world.run(inputLocalId => world.admitContinuation(inputLocalId, 'continued-1', 'in_progress'), interruption.signal);
  expect(await Promise.race([world.reading, running])).toBe('continued-1');
  interruption.abort();
  await expect(running).rejects.toThrow('runtime_interrupted');
  expect(world.store.list().find(row => row.blockId === 'first')?.execution).toMatchObject({
    kind: 'session', localInputId: world.sent[0].localId,
  });
  expect(world.stopped).toEqual([]);
  world.restart();
  world.addInput('continued-1', 'completed', 'answer after restart');
  await expect(world.run()).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1].text).toContain('answer after restart');
});

it('does not ask about a successful Session input', async () => {
  const world = await createWorkflow({ failFirst: false });
  await expect(world.run()).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.questions).toEqual([]);
});

it.each(['running', 'waiting'] as const)('publishes the continued answer after indexed startup recovery was %s', async phase => {
  const world = await createWorkflow({ durable: true });
  const interruption = new AbortController();
  const running = world.run(phase === 'running' ? id => world.admitContinuation(id, 'continued-1', 'in_progress')
    : undefined, interruption.signal);
  await Promise.race([phase === 'running' ? world.reading : world.waitingForReport, running]);
  interruption.abort();
  await expect(running).rejects.toThrow('runtime_interrupted');
  const admitPending = phase === 'waiting' ? await world.reserveContinuation(world.sent[0].localId, 'continued-1') : undefined;
  world.restart();
  const { home, reopen } = world.persisted!;
  const recover = world.createRecovery();
  await recover('startup');
  const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
  expect(first.index.lifecycle).toBe('running');
  expect(home.run().attentionRequired).toBe(false);
  if (admitPending) {
    expect(await world.waitingForReport).toBe(sessionId);
    await admitPending('completed', 'answer recovered at startup');
  } else {
    expect(await world.reading).toBe('continued-1');
    world.finishInput('continued-1', 'answer recovered at startup');
  }
  await vi.waitFor(() => expect(home.rowById(first.index.id)?.index.lifecycle).toBe('completed'));
  const settled = await (await reopen()).readByLogicalInvocation(first.index.id);
  expect(settled).toMatchObject({ result: 'answer recovered at startup', usage: { inputTokens: 7, outputTokens: 4 },
    execution: { kind: 'session', localInputId: world.sent[0].localId } });
  await expect(world.run()).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1].text).toContain('answer recovered at startup');
});

it('rejoins a held pool question after scheduler shutdown and passes the later answer on', async () => {
  const world = await createWorkflow({ durable: true, encrypted: true });
  const waiting = Promise.withResolvers<string>();
  let attemptId: string | undefined;
  const running = world.run(async localId => {
    if (attemptId) waiting.resolve(attemptId);
    else attemptId = await world.settleRecovery(localId, true);
  });
  const attempt = await Promise.race([waiting.promise, running]);
  if (typeof attempt !== 'string') throw new Error('Expected the waiting recovery attempt');
  await Promise.race([world.waitingForReport, running]);
  world.restart();
  await expect(running).rejects.toThrow('runtime_interrupted');
  const { home, reopen } = world.persisted!;
  const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
  await world.createRecovery()('startup');
  await vi.waitFor(async () => {
    await expect((await reopen()).readByLogicalInvocation(first.index.id)).resolves.toMatchObject({
      lifecycle: 'running', reason: 'usage_limit_recovery_waiting',
    });
  });
  expect(home.run().attentionRequired).toBe(false);
  const admit = await world.reserveContinuation(world.sent[0].localId, 'after-reset', attempt);
  await admit('completed', 'answer after encrypted recovery');
  await vi.waitFor(() => expect(home.rowById(first.index.id)?.index.lifecycle).toBe('completed'));
  const settled = await (await reopen()).readByLogicalInvocation(first.index.id);
  expect(settled).toMatchObject({ result: 'answer after encrypted recovery' });
  expect(settled?.reason).toBeUndefined();
  await expect(world.run()).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent[1].text).toContain('answer after encrypted recovery');
});

it('stops the input still running immediately after indexed startup recovery', async () => {
  const world = await createWorkflow({ durable: true });
  const interruption = new AbortController();
  const running = world.run(id => world.admitContinuation(id, 'continued-1', 'in_progress'), interruption.signal);
  await Promise.race([world.reading, running]);
  interruption.abort();
  await expect(running).rejects.toThrow('runtime_interrupted');
  world.restart();
  const { home } = world.persisted!;
  const recover = world.createRecovery();
  await recover('startup');
  home.requestControl('cancel_requested');
  await recover('control');
  await vi.waitFor(() => expect(world.stopped).toEqual(['continued-1']));
  await vi.waitFor(() => expect(home.run().state).toBe('cancelled'));
  expect(world.sent).toHaveLength(1);
});


it.each(['running', 'restarted'] as const)('ends a %s Workflow step at its authored deadline while both accounts wait', async phase => {
  const world = await createWorkflow({ durable: true, timeoutMs: 900 });
  const control = new AbortController();
  const waiting = Promise.withResolvers<string>();
  let attemptId: string | undefined;
  const running = world.run(async localId => {
    if (attemptId) waiting.resolve(attemptId);
    else attemptId = await world.settleRecovery(localId, true);
  }, control.signal);
  try {
    expect(await Promise.race([waiting.promise, running])).toBe(attemptId);
    const { home, reopen } = world.persisted!;
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
    const readStep = async () => (await reopen()).readByLogicalInvocation(first.index.id);
    expect(await readStep()).toMatchObject({ lifecycle: 'running', reason: 'usage_limit_recovery_waiting',
      observationDeadline: { kind: 'at' } });
    if (phase === 'restarted') {
      control.abort();
      await expect(running).rejects.toThrow('runtime_interrupted');
      world.restart();
      await world.createRecovery()('startup');
    }
    await vi.waitFor(async () => expect(await readStep()).toMatchObject({
      lifecycle: 'failed', reason: 'workflow_step_timeout',
    }), { timeout: 1_900 });
    if (phase === 'running') await expect(running).resolves.toMatchObject({ reason: 'workflow_step_timeout' });
    const firstInput = world.sent[0].localId;
    expect(await world.readRecovery(firstInput)).toEqual({ kind: 'ended', reason: 'usage_limit_recovery_cancelled' });
    expect(await world.recordContinuation(attemptId!, 'after-timeout')).toBe(false);
    await world.createRecovery()('control');
    expect(await readStep()).toMatchObject({ lifecycle: 'failed', reason: 'workflow_step_timeout' });
    expect(world.sent).toHaveLength(1);
  } finally {
    control.abort();
    await Promise.allSettled([running]);
  }
});

it.each(['running', 'restarted'] as const)('ends a %s Restricted guest step with the continued Reply refusal', async phase => {
  const world = await createWorkflow({ durable: true, encrypted: true, restrictedGuest: true });
  const control = new AbortController();
  const running = world.run(phase === 'running' ? id => world.admitContinuation(id, 'guest-continuation', 'completed', 'private reply')
    : undefined, control.signal);
  void running.catch(() => {});
  try {
    const { home, reopen } = world.persisted!;
    if (phase === 'restarted') {
      await Promise.race([world.waitingForReport, running]);
      control.abort();
      await expect(running).rejects.toThrow('runtime_interrupted');
      await world.admitContinuation(world.sent[0].localId, 'guest-continuation', 'completed', 'private reply');
      world.restart();
      await world.createRecovery()('startup');
    }
    const first = await vi.waitFor(() => {
      const row = home.rows().find(row => row.index.parentRecordId === rootRecordId);
      expect(row?.index.lifecycle).toBe('failed');
      return row!;
    });
    const settled = await (await reopen()).readByLogicalInvocation(first.index.id);
    expect(settled).toMatchObject({ reason: 'credential_scope_denied', reasonMessage: expect.stringMatching(/access.*reply/i) });
    expect(settled?.result).toBeUndefined();
    if (phase === 'running') await expect(running).resolves.toMatchObject({ reason: 'credential_scope_denied' });
    expect(world.sent).toHaveLength(1);
  } finally {
    control.abort();
    await Promise.allSettled([running]);
  }
});

it.each(['running', 'restart before acceptance', 'restart after acceptance'] as const)(
  'honors the first acceptance deadline after initial refusal (%s)', async phase => {
  const timeoutMs = 900;
  const world = await createWorkflow({ durable: true, refuseBeforeAcceptance: true, timeoutMs });
  const control = new AbortController();
  const recoveryControl = new AbortController();
  const waiting = Promise.withResolvers<string>();
  let attemptId: string | undefined;
  const running = world.run(async localId => {
    if (attemptId) waiting.resolve(attemptId);
    else attemptId = await world.settleRecovery(localId, true);
  }, control.signal);
  try {
    expect(await Promise.race([waiting.promise, running])).toBe(attemptId);
    const { home, reopen } = world.persisted!;
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
    const readStep = async () => (await reopen()).readByLogicalInvocation(first.index.id);
    expect(await readStep()).toMatchObject({ lifecycle: 'running', reason: 'usage_limit_recovery_waiting' });
    expect((await readStep())?.observationDeadline).toBeUndefined();
    if (phase === 'restart before acceptance') {
      control.abort();
      await expect(running).rejects.toThrow('runtime_interrupted');
      world.restart();
      await world.createRecovery()('startup', recoveryControl.signal);
    }
    const localId = world.sent[0].localId;
    const admit = await world.reserveContinuation(localId, localId, attemptId);
    const acceptedAt = await admit('in_progress');
    await world.reading;
    const observationDeadline = { kind: 'at', expiresAt: new Date(acceptedAt + timeoutMs).toISOString() };
    if (phase === 'restart after acceptance') {
      await vi.waitFor(async () => expect(await readStep()).toMatchObject({ lifecycle: 'running', observationDeadline }));
      control.abort();
      await expect(running).rejects.toThrow('runtime_interrupted');
      world.restart();
      await world.createRecovery()('startup', recoveryControl.signal);
    }
    await vi.waitFor(async () => expect(await readStep()).toMatchObject({
      lifecycle: 'failed', reason: 'workflow_step_timeout',
      execution: { kind: 'session', localInputId: localId },
      observationDeadline,
    }), { timeout: 1_900 });
    expect(world.sent).toHaveLength(1);
  } finally {
    recoveryControl.abort();
    control.abort();
    await Promise.allSettled([running]);
  }
});

it('keeps the first acceptance deadline when an accepted continuation requires another switch', async () => {
  const timeoutMs = 1_200;
  const world = await createWorkflow({ durable: true, refuseBeforeAcceptance: true, timeoutMs });
  const control = new AbortController();
  const next = Promise.withResolvers<string>();
  let acceptedAt: number | undefined;
  const running = world.run(async localId => {
    if (acceptedAt === undefined) {
      acceptedAt = await world.admitContinuation(localId, localId, 'in_progress');
      return;
    }
    await world.admitContinuation(localId, 'second-switch', 'in_progress');
    next.resolve('second-switch');
  }, control.signal);
  try {
    expect(await Promise.race([world.reading, running])).toBe(world.sent[0].localId);
    const { home, reopen } = world.persisted!;
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
    const readStep = async () => (await reopen()).readByLogicalInvocation(first.index.id);
    const observationDeadline = { kind: 'at', expiresAt: new Date(acceptedAt! + timeoutMs).toISOString() };
    await vi.waitFor(async () => expect(await readStep()).toMatchObject({ lifecycle: 'running', observationDeadline }));
    world.failAcceptedInput(world.sent[0].localId);
    expect(await Promise.race([next.promise, running])).toBe('second-switch');
    await expect(running).resolves.toMatchObject({ reason: 'workflow_step_timeout' });
    expect(await readStep()).toMatchObject({ lifecycle: 'failed', observationDeadline });
    expect(world.sent).toHaveLength(1);
  } finally {
    control.abort();
    await Promise.allSettled([running]);
  }
});
