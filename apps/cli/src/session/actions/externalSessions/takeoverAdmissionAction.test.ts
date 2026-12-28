import { executeExternalSessionOperationContinuation } from '@/api/machine/rpcHandlers.externalSessions';
import { waitForSessionWebhook } from '@/daemon/spawn/waitForSessionWebhook';
import { createStoppedTakeoverQuiescenceFixture } from '@/testkit/backends/externalSessionFixtures';
import axios from 'axios';
import { createHash } from 'node:crypto';
import { access, chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildLinkedExternalSessionQualifiedIdentityV1,
  createPlainSessionOwnerMetadataEnvelopeV1,
  SessionMetadataTuplePatchV1Schema,
  SessionOwnerMetadataV1Schema,
  projectExternalSessionOperationActionResultV1,
  resolveExternalSessionOperationTimelineV1,
  type ExternalSessionOperationRecordV1,
} from '@happier-dev/protocol';
import { writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  loadPersistedLinkedExternalSession,
  type LoadedLinkedExternalSession,
} from '@/api/session/external/takeover/loadLinkedExternalSession';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { publishExternalSessionOperationProgress } from './operationProgressPublisher';
import type { ExternalSessionPersistedTakeoverImportRecord } from './materializeAction';
import {
  mutateExternalSessionOperationRecordAtRevision,
  readExternalSessionOperationRecord,
  resolveExternalSessionOperationAccountScope,
  writeExternalSessionOperationRecord,
} from './operationRecordStore';
import {
  createExternalSessionTakeoverAdmissionActionExecutor,
  isExternalSessionPersistedTakeoverAdmissionReady,
} from './takeoverAdmissionAction';
import { ExternalSessionPersistedTakeoverPreflightError } from './persistedTakeoverPreflightError';
import { assertExternalSessionPersistedTakeoverSourceContinuity } from './takeoverSourceContinuity';
import {
  buildPersistedTakeoverRetiredMetadata,
  createExternalSessionPersistedTakeoverAdmissionOwner,
} from './persistedTakeoverAdmission';
import type {
  PersistedTakeoverAdmissionOutcome,
} from '@/daemon/spawn/persistedTakeoverAdmission';
import { createPersistedTakeoverAdmissionWaiter } from '@/daemon/spawn/persistedTakeoverAdmission';
import type {
  ExternalSessionOperationExclusion,
} from '@/session/external/operationExclusion';
import { createExternalSessionOperationExclusion } from '@/session/external/operationExclusion';
import type {
  ExternalTakeoverSpawnResolution,
  ResolvedExternalTakeoverSpawn,
} from '@/api/session/external/takeover/resolveExternalTakeoverSpawnOptions';
import type {
  SpawnSessionOptions,
  SpawnSessionResult,
} from '@/session/shared/spawnSessionContract';
import { createAdmittedPluginRuntimeFixture, type AdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { logger } from '@/ui/logger';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const ambientCredentials = vi.hoisted(() => ({
  current: null as Readonly<{ token: string; encryption: null }> | null,
}));
vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: async () => ambientCredentials.current,
}));
afterEach(() => { ambientCredentials.current = null; });

/**
 * The durable record store owns its own on-disk layout, so locate the Account
 * partition that actually holds this operation's row instead of reconstructing
 * a path. A layout change fails loudly here rather than silently locking a
 * directory the store does not use.
 */
async function resolveDurableRecordsDirectory(
  activeServerDir: string,
  operationId: string,
): Promise<string> {
  const root = join(activeServerDir, 'external-session-operations');
  const byAccount = join(root, 'by-account');
  const candidates = [
    ...(await readdir(byAccount).catch(() => [] as string[]))
      .map((accountDirectory) => join(byAccount, accountDirectory, 'records')),
    join(root, 'records'),
  ];
  const key = createHash('sha256').update(operationId, 'utf8').digest('hex');
  for (const candidate of candidates) {
    const found = await access(join(candidate, `${key}.json`))
      .then(() => true, () => false);
    if (found) return candidate;
  }
  throw new Error('durable external-session operation record was not found');
}

const exampleOccurrenceId = createPluginRuntimeOccurrenceId(
  'com.example.agent',
);

function resolvedSpawn(
  options: SpawnSessionOptions,
): ResolvedExternalTakeoverSpawn {
  return {
    options,
    origin: {
      agentId: 'example',
      pluginId: 'com.example.agent',
      occurrenceId: exampleOccurrenceId,
    },
  };
}

async function spawnResolvedTakeoverSession(input: Readonly<{
  resolved: ResolvedExternalTakeoverSpawn;
  options: Pick<
    SpawnSessionOptions,
    'transcriptStorage' | 'persistedTakeoverAdmission'
  >;
  spawnSession(options: SpawnSessionOptions): Promise<SpawnSessionResult>;
}>) {
  return {
    ok: true as const,
    value: await input.spawnSession({
      ...input.resolved.options,
      ...input.options,
    }),
  };
}

function deferredAdmissionOutcome() {
  let settle!: (outcome: PersistedTakeoverAdmissionOutcome) => void;
  const outcome = new Promise<PersistedTakeoverAdmissionOutcome>((resolve) => {
    settle = resolve;
  });
  return { outcome, settle };
}

const publisherPrecondition = Object.freeze({
  machineId: 'machine-1',
  committedFenceMs: 1,
  publisherGeneration: '1',
});

function persistedAdmissionWaiterCorrelation<T extends Readonly<{
  operationId: string;
  attemptId: string;
}>>(input: T): T & Readonly<{ mode: 'persisted' }> {
  return { ...input, mode: 'persisted' };
}

function persistedAdmissionCorrelation<T extends Readonly<{
  sessionId: string;
  operationId: string;
  attemptId: string;
}>>(input: T): T & Readonly<{
  mode: 'persisted';
  publisherPrecondition: typeof publisherPrecondition;
}> {
  return { ...input, mode: 'persisted', publisherPrecondition };
}

function admissionReadyRecord(): ExternalSessionPersistedTakeoverImportRecord {
  const publication = {
    materializationPublicationId: 'publication-1',
    materializedThroughSourceAt: 10,
    publishedThroughServerSeq: 3,
  };
  const request: ExternalSessionPersistedTakeoverImportRecord['request'] = {
    v: 1,
    idempotencyKey: 'takeover-request-1',
    sessionId: 'session-1',
    source: {
      machineId: 'machine-1',
      remoteSessionId: 'remote-1',
      qualifiedIdentity: {
        v: 1,
        agent: { pluginId: 'com.example.agent', localId: 'example' },
        source: { kind: 'jsonl', contractVersion: 1 },
      },
      linkGeneration: 'link-1',
      sourceGeneration: 'source-1',
      sourceCustody: { kind: 'development', registeredRootId: 'contribution-1' },
    },
    plan: 'takeover',
    targetStorageMode: 'persisted',
    targetDirectory: '/local/selected/workspace',
    targetRuntimeMode: 'terminal',
  };
  return {
    v: 1,
    operationId: 'external-takeover:operation-1',
    revision: 7,
    request,
    status: 'awaiting_user_resume',
    phase: 'admitting',
    timeline: resolveExternalSessionOperationTimelineV1(request),
    createdAtMs: 1,
    updatedAtMs: 2,
    priorStableStorage: { state: 'machine_only' },
    currentStorageState: 'snapshot_complete',
    publication,
    checkpoint: {
      sourcePagesRead: 0,
      stagedItemCount: 0,
      importedItemCount: 0,
      acceptedThroughServerSeq: 3,
      acknowledgedBatchId: 'historical-import-complete',
      requiredItemFailures: {
        total: 0,
        record: 0,
        media: 0,
        conversion: 0,
        diagnosticsTruncated: false,
        diagnostics: [],
      },
    },
    bindings: {
      operationClaimId: 'released-start-claim',
    },
    progressProjection: { acknowledgedRevision: null },
    canonicalOwnerEvidence: {
      linkedSessionRevision: 4,
    },
    fence: { kind: 'none' },
    retryTargetPhase: 'admitting',
  };
}

function runtimeBoundReadyRecord(): ExternalSessionOperationRecordV1 {
  const base = admissionReadyRecord();
  const {
    publication: _publication,
    retryTargetPhase: _retryTargetPhase,
    ...withoutPublication
  } = base;
  const {
    acceptedThroughServerSeq: _acceptedThroughServerSeq,
    acknowledgedBatchId: _acknowledgedBatchId,
    ...checkpoint
  } = base.checkpoint;
  return {
    ...withoutPublication,
    status: 'running',
    phase: 'spawning',
    currentStorageState: 'hosted',
    checkpoint,
    bindings: {
      operationClaimId: 'admission-claim-1',
      targetRuntimeAttemptId: 'attempt-1',
    },
  };
}

function externalLinkedAdmissionReadyRecord(): ExternalSessionOperationRecordV1 {
  const request: ExternalSessionOperationRecordV1['request'] = {
    v: 1 as const,
    idempotencyKey: 'takeover-external-linked-admission-1',
    sessionId: 'session-external-linked-admission-1',
    source: {
      machineId: 'machine-1',
      remoteSessionId: 'remote-1',
      qualifiedIdentity: {
        v: 1 as const,
        agent: { pluginId: 'com.example.agent', localId: 'example' },
        source: { kind: 'jsonl', contractVersion: 1 as const },
      },
      linkGeneration: 'link-1',
      sourceGeneration: 'source-1',
      sourceCustody: { kind: 'development', registeredRootId: 'contribution-1' },
    },
    plan: 'takeover' as const,
    targetStorageMode: 'external-linked' as const,
    targetDirectory: '/local/selected/workspace',
    targetRuntimeMode: 'terminal' as const,
  };
  return {
    v: 1,
    operationId: 'external-takeover:external-linked-admission-1',
    revision: 7,
    request,
    status: 'running',
    phase: 'admitting',
    timeline: resolveExternalSessionOperationTimelineV1(request),
    createdAtMs: 1,
    updatedAtMs: 2,
    priorStableStorage: { state: 'machine_only' },
    currentStorageState: 'machine_only',
    checkpoint: {
      sourcePagesRead: 0,
      stagedItemCount: 0,
      importedItemCount: 0,
      requiredItemFailures: {
        total: 0,
        record: 0,
        media: 0,
        conversion: 0,
        diagnosticsTruncated: false,
        diagnostics: [],
      },
    },
    bindings: {
      operationClaimId: 'external-linked-admission-claim',
      targetRuntimeAttemptId: 'attempt-a',
    },
    progressProjection: { acknowledgedRevision: null },
    canonicalOwnerEvidence: { linkedSessionRevision: 4 },
    fence: { kind: 'none' },
  };
}

