import { ExternalHistoryImportV1Schema, removeLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { SessionMetadataOwnerPatchV1, ExternalSessionOperationRecordV1, ExternalSessionOperationSocketCommandV1, ExternalSessionOperationSocketResponseV1, SessionMetadataPublisherPreconditionV1 } from '@happier-dev/protocol';
import { applyRuntimeDescriptorSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { TakeoverStartFailureCause } from './takeoverSpawnFailure';

import type {
  PersistedTakeoverAdmissionWaiter,
  PersistedTakeoverAdmissionContext,
} from '@/daemon/spawn/persistedTakeoverAdmission';
import type { ExternalSessionAgentStatusReader } from '@/api/session/external/takeover/inspectExternalSessionDestructiveQuiescence';
import { waitForPendingAcceptedSessionWorkspace } from '@/daemon/sessions/registerAcceptedSessionWorkspace';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import {
  resolveExternalTakeoverSpawnOptions,
  type ResolvedExternalTakeoverSpawn,
} from '@/api/session/external/takeover/resolveExternalTakeoverSpawnOptions';
import type {
  LoadedLinkedExternalSession,
} from '@/api/session/external/takeover/loadLinkedExternalSession';
import { readStoredCredentials } from '@/persistence';
import {
  prepareSessionMetadataTuplePatchForTransaction,
} from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';

import {
  mutateExternalSessionOperationRecordAtRevision,
  readExternalSessionOperationRecord,
} from './operationRecordStore';
import type {
  ExternalSessionPersistedTakeoverImportRecord,
} from './materializeAction';
import {
  ExternalSessionPersistedTakeoverPreflightError,
  externalSessionTakeoverRefusalError,
  ExternalSessionTakeoverHomeRefusal,
  ExternalSessionTakeoverLaunchRefusal,
  TAKEOVER_LAUNCH_REFUSAL_MESSAGE,
} from './persistedTakeoverPreflightError';
import {
  ExternalSessionTakeoverAdmissionInvariantError,
  logExternalSessionsInternalError,
} from './responseErrors';
import {
  loadCurrentExternalSessionExternalLinkedTakeoverSource,
  loadCurrentExternalSessionTakeoverTarget,
  loadCurrentExternalSessionPersistedTakeoverTarget,
  loadCurrentExternalSessionPersistedTakeoverSource,
  type PreparedExternalSessionExternalLinkedTakeoverSource,
  type PreparedExternalSessionPersistedTakeoverSource,
} from './takeoverPhaseRunner';

type PersistedTakeoverRecord = ExternalSessionOperationRecordV1 & Readonly<{
  request: Extract<
    ExternalSessionOperationRecordV1['request'],
    { plan: 'takeover' }
  > & Readonly<{ targetStorageMode: 'persisted' }>;
}>;

type PersistedTakeoverAdmissionRecord = PersistedTakeoverRecord & Readonly<{
  publication: NonNullable<ExternalSessionOperationRecordV1['publication']>;
  bindings: ExternalSessionOperationRecordV1['bindings'] & Readonly<{
    operationClaimId: string;
    targetRuntimeAttemptId: string;
  }>;
}>;

type ExternalLinkedTakeoverRecord = ExternalSessionOperationRecordV1 & Readonly<{
  request: Extract<
    ExternalSessionOperationRecordV1['request'],
    { plan: 'takeover' }
  > & Readonly<{ targetStorageMode: 'external-linked' }>;
}>;

type ExternalLinkedTakeoverAdmissionRecord = ExternalLinkedTakeoverRecord & Readonly<{
  bindings: ExternalSessionOperationRecordV1['bindings'] & Readonly<{
    operationClaimId: string;
    targetRuntimeAttemptId: string;
  }>;
}>;

type AdmissionCorrelation = Readonly<{
  sessionId: string;
  mode?: 'persisted' | 'external_linked';
  operationId: string;
  attemptId: string;
  publisherPrecondition?: SessionMetadataPublisherPreconditionV1;
  signal?: AbortSignal;
  context?: PersistedTakeoverAdmissionContext;
}>;

type PersistedTakeoverMetadataPatch = SessionMetadataOwnerPatchV1;

type PersistedTakeoverAdmissionOwnerDependencies = Readonly<{
  activeServerDir: string;
  admissionWaiter: Pick<
    PersistedTakeoverAdmissionWaiter,
    'isPending' | 'settle' | 'reserveRuntimeBound'
  > & Partial<Pick<PersistedTakeoverAdmissionWaiter, 'getRegistration'>>;
  isFollowSuspended(input: Readonly<{
    sessionId: string;
    reason: string;
  }>): boolean;
  suspendFollow(input: Readonly<{
    sessionId: string;
    reason: string;
  }>): Promise<void>;
  reconcilePassiveFollowSession?(sessionId: string): Promise<unknown>;
  sendHistoricalCommand(
    command: ExternalSessionOperationSocketCommandV1,
  ): Promise<ExternalSessionOperationSocketResponseV1>;
  cleanupTerminalStaging?(
    operationId: string,
    accountScope?: PersistedTakeoverAdmissionContext['accountScope'],
  ): Promise<'cleaned' | 'missing' | 'not_ready' | 'not_terminal'>;
  loadCurrent?(
    record: ExternalSessionPersistedTakeoverImportRecord,
    requirement?: 'allow_advanced_for_catch_up' | 'already_current_for_admission',
    context?: PersistedTakeoverAdmissionContext,
    provisionalTargetTrackingKey?: SessionTrackingKey,
    readAgentStatus?: ExternalSessionAgentStatusReader,
  ): Promise<PreparedExternalSessionPersistedTakeoverSource>;
  loadExternalLinkedCurrent?(
    record: ExternalLinkedTakeoverRecord,
    admittedSource?: Pick<PreparedExternalSessionExternalLinkedTakeoverSource, 'linked'>,
    credentials?: PersistedTakeoverAdmissionContext['credentials'],
    provisionalTargetTrackingKey?: SessionTrackingKey,
    readAgentStatus?: ExternalSessionAgentStatusReader,
  ): Promise<PreparedExternalSessionExternalLinkedTakeoverSource>;
  readAgentStatus?: ExternalSessionAgentStatusReader;
  loadCanonicalTarget?(
    record: ExternalSessionPersistedTakeoverImportRecord,
    context?: PersistedTakeoverAdmissionContext,
  ): Promise<LoadedLinkedExternalSession>;
  prepareLinkRetirementPatch?(input: Readonly<{
    linked: LoadedLinkedExternalSession;
    targetDirectory: string;
    importedAtMs: number;
    credentials?: PersistedTakeoverAdmissionContext['credentials'];
    launchRuntimeDescriptorV1?: PersistedTakeoverAdmissionContext['launchRuntimeDescriptorV1'];
  }>): Promise<PersistedTakeoverMetadataPatch>;
  resolveSpawnOptions?: typeof resolveExternalTakeoverSpawnOptions;
  nowMs?: () => number;
}>;

export function buildPersistedTakeoverRetiredMetadata(input: Readonly<{
  metadata: Readonly<Record<string, unknown>>;
  linked: Pick<
    LoadedLinkedExternalSession,
    'agentId' | 'remoteSessionId' | 'source' | 'linkData'
  >;
  targetDirectory: string;
  importedAtMs: number;
  launchRuntimeDescriptorV1?: PersistedTakeoverAdmissionContext['launchRuntimeDescriptorV1'];
}>): Record<string, unknown> {
  const metadata = removeLinkedExternalSessionMetadataV1(input.metadata);
  return {
    ...(input.launchRuntimeDescriptorV1
      ? applyRuntimeDescriptorSessionMetadata(metadata, input.launchRuntimeDescriptorV1) : metadata),
    path: input.targetDirectory,
    externalHistoryImportV1: ExternalHistoryImportV1Schema.parse({
      v: 1,
      agentId: input.linked.agentId,
      remoteSessionId: input.linked.remoteSessionId,
      importedAtMs: input.importedAtMs,
      source: input.linked.source,
      ...(input.linked.linkData === undefined
        ? {}
        : { linkData: input.linked.linkData }),
    }),
  };
}

async function preparePersistedTakeoverLinkRetirementPatch(input: Readonly<{
  linked: LoadedLinkedExternalSession;
  targetDirectory: string;
  importedAtMs: number;
  credentials?: PersistedTakeoverAdmissionContext['credentials'];
  launchRuntimeDescriptorV1?: PersistedTakeoverAdmissionContext['launchRuntimeDescriptorV1'];
}>): Promise<PersistedTakeoverMetadataPatch> {
  const credentials = input.credentials ?? await readStoredCredentials();
  if (!credentials) {
    throw new Error('persisted_takeover_admission_credentials_unavailable');
  }
  const accountEncryptionCurrentness = await fetchAccountEncryptionCurrentness({
    credentials: credentials, token: credentials.token,
  });
  const patch = await prepareSessionMetadataTuplePatchForTransaction({
    credentials,
    accountEncryptionCurrentness,
    rawSession: input.linked.rawSession,
    updater: (metadata) => buildPersistedTakeoverRetiredMetadata({
      metadata,
      linked: input.linked,
      targetDirectory: input.targetDirectory,
      importedAtMs: input.importedAtMs,
      launchRuntimeDescriptorV1: input.launchRuntimeDescriptorV1,
    }),
  });
  return patch;
}

export type ExternalSessionPersistedTakeoverAdmissionOwner = Readonly<{
  prepareSpawn(
    record: ExternalSessionOperationRecordV1,
    signal?: AbortSignal,
    context?: PersistedTakeoverAdmissionContext,
  ): Promise<ResolvedExternalTakeoverSpawn & Readonly<{ admissionContext?: PersistedTakeoverAdmissionContext }>>;
  admit(input: AdmissionCorrelation): Promise<void>;
  runtimeBound(input: AdmissionCorrelation): Promise<void>;
  reconcileRuntimeBindingFailure(
    input: AdmissionCorrelation,
    cause?: TakeoverStartFailureCause,
  ): Promise<ExternalSessionOperationRecordV1 | null>;
  reconcileAuthority(
    record: ExternalSessionOperationRecordV1,
    context?: PersistedTakeoverAdmissionContext,
  ): Promise<ExternalSessionOperationRecordV1 | null>;
}>;

function isPersistedTakeoverRecord(
  record: ExternalSessionOperationRecordV1 | null,
): record is PersistedTakeoverRecord {
  return record?.request.plan === 'takeover'
    && record.request.targetStorageMode === 'persisted';
}

function assertAdmissionRecord(
  record: ExternalSessionOperationRecordV1 | null,
  input: AdmissionCorrelation,
): asserts record is PersistedTakeoverAdmissionRecord {
  if (
    !isPersistedTakeoverRecord(record)
    || record.request.sessionId !== input.sessionId
    || record.operationId !== input.operationId
    || record.status !== 'running'
    || record.phase !== 'admitting'
    || record.currentStorageState !== 'snapshot_complete'
    || record.publication === undefined
    || record.fence.kind !== 'none'
    || record.checkpoint.requiredItemFailures.total !== 0
    || record.canonicalOwnerEvidence.disagreement !== undefined
    || !record.bindings.operationClaimId
    || record.bindings.targetRuntimeAttemptId !== input.attemptId
  ) {
    throw new Error('persisted_takeover_admission_operation_mismatch');
  }
}

function readNonnegativeInteger(
  record: Readonly<Record<string, unknown>>,
  key: 'metadataVersion' | 'seq',
): number {
  const value = record[key];
  if (
    typeof value !== 'number'
    || !Number.isSafeInteger(value)
    || value < 0
  ) {
    throw new ExternalSessionTakeoverAdmissionInvariantError(`persisted_takeover_admission_invalid_${key}`);
  }
  return value;
}

// Session detail is a publication-filtered viewer projection. Only the server
// admission transaction can read/fence live publisher and Pending state.
function assertCurrentAuthority(
  record: PersistedTakeoverAdmissionRecord,
  current: PreparedExternalSessionPersistedTakeoverSource,
): Readonly<{
  metadataVersion: number;
  seq: number;
}> {
  const raw = current.linked.rawSession as Readonly<Record<string, unknown>>;
  const metadataVersion = readNonnegativeInteger(raw, 'metadataVersion');
  const seq = readNonnegativeInteger(raw, 'seq');
  const publication = record.publication;
  if (!publication) {
    throw new ExternalSessionTakeoverAdmissionInvariantError('persisted_takeover_admission_publication_missing');
  }
  if (
    current.linked.machineId !== record.request.source.machineId
    || current.linked.remoteSessionId !== record.request.source.remoteSessionId
    || current.linked.linkGeneration !== record.request.source.linkGeneration
    || seq !== publication.publishedThroughServerSeq
    || raw.currentStorageState !== 'snapshot_complete'
    || raw.acceptedThroughServerSeq !== null
  ) {
    throw new ExternalSessionTakeoverAdmissionInvariantError('persisted_takeover_admission_authority_mismatch');
  }
  return {
    metadataVersion,
    seq,
  };
}

// The publication projector exposes live facts only for hosted Sessions.
// Keep hosted retry/recovery readiness separate from snapshot admission,
// where active/thinking are deliberately hidden by the viewer projection.
function isHostedIdleTarget(raw: Readonly<Record<string, unknown>>): boolean {
  return raw.currentStorageState === 'hosted'
    && raw.active === true
    && raw.thinking === false
    && raw.acceptedThroughServerSeq === null;
}

function isExactHostedAuthority(
  record: PersistedTakeoverAdmissionRecord,
  linked: LoadedLinkedExternalSession,
  expected: Readonly<{
    metadataVersion: number;
    seq: number;
  }>,
): boolean {
  const raw = linked.rawSession as Readonly<Record<string, unknown>>;
  return linked.machineId === record.request.source.machineId
    && linked.remoteSessionId === record.request.source.remoteSessionId
    && linked.linkGeneration === record.request.source.linkGeneration
    && raw.metadataVersion === expected.metadataVersion + 1
    && raw.seq === expected.seq
    && isHostedIdleTarget(raw);
}

function isAuthorityReconciliationRecord(
  record: ExternalSessionOperationRecordV1,
): record is PersistedTakeoverAdmissionRecord {
  const isInterruptedRunning = record.status === 'running';
  const isExplicitRecovery = record.status === 'failed'
    && record.error?.code === 'admission_failed'
    && record.error.retryable === true
    && record.retryTargetPhase === 'admitting';
  return isPersistedTakeoverRecord(record)
    && (isInterruptedRunning || isExplicitRecovery)
    && record.phase === 'admitting'
    && record.currentStorageState === 'snapshot_complete'
    && record.publication !== undefined
    && record.fence.kind === 'none'
    && record.canonicalOwnerEvidence.transcriptAuthorityRevision !== undefined
    && record.bindings.operationClaimId !== undefined
    && record.bindings.targetRuntimeAttemptId !== undefined
    && record.canonicalOwnerEvidence.disagreement === undefined;
}

function canonicalTargetMatchesPersistedFence(
  record: PersistedTakeoverAdmissionRecord,
  linked: LoadedLinkedExternalSession,
  metadataVersion: number,
): boolean {
  const raw = linked.rawSession as Readonly<Record<string, unknown>>;
  return linked.machineId === record.request.source.machineId
    && linked.remoteSessionId === record.request.source.remoteSessionId
    && linked.linkGeneration === record.request.source.linkGeneration
    && raw.metadataVersion === metadataVersion
    && raw.seq
      === record.canonicalOwnerEvidence.transcriptAuthorityRevision;
}

function isExactPersistedHostedTarget(
  record: PersistedTakeoverAdmissionRecord,
  linked: LoadedLinkedExternalSession,
): boolean {
  const raw = linked.rawSession as Readonly<Record<string, unknown>>;
  return canonicalTargetMatchesPersistedFence(
    record,
    linked,
    record.canonicalOwnerEvidence.linkedSessionRevision + 1,
  )
    && isHostedIdleTarget(raw);
}

function isExactPersistedSnapshotTarget(
  record: PersistedTakeoverAdmissionRecord,
  linked: LoadedLinkedExternalSession,
): boolean {
  const raw = linked.rawSession as Readonly<Record<string, unknown>>;
  return canonicalTargetMatchesPersistedFence(
    record,
    linked,
    record.canonicalOwnerEvidence.linkedSessionRevision,
  )
    && raw.currentStorageState === 'snapshot_complete'
    && raw.acceptedThroughServerSeq === null;
}

function isLocallyConverged(
  record: ExternalSessionOperationRecordV1 | null,
  input: AdmissionCorrelation,
): record is PersistedTakeoverRecord {
  return isPersistedTakeoverRecord(record)
    && record.request.sessionId === input.sessionId
    && record.operationId === input.operationId
    && record.status === 'running'
    && record.phase === 'spawning'
    && record.currentStorageState === 'hosted'
    && record.publication === undefined
    && record.bindings.targetRuntimeAttemptId === input.attemptId;
}

function isRuntimeBoundCompleted(
  record: ExternalSessionOperationRecordV1 | null,
  input: AdmissionCorrelation,
): boolean {
  return isPersistedTakeoverRecord(record)
    && record.request.sessionId === input.sessionId
    && record.operationId === input.operationId
    && record.status === 'completed'
    && record.phase === 'finalizing'
    && record.currentStorageState === 'hosted'
    && record.publication === undefined
    && record.terminalResult?.kind === 'completed'
    && record.bindings.targetRuntimeAttemptId === input.attemptId;
}

function isHostedOfflineRetryCandidate(
  record: ExternalSessionOperationRecordV1 | null,
): record is PersistedTakeoverRecord {
  return isPersistedTakeoverRecord(record)
    && record.status === 'running'
    && record.phase === 'spawning'
    && record.currentStorageState === 'hosted'
    && record.publication === undefined
    && record.fence.kind === 'none'
    && record.bindings.operationClaimId !== undefined
    && record.bindings.targetRuntimeAttemptId !== undefined
    && record.checkpoint.requiredItemFailures.total === 0
    && record.canonicalOwnerEvidence.disagreement === undefined;
}

function isCurrentHostedTarget(
  record: PersistedTakeoverRecord,
  linked: LoadedLinkedExternalSession,
): boolean {
  const raw = linked.rawSession as Readonly<Record<string, unknown>>;
  // Publishing Retry progress can advance the committed Session's metadata.
  return linked.machineId === record.request.source.machineId
    && linked.remoteSessionId === record.request.source.remoteSessionId
    && linked.linkGeneration === record.request.source.linkGeneration
    && isHostedIdleTarget(raw);
}

function isExactPostcommitCandidate(
  record: ExternalSessionOperationRecordV1 | null,
  input: AdmissionCorrelation,
): record is PersistedTakeoverRecord {
  return isPersistedTakeoverRecord(record)
    && record.request.sessionId === input.sessionId
    && record.operationId === input.operationId
    && record.bindings.targetRuntimeAttemptId === input.attemptId
    && record.bindings.operationClaimId !== undefined
    && record.checkpoint.requiredItemFailures.total === 0
    && record.canonicalOwnerEvidence.disagreement === undefined
    && (
      (
        record.phase === 'admitting'
        && record.currentStorageState === 'snapshot_complete'
        && record.publication !== undefined
        && (record.status === 'running' || record.status === 'failed')
      )
      || (
        record.phase === 'spawning'
        && record.currentStorageState === 'hosted'
        && record.publication === undefined
        && (record.status === 'running' || record.status === 'failed')
      )
    );
}

function toPostcommitRecord(
  record: PersistedTakeoverRecord,
  input: AdmissionCorrelation,
  waiterPending: boolean,
  nowMs: number,
  cause?: TakeoverStartFailureCause,
): ExternalSessionOperationRecordV1 {
  if (!isExactPostcommitCandidate(record, input)) {
    throw new Error('persisted_takeover_admission_local_convergence_conflict');
  }
  const {
    publication: _publication,
    retryTargetPhase: _retryTargetPhase,
    error: _error,
    terminalResult: _terminalResult,
    ...withoutRecovery
  } = record;
  const {
    acceptedThroughServerSeq: _acceptedThroughServerSeq,
    acknowledgedBatchId: _acknowledgedBatchId,
    ...checkpoint
  } = record.checkpoint;
  return waiterPending
    ? {
        ...withoutRecovery,
        revision: record.revision + 1,
        status: 'running',
        phase: 'spawning',
        currentStorageState: 'hosted',
        checkpoint,
        fence: { kind: 'none' },
        updatedAtMs: nowMs,
      }
    : {
        ...withoutRecovery,
        revision: record.revision + 1,
        status: 'failed',
        phase: 'spawning',
        currentStorageState: 'hosted',
        checkpoint,
        fence: { kind: 'none' },
        retryTargetPhase: 'spawning',
        error: {
          code: 'spawn_failed',
          message: cause?.failureCause
            ? TAKEOVER_LAUNCH_REFUSAL_MESSAGE
            : 'Persisted takeover was admitted after its control claim ended.',
          ...(cause?.failureCause ? { failureCause: cause.failureCause } : {}),
          ...(cause?.runtimeIssueV1 ? { runtimeIssueV1: cause.runtimeIssueV1 } : {}),
          retryable: true,
          occurredAtMs: nowMs,
        },
        updatedAtMs: nowMs,
      };
}

function isExternalLinkedTakeoverRecord(
  record: ExternalSessionOperationRecordV1 | null,
): record is ExternalLinkedTakeoverRecord {
  return record?.request.plan === 'takeover'
    && record.request.targetStorageMode === 'external-linked';
}

/** The Home doesn't send a Session's publication id; it compares that one itself when it admits the takeover. */
function externalLinkedStableStorageMatches(
  record: ExternalLinkedTakeoverRecord,
  raw: Readonly<Record<string, unknown>>,
): boolean {
  const stable = record.priorStableStorage;
  if (stable.state === 'machine_only') {
    return record.currentStorageState === 'machine_only'
      && record.publication === undefined
      && raw.currentStorageState === 'machine_only'
      && raw.acceptedThroughServerSeq === null
      && raw.materializedThroughSourceAt === null
      && raw.publishedThroughServerSeq === null;
  }
  return record.currentStorageState === 'snapshot_complete'
    && record.publication !== undefined
    && record.publication.materializationPublicationId
      === stable.publication.materializationPublicationId
    && record.publication.materializedThroughSourceAt
      === stable.publication.materializedThroughSourceAt
    && record.publication.publishedThroughServerSeq
      === stable.publication.publishedThroughServerSeq
    && raw.currentStorageState === 'snapshot_complete'
    && raw.acceptedThroughServerSeq === null
    && raw.materializedThroughSourceAt
      === stable.publication.materializedThroughSourceAt
    && raw.publishedThroughServerSeq
      === stable.publication.publishedThroughServerSeq;
}

function assertExternalLinkedAdmissionRecord(
  record: ExternalSessionOperationRecordV1 | null,
  input: AdmissionCorrelation,
): asserts record is ExternalLinkedTakeoverAdmissionRecord {
  const raw = record?.request.plan === 'takeover'
    ? record as ExternalLinkedTakeoverRecord
    : null;
  if (
    input.mode !== 'external_linked'
    || !input.publisherPrecondition
    || !isExternalLinkedTakeoverRecord(raw)
    || raw.request.sessionId !== input.sessionId
    || raw.operationId !== input.operationId
    || raw.status !== 'running'
    || (raw.phase !== 'admitting'
      && !(raw.phase === 'spawning' && raw.priorStableStorage.state === 'snapshot_complete'))
    || raw.fence.kind !== 'none'
    || raw.checkpoint.requiredItemFailures.total !== 0
    || raw.canonicalOwnerEvidence.disagreement !== undefined
    || !raw.bindings.operationClaimId
    || raw.bindings.targetRuntimeAttemptId !== input.attemptId
    || !externalLinkedStableStorageMatches(
      raw,
      raw.priorStableStorage.state === 'machine_only'
        ? {
            currentStorageState: 'machine_only',
            acceptedThroughServerSeq: null,
            materializedThroughSourceAt: null,
            publishedThroughServerSeq: null,
          }
        : {
            currentStorageState: 'snapshot_complete',
            acceptedThroughServerSeq: null,
            materializedThroughSourceAt:
              raw.priorStableStorage.publication.materializedThroughSourceAt,
            publishedThroughServerSeq:
              raw.priorStableStorage.publication.publishedThroughServerSeq,
          },
    )
  ) {
    throw new Error('external_linked_takeover_admission_operation_mismatch');
  }
}

function assertExternalLinkedCurrentAuthority(
  record: ExternalLinkedTakeoverAdmissionRecord,
  current: PreparedExternalSessionExternalLinkedTakeoverSource,
  publisherPrecondition: SessionMetadataPublisherPreconditionV1,
): Readonly<{
  metadataVersion: number;
  seq: number;
}> {
  const raw = current.linked.rawSession as Readonly<Record<string, unknown>>;
  const metadataVersion = readNonnegativeInteger(raw, 'metadataVersion');
  const seq = readNonnegativeInteger(raw, 'seq');
  if (current.takeoverRefusal) throw externalSessionTakeoverRefusalError(current.takeoverRefusal);
  if (
    current.linked.machineId !== record.request.source.machineId
    || current.linked.remoteSessionId !== record.request.source.remoteSessionId
    || current.linked.linkGeneration !== record.request.source.linkGeneration
    || publisherPrecondition.machineId !== record.request.source.machineId
    || !externalLinkedStableStorageMatches(record, raw)
  ) {
    throw new ExternalSessionTakeoverAdmissionInvariantError('external_linked_takeover_admission_authority_mismatch');
  }
  return {
    metadataVersion,
    seq,
  };
}

function isExternalLinkedLocallyConverged(
  record: ExternalSessionOperationRecordV1 | null,
  input: AdmissionCorrelation,
): record is ExternalLinkedTakeoverAdmissionRecord {
  return input.mode === 'external_linked'
    && isExternalLinkedTakeoverRecord(record)
    && record.request.sessionId === input.sessionId
    && record.operationId === input.operationId
    && record.status === 'running'
    && record.phase === 'spawning'
    && record.bindings.operationClaimId !== undefined
    && record.bindings.targetRuntimeAttemptId === input.attemptId
    && record.checkpoint.requiredItemFailures.total === 0
    && record.canonicalOwnerEvidence.disagreement === undefined;
}

function isExternalLinkedRuntimeBoundCompleted(
  record: ExternalSessionOperationRecordV1 | null,
  input: AdmissionCorrelation,
): record is ExternalLinkedTakeoverRecord {
  return input.mode === 'external_linked'
    && isExternalLinkedTakeoverRecord(record)
    && record.request.sessionId === input.sessionId
    && record.operationId === input.operationId
    && record.status === 'completed'
    && record.phase === 'finalizing'
    && record.terminalResult?.kind === 'completed'
    && record.bindings.targetRuntimeAttemptId === input.attemptId;
}

function isExternalLinkedAdmissionCandidate(
  record: ExternalSessionOperationRecordV1 | null,
  input: AdmissionCorrelation,
): record is ExternalLinkedTakeoverAdmissionRecord {
  return input.mode === 'external_linked'
    && isExternalLinkedTakeoverRecord(record)
    && record.request.sessionId === input.sessionId
    && record.operationId === input.operationId
    && record.bindings.operationClaimId !== undefined
    && record.bindings.targetRuntimeAttemptId === input.attemptId
    && record.checkpoint.requiredItemFailures.total === 0
    && record.canonicalOwnerEvidence.disagreement === undefined
    && (record.phase === 'admitting' || record.phase === 'spawning')
    && (record.status === 'running' || record.status === 'failed');
}

function isExternalLinkedPostcommitCandidate(
  record: ExternalSessionOperationRecordV1 | null,
  input: AdmissionCorrelation,
): record is ExternalLinkedTakeoverAdmissionRecord {
  return isExternalLinkedAdmissionCandidate(record, input)
    && record.phase === 'spawning';
}

function toExternalLinkedLocallyConvergedRecord(
  record: ExternalLinkedTakeoverAdmissionRecord,
  input: AdmissionCorrelation,
  waiterPending: boolean,
  nowMs: number,
): ExternalSessionOperationRecordV1 {
  if (!isExternalLinkedAdmissionCandidate(record, input)) {
    throw new Error('external_linked_takeover_admission_local_convergence_conflict');
  }
  const {
    retryTargetPhase: _retryTargetPhase,
    error: _error,
    terminalResult: _terminalResult,
    cancellation: _cancellation,
    ...withoutRecovery
  } = record;
  return waiterPending
    ? {
        ...withoutRecovery,
        revision: record.revision + 1,
        status: 'running',
        phase: 'spawning',
        fence: { kind: 'none' },
        updatedAtMs: nowMs,
      }
    : {
        ...withoutRecovery,
        revision: record.revision + 1,
        status: 'failed',
        phase: 'spawning',
        fence: { kind: 'none' },
        retryTargetPhase: 'spawning',
        error: {
          code: 'spawn_failed',
          message: 'External-linked takeover was admitted after its control claim ended.',
          retryable: true,
          occurredAtMs: nowMs,
        },
        updatedAtMs: nowMs,
      };
}

export function createExternalSessionPersistedTakeoverAdmissionOwner(
  dependencies: PersistedTakeoverAdmissionOwnerDependencies,
): ExternalSessionPersistedTakeoverAdmissionOwner {
  const loadCurrent = dependencies.loadCurrent
    ?? loadCurrentExternalSessionPersistedTakeoverSource;
  const loadCanonicalTarget = dependencies.loadCanonicalTarget
    ?? loadCurrentExternalSessionPersistedTakeoverTarget;
  const loadExternalLinkedCurrent = dependencies.loadExternalLinkedCurrent
    ?? loadCurrentExternalSessionExternalLinkedTakeoverSource;
  const refreshAdmissionContext = async (
    record: PersistedTakeoverRecord | ExternalLinkedTakeoverRecord,
    context?: PersistedTakeoverAdmissionContext,
  ): Promise<PersistedTakeoverAdmissionContext | undefined> => {
    if (!context?.credentials || !context.linked) return context;
    // Progress publication can advance metadata after source admission. Read
    // that exact Session's current tuple for the server CAS, retaining the
    // admitted source and credentials instead of re-admitting source policy.
    const linked = await loadCurrentExternalSessionTakeoverTarget(
      record, context.credentials, context.linked,
    );
    return {
      ...context,
      linked,
    };
  };
  const loadAdmissionAuthority = async (
    record: ExternalSessionPersistedTakeoverImportRecord,
    context?: PersistedTakeoverAdmissionContext,
    provisionalTargetTrackingKey?: SessionTrackingKey,
  ): Promise<PreparedExternalSessionPersistedTakeoverSource> => await loadCurrent(
    record,
    'already_current_for_admission',
    await refreshAdmissionContext(record, context),
    provisionalTargetTrackingKey,
    dependencies.readAgentStatus,
  );
  const resolveSpawnOptions = dependencies.resolveSpawnOptions
    ?? resolveExternalTakeoverSpawnOptions;
  const prepareLinkRetirementPatch = dependencies.prepareLinkRetirementPatch
    ?? preparePersistedTakeoverLinkRetirementPatch;
  const nowMs = dependencies.nowMs ?? Date.now;
  const withAttemptContext = (input: AdmissionCorrelation): AdmissionCorrelation => {
    if (input.context) return input;
    const context = dependencies.admissionWaiter.getRegistration?.({
      mode: input.mode ?? 'persisted',
      operationId: input.operationId,
      attemptId: input.attemptId,
    })?.context;
    return context ? { ...input, context } : input;
  };
  const markHostedOffline = async (
    input: AdmissionCorrelation,
    cause?: TakeoverStartFailureCause,
  ): Promise<void> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const latest = await readExternalSessionOperationRecord(
        dependencies.activeServerDir,
        input.operationId,
        input.context?.accountScope,
      );
      if (!latest || !isExactPostcommitCandidate(latest, input)) {
        throw new Error('persisted_takeover_admission_offline_convergence_conflict');
      }
      if (
        latest.status === 'failed'
        && latest.phase === 'spawning'
        && latest.currentStorageState === 'hosted'
      ) {
        return;
      }
      const offline = await mutateExternalSessionOperationRecordAtRevision(
        dependencies.activeServerDir,
        latest.operationId,
        latest.revision,
        (fresh) => {
          if (!isExactPostcommitCandidate(fresh, input)) {
            throw new Error(
              'persisted_takeover_admission_offline_convergence_conflict',
            );
          }
          return toPostcommitRecord(
            fresh as PersistedTakeoverRecord,
            input,
            false,
            nowMs(),
            cause,
          );
        },
        input.context?.accountScope,
      );
      if (offline.ok) return;
      if (attempt === 2) {
        throw new Error('persisted_takeover_admission_offline_convergence_failed');
      }
    }
  };
  const readAfterRuntimeBindingFailure = async (
    input: AdmissionCorrelation,
    cause?: TakeoverStartFailureCause,
  ): Promise<ExternalSessionOperationRecordV1 | null> => {
    const latest = await readExternalSessionOperationRecord(
      dependencies.activeServerDir,
      input.operationId,
      input.context?.accountScope,
    );
    if (isRuntimeBoundCompleted(latest, input)) return latest;
    if (!isExactPostcommitCandidate(latest, input)) return null;
    if (
      latest.phase !== 'spawning'
      || latest.currentStorageState !== 'hosted'
    ) {
      return null;
    }
    await markHostedOffline(input, cause);
    return await readExternalSessionOperationRecord(
      dependencies.activeServerDir,
      input.operationId,
      input.context?.accountScope,
    );
  };
  const fenceUnresolvedAdmission = async (
    input: AdmissionCorrelation,
    authority: Readonly<{
      metadataVersion: number;
      seq: number;
    }>,
  ): Promise<void> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const latest = await readExternalSessionOperationRecord(
        dependencies.activeServerDir,
        input.operationId,
        input.context?.accountScope,
      );
      if (!isExactPostcommitCandidate(latest, input)) {
        throw new Error('persisted_takeover_admission_unresolved_convergence_conflict');
      }
      const publication = latest.publication;
      if (!publication) {
        throw new Error('persisted_takeover_admission_publication_missing');
      }
      const {
        acceptedThroughServerSeq: _acceptedThroughServerSeq,
        acknowledgedBatchId: _acknowledgedBatchId,
        ...checkpoint
      } = latest.checkpoint;
      const fenced = await mutateExternalSessionOperationRecordAtRevision(
        dependencies.activeServerDir,
        latest.operationId,
        latest.revision,
        (fresh) => ({
          ...fresh,
          revision: fresh.revision + 1,
          status: 'failed',
          checkpoint,
          canonicalOwnerEvidence: {
            ...fresh.canonicalOwnerEvidence,
            linkedSessionRevision: authority.metadataVersion,
            transcriptAuthorityRevision: authority.seq,
          },
          updatedAtMs: nowMs(),
          retryTargetPhase: 'admitting',
          fence: { kind: 'none' },
          error: {
            code: 'admission_failed',
            message:
              'Persisted takeover admission authority could not be reconciled.',
            retryable: true,
            occurredAtMs: nowMs(),
          },
        }),
        input.context?.accountScope,
      );
      if (fenced.ok) return;
      if (attempt === 2) {
        throw new Error('persisted_takeover_admission_unresolved_convergence_failed');
      }
    }
  };
  const markExternalLinkedOffline = async (
    input: AdmissionCorrelation,
  ): Promise<void> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const latest = await readExternalSessionOperationRecord(
        dependencies.activeServerDir,
        input.operationId,
        input.context?.accountScope,
      );
      if (!latest || !isExternalLinkedPostcommitCandidate(latest, input)) {
        throw new Error('external_linked_takeover_admission_offline_convergence_conflict');
      }
      if (latest.status === 'failed' && latest.phase === 'spawning') return;
      const offline = await mutateExternalSessionOperationRecordAtRevision(
        dependencies.activeServerDir,
        latest.operationId,
        latest.revision,
        (fresh) => {
          if (!isExternalLinkedPostcommitCandidate(fresh, input)) {
            throw new Error('external_linked_takeover_admission_offline_convergence_conflict');
          }
          return toExternalLinkedLocallyConvergedRecord(
            fresh as ExternalLinkedTakeoverAdmissionRecord,
            input,
            false,
            nowMs(),
          );
        },
        input.context?.accountScope,
      );
      if (offline.ok) return;
      if (attempt === 2) {
        throw new Error('external_linked_takeover_admission_offline_convergence_failed');
      }
    }
  };
  const readAfterExternalLinkedRuntimeBindingFailure = async (
    input: AdmissionCorrelation,
  ): Promise<ExternalSessionOperationRecordV1 | null> => {
    const latest = await readExternalSessionOperationRecord(
      dependencies.activeServerDir,
      input.operationId,
      input.context?.accountScope,
    );
    if (isExternalLinkedRuntimeBoundCompleted(latest, input)) return latest;
    if (!isExternalLinkedPostcommitCandidate(latest, input)) return null;
    await markExternalLinkedOffline(input);
    return await readExternalSessionOperationRecord(
      dependencies.activeServerDir,
      input.operationId,
      input.context?.accountScope,
    );
  };
  const admitExternalLinked = async (
    input: AdmissionCorrelation,
  ): Promise<void> => {
    if (input.mode !== 'external_linked' || !input.publisherPrecondition) {
      throw new Error('external_linked_takeover_admission_mode_mismatch');
    }
    const publisherPrecondition = input.publisherPrecondition;
    const correlation = {
      mode: 'external_linked' as const,
      operationId: input.operationId,
      attemptId: input.attemptId,
    };
    const endControlClaim = () => {
      dependencies.admissionWaiter.settle(correlation, {
        status: 'failed',
        errorCode: 'external_linked_takeover_admission_control_request_ended',
      });
    };
    if (input.signal?.aborted) {
      endControlClaim();
    } else {
      input.signal?.addEventListener('abort', endControlClaim, { once: true });
    }
    try {
      if (!dependencies.admissionWaiter.isPending(correlation)) {
        throw new Error('external_linked_takeover_admission_attempt_not_pending');
      }
      const record = await readExternalSessionOperationRecord(
        dependencies.activeServerDir,
        input.operationId,
        input.context?.accountScope,
      );
      // A replacement for a published snapshot still needs Home admission for its own attempt.
      if (isExternalLinkedLocallyConverged(record, input)
        && record.priorStableStorage.state === 'machine_only') return;
      assertExternalLinkedAdmissionRecord(record, input);
      if (!dependencies.isFollowSuspended({
        sessionId: input.sessionId,
        reason: 'takeover',
      })) {
        throw new Error('external_linked_takeover_admission_follow_not_suspended');
      }
      const context = input.context;
      const provisionalTargetTrackingKey = dependencies.admissionWaiter.getRegistration?.(correlation)
        ?.provisionalTargetMarker?.read(input.sessionId);
      const current = await loadExternalLinkedCurrent(
        record,
        context?.linked ? { linked: context.linked } : undefined,
        context?.credentials,
        provisionalTargetTrackingKey,
        dependencies.readAgentStatus,
      );
      assertExternalLinkedCurrentAuthority(record, current, publisherPrecondition);

      const finalCurrent = await loadExternalLinkedCurrent(
        record,
        { linked: current.linked },
        context?.credentials,
        provisionalTargetTrackingKey,
        dependencies.readAgentStatus,
      );
      // The startup report can still be publishing the accepted workspace to
      // this Session. Read the Home revision after that writer has settled.
      const pendingWorkspace = waitForPendingAcceptedSessionWorkspace(input.sessionId, input.signal);
      if (pendingWorkspace) await pendingWorkspace;
      const currentContext = await refreshAdmissionContext(
        record,
        context && { ...context, linked: finalCurrent.linked },
      );
      const authority = assertExternalLinkedCurrentAuthority(
        record,
        { ...finalCurrent, linked: currentContext?.linked ?? finalCurrent.linked },
        publisherPrecondition,
      );
      const prepared = await mutateExternalSessionOperationRecordAtRevision(
        dependencies.activeServerDir,
        record.operationId,
        record.revision,
        (fresh) => {
          assertExternalLinkedAdmissionRecord(fresh, input);
          const priorTranscriptRevision =
            fresh.canonicalOwnerEvidence.transcriptAuthorityRevision;
          if (
            priorTranscriptRevision !== undefined
            && priorTranscriptRevision !== authority.seq
          ) {
            throw new Error('external_linked_takeover_admission_prepared_authority_mismatch');
          }
          return {
            ...fresh,
            revision: fresh.revision + 1,
            canonicalOwnerEvidence: {
              ...fresh.canonicalOwnerEvidence,
              linkedSessionRevision: authority.metadataVersion,
              transcriptAuthorityRevision: authority.seq,
            },
            updatedAtMs: nowMs(),
          };
        },
        input.context?.accountScope,
      );
      if (!prepared.ok) {
        throw new Error(`external_linked_takeover_admission_prepare_${prepared.code}`);
      }
      const authorityRecord = prepared.record as ExternalLinkedTakeoverAdmissionRecord;
      const command: Extract<
        ExternalSessionOperationSocketCommandV1,
        { kind: 'admit_persisted_takeover'; mode: 'external_linked' }
      > = {
        v: 1,
        kind: 'admit_persisted_takeover',
        mode: 'external_linked',
        claim: {
          sessionId: input.sessionId,
          operationId: input.operationId,
          operationClaimId: authorityRecord.bindings.operationClaimId,
        },
        expectedRevision: authorityRecord.revision,
        attemptId: input.attemptId,
        publisherPrecondition,
        expectedSessionMetadataVersion: authority.metadataVersion,
        expectedSessionSeq: authority.seq,
        expectedPriorStableStorage: authorityRecord.priorStableStorage,
      };
      let response: ExternalSessionOperationSocketResponseV1;
      try {
        response = await dependencies.sendHistoricalCommand(command);
      } catch {
        try {
          response = await dependencies.sendHistoricalCommand(command);
        } catch (retryError) {
          throw new Error(
            'external_linked_takeover_admission_ack_ambiguous',
            { cause: retryError },
          );
        }
      }
      if (response.kind === 'error') {
        throw new ExternalSessionTakeoverHomeRefusal(response.errorCode, `external_linked_takeover_admission_${response.errorCode}`);
      }
      if (
        response.kind !== 'takeover_admitted'
        || response.mode !== 'external_linked'
        || response.attemptId !== input.attemptId
        || response.revision !== authorityRecord.revision
        || response.claim.sessionId !== input.sessionId
        || response.claim.operationId !== input.operationId
        || response.claim.operationClaimId
          !== authorityRecord.bindings.operationClaimId
      ) {
        throw new Error('external_linked_takeover_admission_response_mismatch');
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const latest = await readExternalSessionOperationRecord(
          dependencies.activeServerDir,
          input.operationId,
          input.context?.accountScope,
        );
        if (isExternalLinkedLocallyConverged(latest, input)) break;
        if (!isExternalLinkedAdmissionCandidate(latest, input)) {
          throw new Error('external_linked_takeover_admission_local_convergence_conflict');
        }
        const converged = await mutateExternalSessionOperationRecordAtRevision(
          dependencies.activeServerDir,
          latest.operationId,
          latest.revision,
          (fresh) => toExternalLinkedLocallyConvergedRecord(
            fresh as ExternalLinkedTakeoverAdmissionRecord,
            input,
            dependencies.admissionWaiter.isPending(correlation),
            nowMs(),
          ),
          input.context?.accountScope,
        );
        if (converged.ok) break;
        if (attempt === 2) {
          throw new Error('external_linked_takeover_admission_local_convergence_failed');
        }
      }
      if (!dependencies.admissionWaiter.isPending(correlation)) {
        await markExternalLinkedOffline(input);
        throw new Error('external_linked_takeover_admission_control_claim_ended');
      }
    } catch (error) {
      dependencies.admissionWaiter.settle(correlation, {
        status: 'failed',
        errorCode: error instanceof Error
          ? error.message
          : 'external_linked_takeover_admission_failed',
        ...(error instanceof ExternalSessionPersistedTakeoverPreflightError ? { preflightRefusal: error } : {}),
      });
      throw error;
    } finally {
      input.signal?.removeEventListener('abort', endControlClaim);
    }
  };
  const runtimeBoundExternalLinked = async (
    input: AdmissionCorrelation,
  ): Promise<void> => {
    if (input.mode !== 'external_linked' || !input.publisherPrecondition) {
      throw new Error('external_linked_takeover_runtime_bound_mode_mismatch');
    }
    const correlation = {
      mode: 'external_linked' as const,
      operationId: input.operationId,
      attemptId: input.attemptId,
    };
    const endControlClaim = () => {
      dependencies.admissionWaiter.settle(correlation, {
        status: 'failed',
        errorCode: 'external_linked_takeover_runtime_bound_request_ended',
      });
    };
    if (input.signal?.aborted) {
      endControlClaim();
    } else {
      input.signal?.addEventListener('abort', endControlClaim, { once: true });
    }
    try {
      const initial = await readExternalSessionOperationRecord(
        dependencies.activeServerDir,
        input.operationId,
        input.context?.accountScope,
      );
      if (isExternalLinkedRuntimeBoundCompleted(initial, input)) return;
      if (!isExternalLinkedLocallyConverged(initial, input)) {
        throw new Error('external_linked_takeover_runtime_bound_operation_mismatch');
      }
      const reserved = dependencies.admissionWaiter.reserveRuntimeBound(correlation);
      if (reserved.status === 'already_reserved') {
        const outcome = await reserved.outcome;
        if (outcome.status !== 'committed') throw new Error(outcome.errorCode);
        const completed = await readExternalSessionOperationRecord(
          dependencies.activeServerDir,
          input.operationId,
          input.context?.accountScope,
        );
        if (!isExternalLinkedRuntimeBoundCompleted(completed, input)) {
          throw new Error('external_linked_takeover_runtime_bound_duplicate_mismatch');
        }
        return;
      }
      if (reserved.status === 'unavailable') {
        await markExternalLinkedOffline(input);
        throw new Error('external_linked_takeover_runtime_bound_attempt_not_pending');
      }
      try {
        if (!reserved.reservation.isActive()) {
          throw new Error('external_linked_takeover_runtime_bound_custody_ended');
        }
        if (initial.priorStableStorage.state === 'snapshot_complete') {
          const claim = {
            sessionId: input.sessionId,
            operationId: input.operationId,
            operationClaimId: initial.bindings.operationClaimId,
          };
          const response = await dependencies.sendHistoricalCommand({
            v: 1,
            kind: 'bind_external_linked_takeover',
            claim,
            expectedRevision: initial.revision,
            attemptId: input.attemptId,
            publisherPrecondition: input.publisherPrecondition,
          });
          if (response.kind === 'error') {
            throw new ExternalSessionTakeoverHomeRefusal(response.errorCode, `external_linked_takeover_runtime_bound_${response.errorCode}`);
          }
          if (response.kind !== 'takeover_bound'
            || response.revision !== initial.revision
            || response.attemptId !== input.attemptId
            || response.claim.sessionId !== claim.sessionId
            || response.claim.operationId !== claim.operationId
            || response.claim.operationClaimId !== claim.operationClaimId) {
            throw new Error('external_linked_takeover_runtime_bound_response_mismatch');
          }
        }
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (!reserved.reservation.isActive()) {
            throw new Error('external_linked_takeover_runtime_bound_custody_ended');
          }
          const latest = await readExternalSessionOperationRecord(
            dependencies.activeServerDir,
            input.operationId,
            input.context?.accountScope,
          );
          if (isExternalLinkedRuntimeBoundCompleted(latest, input)) {
            reserved.reservation.commit();
            return;
          }
          if (!isExternalLinkedLocallyConverged(latest, input)) {
            throw new Error('external_linked_takeover_runtime_bound_operation_mismatch');
          }
          const completed = await mutateExternalSessionOperationRecordAtRevision(
            dependencies.activeServerDir,
            latest.operationId,
            latest.revision,
            (fresh) => {
              if (!reserved.reservation.isActive()) {
                throw new Error('external_linked_takeover_runtime_bound_custody_ended');
              }
              if (!isExternalLinkedLocallyConverged(fresh, input)) {
                throw new Error('external_linked_takeover_runtime_bound_operation_mismatch');
              }
              const {
                retryTargetPhase: _retryTargetPhase,
                error: _error,
                ...withoutRecovery
              } = fresh;
              return {
                ...withoutRecovery,
                revision: fresh.revision + 1,
                status: 'completed',
                phase: 'finalizing',
                updatedAtMs: nowMs(),
                terminalResult: { kind: 'completed' },
              };
            },
            input.context?.accountScope,
          );
          if (completed.ok) {
            if (!reserved.reservation.commit()) {
              throw new Error('external_linked_takeover_runtime_bound_custody_ended');
            }
            return;
          }
          if (attempt === 2) {
            throw new Error('external_linked_takeover_runtime_bound_convergence_failed');
          }
        }
      } catch (error) {
        reserved.reservation.fail(
          error instanceof Error
            ? error.message
            : 'external_linked_takeover_runtime_bound_failed',
        );
        await readAfterExternalLinkedRuntimeBindingFailure(input).catch(() => null);
        throw error;
      }
    } finally {
      input.signal?.removeEventListener('abort', endControlClaim);
    }
  };

  const owner: ExternalSessionPersistedTakeoverAdmissionOwner = Object.freeze({
    async reconcileAuthority(record, context) {
      if (!isAuthorityReconciliationRecord(record)) {
        throw new Error(
          'persisted_takeover_admission_reconciliation_operation_mismatch',
        );
      }
      let target: LoadedLinkedExternalSession;
      try {
        target = await loadCanonicalTarget(
          record as ExternalSessionPersistedTakeoverImportRecord,
          context,
        );
      } catch {
        return null;
      }
      const input = {
        sessionId: record.request.sessionId,
        operationId: record.operationId,
        attemptId: record.bindings.targetRuntimeAttemptId,
        context,
      };
      if (isExactPersistedHostedTarget(record, target)) {
        await markHostedOffline(input);
        return await readExternalSessionOperationRecord(
          dependencies.activeServerDir,
          record.operationId,
          context?.accountScope,
        );
      }
      if (!isExactPersistedSnapshotTarget(record, target)) {
        return null;
      }
      const resumed = await mutateExternalSessionOperationRecordAtRevision(
        dependencies.activeServerDir,
        record.operationId,
        record.revision,
        (fresh) => {
          if (!isAuthorityReconciliationRecord(fresh)) {
            throw new Error(
              'persisted_takeover_admission_reconciliation_state_changed',
            );
          }
          const {
            error: _error,
            ...withoutError
          } = fresh;
          return {
            ...withoutError,
            revision: fresh.revision + 1,
            status: 'awaiting_user_resume',
            updatedAtMs: nowMs(),
            retryTargetPhase: 'admitting',
            fence: { kind: 'none' },
          };
        },
        context?.accountScope,
      );
      return resumed.ok
        ? resumed.record
        : await readExternalSessionOperationRecord(
          dependencies.activeServerDir,
          record.operationId,
          context?.accountScope,
        );
    },

    async prepareSpawn(record, signal, context) {
      const input = {
        sessionId: record.request.sessionId,
        operationId: record.operationId,
        attemptId: record.bindings.targetRuntimeAttemptId ?? '',
        context,
      };
      let linked: LoadedLinkedExternalSession;
      if (isHostedOfflineRetryCandidate(record)) {
        linked = await loadCanonicalTarget(
          record as ExternalSessionPersistedTakeoverImportRecord,
          context,
        );
        if (!isCurrentHostedTarget(record, linked)) {
          throw new ExternalSessionTakeoverAdmissionInvariantError('persisted_takeover_retry_hosted_target_mismatch');
        }
      } else {
        assertAdmissionRecord(record, input);
        const suspension = {
          sessionId: input.sessionId,
          reason: 'takeover',
        } as const;
        if (!dependencies.isFollowSuspended(suspension)) {
          await dependencies.suspendFollow(suspension);
        }
        if (!dependencies.isFollowSuspended(suspension)) {
          throw new ExternalSessionTakeoverAdmissionInvariantError('persisted_takeover_admission_follow_not_suspended');
        }
        const current = await loadAdmissionAuthority(
          record as ExternalSessionPersistedTakeoverImportRecord,
          context,
        );
        assertCurrentAuthority(record, current);
        linked = current.linked;
      }
      const options = await resolveSpawnOptions({
        ...(context?.credentials ? { credentials: context.credentials } : {}),
        linked,
        sessionId: input.sessionId,
        targetDirectory: record.request.targetDirectory,
        transcriptStorage: 'persisted',
        ...(record.request.terminal ? { terminal: record.request.terminal } : {}),
        ...(signal ? { signal } : {}),
      });
      if (!options.ok) {
        throw new ExternalSessionTakeoverLaunchRefusal(options.code);
      }
      return {
        ...options.value,
        ...(context ? { admissionContext: { ...context, linked } } : {}),
      };
    },

    async admit(input) {
      if (input.mode === 'external_linked') {
        return await admitExternalLinked(withAttemptContext(input));
      }
      if (input.mode !== 'persisted') {
        throw new Error('persisted_takeover_admission_mode_mismatch');
      }
      const publisherPrecondition = input.publisherPrecondition;
      if (!publisherPrecondition) {
        throw new Error('persisted_takeover_admission_publisher_precondition_missing');
      }
      const correlation = {
        mode: 'persisted' as const,
        operationId: input.operationId,
        attemptId: input.attemptId,
      };
      const registration = dependencies.admissionWaiter.getRegistration?.(correlation);
      input = { ...input, context: input.context ?? registration?.context };
      const endControlClaim = () => {
        dependencies.admissionWaiter.settle(correlation, {
          status: 'failed',
          errorCode: 'persisted_takeover_admission_control_request_ended',
        });
      };
      if (input.signal?.aborted) {
        endControlClaim();
      } else {
        input.signal?.addEventListener('abort', endControlClaim, { once: true });
      }
      try {
        if (!dependencies.admissionWaiter.isPending(correlation)) {
          throw new Error('persisted_takeover_admission_attempt_not_pending');
        }
        const record = await readExternalSessionOperationRecord(
          dependencies.activeServerDir,
          input.operationId,
          input.context?.accountScope,
        );
        if (isLocallyConverged(record, input)) {
          return;
        }
        assertAdmissionRecord(record, input);
        if (
          publisherPrecondition.machineId
          !== record.request.source.machineId
        ) {
          throw new Error('persisted_takeover_admission_publisher_machine_mismatch');
        }
        if (!dependencies.isFollowSuspended({
          sessionId: input.sessionId,
          reason: 'takeover',
        })) {
          throw new Error('persisted_takeover_admission_follow_not_suspended');
        }
        const current = await loadAdmissionAuthority(
          record as ExternalSessionPersistedTakeoverImportRecord,
          input.context,
          registration?.provisionalTargetMarker?.read(input.sessionId),
        );
        const authority = assertCurrentAuthority(record, current);
        const preparedMetadataPatch = await prepareLinkRetirementPatch({
          linked: current.linked,
          targetDirectory: record.request.targetDirectory,
          importedAtMs: nowMs(),
          ...(input.context?.credentials ? { credentials: input.context.credentials } : {}),
          launchRuntimeDescriptorV1: input.context?.launchRuntimeDescriptorV1,
        });
        const metadataPatch: PersistedTakeoverMetadataPatch = {
          ...preparedMetadataPatch,
          publisherPrecondition,
        };
        const metadataPatchExpectedVersion =
          metadataPatch.sharedMetadata.expectedVersion;
        if (
          metadataPatchExpectedVersion !== authority.metadataVersion
        ) {
          throw new Error(
            'persisted_takeover_admission_metadata_patch_authority_mismatch',
          );
        }
        const prepared = await mutateExternalSessionOperationRecordAtRevision(
          dependencies.activeServerDir,
          record.operationId,
          record.revision,
          (fresh) => {
            assertAdmissionRecord(fresh, input);
            const priorTranscriptRevision =
              fresh.canonicalOwnerEvidence.transcriptAuthorityRevision;
            if (
              priorTranscriptRevision !== undefined
              && priorTranscriptRevision !== authority.seq
            ) {
              throw new Error(
                'persisted_takeover_admission_prepared_authority_mismatch',
              );
            }
            return {
              ...fresh,
              revision: fresh.revision + 1,
              canonicalOwnerEvidence: {
                ...fresh.canonicalOwnerEvidence,
                linkedSessionRevision: authority.metadataVersion,
                transcriptAuthorityRevision: authority.seq,
              },
              updatedAtMs: nowMs(),
            };
          },
          input.context?.accountScope,
        );
        if (!prepared.ok) {
          throw new Error(
            `persisted_takeover_admission_prepare_${prepared.code}`,
          );
        }
        const authorityRecord =
          prepared.record as PersistedTakeoverAdmissionRecord;
        const command: Extract<
          ExternalSessionOperationSocketCommandV1,
          { kind: 'admit_persisted_takeover' }
        > = {
          v: 1,
          kind: 'admit_persisted_takeover' as const,
          mode: 'persisted' as const,
          claim: {
            sessionId: input.sessionId,
            operationId: input.operationId,
            operationClaimId: authorityRecord.bindings.operationClaimId,
          },
          expectedRevision: authorityRecord.revision,
          attemptId: input.attemptId,
          publisherPrecondition,
          expectedSessionMetadataVersion: authority.metadataVersion,
          expectedSessionSeq: authority.seq,
          expectedPublication: authorityRecord.publication,
          metadataPatch,
        };
        let response: ExternalSessionOperationSocketResponseV1;
        try {
          response = await dependencies.sendHistoricalCommand(command);
        } catch {
          // The command is attempt-idempotent at the existing server operation
          // owner. Reusing it distinguishes a committed-but-lost ack from a
          // definitive precommit failure without adding another authority read.
          try {
            response = await dependencies.sendHistoricalCommand(command);
          } catch (retryError) {
            let targetAfterAmbiguousSend: LoadedLinkedExternalSession | null =
              null;
            try {
              targetAfterAmbiguousSend = await loadCanonicalTarget(
                record as ExternalSessionPersistedTakeoverImportRecord,
                input.context,
              );
            } catch {
              // The exact canonical reread below decides whether this is a
              // proven postcommit, proven precommit, or unresolved outcome.
            }
            if (
              targetAfterAmbiguousSend
              && isExactHostedAuthority(
                authorityRecord,
                targetAfterAmbiguousSend,
                authority,
              )
            ) {
              dependencies.admissionWaiter.settle(correlation, {
                status: 'failed',
                errorCode: 'persisted_takeover_admission_ack_ambiguous',
              });
              await markHostedOffline(input);
              throw new Error('persisted_takeover_admission_ack_ambiguous');
            }
            await fenceUnresolvedAdmission(input, authority);
            throw new Error(
              'persisted_takeover_admission_authority_unresolved',
              { cause: retryError },
            );
          }
        }
        if (response.kind === 'error' && response.errorCode === 'invalid_state') {
          // The server admits against the exact metadata version read above. A rename
          // or progress note saved in between refuses it without any effect, so read
          // again; an unchanged version is a real refusal.
          const latest = await loadCanonicalTarget(
            authorityRecord as ExternalSessionPersistedTakeoverImportRecord,
            input.context,
          );
          if (readNonnegativeInteger(
            latest.rawSession as Readonly<Record<string, unknown>>, 'metadataVersion',
          ) !== authority.metadataVersion) {
            return await owner.admit(input);
          }
        }
        if (response.kind === 'error') {
          throw new ExternalSessionTakeoverHomeRefusal(response.errorCode, `persisted_takeover_admission_${response.errorCode}`);
        }
        if (
          response.kind !== 'takeover_admitted'
          || response.mode !== 'persisted'
          || response.attemptId !== input.attemptId
          || response.revision !== authorityRecord.revision
          || response.claim.sessionId !== input.sessionId
          || response.claim.operationId !== input.operationId
          || response.claim.operationClaimId
            !== authorityRecord.bindings.operationClaimId
        ) {
          throw new Error('persisted_takeover_admission_response_mismatch');
        }

        for (let attempt = 0; attempt < 3; attempt += 1) {
          const latest = await readExternalSessionOperationRecord(
            dependencies.activeServerDir,
            input.operationId,
            input.context?.accountScope,
          );
          if (!isExactPostcommitCandidate(latest, input)) {
            throw new Error('persisted_takeover_admission_local_convergence_conflict');
          }
          const waiterPending = dependencies.admissionWaiter.isPending(correlation);
          if (
            latest.phase === 'spawning'
            && latest.currentStorageState === 'hosted'
            && (
              (waiterPending && latest.status === 'running')
              || (!waiterPending && latest.status === 'failed')
            )
          ) {
            break;
          }
          const converged = await mutateExternalSessionOperationRecordAtRevision(
            dependencies.activeServerDir,
            latest.operationId,
            latest.revision,
            (fresh) => toPostcommitRecord(
              fresh as PersistedTakeoverRecord,
              input,
              waiterPending,
              nowMs(),
            ),
            input.context?.accountScope,
          );
          if (converged.ok) break;
          if (attempt === 2) {
            throw new Error('persisted_takeover_admission_local_convergence_failed');
          }
        }

        try {
          await dependencies.reconcilePassiveFollowSession?.(input.sessionId);
        } catch (error) {
          logExternalSessionsInternalError(
            'external_session.persisted_takeover_passive_retirement',
            error,
          );
        }

        if (!dependencies.admissionWaiter.isPending(correlation)) {
          await markHostedOffline(input);
          throw new Error('persisted_takeover_admission_control_claim_ended');
        }
      } catch (error) {
        const preflightRefusal = error instanceof ExternalSessionPersistedTakeoverPreflightError
          ? error : undefined;
        dependencies.admissionWaiter.settle(correlation, {
          status: 'failed',
          errorCode: preflightRefusal?.actionCode ?? (error instanceof Error
            ? error.message
            : 'persisted_takeover_admission_failed'),
          ...(preflightRefusal ? { preflightRefusal } : {}),
        });
        throw error;
      } finally {
        input.signal?.removeEventListener('abort', endControlClaim);
      }
    },

    async runtimeBound(input) {
      input = withAttemptContext(input);
      if (input.mode === 'external_linked') {
        return await runtimeBoundExternalLinked(input);
      }
      if (input.mode !== 'persisted' || !input.publisherPrecondition) {
        throw new Error('persisted_takeover_runtime_bound_mode_mismatch');
      }
      const correlation = {
        mode: 'persisted' as const,
        operationId: input.operationId,
        attemptId: input.attemptId,
      };
      const endControlClaim = () => {
        dependencies.admissionWaiter.settle(correlation, {
          status: 'failed',
          errorCode: 'persisted_takeover_runtime_bound_request_ended',
        });
      };
      if (input.signal?.aborted) {
        endControlClaim();
      } else {
        input.signal?.addEventListener('abort', endControlClaim, { once: true });
      }
      try {
        const initial = await readExternalSessionOperationRecord(
          dependencies.activeServerDir,
          input.operationId,
          input.context?.accountScope,
        );
        if (isRuntimeBoundCompleted(initial, input)) return;
        if (!isLocallyConverged(initial, input)) {
          throw new Error('persisted_takeover_runtime_bound_operation_mismatch');
        }
        const reserved =
          dependencies.admissionWaiter.reserveRuntimeBound(correlation);
        if (reserved.status === 'already_reserved') {
          const outcome = await reserved.outcome;
          if (outcome.status !== 'committed') {
            throw new Error(outcome.errorCode);
          }
          const completed = await readExternalSessionOperationRecord(
            dependencies.activeServerDir,
            input.operationId,
            input.context?.accountScope,
          );
          if (!isRuntimeBoundCompleted(completed, input)) {
            throw new Error('persisted_takeover_runtime_bound_duplicate_mismatch');
          }
          return;
        }
        if (reserved.status === 'unavailable') {
          await markHostedOffline(input);
          throw new Error('persisted_takeover_runtime_bound_attempt_not_pending');
        }
        try {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            if (!reserved.reservation.isActive()) {
              throw new Error('persisted_takeover_runtime_bound_custody_ended');
            }
            const latest = await readExternalSessionOperationRecord(
              dependencies.activeServerDir,
              input.operationId,
              input.context?.accountScope,
            );
            if (isRuntimeBoundCompleted(latest, input)) {
              reserved.reservation.commit();
              return;
            }
            if (!latest || !isLocallyConverged(latest, input)) {
              throw new Error('persisted_takeover_runtime_bound_operation_mismatch');
            }
            const completed = await mutateExternalSessionOperationRecordAtRevision(
              dependencies.activeServerDir,
              latest.operationId,
              latest.revision,
              (fresh) => {
                if (!reserved.reservation.isActive()) {
                  throw new Error(
                    'persisted_takeover_runtime_bound_custody_ended',
                  );
                }
                if (!isLocallyConverged(fresh, input)) {
                  throw new Error('persisted_takeover_runtime_bound_operation_mismatch');
                }
                const {
                  retryTargetPhase: _retryTargetPhase,
                  error: _error,
                  ...withoutRecovery
                } = fresh;
                return {
                  ...withoutRecovery,
                  revision: fresh.revision + 1,
                  status: 'completed',
                  phase: 'finalizing',
                  updatedAtMs: nowMs(),
                  terminalResult: { kind: 'completed' },
                };
              },
              input.context?.accountScope,
            );
            if (completed.ok) {
              if (!reserved.reservation.commit()) {
                throw new Error(
                  'persisted_takeover_runtime_bound_custody_ended',
                );
              }
              try {
                await dependencies.cleanupTerminalStaging?.(input.operationId, input.context?.accountScope);
              } catch (error) {
                // Terminal completion is authoritative. The existing bounded
                // lifecycle repair retries operation-private staging cleanup.
                logExternalSessionsInternalError(
                  'external_session.persisted_takeover_terminal_staging_cleanup',
                  error,
                );
              }
              return;
            }
            if (attempt === 2) {
              throw new Error('persisted_takeover_runtime_bound_convergence_failed');
            }
          }
        } catch (error) {
          reserved.reservation.fail(
            error instanceof Error
              ? error.message
              : 'persisted_takeover_runtime_bound_failed',
          );
          await readAfterRuntimeBindingFailure(input).catch(() => null);
          throw error;
        }
      } catch (error) {
        throw error;
      } finally {
        input.signal?.removeEventListener('abort', endControlClaim);
      }
    },

    async reconcileRuntimeBindingFailure(input, cause) {
      input = withAttemptContext(input);
      if (input.mode === 'external_linked') {
        return await readAfterExternalLinkedRuntimeBindingFailure(input);
      }
      return await readAfterRuntimeBindingFailure(input, cause);
    },
  });
  return owner;
}
