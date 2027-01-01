import { workflowOriginReportLocalId } from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import type { WorkflowOriginDaemonWorkerOfferSchema } from '../process/workflowOriginDaemonProtocol';
import type { z } from 'zod/mini';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { isWorkflowRunStartedByOriginAgentV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { composeWorkflowRunWorkerUpdateV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';
import { classifyWorkerUpdateEventV1, type WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { resolveWorkerUpdateFollowDeliveryV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowCheckpointStoredEnvelopeV1, openWorkflowFinalResultStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, openWorkflowResultRecipientStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { resolveWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import type { HostedRunStartedByV1 } from '@happier-dev/protocol/sessions/relations/startedByV1';
import { deriveWorkflowSessionInputLocalIdV2, SessionInputCausalPermissionAuthorityV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { isWorkflowInvocationInAttentionV1, WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1, WorkflowAuthoredInputV1Schema, WorkflowRunSummaryV1Schema,
  WorkflowRunInvocationIndexV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunSummaryV1, WorkflowRunInvocationIndexV1, WorkflowProgressEnvelopeV1, WorkflowRunEncryptionV1, ValidatedAutomationAccountEncryptionV1 } from '@happier-dev/protocol';
import type { SessionStoredContentEncryptionMode } from '@/session/transport/encryption/sessionEncryptionContext';
import type { WorkflowRunStorageOperation } from '@/daemon/workflows/workflowRunStorageClient';
import { readWorkflowOriginRequester } from '@/daemon/workflows/workflowOriginRequester';
import { processWideWorkflowOriginWake, type SessionFollowWakeSignal } from '../follow/sessionFollowWakeSignal';
import type { HostContextOnlyInputPort, HostContextOnlySourceInput, PreparedWorkerContextItem } from './hostContextOnlyInput';

type WorkflowOriginStorage = Readonly<{
  execute: (operation: WorkflowRunStorageOperation, options?: Readonly<{ signal?: AbortSignal }>) => Promise<unknown>;
}>;

export type WorkflowOriginOwnerOptions = Readonly<{
  accountId: string;
  originSessionId: string;
  machineId: string;
  sessionEncryptionMode?: SessionStoredContentEncryptionMode;
  storage: WorkflowOriginStorage;
  resolveEncryption: (signal: AbortSignal) => Promise<ValidatedAutomationAccountEncryptionV1>;
  isCurrent?: () => Promise<boolean>;
  onError: (error: unknown) => void;
}>;

type WorkflowOriginInputOptions = Readonly<{
  readOriginBinding?: (signal: AbortSignal) => Promise<boolean | undefined>;
  readDispatchFact: (localInputId: string, signal: AbortSignal) => Promise<'dispatched' | 'not_dispatched'>;
  onDispatchedInput: (input: Readonly<{ localInputId: string }>) => void;
  onError: (error: unknown) => void;
  deliveryWake?: SessionFollowWakeSignal['workflowOrigin'];
  emptyAtBirthGeneration?: number;
  deliverRunReturn?: (offer: WorkflowRunReturnOffer, signal: AbortSignal) => Promise<'accepted' | 'openable' | 'unavailable'>;
}> & (WorkflowOriginOwnerOptions | { admittedOwner: WorkflowOriginDeliveryReader });

type Offer = Readonly<{ runId: string; invocationRecordId: string }>;
type FrozenStep = Omit<Extract<HostContextOnlySourceInput, { kind: 'workflow_step' }>, 'kind' | 'acknowledgeAccepted'>;
type WorkerOffer = Readonly<{
  update: Extract<WorkerUpdateV1, { workerKind: 'workflow_run' }>;
  promptUpdate?: Extract<WorkerUpdateV1, { workerKind: 'workflow_run' }>;
  stored?: true;
  revision: number;
  attentionRequired: boolean;
  wake: boolean;
  finishedAtMs?: number;
  starter?: HostedRunStartedByV1;
  actionRequestAttributionV1?: HostContextOnlySourceInput['actionRequestAttributionV1'];
  causalPermissionAuthority?: HostContextOnlySourceInput['causalPermissionAuthority'];
}>;
export type WorkflowRunReturnOffer = Pick<WorkerOffer, 'update' | 'promptUpdate' | 'finishedAtMs' | 'actionRequestAttributionV1' | 'causalPermissionAuthority'>
  & Readonly<{ starter: HostedRunStartedByV1 }>;

type WorkerRevision = Readonly<{
  runId: string;
  originSessionId?: string;
  revision: number;
  stored?: true;
  state: WorkerOffer['update']['ownerState'];
  attentionRequired: boolean;
}>;
type WorkflowOriginDeliveryPage = Readonly<{
  steps: readonly FrozenStep[];
  workers: readonly WorkerOffer[];
  nextCursor?: string;
  incomplete: boolean;
}>;

export type WorkflowOriginDeliveryReader = Readonly<{
  readPage(cursor: string | undefined, signal: AbortSignal): Promise<WorkflowOriginDeliveryPage>;
  isStepDeliverable(localInputId: string, offer: Offer, signal: AbortSignal): Promise<boolean>;
  reportStepWithdrawn(localInputId: string, offer: Offer, signal: AbortSignal): Promise<void>;
  isWorkerCurrent(worker: WorkerRevision, signal: AbortSignal): Promise<boolean>;
  acknowledgeWorker(runId: string, revision: number, signal: AbortSignal, stored?: true): Promise<void>;
}>;

type OpenRow = Readonly<{ index: WorkflowRunInvocationIndexV1; progress: WorkflowProgressEnvelopeV1 }>;
function record(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('workflow_delivery_response_invalid');
  return value as Readonly<Record<string, unknown>>;
}

/** Qualifies retained Workflow content with the Account that owns the origin. */
type ScopedReportSource = Readonly<{
  readReport(cursor: string | undefined, signal: AbortSignal): Promise<Readonly<{
    worker?: z.infer<typeof WorkflowOriginDaemonWorkerOfferSchema>;
    nextCursor?: string;
  }>>;
  confirm: (operation: 'current' | 'ack', runId: string, revision: number, signal: AbortSignal) => Promise<boolean>;
}>;

export function projectWorkflowOriginAttribution(accepted: Pick<
  import('@happier-dev/protocol/workflows/workflowDefinitionV1').WorkflowAcceptedSnapshotV1, 'origin' | 'authorization'
>) {
  const attribution = readWorkflowOriginRequester(accepted.origin);
  const { admittedPermissionCeiling, sourceAuthority } = accepted.authorization;
  return { ...(attribution ? { actionRequestAttributionV1: attribution } : {}),
    causalPermissionAuthority: SessionInputCausalPermissionAuthorityV1Schema.parse({
      kind: 'admittedSessionInputV1', admittedPermissionCeiling,
      ...(sourceAuthority ? { sourceAuthority: { kind: 'mediatedExternal', ...sourceAuthority, admittedPermissionCeiling } } : {}),
    }) };
}

export function createWorkflowOriginDeliveryReader(
  options: WorkflowOriginOwnerOptions | { scopedReport: ScopedReportSource },
): WorkflowOriginDeliveryReader {
  if ('scopedReport' in options) {
    const { scopedReport } = options;
    return {
      async readPage(cursor, signal) {
        const { worker, nextCursor } = await scopedReport.readReport(cursor, signal);
        const workers = worker?.update.workerKind === 'workflow_run' ? [{ ...worker, update: worker.update,
          promptUpdate: worker.promptUpdate?.workerKind === 'workflow_run' ? worker.promptUpdate : undefined }] : [];
        return { steps: [], workers, nextCursor, incomplete: false };
      },
      async isStepDeliverable() { return false; },
      async reportStepWithdrawn() {},
      isWorkerCurrent: (worker, signal) => scopedReport.confirm('current', worker.runId, worker.revision, signal),
      async acknowledgeWorker(runId, revision, signal) { await scopedReport.confirm('ack', runId, revision, signal); },
    };
  }
  const execute = async (operation: WorkflowRunStorageOperation, signal?: AbortSignal) =>
    record(await options.storage.execute(operation, signal ? { signal } : {}));
  const requireEncryption = async (runId: string, signal: AbortSignal): Promise<WorkflowRunEncryptionV1> => {
    const encryption = await options.resolveEncryption(signal);
    if (encryption.kind !== 'available') throw new Error('workflow_delivery_material_unavailable');
    const census = WorkflowRunRecipientCensusResponseV1Schema.parse(await execute({ operation: 'run-key.census', runId }, signal));
    if (census.runId !== runId || census.ownerAccountId !== options.accountId) throw new Error('workflow_delivery_binding_mismatch');
    const resolved = await resolveWorkflowRunDataKeyV1({ encryption, census, accountMadeOnly: true });
    if (resolved.kind !== 'available') throw new Error('workflow_delivery_material_unavailable');
    return resolved.encryption;
  };
  const binding = (index: WorkflowRunInvocationIndexV1) => ({
    v: 1 as const, purpose: 'invocation_progress' as const, accountId: options.accountId, runId: index.runId,
    recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
    memberOrdinal: index.memberOrdinal, attempt: index.attempt,
  });
  const openRow = (raw: unknown, encryption: WorkflowRunEncryptionV1): OpenRow | null => {
    if (raw == null) return null;
    const row = record(raw);
    const index = WorkflowRunInvocationIndexV1Schema.parse(row.index);
    const opened = openWorkflowProgressStoredEnvelopeV1({ ...encryption.runCrypto, binding: binding(index),
      envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) });
    if (opened.kind !== 'available') throw new Error('workflow_delivery_content_unavailable');
    return { index, progress: opened.content };
  };
  const readRow = async (runId: string, invocationId: string, encryption: WorkflowRunEncryptionV1, signal?: AbortSignal) => {
    const response = await execute({ operation: 'invocations.get', runId, invocationId }, signal);
    const row = openRow(response.invocation, encryption);
    if (row && (row.index.runId !== runId || row.index.id !== invocationId)) throw new Error('workflow_delivery_binding_mismatch');
    return row;
  };
  type Failure = Parameters<typeof composeWorkflowRunWorkerUpdateV1>[0]['failure'];
  const readFailure = async (run: WorkflowRunSummaryV1, encryption: WorkflowRunEncryptionV1, signal: AbortSignal):
    Promise<Readonly<{ failure?: Failure; heldInStepSessions?: boolean }>> => {
    const event = classifyWorkerUpdateEventV1({ workerKind: 'workflow_run', ownerState: run.state,
      ...(run.attentionRequired ? { wake: 'needs_you' } : {}) });
    const lifecycles = event === 'failed_or_stopped' ? ['failed', 'outcome_uncertain'] as const
      : event === 'needs_you' ? WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1 : undefined;
    if (!lifecycles) return {};
    let cursor: string | undefined;
    let first: Failure;
    // Only requests open in the steps' own Sessions: following those Sessions brings them, with their own wake decision.
    let heldInStepSessions: boolean | undefined;
    do {
      const page = await execute({ operation: 'invocations.list', runId: run.id, lifecycles,
        progressEnvelopes: true, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, ...(cursor ? { cursor } : {}) }, signal);
      if (!Array.isArray(page.invocations)) throw new Error('workflow_delivery_response_invalid');
      const envelopes = record(page.progressEnvelopesByInvocationId);
      for (const value of page.invocations) {
        const index = WorkflowRunInvocationIndexV1Schema.parse(value);
        if (index.runId !== run.id) throw new Error('workflow_delivery_binding_mismatch');
        if (event === 'needs_you' && !isWorkflowInvocationInAttentionV1(index)) continue;
        const row = openRow({ index, contentEnvelope: envelopes[index.id] }, encryption);
        if (event === 'needs_you') heldInStepSessions = heldInStepSessions !== false
          && index.lifecycle === 'waiting_for_approval' && row?.progress.execution?.kind === 'session';
        if (!row?.progress.reason) continue;
        const failure = { recordId: index.id, reason: row.progress.reason };
        if (failure.reason.runtimeIssueV1) return { failure };
        first ??= failure;
      }
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
    } while (cursor && !signal.aborted);
    return { failure: first, heldInStepSessions };
  };
  const openOriginSnapshot = (raw: Readonly<Record<string, unknown>>, encryption: WorkflowRunEncryptionV1,
    expectedOriginSessionId: string = options.originSessionId) => {
    const run = WorkflowRunSummaryV1Schema.parse(raw.run);
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...encryption.runCrypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: options.accountId, runId: run.id },
      envelope: parseWorkflowStoredContentEnvelopeV1(raw.acceptedEnvelope) });
    if (opened.kind !== 'available') throw new Error('workflow_delivery_content_unavailable');
    if (run.origin.originSessionId !== expectedOriginSessionId
      || opened.content.origin?.originSessionId !== expectedOriginSessionId
      || opened.content.machineId !== run.machineId || run.ownerAccountId !== options.accountId) throw new Error('workflow_delivery_binding_mismatch');
    return { run, accepted: opened.content };
  };
  const openSnapshot = (raw: Readonly<Record<string, unknown>>, encryption: WorkflowRunEncryptionV1,
    head: WorkflowRunSummaryV1) => {
    const originSessionId = head.origin.originSessionId;
    if (!originSessionId) throw new Error('workflow_delivery_binding_mismatch');
    const handedOver = originSessionId !== options.originSessionId;
    if (handedOver) {
      if (encryption.runCrypto.mode === 'e2ee' && options.sessionEncryptionMode !== 'e2ee') {
        throw new Error('workflow_delivery_binding_mismatch');
      }
      const recipient = openWorkflowResultRecipientStoredEnvelopeV1({ ...encryption.runCrypto,
        binding: { v: 1, purpose: 'result_recipient', accountId: options.accountId, runId: head.id },
        envelope: parseWorkflowStoredContentEnvelopeV1(raw.recipientEnvelope) });
      if (raw.recipientSessionId !== options.originSessionId || recipient.kind !== 'available'
        || recipient.recipientSessionId !== options.originSessionId) throw new Error('workflow_delivery_binding_mismatch');
    }
    return { ...openOriginSnapshot(raw, encryption, originSessionId), handedOver, originSessionId };
  };
  const rowMatchesOrigin = (run: WorkflowRunSummaryV1, row: OpenRow, localInputId: string) => row.index.runId === run.id
    && row.progress.execution?.kind === 'session' && row.progress.execution.sessionId === options.originSessionId
    && row.progress.execution.localInputId === localInputId
    && localInputId === deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: run.id, invocationRecordId: row.index.id });
  const readOffer = async (localInputId: string, offer: Offer, signal: AbortSignal) => {
    const encryption = await requireEncryption(offer.runId, signal);
    const snapshot = openOriginSnapshot(await execute({ operation: 'get', runId: offer.runId }, signal), encryption);
    const row = await readRow(offer.runId, offer.invocationRecordId, encryption, signal);
    if (snapshot.run.id !== offer.runId || snapshot.accepted.machineId !== options.machineId || !row || !rowMatchesOrigin(snapshot.run, row, localInputId) || !row.index.parentRecordId) return null;
    const current = await execute({ operation: 'invocations.current', runId: offer.runId,
      parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal }, signal);
    const currentRow = openRow(current.invocation, encryption);
    if (!currentRow || currentRow.index.id !== row.index.id || !rowMatchesOrigin(snapshot.run, currentRow, localInputId)) return null;
    return { ...snapshot, row: currentRow, encryption };
  };
  const readPage = async (cursor: string | undefined, signal: AbortSignal): Promise<WorkflowOriginDeliveryPage> => {
    const workers: WorkerOffer[] = [];
    const steps: FrozenStep[] = [];
    let incomplete = false;
    const page = await execute({ operation: 'delivery.pull', originSessionId: options.originSessionId,
      pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, ...(cursor ? { cursor } : {}) }, signal);
    if (!Array.isArray(page.runs)) throw new Error('workflow_delivery_response_invalid');
    for (const raw of page.runs) {
      try {
        const source = record(raw);
        const head = WorkflowRunSummaryV1Schema.parse(source.run);
        const encryption = await requireEncryption(head.id, signal);
        const { run, accepted, handedOver, originSessionId } = openSnapshot(source, encryption, head);
        const startedBy = projectWorkflowOriginAttribution(accepted);
        if (!handedOver && source.hasOriginInputCandidates === true && accepted.machineId === options.machineId) {
          let invocationCursor: string | undefined;
          do {
            const rowPage = await execute({ operation: 'invocations.list', runId: run.id,
              lifecycles: ['admitting', 'cancel_requested'], progressEnvelopes: true,
              pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
              ...(invocationCursor ? { cursor: invocationCursor } : {}) }, signal);
            if (!Array.isArray(rowPage.invocations)) throw new Error('workflow_delivery_response_invalid');
            const progressEnvelopes = record(rowPage.progressEnvelopesByInvocationId);
            for (const rawRow of rowPage.invocations) {
              const index = WorkflowRunInvocationIndexV1Schema.parse(rawRow);
              const row = openRow({ index, contentEnvelope: progressEnvelopes[index.id] }, encryption);
              if (!row) continue;
              const localInputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: run.id, invocationRecordId: row.index.id });
              if (!rowMatchesOrigin(run, row, localInputId)) continue;
              const authored = WorkflowAuthoredInputV1Schema.parse(row.progress.input);
              if (authored.renderedText === undefined) throw new Error('workflow_delivery_input_not_frozen');
              steps.push({ localInputId, text: authored.renderedText,
                ...(authored.workStartPreferencesV1 ? { workStartPreferencesV1: authored.workStartPreferencesV1 } : {}),
                workDepth: accepted.workDepth, workflowInvocation: {
                  runId: run.id, invocationRecordId: row.index.id,
                  ...(authored.turnPurpose === undefined ? {} : { turnPurpose: authored.turnPurpose }),
                }, ...startedBy });
            }
            invocationCursor = typeof rowPage.nextCursor === 'string' ? rowPage.nextCursor : undefined;
          } while (invocationCursor && !signal.aborted);
        }
        if ((source.recipientSessionId !== undefined && source.recipientSessionId !== options.originSessionId)
          || run.originDeliveryAckRevision === null || run.revision <= run.originDeliveryAckRevision) continue;
        const finalResult = source.resultEnvelope == null ? undefined : openWorkflowFinalResultStoredEnvelopeV1({
          ...encryption.runCrypto, binding: { v: 1, purpose: 'final_result', accountId: options.accountId, runId: run.id },
          envelope: parseWorkflowStoredContentEnvelopeV1(source.resultEnvelope),
        });
        if (finalResult && finalResult.kind !== 'available') throw new Error('workflow_delivery_content_unavailable');
        const final = finalResult?.kind === 'available' ? finalResult.content : undefined;
        const producer = final ? await readRow(run.id, final.producerInvocation.recordId, encryption, signal) : null;
        const { failure, heldInStepSessions } = await readFailure(run, encryption, signal);
        const composition = { run, ...(final ? { finalResult: final } : {}),
          ...(failure ? { failure } : {}),
          ...(producer?.progress.review === undefined ? {} : { finalProducerReview: producer.progress.review }) };
        const update = composeWorkflowRunWorkerUpdateV1(composition);
        if (update?.workerKind !== 'workflow_run') continue;
        const promptCandidate = final?.report ? composeWorkflowRunWorkerUpdateV1({ ...composition, forAgent: true }) : undefined;
        const promptUpdate = promptCandidate?.workerKind === 'workflow_run' ? promptCandidate : undefined;
        // A trigger's Run reports to this Session; only an Agent's start makes it the Session's own worker.
        const ownWorker = isWorkflowRunStartedByOriginAgentV1(accepted);
        const cancellationCheckpoint = ownWorker && run.state === 'cancelled' && source.checkpointEnvelope != null
          ? openWorkflowCheckpointStoredEnvelopeV1({
            ...encryption.runCrypto, binding: { v: 1, purpose: 'checkpoint', accountId: options.accountId, runId: run.id },
            envelope: parseWorkflowStoredContentEnvelopeV1(source.checkpointEnvelope),
          })
          : undefined;
        if (cancellationCheckpoint && cancellationCheckpoint.kind !== 'available') throw new Error('workflow_delivery_content_unavailable');
        // Follow controls observation. A child cancellation still owes the starter an outcome.
        const owedResult = isTerminalAutomationRunStateV3(run.state)
          && ownWorker && (run.state !== 'cancelled' || cancellationCheckpoint?.content.terminalCancellation === 'child_cancelled');
        const finishedAt = run.finishedAt === undefined || run.finishedAt === null ? undefined : Date.parse(run.finishedAt);
        const ended = finishedAt !== undefined && Number.isFinite(finishedAt) ? { finishedAtMs: finishedAt } : {};
        const starter = accepted.origin?.executionRunStarter;
        if (starter) {
          if (handedOver || starter.sessionId !== options.originSessionId) throw new Error('workflow_delivery_binding_mismatch');
          if (owedResult) workers.push({ update, ...(promptUpdate ? { promptUpdate } : {}),
            revision: run.revision, attentionRequired: run.attentionRequired,
            ...ended, wake: false, starter, ...startedBy });
          continue;
        }
        const delivery = resolveWorkerUpdateFollowDeliveryV1({ update, ownWorker,
          ...(accepted.resultDelivery?.kind === 'originating_session' && accepted.resultDelivery.reportPolicy
            ? { policies: [accepted.resultDelivery.reportPolicy] } : {}),
        });
        if (!owedResult && !delivery?.selected) continue;
        const meantFor = handedOver ? { kind: 'session' as const, sessionId: originSessionId } : undefined;
        workers.push({ update: meantFor ? { ...update, meantFor } : update,
          ...(promptUpdate ? { promptUpdate: meantFor ? { ...promptUpdate, meantFor } : promptUpdate } : {}),
          revision: run.revision, attentionRequired: run.attentionRequired,
          ...ended,
          wake: owedResult || delivery?.session.wake === true && heldInStepSessions !== true, ...startedBy });
      } catch (error) {
        if (signal.aborted) throw error;
        incomplete = true;
        options.onError(error);
      }
    }
    const nextCursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
    return { workers, steps, ...(nextCursor ? { nextCursor } : {}), incomplete };
  };
  return {
    readPage,
    async isStepDeliverable(localInputId, offer, signal) {
      const current = await readOffer(localInputId, offer, signal);
      return current !== null && current.run.state === 'running' && current.row.index.lifecycle === 'admitting';
    },
    async reportStepWithdrawn(localInputId, offer, signal) {
      const current = await readOffer(localInputId, offer, signal);
      if (!current || (current.run.state === 'running' && current.row.index.lifecycle === 'admitting')) return;
      if (!['admitting', 'cancel_requested'].includes(current.row.index.lifecycle)) return;
      signal.throwIfAborted();
      if (options.isCurrent && !await options.isCurrent()) throw new Error('workflow_delivery_binding_mismatch');
      await execute({ operation: 'origin-input.withdrawn', originSessionId: options.originSessionId,
        runId: current.run.id, invocationRecordId: current.row.index.id, expectedRevision: current.run.revision,
        accountCurrentness: current.encryption.witness,
      }, signal);
    },
    async isWorkerCurrent(worker, signal) {
      const current = openOriginSnapshot(await execute({ operation: 'get', runId: worker.runId }, signal),
        await requireEncryption(worker.runId, signal), worker.originSessionId);
      return !signal.aborted && current.run.id === worker.runId && current.run.revision === worker.revision
        && current.run.originDeliveryAckRevision !== null && current.run.originDeliveryAckRevision < worker.revision
        && current.run.state === worker.state && current.run.attentionRequired === worker.attentionRequired;
    },
    async acknowledgeWorker(runId, revision, signal) {
      // The daemon acknowledges with Account authority on behalf of exactly one Session.
      if (options.isCurrent && !await options.isCurrent()) throw new Error('workflow_delivery_binding_mismatch');
      await execute({ operation: 'delivery.ack', runId, recipientSessionId: options.originSessionId, revision }, signal);
    },
  };
}