describe('external-session persisted takeover admission action', () => {
  it.each([
    { authority: 'present_user', runtimeAccountId: 'owner', archivedAt: null, acceptsExplicitResume: true },
    { authority: 'account_automation', runtimeAccountId: 'owner', archivedAt: null, acceptsExplicitResume: false },
    { authority: 'present_user', runtimeAccountId: 'owner', archivedAt: 12, acceptsExplicitResume: false },
    { authority: 'present_user', runtimeAccountId: 'other', archivedAt: null, acceptsExplicitResume: false },
  ] as const)('carries only a person’s valid Resume to the exact stopped Session ($authority, $runtimeAccountId, archivedAt=$archivedAt)', async ({
    authority, runtimeAccountId, archivedAt, acceptsExplicitResume,
  }) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-resume-intent-'));
    try {
      const record = admissionReadyRecord();
      const { sessionId } = record.request;
      const accountScope = { activeServerDir, accountSubject: 'owner' };
      const accountAdmission = { accountScope, credentials: { token: 'fixture-token', encryption: null } };
      await writeExternalSessionOperationRecord(activeServerDir, record, { accountScope });
      const metadata = writeSessionExplicitStopV1ToMetadata({}, {
        v: 1, cause: 'explicit_stop', requestId: 'earlier-stop', requestedAtMs: 10,
      });
      const linked = {
        rawSession: {
          id: sessionId, metadataVersion: 1, seq: 3, createdAt: 1, updatedAt: 10,
          active: false, activeAt: 10, archivedAt, metadata: JSON.stringify(metadata), dataEncryptionKey: null,
        },
        metadata,
        sessionPath: '/workspace',
        agentId: 'example',
        machineId: record.request.source.machineId,
        remoteSessionId: record.request.source.remoteSessionId,
        linkGeneration: record.request.source.linkGeneration,
        source: { kind: 'jsonl' as const, path: '/tmp/session.jsonl' },
      };
      // Stop at the launch boundary. The daemon owns applying the dated intent
      // to the current Stop and clearing it only after successful admission.
      const spawnSession = vi.fn(async (_options: SpawnSessionOptions): Promise<SpawnSessionResult> => ({
        type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'test runtime launch refusal',
      }));
      const takeoverAdmission = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: createExternalSessionOperationExclusion({ activeServerDir, ownerId: 'admission-owner' }),
        prepareSpawn: async () => ({
          ...resolvedSpawn({ directory: '/workspace', existingSessionId: sessionId }),
          admissionContext: { ...accountAdmission, linked },
        }),
        spawnSession,
        spawnResolvedTakeoverSession,
        admissionWaiter: createPersistedTakeoverAdmissionWaiter(),
        isHostedAdmissionAvailable: () => true,
      });
      const caller = { executionContext: {
        authority, runtimeAccountId, surface: 'rpc' as const, actionRequestId: 'explicit-resume', requestStartedAtMs: 20,
      } };
      await executeExternalSessionOperationContinuation({
        ...caller,
        accountAdmission,
        actionId: 'sessions.external.operation.resume',
        raw: { sessionId, operationId: record.operationId, revision: record.revision },
        readRecord: async () => record,
        takeoverAdmission,
        materialize: null,
        takeoverPhaseRunner: null,
        externalLinkedTakeoverPhaseRunner: null,
      });
      expect(spawnSession).toHaveBeenCalledOnce();
      const launched = spawnSession.mock.calls[0]?.[0];
      expect(launched?.existingSessionId).toBe(sessionId);
      expect(launched?.executionAuthorization).toEqual(acceptsExplicitResume ? {
        provenance: 'user_request', requestId: 'explicit-resume', requestedAt: 20,
      } : undefined);
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('settles the admitted A attempt in A after ambient Account selection changes', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-persisted-admission-account-'));
    const credentialsFor = (sub: string) => ({
      token: `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`,
      encryption: null,
    });
    ambientCredentials.current = credentialsFor('account-a');
    const accountScope = resolveExternalSessionOperationAccountScope(activeServerDir, ambientCredentials.current.token);
    if (!accountScope) throw new Error('expected Account A scope');
    const record = admissionReadyRecord();
    try {
      await writeExternalSessionOperationRecord(activeServerDir, record, { accountScope });
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: createExternalSessionOperationExclusion({ activeServerDir, ownerId: 'account-admission-owner' }),
        prepareSpawn: async () => {
          ambientCredentials.current = credentialsFor('account-b');
          return resolvedSpawn({ directory: '/workspace' });
        },
        spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'native launch refused' }),
        spawnResolvedTakeoverSession,
        admissionWaiter: createPersistedTakeoverAdmissionWaiter(),
        isHostedAdmissionAvailable: () => true,
        publishProgress: async () => undefined,
      });
      await expect(executor.resume({
        sessionId: record.request.sessionId, operationId: record.operationId, revision: record.revision,
      })).resolves.toMatchObject({
        ok: true, progress: { status: 'failed', error: { code: 'admission_failed' } },
      });
      await expect(readExternalSessionOperationRecord(activeServerDir, record.operationId)).resolves.toBeNull();
      await expect(readExternalSessionOperationRecord(activeServerDir, record.operationId, accountScope))
        .resolves.toMatchObject({ status: 'failed', phase: 'admitting' });
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });
  it('keeps in an imported Session how its import starts the Agent', () => {
    const descriptor = (appServerTransport?: string) => ({ v: 1 as const, agentId: 'codex',
      agent: { backendMode: 'appServer', providerSessionId: 'remote-1', ...(appServerTransport ? { appServerTransport } : {}) } });
    const retired = buildPersistedTakeoverRetiredMetadata({
      metadata: { runtimeDescriptorV1: descriptor('daemonProxy') },
      linked: { agentId: 'codex', remoteSessionId: 'remote-1', source: { kind: 'codexHome', home: 'user' } },
      targetDirectory: '/local/selected/workspace', importedAtMs: 100, launchRuntimeDescriptorV1: descriptor(),
    });
    expect(retired.runtimeDescriptorV1).toEqual(descriptor());
  });
  it('writes the canonical agentId-only conversion tombstone', () => {
    expect(buildPersistedTakeoverRetiredMetadata({
      metadata: {
        externalSessionV1: {
          v: 1,
          agentId: 'codex',
          machineId: 'machine-1',
          remoteSessionId: 'remote-1',
          source: { kind: 'codexHome', home: 'user' },
        },
      },
      linked: {
        agentId: 'codex',
        remoteSessionId: 'remote-1',
        source: { kind: 'codexHome', home: 'user' },
      },
      targetDirectory: '/local/selected/workspace',
      importedAtMs: 100,
    })).toEqual({
      path: '/local/selected/workspace',
      externalHistoryImportV1: {
        v: 1,
        agentId: 'codex',
        remoteSessionId: 'remote-1',
        importedAtMs: 100,
        source: { kind: 'codexHome', home: 'user' },
      },
    });
  });

  it('re-establishes follow suspension after daemon restart before rereading snapshot admission authority', async () => {
    const activeServerDir = await mkdtemp(
      join(tmpdir(), 'happier-takeover-follow-recovery-'),
    );
    let followSuspended = false;
    const order: string[] = [];
    const suspendFollow = vi.fn(async () => {
      order.push('suspend');
      followSuspended = true;
    });
    const initial = admissionReadyRecord();
    const running: ExternalSessionOperationRecordV1 = {
      ...initial,
      status: 'running',
      bindings: {
        operationClaimId: 'admission-claim-1',
        targetRuntimeAttemptId: 'attempt-1',
      },
    };
    const linked = {
      rawSession: {
        id: initial.request.sessionId,
        metadataVersion: initial.canonicalOwnerEvidence.linkedSessionRevision,
        seq: initial.publication!.publishedThroughServerSeq,
        pendingVersion: 0,
        pendingCount: 0,
        pendingBlockedCount: 0,
        currentStorageState: 'snapshot_complete',
        acceptedThroughServerSeq: null,
        active: true,
        thinking: false,
      },
      metadata: {},
      sessionPath: '/workspace',
      agentId: 'example',
      machineId: initial.request.source.machineId,
      remoteSessionId: initial.request.source.remoteSessionId,
      linkGeneration: initial.request.source.linkGeneration,
      source: { kind: 'jsonl', path: '/tmp/session.jsonl' },
    } as never;
    try {
      const admissionWaiter = createPersistedTakeoverAdmissionWaiter();
      const resolveSpawnOptions = vi.fn(async (request: Readonly<{ transcriptStorage?: string }>): Promise<ExternalTakeoverSpawnResolution> => {
        order.push('resolve');
        // An Agent may allow a takeover only with an import.
        if (request.transcriptStorage !== 'persisted') return { ok: false, code: 'unsupported' };
        return {
          ok: true,
          value: {
            ...resolvedSpawn({
              directory: '/workspace',
              existingSessionId: initial.request.sessionId,
            }),
            remoteSessionId: initial.request.source.remoteSessionId,
          },
        };
      });
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter,
        isFollowSuspended: () => followSuspended,
        suspendFollow,
        sendHistoricalCommand: vi.fn(),
        loadCurrent: vi.fn(async () => {
          order.push('load');
          expect(followSuspended).toBe(true);
          return {
            linked,
            occurrenceId:
              'plugin-occurrence-1',
            quiescenceIdentity: 'verified-source-and-process',
            quiescence: createStoppedTakeoverQuiescenceFixture(initial),
          };
        }),
        resolveSpawnOptions,
      });

      await expect(owner.prepareSpawn(running)).resolves.toEqual({
        ...resolvedSpawn({
          directory: '/workspace',
          existingSessionId: initial.request.sessionId,
        }),
        remoteSessionId: initial.request.source.remoteSessionId,
      });
      expect(suspendFollow).toHaveBeenCalledWith({
        sessionId: initial.request.sessionId,
        reason: 'takeover',
      });
      expect(order).toEqual(['suspend', 'load', 'resolve']);

      await writeExternalSessionOperationRecord(activeServerDir, initial);
      resolveSpawnOptions.mockResolvedValueOnce({ ok: false, code: 'timeout' });
      const spawnSession = vi.fn();
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: createExternalSessionOperationExclusion({
          activeServerDir, ownerId: 'native-takeover-refusal',
        }),
        prepareSpawn: owner.prepareSpawn,
        reconcileRuntimeBindingFailure: owner.reconcileRuntimeBindingFailure,
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter,
        isHostedAdmissionAvailable: () => true,
      });
      const response = await executor.resume({
        sessionId: initial.request.sessionId, operationId: initial.operationId, revision: initial.revision,
      });
      const failureCause = { phase: 'external_session.takeover_launch', nativeErrorCode: 'timeout' };
      expect(response).toMatchObject({
        ok: true,
        progress: {
          status: 'failed', phase: 'admitting', currentStorageState: 'snapshot_complete',
          retryTargetPhase: 'admitting', error: { code: 'admission_failed', retryable: true, failureCause },
        },
      });
      expect(projectExternalSessionOperationActionResultV1(response, initial.request.sessionId)).toMatchObject({
        ok: true, presentation: { status: 'failed' }, failureCause,
      });
      expect(spawnSession).not.toHaveBeenCalled();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('keeps an explicit external-linked admission rejection precommit', async () => {
    const activeServerDir = await mkdtemp(join(
      tmpdir(),
      'happier-external-linked-admission-rejection-',
    ));
    const record = externalLinkedAdmissionReadyRecord();
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const correlation = {
      mode: 'external_linked' as const,
      sessionId: record.request.sessionId,
      operationId: record.operationId,
      attemptId: 'attempt-a',
      publisherPrecondition,
    };
    const admission = waiter.register({
      mode: 'external_linked',
      operationId: record.operationId,
      attemptId: 'attempt-a',
    });
    const sendHistoricalCommand = vi.fn(async () => ({
      v: 1 as const,
      kind: 'error' as const,
      errorCode: 'storage_mode_conflict' as const,
      message: 'The server rejected this exact admission attempt.',
    }));
    const linked = {
      rawSession: {
        id: record.request.sessionId,
        metadataVersion: 4,
        seq: 3,
        pendingVersion: 2,
        pendingCount: 0,
        pendingBlockedCount: 0,
        currentStorageState: 'machine_only',
        acceptedThroughServerSeq: null,
        materializationPublicationId: null,
        materializedThroughSourceAt: null,
        publishedThroughServerSeq: null,
        active: true,
        thinking: false,
      },
      metadata: {},
      sessionPath: '/workspace',
      agentId: 'example',
      machineId: record.request.source.machineId,
      remoteSessionId: record.request.source.remoteSessionId,
      linkGeneration: record.request.source.linkGeneration,
      source: { kind: 'jsonl', path: '/tmp/session.jsonl' },
    } as never;
    try {
      await writeExternalSessionOperationRecord(activeServerDir, record);
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: waiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand,
        loadExternalLinkedCurrent: async () => ({
          linked,
          occurrenceId: 'plugin-occurrence-1',
          quiescenceIdentity: 'verified-source-and-process',
          takeoverRefusal: null,
        }),
        nowMs: () => 20,
      });

      await expect(owner.admit(correlation)).rejects.toThrow(
        'external_linked_takeover_admission_storage_mode_conflict',
      );
      await expect(admission.outcome).resolves.toEqual({
        status: 'failed',
        errorCode: 'external_linked_takeover_admission_storage_mode_conflict',
      });
      await expect(owner.reconcileRuntimeBindingFailure(correlation))
        .resolves.toBeNull();
      await expect(readExternalSessionOperationRecord(
        activeServerDir,
        record.operationId,
      )).resolves.toMatchObject({
        status: 'running',
        phase: 'admitting',
        bindings: { targetRuntimeAttemptId: 'attempt-a' },
      });
      expect(sendHistoricalCommand).toHaveBeenCalledOnce();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('keeps an admitted linked snapshot incomplete when the runtime start fails', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-linked-runtime-start-failure-'));
    try {
      const publication = {
        materializationPublicationId: 'published-snapshot',
        materializedThroughSourceAt: 1,
        publishedThroughServerSeq: 3,
      };
      const initial: ExternalSessionOperationRecordV1 = {
        ...externalLinkedAdmissionReadyRecord(),
        phase: 'spawning',
        currentStorageState: 'snapshot_complete',
        priorStableStorage: { state: 'snapshot_complete', publication },
        publication,
      };
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const sendHistoricalCommand = vi.fn();
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: createPersistedTakeoverAdmissionWaiter(),
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand,
      });
      const correlation = {
        mode: 'external_linked' as const,
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        attemptId: 'attempt-a',
        publisherPrecondition,
      };

      await expect(owner.reconcileRuntimeBindingFailure(correlation)).resolves.toMatchObject({
        status: 'failed', phase: 'spawning', currentStorageState: 'snapshot_complete',
        error: { code: 'spawn_failed' },
      });
      expect(sendHistoricalCommand).not.toHaveBeenCalled();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('rechecks current native writer prevention immediately before constructing the admission command', async () => {
    const activeServerDir = await mkdtemp(join(
      tmpdir(),
      'happier-external-linked-final-writer-safety-',
    ));
    const record = externalLinkedAdmissionReadyRecord();
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const correlation = {
      mode: 'external_linked' as const,
      sessionId: record.request.sessionId,
      operationId: record.operationId,
      attemptId: 'attempt-a',
      publisherPrecondition,
    };
    waiter.register({
      mode: 'external_linked',
      operationId: record.operationId,
      attemptId: 'attempt-a',
    });
    const linked = {
      rawSession: {
        id: record.request.sessionId,
        metadataVersion: 4,
        seq: 3,
        pendingVersion: 2,
        pendingCount: 0,
        pendingBlockedCount: 0,
        currentStorageState: 'machine_only',
        acceptedThroughServerSeq: null,
        materializationPublicationId: null,
        materializedThroughSourceAt: null,
        publishedThroughServerSeq: null,
        active: true,
        thinking: false,
      },
      metadata: {},
      sessionPath: '/workspace',
      agentId: 'example',
      machineId: record.request.source.machineId,
      remoteSessionId: record.request.source.remoteSessionId,
      linkGeneration: record.request.source.linkGeneration,
      source: { kind: 'jsonl', path: '/tmp/session.jsonl' },
    } as never;
    const loadExternalLinkedCurrent = vi.fn()
      .mockResolvedValueOnce({
        linked,
        occurrenceId: 'plugin-occurrence-1',
        quiescenceIdentity: 'verified-source-and-process',
        takeoverRefusal: null,
      })
      .mockResolvedValueOnce({
        linked: { ...(linked as object), linkGeneration: 'another-link' },
        occurrenceId: 'plugin-occurrence-1',
        quiescenceIdentity: 'verified-source-and-process',
        takeoverRefusal: null,
      });
    const sendHistoricalCommand = vi.fn();
    try {
      await writeExternalSessionOperationRecord(activeServerDir, record);
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: waiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand,
        loadExternalLinkedCurrent,
      });

      await expect(owner.admit(correlation)).rejects.toThrow(
        'external_linked_takeover_admission_authority_mismatch',
      );
      expect(loadExternalLinkedCurrent).toHaveBeenCalledTimes(2);
      expect(sendHistoricalCommand).not.toHaveBeenCalled();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('admits a linked Session when Home metadata advances during native inspection', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-linked-admission-metadata-'));
    const record = externalLinkedAdmissionReadyRecord();
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const correlation = {
      mode: 'external_linked' as const,
      sessionId: record.request.sessionId,
      operationId: record.operationId,
      attemptId: 'attempt-a',
      publisherPrecondition,
    };
    waiter.register({ mode: correlation.mode, operationId: correlation.operationId, attemptId: correlation.attemptId });
    const credentials = {
      token: `e30.${Buffer.from(JSON.stringify({ sub: 'linked-admission-metadata' })).toString('base64url')}.signature`,
      encryption: null,
    };
    const accountScope = resolveExternalSessionOperationAccountScope(activeServerDir, credentials.token);
    if (!accountScope) throw new Error('Expected the linked Session Account scope');

    const agentId = 'codex';
    const source = { kind: 'codexHome', home: 'user', homePath: join(activeServerDir, 'native') } as const;
    const qualifiedIdentity = buildLinkedExternalSessionQualifiedIdentityV1({
      agent: { pluginId: 'happier.agent.codex', localId: agentId }, sourceKind: source.kind,
    });
    const { machineId, remoteSessionId } = record.request.source;
    const linkedAtMs = 10;
    const initial = {
      ...record,
      request: { ...record.request, source: { ...record.request.source, linkGeneration: String(linkedAtMs), qualifiedIdentity } },
    };
    const metadataVersion = record.canonicalOwnerEvidence.linkedSessionRevision;
    const currentMetadataVersion = metadataVersion + 1;
    let rawSession = {
      ...createSessionRecordFixture({
        id: record.request.sessionId,
        encryptionMode: 'plain',
        metadataLayoutVersion: 1,
        metadata: JSON.stringify({ v: 1 }),
        metadataVersion,
        active: true,
        share: null,
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({
          v: 1,
          nativeSession: { externalSessionV1: {
            v: 1, agentId, source, machineId, remoteSessionId, linkedAtMs,
            qualifiedIdentity,
          } },
        })),
      }),
      currentStorageState: 'machine_only' as const,
      acceptedThroughServerSeq: null,
      materializationPublicationId: null,
      materializedThroughSourceAt: null,
      publishedThroughServerSeq: null,
      thinking: false,
    };
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      expect(path).toBe(`/v2/sessions/${correlation.sessionId}`);
      return { status: 200, data: { session: rawSession } };
    });
    let runtime: AdmittedPluginRuntimeFixture | undefined;
    try {
      runtime = await createAdmittedPluginRuntimeFixture({
        controller: pluginReloadController,
        happyHomeDir: join(activeServerDir, 'happier'),
        runtimeOptions: { pluginIds: ['happier.agent.codex'] },
      });
      await writeExternalSessionOperationRecord(activeServerDir, initial, { accountScope });
      const loaded = await loadPersistedLinkedExternalSession({ credentials, sessionId: correlation.sessionId, machineId });
      if (!loaded.ok) throw new Error(loaded.error);
      const linked: LoadedLinkedExternalSession = { ...loaded.session, sessionPath: '/workspace' };
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: waiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        loadExternalLinkedCurrent: async (_record, context) => {
          rawSession = { ...rawSession, metadataVersion: currentMetadataVersion };
          return {
            linked: context?.linked ?? linked,
            occurrenceId: 'plugin-occurrence-1',
            quiescenceIdentity: 'verified-source-and-process',
            takeoverRefusal: null,
          };
        },
        sendHistoricalCommand: async (command) => {
          if (command.kind !== 'admit_persisted_takeover' || command.mode !== 'external_linked') {
            throw new Error('Expected linked takeover admission');
          }
          if (command.expectedSessionMetadataVersion !== rawSession.metadataVersion) {
            return { v: 1, kind: 'error', errorCode: 'invalid_state', message: 'Session metadata advanced.' };
          }
          return {
            v: 1, kind: 'takeover_admitted', mode: command.mode,
            claim: command.claim, revision: command.expectedRevision, attemptId: command.attemptId,
          };
        },
      });
      await expect(owner.admit({ ...correlation, context: { credentials, accountScope, linked } })).resolves.toBeUndefined();
      await expect(readExternalSessionOperationRecord(activeServerDir, record.operationId, accountScope))
        .resolves.toMatchObject({
          phase: 'spawning',
          canonicalOwnerEvidence: { linkedSessionRevision: currentMetadataVersion, transcriptAuthorityRevision: rawSession.seq },
        });
    } finally {
      get.mockRestore();
      await runtime?.dispose();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('resumes a recoverable admission under a fresh attempt so a late attempt A cannot complete B', async () => {
    const activeServerDir = await mkdtemp(join(
      tmpdir(),
      'happier-takeover-resume-fresh-attempt-',
    ));
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const release = vi.fn(async () => undefined);
    try {
      // The first Resume episode launched attempt A under its own exclusion
      // claim and left exactly this recoverable row behind when admission
      // failed before commit.
      const base = admissionReadyRecord();
      const {
        acceptedThroughServerSeq: _acceptedThroughServerSeq,
        acknowledgedBatchId: _acknowledgedBatchId,
        ...checkpoint
      } = base.checkpoint;
      const initial: ExternalSessionOperationRecordV1 = {
        ...base,
        status: 'failed',
        checkpoint,
        bindings: {
          operationClaimId: 'attempt-a-claim',
          targetRuntimeAttemptId: 'attempt-a',
        },
        error: {
          code: 'admission_failed',
          message: 'Attempt A admission did not complete.',
          retryable: true,
          occurredAtMs: 3,
        },
      };
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const observed: {
        attemptIdAtSpawn?: string;
        staleAttemptSettled?: boolean;
        freshAttemptSettled?: boolean;
      } = {};
      const spawnSession = vi.fn(async () => {
        const running = await readExternalSessionOperationRecord(
          activeServerDir,
          initial.operationId,
        );
        observed.attemptIdAtSpawn = running?.bindings.targetRuntimeAttemptId;
        // The detached child launched under the released claim still reports
        // `{ mode, operationId, attemptId }` only, so a retained attempt would
        // let it satisfy the waiter this Resume registered.
        observed.staleAttemptSettled = waiter.settle(
          persistedAdmissionWaiterCorrelation({
            operationId: initial.operationId,
            attemptId: 'attempt-a',
          }),
          { status: 'committed' },
        );
        observed.freshAttemptSettled = waiter.settle(
          persistedAdmissionWaiterCorrelation({
            operationId: initial.operationId,
            attemptId: 'attempt-b',
          }),
          { status: 'committed' },
        );
        return {
          type: 'success' as const,
          sessionId: initial.request.sessionId,
        };
      });
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: 'attempt-b-claim',
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: initial.request.sessionId,
        }),
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: waiter,
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => 'attempt-b',
        nowMs: () => 100,
      });

      await expect(executor.resume({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        revision: initial.revision,
      })).resolves.toMatchObject({ ok: true });
      expect(observed).toEqual({
        attemptIdAtSpawn: 'attempt-b',
        staleAttemptSettled: false,
        freshAttemptSettled: true,
      });
      expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
        persistedTakeoverAdmission: {
          mode: 'persisted',
          operationId: initial.operationId,
          attemptId: 'attempt-b',
        },
      }));
      expect((
        await readExternalSessionOperationRecord(
          activeServerDir,
          initial.operationId,
        )
      )?.bindings).toMatchObject({
        operationClaimId: 'attempt-b-claim',
        targetRuntimeAttemptId: 'attempt-b',
      });
      expect(release).toHaveBeenCalledOnce();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('retries hosted-offline with a fresh attempt so late attempt A cannot complete B', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-runtime-retry-'));
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const release = vi.fn(async () => undefined);
    try {
      const base = admissionReadyRecord();
      const {
        publication: _publication,
        ...withoutPublication
      } = base;
      const {
        acceptedThroughServerSeq: _acceptedThroughServerSeq,
        acknowledgedBatchId: _acknowledgedBatchId,
        ...checkpoint
      } = base.checkpoint;
      const initial: ExternalSessionOperationRecordV1 = {
        ...withoutPublication,
        status: 'failed',
        phase: 'spawning',
        currentStorageState: 'hosted',
        checkpoint,
        bindings: {
          operationClaimId: 'attempt-a-claim',
          targetRuntimeAttemptId: 'attempt-a',
        },
        retryTargetPhase: 'spawning',
        error: {
          code: 'spawn_failed',
          message: 'Attempt A exited before runtime binding.',
          retryable: true,
          occurredAtMs: 3,
        },
      };
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const spawnSession = vi.fn(async () => {
        const running = await readExternalSessionOperationRecord(
          activeServerDir,
          initial.operationId,
        );
        expect(running).toMatchObject({
          status: 'running',
          phase: 'spawning',
          bindings: { targetRuntimeAttemptId: 'attempt-b' },
        });
        const completed = await mutateExternalSessionOperationRecordAtRevision(
          activeServerDir,
          initial.operationId,
          running!.revision,
          (fresh) => ({
            ...fresh,
            revision: fresh.revision + 1,
            status: 'completed',
            phase: 'finalizing',
            updatedAtMs: 102,
            terminalResult: { kind: 'completed' },
          }),
        );
        expect(completed.ok).toBe(true);
        expect(waiter.settle(persistedAdmissionWaiterCorrelation({
          operationId: initial.operationId,
          attemptId: 'attempt-a',
        }), { status: 'committed' })).toBe(false);
        expect(waiter.settle(persistedAdmissionWaiterCorrelation({
          operationId: initial.operationId,
          attemptId: 'attempt-b',
        }), { status: 'committed' })).toBe(true);
        return {
          type: 'success' as const,
          sessionId: initial.request.sessionId,
        };
      });
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: 'attempt-b-claim',
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: initial.request.sessionId,
        }),
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: waiter,
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => 'attempt-b',
        nowMs: () => 100,
      });

      await expect(executor.retry({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        revision: initial.revision,
      })).resolves.toMatchObject({
        ok: true,
        progress: {
          status: 'completed',
          phase: 'finalizing',
          currentStorageState: 'hosted',
        },
      });
      expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
        persistedTakeoverAdmission: {
          mode: 'persisted',
          operationId: initial.operationId,
          attemptId: 'attempt-b',
        },
      }));
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: waiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand: vi.fn(),
      });
      await expect(owner.runtimeBound(persistedAdmissionCorrelation({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        attemptId: 'attempt-a',
      }))).rejects.toThrow('persisted_takeover_runtime_bound_operation_mismatch');
      expect((
        await readExternalSessionOperationRecord(
          activeServerDir,
          initial.operationId,
        )
      )?.bindings.targetRuntimeAttemptId).toBe('attempt-b');
      expect(release).toHaveBeenCalledOnce();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('keeps a retry recoverable when its fenced spawn loses the agent before spawn', async () => {
    const debugLog = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const activeServerDir = await mkdtemp(
      join(tmpdir(), 'happier-takeover-runtime-fenced-spawn-'),
    );
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const release = vi.fn(async () => undefined);
    try {
      const base = admissionReadyRecord();
      const {
        publication: _publication,
        ...withoutPublication
      } = base;
      const {
        acceptedThroughServerSeq: _acceptedThroughServerSeq,
        acknowledgedBatchId: _acknowledgedBatchId,
        ...checkpoint
      } = base.checkpoint;
      const initial: ExternalSessionOperationRecordV1 = {
        ...withoutPublication,
        status: 'failed',
        phase: 'spawning',
        currentStorageState: 'hosted',
        checkpoint,
        bindings: {
          operationClaimId: 'attempt-a-claim',
          targetRuntimeAttemptId: 'attempt-a',
        },
        retryTargetPhase: 'spawning',
        error: {
          code: 'spawn_failed',
          message: 'Attempt A exited before runtime binding.',
          retryable: true,
          occurredAtMs: 3,
        },
      };
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: waiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand: vi.fn(),
        nowMs: () => 102,
      });
      const attemptIds = ['attempt-b'];
      const spawnSession = vi.fn();
      const spawnResolvedTakeoverSessionWithAgentLoss = vi
        .fn()
        .mockResolvedValueOnce({
          ok: false as const,
          code: 'agent_unavailable' as const,
        });
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: `claim-${attemptIds[0]}`,
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: initial.request.sessionId,
        }),
        reconcileRuntimeBindingFailure: owner.reconcileRuntimeBindingFailure,
        spawnResolvedTakeoverSession: spawnResolvedTakeoverSessionWithAgentLoss,
        spawnSession,
        admissionWaiter: waiter,
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => attemptIds.shift()!,
        nowMs: () => 100,
      });

      const firstRetry = await executor.retry({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        revision: initial.revision,
      });
      expect(firstRetry).toMatchObject({
        ok: true,
        progress: {
          status: 'failed',
          phase: 'spawning',
          currentStorageState: 'hosted',
          retryTargetPhase: 'spawning',
          error: { code: 'spawn_failed', retryable: true },
        },
      });
      expect(spawnSession).not.toHaveBeenCalled();
      expect(debugLog).toHaveBeenCalledWith('[externalSessions][internal_error]', expect.objectContaining({
        context: 'external_session.takeover_admission.fenced_spawn.agent_unavailable',
        errorCode: 'internal_error',
        errorKind: 'error',
      }));

      const recoverable = await readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      );
      expect(recoverable).toMatchObject({
        status: 'failed',
        phase: 'spawning',
        currentStorageState: 'hosted',
        bindings: { targetRuntimeAttemptId: 'attempt-b' },
        retryTargetPhase: 'spawning',
      });
      expect(
        isExternalSessionPersistedTakeoverAdmissionReady(recoverable!),
      ).toBe(true);
      await expect(owner.runtimeBound(persistedAdmissionCorrelation({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        attemptId: 'attempt-a',
      }))).rejects.toThrow(
        'persisted_takeover_runtime_bound_operation_mismatch',
      );
      expect(release).toHaveBeenCalledOnce();
    } finally {
      debugLog.mockRestore();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('completes runtime binding when passive observer retirement fails after admission', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-passive-release-'));
    const { retryTargetPhase: _retryTargetPhase, ...base } = admissionReadyRecord();
    const initial: ExternalSessionOperationRecordV1 = {
      ...base,
      status: 'running',
      bindings: { operationClaimId: 'admission-claim-1', targetRuntimeAttemptId: 'attempt-1' },
    };
    const correlation = persistedAdmissionCorrelation({
      sessionId: initial.request.sessionId,
      operationId: initial.operationId,
      attemptId: 'attempt-1',
    });
    const admissionWaiter = createPersistedTakeoverAdmissionWaiter();
    const registration = admissionWaiter.register(persistedAdmissionWaiterCorrelation({
      operationId: correlation.operationId,
      attemptId: correlation.attemptId,
    }));
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      expect(new URL(url).pathname).toBe('/v1/account/encryption/currentness');
      return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    });
    ambientCredentials.current = { token: 'test-token', encryption: null };
    const linked: LoadedLinkedExternalSession = {
      rawSession: {
        ...createSessionRecordFixture({
          id: correlation.sessionId,
          encryptionMode: 'plain',
          metadataLayoutVersion: 1,
          metadata: JSON.stringify({ v: 1 }),
          metadataVersion: initial.canonicalOwnerEvidence.linkedSessionRevision,
          ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({ v: 1 })),
          seq: base.publication!.publishedThroughServerSeq,
          active: true,
        }),
        currentStorageState: 'snapshot_complete',
        acceptedThroughServerSeq: null,
      },
      metadata: {},
      sessionPath: '/workspace',
      agentId: 'example',
      machineId: initial.request.source.machineId,
      remoteSessionId: initial.request.source.remoteSessionId,
      linkGeneration: initial.request.source.linkGeneration,
      source: { kind: 'claudeConfig', projectId: 'project-1' },
    };
    const reconcilePassiveFollowSession = vi.fn(async () => {
      throw new Error('injected observer release failure');
    });
    try {
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        loadCurrent: async () => ({
          linked,
          occurrenceId: exampleOccurrenceId,
          quiescenceIdentity: 'stopped-source-1',
          quiescence: createStoppedTakeoverQuiescenceFixture(initial),
        }),
        sendHistoricalCommand: async (command) => {
          if (command.kind !== 'admit_persisted_takeover' || command.mode !== 'persisted') {
            throw new Error('Expected persisted takeover admission');
          }
          return {
            v: 1,
            kind: 'takeover_admitted',
            mode: command.mode,
            claim: command.claim,
            revision: command.expectedRevision,
            attemptId: command.attemptId,
          };
        },
        reconcilePassiveFollowSession,
      });

      await expect(owner.admit(correlation)).resolves.toBeUndefined();
      expect(reconcilePassiveFollowSession).toHaveBeenCalledOnce();
      expect(registration.readOutcome()).toBeNull();

      await expect(owner.runtimeBound(correlation)).resolves.toBeUndefined();
      await expect(registration.outcome).resolves.toEqual({ status: 'committed' });
      await expect(readExternalSessionOperationRecord(activeServerDir, initial.operationId)).resolves.toMatchObject({
        status: 'completed',
        currentStorageState: 'hosted',
        terminalResult: { kind: 'completed' },
      });
    } finally {
      registration.cancel();
      get.mockRestore();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('durably converges an admitted attempt to hosted-offline when runtime_bound times out', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-runtime-timeout-'));
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const release = vi.fn(async () => undefined);
    try {
      const initial = admissionReadyRecord();
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: waiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand: vi.fn(),
        nowMs: () => 102,
      });
      const spawnSession = vi.fn(async () => {
        const admitting = await readExternalSessionOperationRecord(
          activeServerDir,
          initial.operationId,
        );
        const converged = await mutateExternalSessionOperationRecordAtRevision(
          activeServerDir,
          initial.operationId,
          admitting!.revision,
          (fresh) => {
            const {
              publication: _publication,
              retryTargetPhase: _retryTargetPhase,
              error: _error,
              ...withoutPublication
            } = fresh;
            const {
              acceptedThroughServerSeq: _acceptedThroughServerSeq,
              acknowledgedBatchId: _acknowledgedBatchId,
              ...checkpoint
            } = fresh.checkpoint;
            return {
              ...withoutPublication,
              revision: fresh.revision + 1,
              status: 'running',
              phase: 'spawning',
              currentStorageState: 'hosted',
              checkpoint,
              updatedAtMs: 101,
            };
          },
        );
        expect(converged.ok).toBe(true);
        const admission = waiter.getRegistration(persistedAdmissionWaiterCorrelation({
          operationId: initial.operationId,
          attemptId: 'attempt-1',
        }));
        if (!admission) throw new Error('Expected pending exact admission');
        const spawnAwaiterByKey = new Map<SessionTrackingKey, (session: import('@/daemon/types').TrackedSession) => void>();
        const startup = waitForSessionWebhook({
          trackingKey: legacyPidSessionTrackingKey(4202),
          pid: 4202,
          spawnAwaiterByKey,
          spawnResultResolverByKey: new Map(),
          spawnWebhookTimeoutByKey: new Map(),
          takeoverAdmission: admission,
          timeoutMs: 20,
          timeoutErrorMessage: 'startup timed out',
        });
        spawnAwaiterByKey.get(legacyPidSessionTrackingKey(4202))?.({ trackingKey: legacyPidSessionTrackingKey(4202), pid: 4202, startedBy: 'daemon', happySessionId: initial.request.sessionId });
        return await startup;
      });
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: 'resume-claim-1',
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: initial.request.sessionId,
        }),
        reconcileRuntimeBindingFailure: owner.reconcileRuntimeBindingFailure,
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: waiter,
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => 'attempt-1',
        nowMs: () => 100,
      });

      await expect(executor.resume({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        revision: initial.revision,
      })).resolves.toMatchObject({
        ok: true,
        progress: {
          status: 'failed',
          phase: 'spawning',
          currentStorageState: 'hosted',
          retryTargetPhase: 'spawning',
          error: { code: 'spawn_failed', retryable: true },
        },
      });
      await expect(readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      )).resolves.toMatchObject({
        status: 'failed',
        phase: 'spawning',
        currentStorageState: 'hosted',
        error: { code: 'spawn_failed' },
      });
      expect(release).toHaveBeenCalledOnce();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('keeps runtime-bound success authoritative when terminal staging cleanup outlives startup readiness', async () => {
    vi.useFakeTimers();
    const activeServerDir = await mkdtemp(
      join(tmpdir(), 'happier-takeover-runtime-cleanup-timeout-'),
    );
    let releaseCleanup!: () => void;
    let announceCleanupStarted!: () => void;
    const cleanupStarted = new Promise<void>((resolve) => {
      announceCleanupStarted = resolve;
    });
    const cleanupBlocked = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const cleanupTerminalStaging = vi.fn(async () => {
      announceCleanupStarted();
      await cleanupBlocked;
      return 'cleaned' as const;
    });
    let runtimeBound: Promise<void> | null = null;
    try {
      const initial = runtimeBoundReadyRecord();
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const waiter = createPersistedTakeoverAdmissionWaiter();
      const admission = waiter.register(persistedAdmissionWaiterCorrelation({
        operationId: initial.operationId,
        attemptId: 'attempt-1',
      }));
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: waiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand: vi.fn(),
        cleanupTerminalStaging,
        nowMs: () => 102,
      });

      let runtimeBoundSettled = false;
      runtimeBound = owner.runtimeBound(persistedAdmissionCorrelation({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        attemptId: 'attempt-1',
      })).finally(() => {
        runtimeBoundSettled = true;
      });
      await cleanupStarted;
      expect(cleanupTerminalStaging).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(20);

      await expect(admission.outcome).resolves.toEqual({ status: 'committed' });
      expect(runtimeBoundSettled).toBe(false);
      await expect(readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      )).resolves.toMatchObject({
        status: 'completed',
        phase: 'finalizing',
        currentStorageState: 'hosted',
        bindings: { targetRuntimeAttemptId: 'attempt-1' },
        terminalResult: { kind: 'completed' },
      });
      await expect(owner.runtimeBound(persistedAdmissionCorrelation({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        attemptId: 'attempt-1',
      }))).resolves.toBeUndefined();

      releaseCleanup();
      await expect(runtimeBound).resolves.toBeUndefined();
      await expect(readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      )).resolves.not.toMatchObject({
        status: 'failed',
        error: { code: 'spawn_failed' },
      });
    } finally {
      releaseCleanup();
      await runtimeBound?.catch(() => undefined);
      await rm(activeServerDir, { recursive: true, force: true });
      vi.useRealTimers();
    }
  });

  it('keeps runtime-bound success authoritative when its request aborts during terminal staging cleanup', async () => {
    const activeServerDir = await mkdtemp(
      join(tmpdir(), 'happier-takeover-runtime-cleanup-abort-'),
    );
    let releaseCleanup!: () => void;
    let announceCleanupStarted!: () => void;
    const cleanupStarted = new Promise<void>((resolve) => {
      announceCleanupStarted = resolve;
    });
    const cleanupBlocked = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const cleanupTerminalStaging = vi.fn(async () => {
      announceCleanupStarted();
      await cleanupBlocked;
      return 'cleaned' as const;
    });
    let runtimeBound: Promise<void> | null = null;
    try {
      const initial = runtimeBoundReadyRecord();
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const waiter = createPersistedTakeoverAdmissionWaiter();
      const admission = waiter.register(persistedAdmissionWaiterCorrelation({
        operationId: initial.operationId,
        attemptId: 'attempt-1',
      }));
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: waiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand: vi.fn(),
        cleanupTerminalStaging,
        nowMs: () => 102,
      });
      const controller = new AbortController();
      let runtimeBoundSettled = false;
      runtimeBound = owner.runtimeBound(persistedAdmissionCorrelation({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        attemptId: 'attempt-1',
        signal: controller.signal,
      })).finally(() => {
        runtimeBoundSettled = true;
      });
      await cleanupStarted;
      expect(cleanupTerminalStaging).toHaveBeenCalledOnce();

      controller.abort();

      await expect(admission.outcome).resolves.toEqual({ status: 'committed' });
      expect(runtimeBoundSettled).toBe(false);
      await expect(readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      )).resolves.toMatchObject({
        status: 'completed',
        phase: 'finalizing',
        currentStorageState: 'hosted',
        bindings: { targetRuntimeAttemptId: 'attempt-1' },
        terminalResult: { kind: 'completed' },
      });
      await expect(owner.runtimeBound(persistedAdmissionCorrelation({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        attemptId: 'attempt-1',
      }))).resolves.toBeUndefined();

      releaseCleanup();
      await expect(runtimeBound).resolves.toBeUndefined();
      await expect(readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      )).resolves.not.toMatchObject({
        status: 'failed',
        error: { code: 'spawn_failed' },
      });
    } finally {
      releaseCleanup();
      await runtimeBound?.catch(() => undefined);
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('keeps the imported snapshot authoritative when spawn fails before admit', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-pre-admit-spawn-failure-'));
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const release = vi.fn(async () => undefined);
    try {
      const initial = admissionReadyRecord();
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter: waiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand: vi.fn(),
        nowMs: () => 102,
      });
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: 'resume-claim-1',
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: initial.request.sessionId,
        }),
        reconcileRuntimeBindingFailure: owner.reconcileRuntimeBindingFailure,
        spawnResolvedTakeoverSession,
        spawnSession: vi.fn(async () => ({
          type: 'error' as const,
          errorCode: 'SPAWN_FAILED' as const,
          errorMessage: 'child did not start',
        })),
        admissionWaiter: waiter,
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => 'attempt-1',
        nowMs: () => 100,
      });

      await expect(executor.resume({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        revision: initial.revision,
      })).resolves.toMatchObject({
        ok: true,
        progress: {
          status: 'failed',
          phase: 'admitting',
          currentStorageState: 'snapshot_complete',
          retryTargetPhase: 'admitting',
          error: { code: 'admission_failed', retryable: true },
        },
      });
      await expect(readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      )).resolves.toMatchObject({
        status: 'failed',
        phase: 'admitting',
        currentStorageState: 'snapshot_complete',
        error: { code: 'admission_failed' },
      });
      expect(release).toHaveBeenCalledOnce();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['the launch', { ok: false as const, code: 'agent_error' as const }, { failureCause: { phase: 'external_session.takeover_launch', nativeErrorCode: 'agent_error' } }],
    ['the Agent', undefined, { runtimeIssueV1: { failureCause: { code: 'agent_resume_session_in_use' } } }],
    ['the replacement link', undefined, undefined],
  ])('handles %s after publishing Retry progress for an already hosted takeover', async (scenario, launchRefusal, cause) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-hosted-takeover-launch-refusal-'));
    const admissionWaiter = createPersistedTakeoverAdmissionWaiter();
    const base = runtimeBoundReadyRecord();
    const source = { kind: 'codexHome', home: 'user' } as const;
    const agentId = 'codex';
    const qualifiedIdentity = buildLinkedExternalSessionQualifiedIdentityV1({
      agent: { pluginId: 'happier.agent.codex', localId: agentId }, sourceKind: source.kind,
    });
    const linkedAtMs = 10;
    const replaceLink = scenario === 'the replacement link';
    const initial: ExternalSessionOperationRecordV1 = {
      ...base,
      request: {
        ...base.request,
        source: { ...base.request.source, qualifiedIdentity, linkGeneration: String(linkedAtMs) },
      },
      status: 'failed',
      retryTargetPhase: 'spawning',
      error: { code: 'spawn_failed', message: 'Previous start failed.', retryable: true, occurredAtMs: 3 },
    };
    const credentials = {
      token: `e30.${Buffer.from(JSON.stringify({ sub: 'hosted-retry' })).toString('base64url')}.signature`,
      encryption: null,
    };
    const accountScope = resolveExternalSessionOperationAccountScope(activeServerDir, credentials.token);
    if (!accountScope) throw new Error('Expected the Retry Account scope');
    const committedMetadataVersion = initial.canonicalOwnerEvidence.linkedSessionRevision + 1;
    let rawSession = {
      ...createSessionRecordFixture({
        id: initial.request.sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1,
        share: null, metadata: JSON.stringify({ v: 1 }), metadataVersion: committedMetadataVersion, active: true,
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({
          v: 1,
          nativeSession: { externalSessionV1: {
            v: 1, agentId, source, qualifiedIdentity,
            machineId: initial.request.source.machineId,
            remoteSessionId: initial.request.source.remoteSessionId,
            linkedAtMs: replaceLink ? linkedAtMs + 1 : linkedAtMs,
          } },
        })),
      }),
      currentStorageState: 'hosted' as const, acceptedThroughServerSeq: null, thinking: false, agentStateVersion: 0,
    };
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      expect(path).toBe(`/v2/sessions/${initial.request.sessionId}`);
      return { status: 200, data: { session: rawSession } };
    });
    const patch = vi.spyOn(axios, 'patch').mockImplementation(async (url, input) => {
      expect(new URL(url).pathname).toBe(`/v2/sessions/${initial.request.sessionId}`);
      const mutation = SessionMetadataTuplePatchV1Schema.parse(input);
      if (mutation.mode !== 'owner') throw new Error('Expected an owner metadata tuple mutation');
      expect(mutation).toMatchObject({
        expectedOwnerMetadata: rawSession.ownerMetadata, sharedMetadata: { expectedVersion: rawSession.metadataVersion },
      });
      rawSession = { ...rawSession, ownerMetadata: mutation.ownerMetadata, metadata: mutation.sharedMetadata.ciphertext,
        metadataVersion: rawSession.metadataVersion + 1, agentState: mutation.agentState.ciphertext,
        agentStateVersion: rawSession.agentStateVersion + 1 };
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: rawSession.metadataVersion }, agentState: { version: rawSession.agentStateVersion } } };
    });
    try {
      await writeExternalSessionOperationRecord(activeServerDir, initial, { accountScope });
      const resolveSpawnOptions = vi.fn(async (): Promise<ExternalTakeoverSpawnResolution> => {
        expect(rawSession.metadataVersion).toBe(committedMetadataVersion + 1);
        return launchRefusal ?? { ok: true, value: {
          ...resolvedSpawn({ directory: '/tmp/session' }), remoteSessionId: initial.request.source.remoteSessionId,
        } };
      });
      const owner = createExternalSessionPersistedTakeoverAdmissionOwner({
        activeServerDir,
        admissionWaiter,
        isFollowSuspended: () => true,
        suspendFollow: async () => undefined,
        sendHistoricalCommand: vi.fn(),
        loadCanonicalTarget: async () => {
          const loaded = await loadPersistedLinkedExternalSession({
            credentials, sessionId: initial.request.sessionId, machineId: initial.request.source.machineId,
          });
          if (!loaded.ok) throw new Error(loaded.error);
          return { ...loaded.session, sessionPath: null };
        },
        resolveSpawnOptions,
      });
      const code = 'agent_resume_session_in_use';
      const spawnSession = vi.fn(async () => ({ type: 'error' as const, errorCode: 'SPAWN_FAILED' as const, errorMessage: 'private',
        errorDetail: { kind: 'launch_error' as const, code, message: 'private',
          failureCause: { code, phase: 'thread_open' as const, failureReason: 'unclassified_provider_error' as const, retryable: false } } }));
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: createExternalSessionOperationExclusion({
          activeServerDir, ownerId: 'native-takeover-refusal',
        }),
        publishProgress: (input) => publishExternalSessionOperationProgress({ ...input, activeServerDir }),
        prepareSpawn: owner.prepareSpawn,
        reconcileRuntimeBindingFailure: owner.reconcileRuntimeBindingFailure,
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter,
        isHostedAdmissionAvailable: () => true,
      });
      const result = await executor.retry({
        sessionId: initial.request.sessionId, operationId: initial.operationId, revision: initial.revision,
      }, { credentials, accountScope });
      expect(rawSession.metadataVersion).toBeGreaterThan(committedMetadataVersion);
      expect(result).toMatchObject({
        ok: true,
        progress: {
          status: 'failed', phase: 'spawning', currentStorageState: 'hosted', retryTargetPhase: 'spawning',
          error: {
            code: 'spawn_failed', retryable: true, ...cause,
          },
        },
      });
      expect(resolveSpawnOptions).toHaveBeenCalledTimes(replaceLink ? 0 : 1);
      expect(spawnSession).toHaveBeenCalledTimes(launchRefusal || replaceLink ? 0 : 1);
    } finally {
      patch.mockRestore();
      get.mockRestore();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('returns internal_error without effects when the canonical admission record is corrupt', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-admission-corrupt-'));
    try {
      const initial = admissionReadyRecord();
      const recordKey = createHash('sha256')
        .update(initial.operationId, 'utf8')
        .digest('hex');
      const recordsDir = join(
        activeServerDir,
        'external-session-operations',
        'by-account',
        `sub-${createHash('sha256').update('vitest', 'utf8').digest('hex').slice(0, 32)}`,
        'records',
      );
      await mkdir(recordsDir, { recursive: true });
      await writeFile(join(recordsDir, `${recordKey}.json`), '{"v":', 'utf8');
      const acquireImplementation: ExternalSessionOperationExclusion['acquire'] =
        async () => ({
          status: 'conflict',
          reason: 'active_operation',
          active: null,
        });
      const acquire = vi.fn(acquireImplementation);
      const prepareSpawn = vi.fn();
      const spawnSession = vi.fn();
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: { acquire },
        prepareSpawn,
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: {
          isPending: vi.fn(() => false),
          register: vi.fn(),
          settle: vi.fn(),
        },
        isHostedAdmissionAvailable: () => true,
      });

      await expect(executor.resume({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        revision: initial.revision,
      })).resolves.toMatchObject({
        ok: false,
        error: { code: 'internal_error' },
      });
      expect(acquire).not.toHaveBeenCalled();
      expect(prepareSpawn).not.toHaveBeenCalled();
      expect(spawnSession).not.toHaveBeenCalled();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('recovers exact admission and releases the claim when the spawn call throws', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-admission-'));
    const release = vi.fn(async () => undefined);
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const spawnSession = vi.fn(async () => {
      throw new Error('spawn response was ambiguous');
    });
    try {
      const base = admissionReadyRecord();
      const {
        acceptedThroughServerSeq: _acceptedThroughServerSeq,
        acknowledgedBatchId: _acknowledgedBatchId,
        ...checkpoint
      } = base.checkpoint;
      const initial: ExternalSessionOperationRecordV1 = {
        ...base,
        status: 'failed',
        checkpoint,
        error: {
          code: 'admission_failed',
          message: 'Known precommit admission failure.',
          retryable: true,
          occurredAtMs: 3,
        },
      };
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: 'resume-claim-1',
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: 'session-1',
        }),
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: waiter,
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => 'attempt-1',
        nowMs: () => 100,
      });

      const result = await executor.resume({
        sessionId: 'session-1',
        operationId: initial.operationId,
        revision: initial.revision,
      });
      expect(spawnSession).toHaveBeenCalledOnce();
      expect(spawnSession).toHaveBeenCalledWith({
        directory: '/workspace',
        existingSessionId: 'session-1',
        transcriptStorage: 'persisted',
        persistedTakeoverAdmission: {
          mode: 'persisted',
          operationId: initial.operationId,
          attemptId: 'attempt-1',
        },
      });
      expect(result).toMatchObject({
        ok: true,
        progress: {
          status: 'failed',
          phase: 'admitting',
          retryTargetPhase: 'admitting',
          error: { code: 'admission_failed', retryable: true },
        },
      });
      const failed = await readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      );
      expect(failed?.bindings).toMatchObject({
        operationClaimId: 'resume-claim-1',
        targetRuntimeAttemptId: 'attempt-1',
      });
      expect(release).toHaveBeenCalledOnce();
      expect(waiter.settle({ mode: 'persisted', operationId: initial.operationId, attemptId: 'attempt-1' }, { status: 'committed' })).toBe(false);
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  // POSIX-only: forcing the durable record store to reject a write needs
  // directory permissions, and Windows `chmod` cannot express them.
  it.skipIf(process.platform === 'win32')('refuses to report a stranded precommit admission as recovered when its transition cannot commit', async () => {
    const activeServerDir = await mkdtemp(join(
      tmpdir(),
      'happier-takeover-admission-recovery-unresolved-',
    ));
    const release = vi.fn(async () => undefined);
    const initial = admissionReadyRecord();
    let lockedRecordsDirectory: string | null = null;
    try {
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const spawnSession = vi.fn(async () => {
        // The operation is committed to `running`/`admitting` for this exact
        // attempt by now; make the durable store reject the recovery write.
        lockedRecordsDirectory = await resolveDurableRecordsDirectory(
          activeServerDir,
          initial.operationId,
        );
        await chmod(lockedRecordsDirectory, 0o500);
        return {
          type: 'error' as const,
          errorCode: 'SPAWN_FAILED' as const,
          errorMessage: 'child did not start',
        };
      });
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: 'resume-claim-1',
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: initial.request.sessionId,
        }),
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: {
          isPending: vi.fn(() => true),
          register: vi.fn(() => ({
            outcome: new Promise<PersistedTakeoverAdmissionOutcome>(() => undefined),
            readOutcome: vi.fn(() => null),
            cancel: vi.fn(),
          })),
          settle: vi.fn(),
        },
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => 'attempt-1',
        nowMs: () => 100,
      });

      // The claim is released and the waiter cancelled in the same turn, so an
      // operation still parked at `running`/`admitting` is stranded, not
      // recovered, and must never be published as a successful outcome.
      await expect(executor.resume({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        revision: initial.revision,
      })).resolves.toMatchObject({
        ok: false,
        error: { code: 'internal_error' },
      });
      await chmod(lockedRecordsDirectory!, 0o700);
      lockedRecordsDirectory = null;
      expect(await readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      )).toMatchObject({ status: 'running', phase: 'admitting' });
      expect(release).toHaveBeenCalledOnce();
    } finally {
      if (lockedRecordsDirectory) {
        await chmod(lockedRecordsDirectory, 0o700).catch(() => undefined);
      }
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('recovers a definitively rejected precommit admission that already advanced the operation revision', async () => {
    const activeServerDir = await mkdtemp(join(
      tmpdir(),
      'happier-takeover-admission-precommit-rejection-',
    ));
    const debugLog = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const release = vi.fn(async () => undefined);
    const admission = deferredAdmissionOutcome();
    const initial = admissionReadyRecord();
    // Reproduces the admission owner's own committed authority refresh: before
    // sending the Server command it CASes `record.revision -> revision + 1`
    // with refreshed transcript/pending authority evidence. Any recovery that
    // marks failure at the action's pre-preparation revision is already stale.
    const spawnSession = vi.fn(async () => {
      const latest = await readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      );
      if (!latest) throw new Error('expected an admitting operation record');
      const prepared = await mutateExternalSessionOperationRecordAtRevision(
        activeServerDir,
        latest.operationId,
        latest.revision,
        (fresh) => ({
          ...fresh,
          revision: fresh.revision + 1,
          canonicalOwnerEvidence: {
            ...fresh.canonicalOwnerEvidence,
            linkedSessionRevision: 5,
            transcriptAuthorityRevision: 9,
          },
          updatedAtMs: 100,
        }),
      );
      if (!prepared.ok) throw new Error('expected prepared authority commit');
      return { type: 'success' as const, sessionId: 'session-1' };
    });
    try {
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: 'resume-claim-1',
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: 'session-1',
        }),
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: {
          isPending: vi.fn(() => true),
          register: vi.fn(() => ({
            outcome: admission.outcome,
            readOutcome: vi.fn(() => null),
            cancel: vi.fn(),
          })),
          settle: vi.fn(),
        },
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => 'attempt-1',
        nowMs: () => 100,
      });

      const resultPromise = executor.resume({
        sessionId: 'session-1',
        operationId: initial.operationId,
        revision: initial.revision,
      });
      await vi.waitFor(() => expect(spawnSession).toHaveBeenCalledOnce());
      admission.settle({
        status: 'failed',
        errorCode: 'persisted_takeover_admission_storage_mode_conflict',
      });

      await expect(resultPromise).resolves.toMatchObject({
        ok: true,
        progress: {
          status: 'failed',
          phase: 'admitting',
          retryTargetPhase: 'admitting',
          error: { code: 'admission_failed', retryable: true },
        },
      });
      expect(debugLog).toHaveBeenCalledWith('[externalSessions][internal_error]', expect.objectContaining({
        context: 'external_session.takeover_admission.outcome.persisted_takeover_admission_storage_mode_conflict',
      }));
      const recovered = await readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      );
      expect(recovered).toMatchObject({
        status: 'failed',
        phase: 'admitting',
        retryTargetPhase: 'admitting',
        error: { code: 'admission_failed', retryable: true },
        bindings: { targetRuntimeAttemptId: 'attempt-1' },
      });
      // The refreshed authority evidence stays intact so the operation stays
      // eligible for the canonical authority-reconciliation Retry route.
      expect(recovered?.canonicalOwnerEvidence).toMatchObject({
        transcriptAuthorityRevision: 9,
      });
      expect(isExternalSessionPersistedTakeoverAdmissionReady(recovered!))
        .toBe(true);
    } finally {
      debugLog.mockRestore();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('keeps the claim until delayed strict admission fails after ordinary spawn readiness', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-admission-'));
    const admission = deferredAdmissionOutcome();
    const release = vi.fn(async () => undefined);
    const cancelAdmissionWait = vi.fn();
    const spawnSession = vi.fn(async () => ({
      type: 'success' as const,
      sessionId: 'session-1',
    }));
    try {
      const initial = admissionReadyRecord();
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: 'resume-claim-1',
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: 'session-1',
        }),
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: {
          isPending: vi.fn(() => true),
          register: vi.fn(() => ({
            outcome: admission.outcome,
            readOutcome: vi.fn(() => null),
            cancel: cancelAdmissionWait,
          })),
          settle: vi.fn(),
        },
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => 'attempt-1',
        nowMs: () => 100,
      });

      let settled = false;
      const resultPromise = executor.resume({
        sessionId: 'session-1',
        operationId: initial.operationId,
        revision: initial.revision,
      }).finally(() => {
        settled = true;
      });

      await vi.waitFor(() => expect(spawnSession).toHaveBeenCalledOnce());
      expect(settled).toBe(false);
      expect(release).not.toHaveBeenCalled();

      admission.settle({
        status: 'failed',
        errorCode: 'persisted_takeover_admission_failed',
      });

      await expect(resultPromise).resolves.toMatchObject({
        ok: true,
        progress: {
          status: 'failed',
          phase: 'admitting',
          retryTargetPhase: 'admitting',
          error: { code: 'admission_failed', retryable: true },
        },
      });
      expect(release).toHaveBeenCalledOnce();
      expect(cancelAdmissionWait).toHaveBeenCalledOnce();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('rereads the server-converged spawning row after strict admission commits', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-admission-'));
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const release = vi.fn(async () => undefined);
    const spawnSession = vi.fn(async () => ({
      type: 'success' as const,
      sessionId: 'session-1',
    }));
    try {
      const initial = admissionReadyRecord();
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: {
          acquire: vi.fn(async (operationRequest) => ({
            status: 'acquired' as const,
            claim: {
              record: {
                schemaVersion: 2 as const,
                claimId: 'resume-claim-1',
                ownerId: 'takeover-admission-test',
                request: operationRequest,
                acquiredAtMs: 1,
              },
              release,
            },
          })),
        },
        prepareSpawn: async () => resolvedSpawn({
          directory: '/workspace',
          existingSessionId: 'session-1',
        }),
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: waiter,
        isHostedAdmissionAvailable: () => true,
        createAttemptId: () => 'attempt-1',
        nowMs: () => 100,
      });
      const resultPromise = executor.resume({
        sessionId: 'session-1',
        operationId: initial.operationId,
        revision: initial.revision,
      });

      await vi.waitFor(() => expect(spawnSession).toHaveBeenCalledOnce());
      const admitting = await readExternalSessionOperationRecord(
        activeServerDir,
        initial.operationId,
      );
      expect(admitting).not.toBeNull();
      const converged = await mutateExternalSessionOperationRecordAtRevision(
        activeServerDir,
        initial.operationId,
        admitting!.revision,
        (fresh) => {
          const { publication: _publication, ...withoutPublication } = fresh;
          return {
            ...withoutPublication,
            revision: fresh.revision + 1,
            phase: 'spawning',
            currentStorageState: 'hosted',
            updatedAtMs: 101,
          };
        },
      );
      expect(converged.ok).toBe(true);
      waiter.settle(persistedAdmissionWaiterCorrelation({
        operationId: initial.operationId,
        attemptId: 'attempt-1',
      }), { status: 'committed' });

      await expect(resultPromise).resolves.toMatchObject({
        ok: true,
        progress: {
          revision: initial.revision + 2,
          status: 'running',
          phase: 'spawning',
          currentStorageState: 'hosted',
        },
      });
      expect(release).toHaveBeenCalledOnce();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });



  it.each([
    'publish',
    'prepare_spawn',
    'prepare_source_advanced',
    'prepare_source_changed',
    'prepare_not_allowed',
    'prepare_reconciliation_required',
    'register_wait',
    'spawn',
  ] as const)(
    'restores a retryable admission row when %s fails after the attempt commit',
    async (failureStage) => {
      const debugLog = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
      const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-admission-'));
      const release = vi.fn(async () => undefined);
      const cancelAdmissionWait = vi.fn();
      const publishProgress = vi.fn(async () => undefined);
      const prepareSpawn = vi.fn(async () => resolvedSpawn({
        directory: '/workspace',
        existingSessionId: 'session-1',
      }));
      const registerAdmissionWait = vi.fn(() => ({
        outcome: Promise.resolve<PersistedTakeoverAdmissionOutcome>({
          status: 'failed',
          errorCode: 'persisted_takeover_admission_failed',
        }),
        readOutcome: vi.fn(() => (
          failureStage === 'spawn'
            ? {
                status: 'failed' as const,
                errorCode: 'persisted_takeover_admission_failed',
              }
            : null
        )),
        cancel: cancelAdmissionWait,
      }));
      const spawnSession = vi.fn(async () => ({
        type: 'success' as const,
        sessionId: 'session-1',
      }));
      const initial = admissionReadyRecord();
      const sourceCursor = 'source-cursor-b';
      if (failureStage === 'publish') {
        publishProgress.mockRejectedValueOnce(new Error('publish failed'));
      } else if (failureStage === 'prepare_spawn') {
        prepareSpawn.mockRejectedValueOnce(new Error('prepare failed'));
      } else if (failureStage === 'prepare_source_advanced') {
        prepareSpawn.mockImplementationOnce(async () => {
          await assertExternalSessionPersistedTakeoverSourceContinuity({
            record: { ...initial, canonicalOwnerEvidence: {
              ...initial.canonicalOwnerEvidence,
              sourceSnapshotEvidenceRef: sourceCursor,
            } },
            providerOps: { readAfterTranscript: async () => ({
              outcome: 'advanced', items: [], nextCursor: 'source-cursor-c',
              boundary: 'source-boundary-c', hasMore: false,
            }) },
            source: { kind: 'jsonl' },
            requirement: 'already_current_for_admission',
          });
          throw new Error('Expected admission continuity to require catch-up');
        });
      } else if (failureStage === 'prepare_source_changed') {
        prepareSpawn.mockRejectedValueOnce(new ExternalSessionPersistedTakeoverPreflightError('source_changed', 'Captured source changed.'));
      } else if (failureStage === 'prepare_not_allowed') {
        prepareSpawn.mockRejectedValueOnce(new ExternalSessionPersistedTakeoverPreflightError('not_allowed', 'The external process is still running.'));
      } else if (failureStage === 'prepare_reconciliation_required') {
        prepareSpawn.mockRejectedValueOnce(new ExternalSessionPersistedTakeoverPreflightError('reconciliation_required', 'The linked metadata needs reconciliation.'));
      } else if (failureStage === 'register_wait') {
        registerAdmissionWait.mockImplementationOnce(() => {
          throw new Error('wait registration failed');
        });
      } else {
        spawnSession.mockRejectedValueOnce(new Error('spawn outcome ambiguous'));
      }
      try {
        await writeExternalSessionOperationRecord(activeServerDir, failureStage === 'prepare_source_advanced' ? {
          ...initial, bindings: { ...initial.bindings, historicalImportJobId: 'original-import' },
          canonicalOwnerEvidence: { ...initial.canonicalOwnerEvidence, sourceSnapshotEvidenceRef: sourceCursor },
        } : initial);
        const executor = createExternalSessionTakeoverAdmissionActionExecutor({
          activeServerDir,
          operationExclusion: {
            acquire: vi.fn(async (operationRequest) => ({
              status: 'acquired' as const,
              claim: {
                record: {
                  schemaVersion: 2 as const,
                  claimId: 'resume-claim-1',
                  ownerId: 'takeover-admission-test',
                  request: operationRequest,
                  acquiredAtMs: 1,
              },
              release,
            },
          })),
          },
          prepareSpawn,
          spawnResolvedTakeoverSession,
          spawnSession,
          admissionWaiter: {
            isPending: vi.fn(() => true),
            register: registerAdmissionWait,
            settle: vi.fn(),
          },
          isHostedAdmissionAvailable: () => true,
          publishProgress,
          createAttemptId: () => 'attempt-1',
          nowMs: () => 100,
        });

        const result = await executor.resume({
          sessionId: 'session-1',
          operationId: initial.operationId,
          revision: initial.revision,
        });

        if (failureStage === 'prepare_source_advanced') {
          expect(result).toMatchObject({ ok: true, progress: {
            revision: initial.revision + 2,
            status: 'awaiting_user_resume',
            phase: 'final_catch_up',
            currentStorageState: 'snapshot_complete',
          } });
          const settled = await readExternalSessionOperationRecord(activeServerDir, initial.operationId);
          expect(settled).toMatchObject({
            priorStableStorage: { state: 'snapshot_complete', publication: initial.publication },
            fence: { kind: 'incomplete_update', publication: initial.publication },
            checkpoint: { acceptedThroughServerSeq: 3 },
            bindings: { historicalImportJobId: 'original-import' },
            canonicalOwnerEvidence: { sourceSnapshotEvidenceRef: sourceCursor },
          });
          expect(spawnSession).not.toHaveBeenCalled();
          expect(release).toHaveBeenCalledOnce();
          return;
        }
        if (failureStage === 'prepare_not_allowed' || failureStage === 'prepare_reconciliation_required') {
          expect(result).toMatchObject({
            ok: false,
            error: { code: failureStage === 'prepare_not_allowed' ? 'not_allowed' : 'reconciliation_required' },
          });
          const settled = await readExternalSessionOperationRecord(activeServerDir, initial.operationId);
          expect(settled).toMatchObject({ status: 'awaiting_user_resume', phase: 'admitting' });
          expect(settled?.error).toBeUndefined();
          if (!settled) throw new Error('Expected the settled local operation');
          expect(isExternalSessionPersistedTakeoverAdmissionReady(settled)).toBe(true);
          expect(spawnSession).not.toHaveBeenCalled();
          expect(release).toHaveBeenCalledOnce();
          return;
        }
        const code = failureStage === 'prepare_source_changed' ? 'source_changed' : 'admission_failed';
        expect(result).toMatchObject({
          ok: true,
          progress: {
            revision: initial.revision + 2,
            status: 'failed',
            phase: 'admitting',
            retryTargetPhase: 'admitting',
            error: { code, retryable: true },
          },
        });
        const failed = await readExternalSessionOperationRecord(
          activeServerDir,
          initial.operationId,
        );
        expect(failed).toMatchObject({
          revision: initial.revision + 2,
          status: 'failed',
          phase: 'admitting',
          retryTargetPhase: 'admitting',
          bindings: {
            operationClaimId: 'resume-claim-1',
            targetRuntimeAttemptId: 'attempt-1',
          },
          error: { code, retryable: true },
        });
        expect(publishProgress).toHaveBeenLastCalledWith({
          sessionId: 'session-1',
          progress: expect.objectContaining({
            revision: initial.revision + 2,
            status: 'failed',
          }),
        });
        expect(release).toHaveBeenCalledOnce();
        if (failureStage === 'prepare_source_changed') {
          if (!failed) throw new Error('Expected the settled local operation');
          expect(isExternalSessionPersistedTakeoverAdmissionReady(failed)).toBe(true);
        } else {
          expect(debugLog).toHaveBeenCalledWith('[externalSessions][internal_error]', expect.objectContaining({
            context: `external_session.takeover_admission.${failureStage}`,
            errorCode: 'internal_error',
            errorKind: 'error',
          }));
        }
      } finally {
        debugLog.mockRestore();
        await rm(activeServerDir, { recursive: true, force: true });
      }
    },
  );

  it('returns upgrade_required with zero effects when current hosted admission is unavailable', async () => {
    const acquire = vi.fn();
    const prepareSpawn = vi.fn();
    const spawnSession = vi.fn();
    const registerAdmissionWait = vi.fn();
    const publishProgress = vi.fn();
    const executor = createExternalSessionTakeoverAdmissionActionExecutor({
      activeServerDir: '/unused',
      operationExclusion: { acquire },
      prepareSpawn,
      spawnResolvedTakeoverSession,
      spawnSession,
      admissionWaiter: {
        isPending: vi.fn(() => false),
        register: registerAdmissionWait,
        settle: vi.fn(),
      },
      isHostedAdmissionAvailable: () => false,
      publishProgress,
    });

    await expect(executor.resume({
      sessionId: 'session-1',
      operationId: 'external-takeover:operation-1',
      revision: 7,
    })).resolves.toEqual({
      ok: false,
      error: {
        code: 'upgrade_required',
        message: 'Persisted takeover admission requires a newer server.',
      },
    });
    expect(acquire).not.toHaveBeenCalled();
    expect(prepareSpawn).not.toHaveBeenCalled();
    expect(spawnSession).not.toHaveBeenCalled();
    expect(registerAdmissionWait).not.toHaveBeenCalled();
    expect(publishProgress).not.toHaveBeenCalled();
  });

  it('keeps an unavailable authority reconciliation recoverable with zero admission effects', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-admission-unresolved-'));
    const acquire = vi.fn();
    const prepareSpawn = vi.fn();
    const spawnSession = vi.fn();
    const registerAdmissionWait = vi.fn();
    const publishProgress = vi.fn();
    try {
      const base = admissionReadyRecord();
      const {
        acceptedThroughServerSeq: _acceptedThroughServerSeq,
        acknowledgedBatchId: _acknowledgedBatchId,
        ...checkpoint
      } = base.checkpoint;
      const initial: ExternalSessionOperationRecordV1 = {
        ...base,
        status: 'failed',
        checkpoint,
        canonicalOwnerEvidence: {
          ...base.canonicalOwnerEvidence,
          transcriptAuthorityRevision: 3,
        },
        fence: { kind: 'none' },
        error: {
          code: 'admission_failed',
          message: 'Admission outcome is unresolved.',
          retryable: true,
          occurredAtMs: 3,
        },
      };
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: { acquire },
        prepareSpawn,
        reconcileAuthority: async () => null,
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: {
          isPending: vi.fn(() => false),
          register: registerAdmissionWait,
          settle: vi.fn(),
        },
        isHostedAdmissionAvailable: () => true,
        publishProgress,
      });

      await expect(executor.resume({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        revision: initial.revision,
      })).resolves.toMatchObject({
        ok: false,
        error: { code: 'source_unavailable' },
      });
      expect(acquire).not.toHaveBeenCalled();
      expect(prepareSpawn).not.toHaveBeenCalled();
      expect(spawnSession).not.toHaveBeenCalled();
      expect(registerAdmissionWait).not.toHaveBeenCalled();
      expect(publishProgress).not.toHaveBeenCalled();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('converges an explicit authority action to hosted offline before any admission effects', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-admission-hosted-reconcile-'));
    const acquire = vi.fn();
    const prepareSpawn = vi.fn();
    const spawnSession = vi.fn();
    try {
      const base = admissionReadyRecord();
      const {
        acceptedThroughServerSeq: _acceptedThroughServerSeq,
        acknowledgedBatchId: _acknowledgedBatchId,
        ...checkpoint
      } = base.checkpoint;
      const initial: ExternalSessionOperationRecordV1 = {
        ...base,
        status: 'failed',
        checkpoint,
        canonicalOwnerEvidence: {
          ...base.canonicalOwnerEvidence,
          transcriptAuthorityRevision: 3,
        },
        fence: { kind: 'none' },
        error: {
          code: 'admission_failed',
          message: 'Admission outcome is unresolved.',
          retryable: true,
          occurredAtMs: 3,
        },
      };
      const {
        publication: _publication,
        ...withoutPublication
      } = initial;
      const hosted: ExternalSessionOperationRecordV1 = {
        ...withoutPublication,
        revision: initial.revision + 1,
        status: 'failed',
        phase: 'spawning',
        currentStorageState: 'hosted',
        checkpoint,
        fence: { kind: 'none' },
        retryTargetPhase: 'spawning',
        error: {
          code: 'spawn_failed',
          message: 'Admitted runtime remains offline.',
          retryable: true,
          occurredAtMs: 4,
        },
      };
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const reconcileAuthority = vi.fn(async () => hosted);
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: { acquire },
        prepareSpawn,
        reconcileAuthority,
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: createPersistedTakeoverAdmissionWaiter(),
        isHostedAdmissionAvailable: () => true,
      });

      await expect(executor.resume({
        sessionId: initial.request.sessionId,
        operationId: initial.operationId,
        revision: initial.revision,
      })).resolves.toMatchObject({
        ok: true,
        progress: {
          status: 'failed',
          phase: 'spawning',
          currentStorageState: 'hosted',
        },
      });
      expect(reconcileAuthority).toHaveBeenCalledOnce();
      expect(acquire).not.toHaveBeenCalled();
      expect(prepareSpawn).not.toHaveBeenCalled();
      expect(spawnSession).not.toHaveBeenCalled();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('refuses validating takeover records without spawning or inventing skipped work', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-takeover-admission-'));
    const spawnSession = vi.fn();
    try {
      const initial = {
        ...admissionReadyRecord(),
        phase: 'validating' as const,
        retryTargetPhase: 'validating' as const,
        checkpoint: {
          sourcePagesRead: 0,
          stagedItemCount: 0,
          importedItemCount: 0,
          requiredItemFailures: {
            total: 0,
            record: 0,
            media: 0,
            conversion: 0,
            diagnosticsTruncated: false,
            diagnostics: [],
          },
        },
      };
      await writeExternalSessionOperationRecord(activeServerDir, initial);
      const executor = createExternalSessionTakeoverAdmissionActionExecutor({
        activeServerDir,
        operationExclusion: { acquire: vi.fn() },
        prepareSpawn: vi.fn(),
        spawnResolvedTakeoverSession,
        spawnSession,
        admissionWaiter: {
          isPending: vi.fn(() => false),
          register: vi.fn(),
          settle: vi.fn(),
        },
        isHostedAdmissionAvailable: () => true,
      });

      const result = await executor.resume({
        sessionId: 'session-1',
        operationId: initial.operationId,
        revision: initial.revision,
      });

      expect(result).toEqual({
        ok: false,
        error: {
          code: 'invalid_state',
          message: 'Persisted takeover is not ready for runtime admission.',
        },
      });
      expect(spawnSession).not.toHaveBeenCalled();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });
});
