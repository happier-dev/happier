import { attributeWorkflowReviewUpdateV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowRunRevisionRecordV1Schema, type WorkflowRunRevisionRecordV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { AxiosError } from 'axios';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { WORKFLOW_ADMISSION_REVIEW_SLOT_V1, workflowAdmissionReviewIdV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { isTerminalWorkflowInvocationLifecycleV1, WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1, WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1, WorkflowRunInvocationIndexV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { canObserveLostWorkflowActionOperationV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowInvocationLifecycleV1, WorkflowRunInvocationIndexV1, WorkflowRunOriginV1, WorkflowRunStateV1, WorkflowRunSummaryV1, WorkflowRunDestinationWriteV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { WorkflowRunAddressedSummariesRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowAccountRunActionDeps } from '@happier-dev/protocol';
import type { WorkflowRunRecipientCensusResponseV1 } from '@happier-dev/protocol/workflows';
import { WorkflowRunRecipientKeyEnvelopesV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { AutomationAccountCurrentnessWitnessV1Schema } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { SessionManagedCreationV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

/**
 * In-memory stand-in for the server's opaque Workflow Run storage owner.
 *
 * This is a **system boundary** fake: the real owner is reached over HTTP and
 * backed by PostgreSQL/SQLite. It stores sealed envelope bytes and public index
 * columns only, exactly as the server does, and never opens, interprets, or
 * recomputes Workflow content. It therefore lets a test destroy and rebuild the
 * daemon-side coordinator/store readers over the same durable bytes without
 * reimplementing any coordinator decision.
 *
 * It deliberately keeps the server's real concurrency contracts — parent
 * revision CAS, per-row lifecycle CAS, newest-attempt-per-member-slot parent
 * pages, and keyset paging — because those are what daemon reconstruction has
 * to survive.
 */

/** Mirrors the server's indexed actionable-invocation attention predicate. */
const ATTENTION_LIFECYCLES = WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1;

const CANCELLABLE_LIFECYCLES = [
  'pending', 'waiting_for_capacity', 'admitting', 'running', 'waiting_for_approval', 'needs_attention', 'waiting_for_review',
] as const satisfies readonly WorkflowInvocationLifecycleV1[];

type StoredRow = {
  index: WorkflowRunInvocationIndexV1;
  contentEnvelope: string;
  destinationEnvelopes?: string[];
  filmEnvelope?: string;
};

/** Mirrors the canonical Account Action owner's storage boundary; unknown operations still fail below. */
export type WorkflowRunStorageTestkitOperation = Parameters<WorkflowAccountRunActionDeps['storage']['execute']>[0];

export type WorkflowRunStorageTestkit = Readonly<{
  execute: (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => Promise<unknown>;
  observeChanges: (runId: string, onChange: () => void, onError: (error: unknown) => void) => Readonly<{ dispose(): Promise<void> }>;
  /** Every operation the daemon or Action host sent, in order. */
  calls: readonly WorkflowRunStorageTestkitOperation[];
  operations: () => readonly string[];
  run: () => WorkflowRunSummaryV1;
  rows: () => readonly StoredRow[];
  rowById: (invocationId: string) => StoredRow | undefined;
  acceptedEnvelope: () => string | null;
  checkpointEnvelope: () => string | null;
  resultEnvelope: () => string | null;
  /** Applies an out-of-band control exactly as an authorized Action caller would. */
  requestControl: (state: Extract<WorkflowRunStateV1, 'pause_requested' | 'cancelled'> | 'cancel_requested') => void;
}>;

function storageError(code: string): Error {
  return Object.assign(new Error(code), { response: { status: 409, data: { error: code } } });
}

function notFound(): Error {
  return Object.assign(new AxiosError('not_found'), { response: { status: 404, data: { error: 'run_not_found' } } });
}

function encodeCursor(after: string): string {
  return Buffer.from(JSON.stringify({ after }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: unknown): string | null {
  if (typeof cursor !== 'string') return null;
  const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  const after = (parsed as { after?: unknown }).after;
  return typeof after === 'string' ? after : null;
}

export function createPlainWorkflowRunKeyCensusFixture(params: Readonly<{
  runId: string;
  accountId?: string;
}>): WorkflowRunRecipientCensusResponseV1 {
  return {
    runId: params.runId, ownerAccountId: params.accountId ?? 'account-1',
    ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    encryptionMode: 'plain', access: 'owner', visibleTeamId: null,
    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
  };
}

/** The Home transport fixture exposes the current recipient from the same signed first-key proof as Account setup. */
export async function createEncryptedWorkflowRunKeyCensusFixture(params: Readonly<{
  accountId: string;
  runId: string;
  witness: WorkflowRunRecipientCensusResponseV1['ownerAccountCurrentness'];
  recoverySecret: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<WorkflowRunRecipientCensusResponseV1> {
  const { binding } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId: 'srv_00000000-0000-4000-8000-000000000001',
    accountId: params.accountId, recoverySecret: params.recoverySecret, randomBytes: params.randomBytes,
  });
  const recipient = projectVerifiedOtherResourceRecipientV1(binding);
  return {
    ...createPlainWorkflowRunKeyCensusFixture(params), encryptionMode: 'e2ee', ownerAccountCurrentness: params.witness,
    ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(recipient.publicKey),
      bindingFingerprint: recipient.bindingFingerprint },
  };
}

export function createWorkflowRunStorageTestkit(params: Readonly<{
  runId: string;
  machineId: string;
  origin: WorkflowRunOriginV1;
  accountId?: string;
  keyCensus?: WorkflowRunRecipientCensusResponseV1;
  acceptedEnvelope?: string;
  displayEnvelope?: string;
  answeringAccountId?: string;
  /** Public metadata from sealWorkflowRunAcceptedEnvelopesV1, as persisted by Home. */
  hasCleanup?: boolean;
  state?: WorkflowRunStateV1;
  originDeliveryAckRevision?: WorkflowRunSummaryV1['originDeliveryAckRevision'];
  /** Bounded page size so paged discovery of off-page rows is actually exercised. */
  invocationPageSize?: number;
  /** Lets a test advance out-of-band state between `wait` observations. */
  onBeforeWait?: (attempt: number) => void | Promise<void>;
  now?: string;
}>): WorkflowRunStorageTestkit {
  const now = params.now ?? '2026-01-01T00:00:00.000Z';
  const pageSize = params.invocationPageSize ?? Number.MAX_SAFE_INTEGER;
  const calls: WorkflowRunStorageTestkitOperation[] = [];
  const rows = new Map<string, StoredRow>();
  const changeObservers = new Set<() => void>();
  const publishChange = () => { for (const observer of changeObservers) observer(); };

  let acceptedEnvelope: string | null = params.acceptedEnvelope ?? null;
  let displayEnvelope = params.displayEnvelope;
  let sourceArtifactId: WorkflowRunSummaryV1['sourceArtifactId'] = null;
  let hasCleanup = params.hasCleanup;
  let managedCreationId: string | null = null;
  const definitionRevisions: { record: WorkflowRunRevisionRecordV1; sequence: bigint }[] = [];
  let checkpointEnvelope: string | null = null;
  let resultEnvelope: string | null = null;
  let state: WorkflowRunStateV1 = params.state ?? 'queued';
  let errorCode: WorkflowRunSummaryV1['errorCode'];
  let revision = 0;
  let custodyState: WorkflowRunSummaryV1['workflowCustodyState'] = 'pending';
  let originDeliveryAckRevision = params.originDeliveryAckRevision ?? null;
  let origin = params.origin;
  let waitAttempts = 0;
  let keyCensus = params.keyCensus ?? createPlainWorkflowRunKeyCensusFixture(params);
  const retainAdmissionKeys = (operation: WorkflowRunStorageTestkitOperation) => {
    const ownerKey = WorkflowRunRecipientKeyEnvelopesV1Schema.parse(operation.recipientKeyEnvelopes ?? [])
      .find(item => item.recipientAccountId === keyCensus.ownerAccountId);
    const currentness = operation.accountCurrentness === undefined ? null
      : AutomationAccountCurrentnessWitnessV1Schema.parse(operation.accountCurrentness);
    keyCensus = { ...keyCensus,
      ...(currentness ? { encryptionMode: currentness.mode, ownerAccountCurrentness: currentness } : {}),
      ...(ownerKey ? { dataEncryptionKey: ownerKey.encryptedDataKey, callerDataEncryptionKey: ownerKey.encryptedDataKey } : {}) };
  };

  const requiresAttention = () => state !== 'cancelled'
    && [...rows.values()].some(value => ATTENTION_LIFECYCLES.some(lifecycle => lifecycle === value.index.lifecycle));

  const summary = (): WorkflowRunSummaryV1 => ({ sourceArtifactId, ownerAccountId: keyCensus.ownerAccountId, visibleTeamId: keyCensus.visibleTeamId,
    failureUnseen: false, invocationAttentionRequired: requiresAttention(), attentionSeenFailureAt: null,
    finishedAt: isTerminalAutomationRunStateV3(state) ? now : null,
    id: params.runId,
    origin,
    state,
    ...(errorCode === undefined ? {} : { errorCode }),
    revision,
    machineId: params.machineId,
    workflowCustodyState: custodyState,
    attentionRequired: requiresAttention(),
    ...(hasCleanup === undefined ? {} : { hasCleanup }),
    heldCount: state === 'cancelled' ? 0 : [...rows.values()].filter(row => row.index.lifecycle === 'waiting_for_review').length,
    originDeliveryAckRevision,
    availability: {
      pause: true, resumeBoundary: state === 'paused',
       restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [],
    },
    createdAt: now,
    updatedAt: now,
  });

  const ordered = (): StoredRow[] => [...rows.values()]
    .sort((left, right) => (BigInt(left.index.sequence) < BigInt(right.index.sequence) ? -1 : 1));

  // Home stores definition revisions in the invocation sequence while hiding
  // them from ordinary invocation reads.
  const nextInvocationSequence = (): bigint => {
    const lastInvocation = ordered().filter(row => row.index.sequence !== WORKFLOW_ADMISSION_REVIEW_SLOT_V1.sequence).at(-1);
    const invocationSequence = lastInvocation ? BigInt(lastInvocation.index.sequence) : -1n;
    const revisionSequence = definitionRevisions.at(-1)?.sequence ?? -1n;
    return (invocationSequence > revisionSequence ? invocationSequence : revisionSequence) + 1n;
  };

  /** Newest attempt per member slot, exactly as the server resolves a parent page. */
  const newestPerMemberSlot = (parentRecordId: string | null): StoredRow[] => {
    const newest = new Map<string, StoredRow>();
    for (const row of rows.values()) {
      if (row.index.runId !== params.runId || row.index.parentRecordId !== parentRecordId) continue;
      const current = newest.get(row.index.memberOrdinal);
      if (!current || BigInt(row.index.attempt) > BigInt(current.index.attempt)
        || (row.index.attempt === current.index.attempt && row.index.id > current.index.id)) {
        newest.set(row.index.memberOrdinal, row);
      }
    }
    return [...newest.values()]
      .sort((left, right) => (BigInt(left.index.memberOrdinal) < BigInt(right.index.memberOrdinal) ? -1 : 1));
  };

  const admitRow = (input: Readonly<{
    id: string; sequence: string; parentRecordId: string | null; memberOrdinal: string;
    lifecycle: WorkflowInvocationLifecycleV1; contentEnvelope: string;
    attempt?: string;
  }>): WorkflowRunInvocationIndexV1 => {
    const index = WorkflowRunInvocationIndexV1Schema.parse({
      id: input.id, runId: params.runId, sequence: input.sequence, parentRecordId: input.parentRecordId,
      memberOrdinal: input.memberOrdinal, attempt: input.attempt ?? '0', contentRevision: '0', lifecycle: input.lifecycle, createdAt: now, updatedAt: now,
    });
    rows.set(index.id, { index, contentEnvelope: input.contentEnvelope });
    return index;
  };

  const execute = async (operation: WorkflowRunStorageTestkitOperation): Promise<unknown> => {
    calls.push(operation);
    const kind = String(operation.operation);
    const expectRevision = () => {
      if (operation.expectedRevision !== revision) throw storageError('currentness_conflict');
    };
    const expectInputAdmissionOpen = (allowCancelCleanup = false) => {
      const roots = [...rows.values()].filter(row => row.index.parentRecordId === null);
      const cancelRequested = roots.some(row => row.index.lifecycle === 'cancel_requested');
      const cancelledRoot = roots.some(row => row.index.lifecycle === 'cancelled' || row.index.lifecycle === 'outcome_uncertain')
        || (cancelRequested && !allowCancelCleanup);
      const pausedCleanup = state === 'pause_requested' && allowCancelCleanup && cancelRequested;
      if ((state !== 'claimed' && state !== 'running' && !pausedCleanup) || cancelledRoot) throw storageError('currentness_conflict');
    };
    switch (kind) {
      case 'origin-input.home':
        if (operation.runId !== params.runId) throw notFound();
        if (operation.input !== undefined) throw new Error('Machine Session fixture cannot receive Home input');
        return { kind: 'machine' };
      case 'run-key.census':
        return keyCensus;
      case 'admit': {
        if (acceptedEnvelope === null) {
          retainAdmissionKeys(operation);
          managedCreationId = operation.managedCreation === undefined ? null
            : SessionManagedCreationV1Schema.parse(operation.managedCreation).managedId;
          acceptedEnvelope = String(operation.acceptedEnvelope);
          if (typeof operation.displayEnvelope === 'string') displayEnvelope = operation.displayEnvelope;
          sourceArtifactId = typeof operation.sourceArtifactId === 'string' ? operation.sourceArtifactId : null;
          hasCleanup = typeof operation.hasCleanup === 'boolean' ? operation.hasCleanup : undefined;
          const delivery = operation.resultDelivery;
          if (delivery && typeof delivery === 'object' && 'kind' in delivery
            && delivery.kind === 'originating_session') originDeliveryAckRevision = 0;
          return { kind: 'created', run: summary() };
        }
        return { kind: 'existing', run: summary() };
      }
      case 'accepted-snapshot.resolve': {
        // The server only accepts snapshot materialization before root initialization.
        // Reclaims must read the admitted bytes, never submit another candidate.
        if (checkpointEnvelope !== null) throw storageError('currentness_conflict');
        if (operation.expectedRevision !== revision) throw storageError('currentness_conflict');
        const disposition = acceptedEnvelope === null ? 'created' : 'existing';
        if (acceptedEnvelope === null) {
          retainAdmissionKeys(operation);
          acceptedEnvelope = String(operation.acceptedEnvelope);
          if (typeof operation.displayEnvelope === 'string') displayEnvelope = operation.displayEnvelope;
          sourceArtifactId = typeof operation.sourceArtifactId === 'string' ? operation.sourceArtifactId : null;
          hasCleanup = typeof operation.hasCleanup === 'boolean' ? operation.hasCleanup : undefined;
          // The Home keeps the Session named here on the Run and says it in every later summary.
          if (typeof operation.originSessionId === 'string') origin = { ...origin, originSessionId: operation.originSessionId };
          revision += 1;
        }
        return { disposition, acceptedEnvelope, run: summary(), ...(disposition === 'created' ? { keyCensus } : {}) };
      }
      case 'get': {
        if (acceptedEnvelope === null) {
          if (operation.prepareAdmission !== undefined) return { run: null, keyCensus };
          throw notFound();
        }
        const run = summary();
        if (operation.projection === 'revision') return { run: { state: run.state, revision: run.revision } };
        const rootProgress = ordered().find(row => row.index.parentRecordId === null
          && row.index.sequence === '0' && row.index.memberOrdinal === '0' && row.index.attempt === '0') ?? null;
        if (operation.projection === 'control') return { run: { state: run.state, revision: run.revision },
          rootProgress: rootProgress && { index: rootProgress.index, contentEnvelope: rootProgress.contentEnvelope } };
        return { run, acceptedEnvelope, checkpointEnvelope, resultEnvelope, keyCensus, rootProgress, managedCreationId };
      }
      case 'list': {
        const root = ordered().find(row => row.index.parentRecordId === null);
        return { runs: acceptedEnvelope === null ? [] : [summary()],
          ...(displayEnvelope === undefined ? {} : { displayEnvelopesByRunId: { [params.runId]: displayEnvelope } }),
          keyCensusByRunId: { [params.runId]: keyCensus },
          rootProgressByRunId: root ? { [params.runId]: root } : {} };
      }
      case 'summaries': {
        const request = WorkflowRunAddressedSummariesRequestV1Schema.safeParse(operation.request);
        if (!request.success) throw storageError('invalid_input');
        if (!request.data.runIds.some(runId => runId === params.runId)) return { runs: [] };
        return { runs: [summary()],
          acceptedEnvelopesByRunId: acceptedEnvelope === null ? {} : { [params.runId]: acceptedEnvelope },
          keyCensusByRunId: { [params.runId]: keyCensus },
          invocationProgressByRunId: { [params.runId]: ordered() },
        };
      }
      case 'initialize': {
        expectRevision();
        const initializedRoot = () => {
          const row = ordered().find(candidate => candidate.index.parentRecordId === null)!;
          return { index: row.index, contentEnvelope: row.contentEnvelope };
        };
        if (checkpointEnvelope !== null) return { initialization: 'existing', run: summary(), rootInvocation: initializedRoot() };
        revision += 1;
        state = 'running';
        checkpointEnvelope = String(operation.checkpointEnvelope);
        const root = operation.rootInvocation as Readonly<{ id: string; contentEnvelope: string; destinationWrites?: WorkflowRunDestinationWriteV1[] }>;
        admitRow({
          id: root.id, sequence: '0', parentRecordId: null, memberOrdinal: '0',
          lifecycle: operation.rootLifecycle === 'running' ? 'running' : 'pending', contentEnvelope: root.contentEnvelope,
        });
        if (root.destinationWrites?.length) {
          const stored = rows.get(root.id)!;
          rows.set(root.id, { ...stored, destinationEnvelopes: root.destinationWrites.map(write => write.contentEnvelope) });
        }
        return { initialization: 'created', run: summary(), rootInvocation: initializedRoot() };
      }
      case 'invocations.admit': {
        const requests = operation.invocations as ReadonlyArray<Readonly<Record<string, unknown>>>;
        if (requests.every((item) => rows.has(String(item.id)))) {
          return { disposition: 'existing', parentRevision: revision, invocations: requests.map((item) => rows.get(String(item.id))!.index) };
        }
        expectRevision();
        // Home permits the accepted recipe's Always allocation while Cancel unwinds.
        expectInputAdmissionOpen(hasCleanup === true);
        for (const item of requests) {
          const replaces = item.replaces as Readonly<{ id: string; attempt: string; contentRevision: string }> | undefined;
          if (!replaces) continue;
          const prior = rows.get(replaces.id);
          if (!prior || (prior.index.lifecycle !== 'waiting_for_review' && prior.index.lifecycle !== 'failed') || prior.index.attempt !== replaces.attempt
            || prior.index.contentRevision !== replaces.contentRevision) throw storageError('currentness_conflict');
        }
        revision += 1;
        checkpointEnvelope = String(operation.checkpointEnvelope);
        const invocations = requests.map((item) => {
          const existing = rows.get(String(item.id));
          if (existing) return existing.index;
          const replaces = item.replaces as Readonly<{ id: string }> | undefined;
          const prior = replaces ? rows.get(replaces.id) : undefined;
          if (prior) rows.set(prior.index.id, { ...prior, index: { ...prior.index, lifecycle: 'superseded',
            contentRevision: (BigInt(prior.index.contentRevision) + 1n).toString() } });
          return admitRow({
            id: String(item.id),
            sequence: String(item.sequence),
            parentRecordId: String(item.parentRecordId),
            memberOrdinal: String(item.memberOrdinal),
            lifecycle: (item.lifecycle as WorkflowInvocationLifecycleV1 | undefined) ?? 'pending',
            ...(prior ? { attempt: (BigInt(prior.index.attempt) + 1n).toString() } : {}),
            contentEnvelope: String(item.contentEnvelope),
          });
        });
        return { disposition: 'created', parentRevision: revision, invocations };
      }
      case 'invocations.recover': {
        // Mirror recoverWorkflowInvocations' atomic storage contract. The
        // Action owner has already opened and authorized these opaque bytes.
        const recoveries = operation.recoveries as readonly Readonly<{
          invocationId: string; newInvocationId: string; contentEnvelope: string;
        }>[];
        if (recoveries.length === 0) throw storageError('invalid_input');
        const replacementByPriorId = new Map<string, string>();
        const prepared = recoveries.map(recovery => {
          const previous = rows.get(recovery.invocationId);
          if (!previous) throw storageError('currentness_conflict');
          const parentRecordId = previous.index.parentRecordId === null ? null
            : replacementByPriorId.get(previous.index.parentRecordId) ?? previous.index.parentRecordId;
          replacementByPriorId.set(previous.index.id, recovery.newInvocationId);
          return { ...recovery, previous, parentRecordId };
        });
        if (prepared.some(item => rows.has(item.newInvocationId))) {
          const exact = revision === Number(operation.expectedRevision) + 1
            && checkpointEnvelope === operation.checkpointEnvelope && prepared.every(item => {
              const next = rows.get(item.newInvocationId);
              return item.previous.index.lifecycle === 'superseded' && next?.contentEnvelope === item.contentEnvelope
                && next.index.parentRecordId === item.parentRecordId && next.index.memberOrdinal === item.previous.index.memberOrdinal
                && BigInt(next.index.attempt) === BigInt(item.previous.index.attempt) + 1n;
            });
          if (!exact) throw storageError('currentness_conflict');
          return { disposition: 'existing', run: summary(), invocations: prepared.map(item => rows.get(item.newInvocationId)!.index) };
        }
        expectRevision();
        if (state !== 'interrupted') throw storageError('currentness_conflict');
        for (const item of prepared) {
          if (!['failed', 'cancelled', 'needs_attention'].includes(item.previous.index.lifecycle)
            || [...rows.values()].some(row => row.index.parentRecordId === item.previous.index.parentRecordId
              && row.index.memberOrdinal === item.previous.index.memberOrdinal
              && BigInt(row.index.attempt) > BigInt(item.previous.index.attempt))) throw storageError('ineligible_state');
        }
        const firstSequence = nextInvocationSequence();
        revision += 1;
        state = 'queued';
        custodyState = 'pending';
        checkpointEnvelope = String(operation.checkpointEnvelope);
        const invocations = prepared.map((item, index) => {
          rows.set(item.previous.index.id, { ...item.previous, index: { ...item.previous.index, lifecycle: 'superseded',
            contentRevision: (BigInt(item.previous.index.contentRevision) + 1n).toString() } });
          const admitted = admitRow({ id: item.newInvocationId, sequence: (firstSequence + BigInt(index)).toString(),
            parentRecordId: item.parentRecordId, memberOrdinal: item.previous.index.memberOrdinal,
            attempt: (BigInt(item.previous.index.attempt) + 1n).toString(), lifecycle: 'pending', contentEnvelope: item.contentEnvelope });
          if (item.previous.destinationEnvelopes) {
            const stored = rows.get(item.newInvocationId)!;
            rows.set(item.newInvocationId, { ...stored, destinationEnvelopes: item.previous.destinationEnvelopes });
          }
          return admitted;
        });
        return { disposition: 'accepted', run: summary(), invocations };
      }
      case 'invocations.record_admission': {
        expectRevision();
        if (acceptedEnvelope !== null || checkpointEnvelope !== null || rows.size) throw storageError('currentness_conflict');
        retainAdmissionKeys(operation);
        admitRow({ ...WORKFLOW_ADMISSION_REVIEW_SLOT_V1, id: workflowAdmissionReviewIdV1(params.runId),
          lifecycle: operation.decision === 'waiting_for_review' ? 'waiting_for_review' : 'completed',
          contentEnvelope: String(operation.contentEnvelope) });
        if (operation.decision === 'waiting_for_review') state = 'waiting_for_review';
        revision += 1;
        publishChange();
        return { revision };
      }
      case 'invocations.get': {
        const row = rows.get(String(operation.invocationId));
        if (!row) throw notFound();
        return { invocation: { ...row, parentRevision: revision }, keyCensus };
      }
      case 'invocations.current': {
        if (operation.runId !== params.runId) throw notFound();
        const row = newestPerMemberSlot(String(operation.parentRecordId))
          .find((candidate) => candidate.index.memberOrdinal === operation.memberOrdinal);
        return {
          invocation: row ? { index: row.index, contentEnvelope: row.contentEnvelope } : null,
          parentRevision: revision,
        };
      }
      case 'invocations.list': {
        const lifecycles = Array.isArray(operation.lifecycles)
          ? (operation.lifecycles as readonly WorkflowInvocationLifecycleV1[])
          : undefined;
        const parentRecordId = operation.parentRecordId === undefined ? undefined
          : operation.parentRecordId === null ? null : String(operation.parentRecordId);
        const parentRecordIds = Array.isArray(operation.parentRecordIds) ? new Set(operation.parentRecordIds.map(String)) : undefined;
        const invocationIds = Array.isArray(operation.invocationIds) ? new Set(operation.invocationIds.map(String)) : undefined;
        const scanned = (parentRecordId === undefined ? ordered() : newestPerMemberSlot(parentRecordId))
          .filter(row => (operation.invocationId === undefined || row.index.id === operation.invocationId)
            && (!invocationIds || invocationIds.has(row.index.id))
            && (operation.memberOrdinal === undefined || row.index.memberOrdinal === operation.memberOrdinal)
            && (!parentRecordIds || row.index.parentRecordId !== null && parentRecordIds.has(row.index.parentRecordId)));
        const positionOf = (row: StoredRow) => (parentRecordId === undefined ? row.index.sequence : row.index.memberOrdinal);
        const after = decodeCursor(operation.cursor);
        const remaining = scanned.filter((row) => after === null || BigInt(positionOf(row)) > BigInt(after));
        const matching = remaining.filter((row) => !lifecycles || lifecycles.includes(row.index.lifecycle));
        // The server filters history before LIMIT. Parent windows also fill
        // the public page with matching newest slots, skipping superseded or
        // nonmatching slots internally rather than exposing empty scan pages.
        const limit = Math.min(pageSize, typeof operation.limit === 'number' ? operation.limit : Number.MAX_SAFE_INTEGER);
        const page = matching.slice(0, limit);
        const lastReturned = page.at(-1);
        const hasMore = matching.length > page.length;
        return {
          invocations: page.map((row) => row.index),
          parentRevision: revision,
          ...(operation.progressEnvelopes === true ? {
            keyCensus,
            progressEnvelopesByInvocationId: Object.fromEntries(page.map(row => [row.index.id, row.contentEnvelope])),
          } : {}),
          ...(hasMore && lastReturned ? { nextCursor: encodeCursor(positionOf(lastReturned)) } : {}),
        };
      }
      case 'run-revisions.read': {
        const selector = operation.selector as { recordId: string } | { afterRevision: number; throughRevision: number };
        const records = definitionRevisions.map(({ record }) => record);
        if ('recordId' in selector) return { revisionRecord: records.find(record => record.id === selector.recordId) ?? null };
        return { revisionRecords: records.filter(record =>
          record.revision > selector.afterRevision && record.revision <= selector.throughRevision) };
      }
      case 'invocations.fact': {
        if (operation.firstAdmissionParentRevision !== undefined && operation.firstAdmissionParentRevision !== revision) {
          throw storageError('currentness_conflict');
        }
        const attentionBefore = requiresAttention();
        const row = rows.get(String(operation.invocationId));
        if (!row) throw notFound();
        const observedSettlement = ['completed', 'failed', 'cancelled', 'needs_attention', 'waiting_for_review'].includes(String(operation.lifecycle))
          || operation.lifecycle === 'outcome_uncertain' && canObserveLostWorkflowActionOperationV1(row.index.lifecycle);
        const terminalAnswerRecording = operation.resolution === 'root_answer_recording';
        if (operation.expectedRevision !== undefined) {
          expectRevision();
          if (operation.parentAttempt !== undefined || state !== (terminalAnswerRecording ? 'succeeded' : 'interrupted')) throw storageError('currentness_conflict');
          if (terminalAnswerRecording || operation.resolution === 'root_list_progress') {
            if (terminalAnswerRecording && operation.lifecycle !== 'completed') throw storageError('invalid_input');
            if (row.index.parentRecordId !== null || row.index.sequence !== '0' || row.index.memberOrdinal !== '0'
              || row.index.attempt !== '0' || operation.lifecycle !== operation.expectedLifecycle) throw storageError('invalid_input');
          } else if (operation.resolution !== 'observed_terminal_execution'
            || !observedSettlement) throw storageError('invalid_input');
        } else if (terminalAnswerRecording || operation.resolution === 'root_list_progress') throw storageError('invalid_input');
        if (row.index.lifecycle !== operation.expectedLifecycle) throw storageError('currentness_conflict');
        if (row.index.attempt !== operation.invocationAttempt) throw storageError('currentness_conflict');
        if (row.index.contentRevision !== operation.expectedContentRevision) throw storageError('currentness_conflict');
        if (operation.lifecycle === 'admitting') expectInputAdmissionOpen(hasCleanup === true);
        const contentEnvelope = String(operation.contentEnvelope);
        if (operation.suiteAnswerRecordingEnvelope === undefined && row.index.lifecycle === operation.lifecycle
          && row.contentEnvelope === contentEnvelope) return { ...row.index, parentRevision: revision };
        if (operation.suiteAnswerRecordingEnvelope !== undefined && row.filmEnvelope !== undefined) throw storageError('currentness_conflict');
        const resolvesObservedTerminal = operation.resolution === 'observed_terminal_execution'
          && (operation.expectedRevision !== undefined
            ? observedSettlement
            : operation.lifecycle === 'completed' || operation.lifecycle === 'needs_attention'
              || (operation.expectedLifecycle === 'outcome_uncertain' && operation.lifecycle === 'outcome_uncertain')
              || ((operation.lifecycle === 'failed' || operation.lifecycle === 'cancelled')
                && isTerminalAutomationRunStateV3(state)));
        const isReviewUpdateRefusal = operation.resolution === 'review_update_refusal'
          && operation.expectedRevision === undefined && operation.parentAttempt !== undefined
          && operation.lifecycle === 'completed' && row.index.lifecycle === 'completed' && row.index.parentRecordId !== null;
        if (isTerminalWorkflowInvocationLifecycleV1(row.index.lifecycle) && !terminalAnswerRecording && !isReviewUpdateRefusal
          && !(row.index.lifecycle === 'outcome_uncertain' && resolvesObservedTerminal)) {
          throw storageError('currentness_conflict');
        }
        const index = WorkflowRunInvocationIndexV1Schema.parse({
          ...row.index,
          lifecycle: operation.lifecycle as WorkflowInvocationLifecycleV1,
          contentRevision: (BigInt(row.index.contentRevision) + 1n).toString(),
        });
        const writes = operation.destinationWrites as WorkflowRunDestinationWriteV1[] | undefined;
        const destinationEnvelopes = writes?.length ? [...row.destinationEnvelopes ?? []] : row.destinationEnvelopes;
        if (destinationEnvelopes) for (const write of writes ?? []) destinationEnvelopes[write.ordinal] = write.contentEnvelope;
        const filmEnvelope = typeof operation.suiteAnswerRecordingEnvelope === 'string' ? operation.suiteAnswerRecordingEnvelope : row.filmEnvelope;
        rows.set(index.id, { index, contentEnvelope, ...(destinationEnvelopes ? { destinationEnvelopes } : {}),
          ...(filmEnvelope === undefined ? {} : { filmEnvelope }) });
        const frontier = operation.frontier as { expectedParentRevision: number; checkpointEnvelope: string } | undefined;
        const parent = index.parentRecordId && rows.get(index.parentRecordId);
        const frontierCommitted = frontier !== undefined && frontier.expectedParentRevision === revision
          && state === 'running' && parent && parent.index.parentRecordId === null
          && parent.index.lifecycle !== 'cancel_requested' && parent.index.lifecycle !== 'cancelled'
          && parent.index.lifecycle !== 'outcome_uncertain';
        if (frontierCommitted) {
          checkpointEnvelope = frontier.checkpointEnvelope;
          revision += 1;
        }
        const rootProgress = operation.rootProgress as {
          invocationId: string;
          invocationAttempt: string;
          expectedContentRevision: string;
          expectedLifecycle: WorkflowInvocationLifecycleV1;
          contentEnvelope: string;
          destinationWrites?: WorkflowRunDestinationWriteV1[];
        } | undefined;
        let rootProgressCommitted: WorkflowRunInvocationIndexV1 | undefined;
        if (rootProgress && index.parentRecordId !== null && operation.expectedRevision === undefined) {
          const rootRow = rows.get(rootProgress.invocationId);
          if (rootRow && rootRow.index.parentRecordId === null
            && !isTerminalWorkflowInvocationLifecycleV1(rootRow.index.lifecycle)
            && rootRow.index.attempt === rootProgress.invocationAttempt
            && rootRow.index.lifecycle === rootProgress.expectedLifecycle
            && rootRow.index.contentRevision === rootProgress.expectedContentRevision) {
            const nextRootIndex = WorkflowRunInvocationIndexV1Schema.parse({
              ...rootRow.index,
              contentRevision: (BigInt(rootRow.index.contentRevision) + 1n).toString(),
            });
            const rootWrites = rootProgress.destinationWrites;
            const rootDestEnvelopes = rootWrites?.length ? [...rootRow.destinationEnvelopes ?? []] : rootRow.destinationEnvelopes;
            if (rootDestEnvelopes) for (const write of rootWrites ?? []) rootDestEnvelopes[write.ordinal] = write.contentEnvelope;
            rows.set(nextRootIndex.id, {
              index: nextRootIndex,
              contentEnvelope: rootProgress.contentEnvelope,
              ...(rootDestEnvelopes ? { destinationEnvelopes: rootDestEnvelopes } : {}),
            });
            rootProgressCommitted = nextRootIndex;
          }
        }
        if (attentionBefore !== requiresAttention()) revision += 1;
        return {
          ...index,
          parentRevision: revision,
          ...(frontierCommitted ? { frontierCommitted: {
            originSessionId: origin.originSessionId ?? null, attentionRequired: requiresAttention(),
          } } : {}),
          ...(rootProgressCommitted ? { rootProgressCommitted } : {}),
        };
      }
      case 'invocations.complete_review': {
        const row = rows.get(String(operation.invocationId));
        if (!row) throw notFound();
        if (row.index.lifecycle !== 'waiting_for_review' || row.index.attempt !== operation.invocationAttempt
          || row.index.contentRevision !== operation.expectedContentRevision || custodyState !== 'pending') {
          throw storageError('currentness_conflict');
        }
        revision += 1;
        if (state === 'waiting_for_review') state = 'queued';
        const updated = { index: { ...row.index,
          lifecycle: operation.mode === 'generate' ? 'waiting_for_review' as const : 'completed' as const,
          contentRevision: (BigInt(row.index.contentRevision) + 1n).toString() },
          contentEnvelope: typeof operation.updateRequestId === 'string'
            ? attributeWorkflowReviewUpdateV1(String(operation.contentEnvelope), {
              requestId: operation.updateRequestId, editorAccountId: params.answeringAccountId ?? keyCensus.ownerAccountId, editedAtMs: Date.parse(now),
            })
            : String(operation.contentEnvelope) };
        rows.set(row.index.id, updated);
        return { run: summary(), invocation: updated,
          disposition: operation.mode === 'generate' ? 'generation_requested' : 'completed' };
      }
      case 'transition': {
        expectRevision();
        const definitionRevision = operation.revisionRecord === undefined ? undefined
          : WorkflowRunRevisionRecordV1Schema.parse(operation.revisionRecord);
        if (definitionRevision && (definitionRevision.revision !== definitionRevisions.length + 1
          || definitionRevisions.some(({ record }) => record.id === definitionRevision.id)
          || state !== 'running' && state !== 'claimed' || operation.state !== 'running')) {
          throw storageError('currentness_conflict');
        }
        for (const item of (operation.invocationTransitions ?? []) as ReadonlyArray<Readonly<Record<string, unknown>>>) {
          const row = rows.get(String(item.id));
          if (!row) throw notFound();
          if (row.index.lifecycle !== item.expectedLifecycle) throw storageError('currentness_conflict');
          if (row.index.contentRevision !== item.expectedContentRevision) throw storageError('currentness_conflict');
        }
        revision += 1;
        const previousState = state;
        state = operation.state as WorkflowRunStateV1;
        if (state === 'failed' || state === 'interrupted' || state === 'skipped') {
          errorCode = typeof operation.errorCode === 'string' ? operation.errorCode : undefined;
        } else if (previousState === 'interrupted') {
          errorCode = undefined;
        }
        checkpointEnvelope = String(operation.checkpointEnvelope);
        if (definitionRevision) definitionRevisions.push({ record: definitionRevision, sequence: nextInvocationSequence() });
        if (typeof operation.resultEnvelope === 'string') resultEnvelope = operation.resultEnvelope;
        if (operation.custodyState === 'settled') custodyState = 'settled';
        if (operation.settleCustodyWhenClear === true) {
          // Mirrors Home: rows closing terminal in this transition are reconciled.
          const closing = new Set(((operation.invocationTransitions ?? []) as ReadonlyArray<Readonly<Record<string, unknown>>>)
            .filter(item => isTerminalWorkflowInvocationLifecycleV1(String(item.lifecycle))
              || isTerminalWorkflowInvocationLifecycleV1(String(item.expectedLifecycle)))
            .map(item => String(item.id)));
          const unsettled = new Set<string>(WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1);
          if (![...rows.values()].some(row => unsettled.has(row.index.lifecycle) && !closing.has(row.index.id))) custodyState = 'settled';
        }
        for (const item of (operation.invocationTransitions ?? []) as ReadonlyArray<Readonly<Record<string, unknown>>>) {
          const row = rows.get(String(item.id))!;
          if (row.index.lifecycle === item.lifecycle) continue;
          rows.set(row.index.id, {
            ...row,
            index: { ...row.index, lifecycle: item.lifecycle as WorkflowInvocationLifecycleV1,
              contentRevision: (BigInt(row.index.contentRevision) + 1n).toString() },
          });
        }
        return summary();
      }
      case 'pause':
      case 'resume':
      case 'cancel': {
        if (kind === 'cancel') {
          if (typeof operation.expectedRevision !== 'number' || operation.expectedRevision > revision
            || isTerminalAutomationRunStateV3(state)) throw storageError('currentness_conflict');
          const immediate = state === 'paused' || state === 'waiting_for_review'
            || (rows.size === 0 && (state === 'queued' || state === 'claimed' || state === 'pause_requested'));
          requestControl(immediate ? 'cancelled' : 'cancel_requested');
          if (immediate) {
            custodyState = 'settled';
            for (const row of rows.values()) {
              if (row.index.lifecycle !== 'cancel_requested') continue;
              rows.set(row.index.id, { ...row, index: { ...row.index, lifecycle: 'cancelled',
                contentRevision: (BigInt(row.index.contentRevision) + 1n).toString() } });
            }
          }
          return { run: summary(), intent: immediate ? 'cancelled' : 'cancel_requested' };
        }
        expectRevision();
        revision += 1;
        if (kind === 'pause') state = 'pause_requested';
        if (kind === 'resume') state = 'running';
        return { run: summary(), intent: kind === 'pause' ? 'pause_requested' : 'resumed' };
      }
      case 'wait': {
        // One server observation; the host owns waiting on the Account feed.
        waitAttempts += 1;
        await params.onBeforeWait?.(waitAttempts);
        const conditions: readonly unknown[] = Array.isArray(operation.conditions) ? operation.conditions : ['terminal', 'attention', 'paused'];
        if (conditions.includes('attention') && requiresAttention()) {
          return { observation: 'needs_attention', matchedCondition: 'attention', run: summary() };
        }
        if (isTerminalAutomationRunStateV3(state)) {
          return { ...(conditions.includes('terminal') ? { observation: 'terminal', matchedCondition: 'terminal' }
            : { observation: 'not_matched_terminal' }), run: summary(), ...(resultEnvelope ? { resultEnvelope, keyCensus } : {}) };
        }
        if (state === 'paused' && conditions.includes('paused')) return { observation: 'paused', matchedCondition: 'paused', run: summary() };
        if (operation.afterRevision !== undefined && revision !== operation.afterRevision) {
          return { observation: 'changed', run: summary() };
        }
        return { observation: operation.timeoutSeconds === 0 ? 'timeout' : 'waiting', run: summary() };
      }
      default:
        throw new Error(`workflow_run_storage_testkit_unsupported_operation:${kind}`);
    }
  };

  const requestControl: WorkflowRunStorageTestkit['requestControl'] = (next) => {
    revision += 1;
    if (next !== 'cancel_requested') state = next;
    if (next !== 'cancelled' && next !== 'cancel_requested') { publishChange(); return; }
    for (const row of [...rows.values()]) {
      if (!CANCELLABLE_LIFECYCLES.some((candidate) => candidate === row.index.lifecycle)) continue;
      rows.set(row.index.id, { ...row, index: { ...row.index,
        lifecycle: row.index.lifecycle === 'waiting_for_review' ? 'cancelled' : 'cancel_requested',
        contentRevision: (BigInt(row.index.contentRevision) + 1n).toString() } });
    }
    publishChange();
  };

  return {
    execute: async (operation) => {
      const result = await execute(operation);
      if (!['get', 'list', 'run-key.census', 'invocations.list', 'invocations.current', 'invocations.get', 'wait', 'delivery.pull', 'origin-input.home'].includes(String(operation.operation))) publishChange();
      return result;
    },
    observeChanges: (observedRunId, onChange) => {
      if (observedRunId !== params.runId) throw notFound();
      changeObservers.add(onChange);
      return { dispose: async () => { changeObservers.delete(onChange); } };
    },
    calls,
    operations: () => calls.map((call) => String(call.operation)),
    run: summary,
    rows: () => ordered(),
    rowById: (invocationId) => rows.get(invocationId),
    acceptedEnvelope: () => acceptedEnvelope,
    checkpointEnvelope: () => checkpointEnvelope,
    resultEnvelope: () => resultEnvelope,
    requestControl,
  };
}