/** The origin retains exact dispatch observation, wake handling and provider acknowledgement. */
export function createWorkflowOriginContextInputPort(options: WorkflowOriginInputOptions): HostContextOnlyInputPort {
  const owner = 'admittedOwner' in options ? options.admittedOwner : createWorkflowOriginDeliveryReader(options);
  const offers = new Map<string, Offer>();
  const pendingAcks = new Map<string, Readonly<{ revision: number; stored?: true }>>();
  const deliveryWake = options.deliveryWake ?? processWideWorkflowOriginWake;
  let observedWake = deliveryWake.readGeneration();
  const observeDispatch = async (localInputId: string, signal: AbortSignal) => {
    if (await options.readDispatchFact(localInputId, signal) !== 'dispatched') return false;
    options.onDispatchedInput({ localInputId });
    offers.delete(localInputId);
    return true;
  };
  const flushAcks = async (signal: AbortSignal) => {
    for (const [runId, accepted] of pendingAcks) {
      try {
        await owner.acknowledgeWorker(runId, accepted.revision, signal, accepted.stored);
      } catch (error) {
        if (signal.aborted) throw error;
        const response = (error as { response?: { data?: { error?: unknown } } })?.response;
        if (response?.data?.error !== 'currentness_conflict') {
          options.onError(error);
          continue;
        }
      }
      if (pendingAcks.get(runId) === accepted) pendingAcks.delete(runId);
    }
  };
  const updates = async (signal: AbortSignal, workerWake?: Parameters<HostContextOnlyInputPort['take']>[1]) => {
    await flushAcks(signal);
    const workers: PreparedWorkerContextItem[] = [];
    const steps: FrozenStep[] = [];
    const held: PreparedWorkerContextItem[] = [];
    const storedReports = new Set<string>();
    let wakeWorker: PreparedWorkerContextItem | null = null;
    let cursor: string | undefined;
    let failed = false;
    let acceptedRunReturn = false;
    do {
      const page = await owner.readPage(cursor, signal);
      failed ||= page.incomplete;
      for (const step of page.steps) {
        try {
          const { runId, invocationRecordId } = step.workflowInvocation;
          offers.set(step.localInputId, { runId, invocationRecordId });
          if (!await observeDispatch(step.localInputId, signal)) steps.push(step);
        } catch (error) {
          if (signal.aborted) throw error;
          failed = true;
          options.onError(error);
        }
      }
      for (const { update, promptUpdate, stored, revision, attentionRequired, wake, finishedAtMs, starter, actionRequestAttributionV1, causalPermissionAuthority } of page.workers) {
        const runId = update.workerId;
        if ((pendingAcks.get(runId)?.revision ?? 0) >= revision) continue;
        const localId = workflowOriginReportLocalId(runId, revision);
        if (stored) storedReports.add(localId);
        else if (storedReports.has(localId)) continue;
        if (starter) {
          const outcome = await options.deliverRunReturn?.({ starter, update, ...(promptUpdate ? { promptUpdate } : {}), ...(finishedAtMs === undefined ? {} : { finishedAtMs }), actionRequestAttributionV1, causalPermissionAuthority }, signal);
          if (outcome === 'accepted') {
            pendingAcks.set(runId, { revision });
            acceptedRunReturn = true;
          } else if (outcome !== 'openable') failed = true;
          continue;
        }
        const worker = { localId, update, ...(promptUpdate ? { promptUpdate } : {}),
          ...(finishedAtMs === undefined ? {} : { finishedAtMs }),
          recheckAdmission: (recheckSignal: AbortSignal) => owner.isWorkerCurrent({
            runId, revision, attentionRequired, state: update.ownerState, ...(stored ? { stored } : {}),
            ...(update.meantFor?.kind === 'session' ? { originSessionId: update.meantFor.sessionId } : {}),
          }, recheckSignal),
          acknowledgeAccepted: () => {
            if ((pendingAcks.get(runId)?.revision ?? 0) < revision) pendingAcks.set(runId, { revision, stored });
          },
        } satisfies PreparedWorkerContextItem;
        workers.push(worker);
        if (!wake) continue;
        if (workerWake?.allowWake(update) === false) held.push(worker);
        else if (!wakeWorker) wakeWorker = { ...worker, ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
          ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}) };
      }
      cursor = page.nextCursor;
    } while (cursor && !signal.aborted);
    if (held.length > 0) await workerWake?.publishHeld(held);
    if (acceptedRunReturn) await flushAcks(signal);
    return { workers, steps, wakeWorker, failed };
  };
  // Every Home change that can make origin delivery available (input becoming
  // deliverable, terminal/attention transitions) commits a durable change on the
  // origin Session, and that change wakes this Session's `followWake` (as do
  // reconnect catch-up and feed gaps). A pull that found nothing deliverable and
  // hit no error is therefore current until the next wake: later input passes and
  // prompt preparations have nothing new to read.
  let settledAtWake: number | null = options.emptyAtBirthGeneration ?? null;
  let bindingCheckedAtWake: number | null = null;
  const readUpdates = async (signal: AbortSignal, workerWake?: Parameters<HostContextOnlyInputPort['take']>[1]) => {
    const wake = deliveryWake.readGeneration();
    if (settledAtWake === wake && pendingAcks.size === 0) return { workers: [], steps: [], wakeWorker: null };
    settledAtWake = null;
    try {
      if (bindingCheckedAtWake !== wake && pendingAcks.size === 0) {
        const bound = await options.readOriginBinding?.(signal);
        if (signal.aborted) return { workers: [], steps: [], wakeWorker: null };
        if (bound === false) {
          settledAtWake = wake;
          return { workers: [], steps: [], wakeWorker: null };
        }
        bindingCheckedAtWake = wake;
      }
      const pulled = await updates(signal, workerWake);
      if (!pulled.failed && pulled.workers.length === 0 && pulled.steps.length === 0 && pendingAcks.size === 0) settledAtWake = wake;
      return pulled;
    } catch (error) {
      if (!signal.aborted) options.onError(error);
      return { workers: [], steps: [], wakeWorker: null };
    }
  };
  return {
    take: async (signal, workerWake) => {
      observedWake = deliveryWake.readGeneration();
      const pulled = await readUpdates(signal, workerWake);
      const step = pulled.steps[0];
      if (!step) {
        const worker = pulled.wakeWorker;
        return worker ? { kind: 'worker_update', ...worker } : null;
      }
      return { kind: 'workflow_step', ...step, acknowledgeAccepted: () => undefined };
    },
    waitForChange: async (signal) => await deliveryWake.waitForChange(observedWake, signal),
    isWorkflowStepDeliverable: async ({ localInputId }) => {
      const offer = offers.get(localInputId);
      if (!offer) return false;
      const signal = new AbortController().signal;
      return !await observeDispatch(localInputId, signal) && await owner.isStepDeliverable(localInputId, offer, signal);
    },
    reportWorkflowStepWithdrawn: async ({ localInputId }) => {
      const offer = offers.get(localInputId);
      if (!offer) return;
      const signal = new AbortController().signal;
      if (!await observeDispatch(localInputId, signal)) await owner.reportStepWithdrawn(localInputId, offer, signal);
    },
    prepareWorkerUpdates: async ({ signal }) => (await readUpdates(signal)).workers,
  };
}
